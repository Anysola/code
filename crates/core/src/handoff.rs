//! "Open in Code" from Anysola Chat: a link `anysola-code://handoff?src=<url>` names a one-time
//! ticket on Chat's server; its payload (a conversation as markdown and the files it made) is
//! written into a folder the user confirms, and a new session starts there with a draft.
//!
//! Everything here treats the link and the payload as untrusted. The link is accepted only when
//! its `src` is exactly Chat's ticket prefix followed by a URL-safe token; the payload is checked
//! for types and sizes; file names collapse to a safe base name that names no instruction or
//! config file the agent would load; nothing is ever overwritten, run, or granted. The token (the
//! ticket URL) and the payload's content never reach the log or an error message.

use std::collections::HashSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Deserialize;

/// The URL scheme the app is registered for.
pub const SCHEME: &str = "anysola-code";

/// The one place a ticket may be fetched from (a release build accepts nothing else).
pub const CHAT_PREFIX: &str = "https://chat.anysola.com/api/chat/handoff/";

/// The largest response read (the whole JSON body).
pub const MAX_BODY: usize = 5 * 1024 * 1024;

/// The most files a hand-off may carry.
pub const MAX_FILES: usize = 50;

/// Where the conversation is written, at the folder's top (a suffix when the name is taken).
pub const TRANSCRIPT: &str = "CHAT.md";

/// A ticket token: Chat makes 43 base64url characters; some room either way.
const TOKEN_LEN: std::ops::RangeInclusive<usize> = 16..=128;

/// Longest file name written (characters), extension kept.
const NAME_CAP: usize = 100;

/// Longest file name written in UTF-8 bytes (Linux allows 255).
const NAME_BYTES: usize = 200;

/// The link among a program's arguments (the OS passes it as one): the first that starts with
/// the scheme, any case.
pub fn link_in_args<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let head = format!("{SCHEME}:");
    args.into_iter().map(|a| a.as_ref().to_string()).find(|a| {
        a.get(..head.len())
            .is_some_and(|h| h.eq_ignore_ascii_case(&head))
    })
}

/// Why a link was refused, in words for the user.
pub const REFUSED: &str =
    "This link can’t be opened: it doesn’t come from Anysola Chat. Use “Open in Code” in Chat.";

/// The ticket URL a hand-off link names, when it is one of `prefixes` followed by a token and
/// nothing else. `src` is percent-decoded exactly once; no trimming, no normalizing.
pub fn source_of(link: &str, prefixes: &[&str]) -> Result<String, &'static str> {
    if !link.is_ascii() || link.bytes().any(|b| b <= b' ' || b == 0x7f) {
        return Err(REFUSED);
    }
    let head = format!("{SCHEME}://");
    if !link
        .get(..head.len())
        .is_some_and(|h| h.eq_ignore_ascii_case(&head))
    {
        return Err(REFUSED);
    }
    let rest = &link[head.len()..];
    // Some browsers add a slash after the host.
    let query = rest
        .strip_prefix("handoff?")
        .or_else(|| rest.strip_prefix("handoff/?"))
        .ok_or(REFUSED)?;
    if query.contains('#') || query.contains('&') || query.contains(';') {
        return Err(REFUSED);
    }
    let encoded = query.strip_prefix("src=").ok_or(REFUSED)?;
    let src = percent_decode(encoded).ok_or(REFUSED)?;
    if prefixes.iter().any(|prefix| ticket_ok(&src, prefix)) {
        Ok(src)
    } else {
        Err(REFUSED)
    }
}

fn ticket_ok(src: &str, prefix: &str) -> bool {
    let Some(token) = src.strip_prefix(prefix) else {
        return false;
    };
    TOKEN_LEN.contains(&token.len())
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = text.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    let decoded = String::from_utf8(out).ok()?;
    // Decoded once: what it decodes to must itself be plain, printable ASCII.
    (decoded.is_ascii() && !decoded.bytes().any(|b| b <= b' ' || b == 0x7f)).then_some(decoded)
}

/// A development prefix (debug builds only, set by the shell): a local stub server, nothing else.
pub fn dev_prefix_ok(prefix: &str) -> bool {
    let Some(rest) = prefix.strip_prefix("http://127.0.0.1:") else {
        return false;
    };
    let Some(port) = rest.strip_suffix("/api/chat/handoff/") else {
        return false;
    };
    !port.is_empty() && port.len() <= 5 && port.bytes().all(|b| b.is_ascii_digit())
}

// ---------------------------------------------------------------------------
// The payload
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Raw {
    version: u32,
    title: String,
    conversation_title: String,
    summary: String,
    transcript: String,
    files: Vec<RawFile>,
    /// Who made the ticket; absent or null when Chat doesn't say.
    #[serde(default)]
    from: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct RawFile {
    name: String,
    content: String,
}

/// A checked payload: one-line display strings, safe file names.
#[derive(Debug, Clone)]
pub struct Payload {
    pub title: String,
    pub conversation_title: String,
    pub summary: String,
    pub transcript: String,
    pub files: Vec<File>,
    /// The display name of the Chat account that made the ticket (one line, at most 80
    /// characters); `None` when Chat didn't say. A link can be forwarded, so the dialog names it.
    pub from_name: Option<String>,
}

#[derive(Debug, Clone)]
pub struct File {
    /// Safe base name (see [`safe_name`]); a clash is settled when written.
    pub name: String,
    /// The name Chat gave (one display line), when `name` differs from it.
    pub renamed_from: Option<String>,
    pub content: String,
}

/// Why a payload was refused (no content quoted).
pub const BAD_PAYLOAD: &str = "Anysola Chat sent something this version can’t open. Update Anysola Code, then open the link again from Chat.";

/// Checks a ticket's JSON body.
pub fn parse_payload(body: &[u8]) -> Result<Payload, &'static str> {
    if body.len() > MAX_BODY {
        return Err(TOO_BIG);
    }
    let raw: Raw = serde_json::from_slice(body).map_err(|_| BAD_PAYLOAD)?;
    if raw.version != 1 || raw.files.len() > MAX_FILES {
        return Err(BAD_PAYLOAD);
    }
    if raw.title.len() > 2_000 || raw.conversation_title.len() > 2_000 || raw.summary.len() > 50_000
    {
        return Err(BAD_PAYLOAD);
    }
    if raw.files.iter().any(|f| f.name.len() > 1_000) {
        return Err(BAD_PAYLOAD);
    }
    // `from`: absent or null is unknown; otherwise an object whose `name` is null or a string.
    let from_name = match raw.from.as_ref() {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::Object(o)) => match o.get("name") {
            None | Some(serde_json::Value::Null) => None,
            Some(serde_json::Value::String(n)) if n.len() <= 2_000 => {
                Some(one_line(n, 80)).filter(|n| !n.is_empty())
            }
            _ => return Err(BAD_PAYLOAD),
        },
        Some(_) => return Err(BAD_PAYLOAD),
    };
    let files = raw
        .files
        .into_iter()
        .map(|f| {
            let name = safe_name(&f.name);
            File {
                renamed_from: (name != f.name).then(|| one_line(&f.name, 120)),
                name,
                content: f.content,
            }
        })
        .collect();
    let conversation_title = one_line(&raw.conversation_title, 200);
    Ok(Payload {
        title: match one_line(&raw.title, 200) {
            t if t.is_empty() => conversation_title.clone(),
            t => t,
        },
        conversation_title,
        summary: one_line(&raw.summary, 1_000),
        transcript: raw.transcript,
        files,
        from_name,
    })
}

/// Control, bidi and zero-width characters: shown as nothing (or a space) so no name or title
/// reads as something else.
fn hidden(c: char) -> bool {
    c.is_control()
        || matches!(c,
            '\u{00ad}' | '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{2069}' | '\u{feff}')
}

/// One display line: hidden characters to spaces, spaces collapsed, at most `cap` characters.
fn one_line(text: &str, cap: usize) -> String {
    let flat: String = text
        .chars()
        .map(|c| if hidden(c) { ' ' } else { c })
        .collect();
    let words = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    if words.chars().count() <= cap {
        words
    } else {
        let cut: String = words.chars().take(cap.saturating_sub(1)).collect();
        format!("{}…", cut.trim_end())
    }
}

/// Names a project folder's agent reads as instructions or configuration: a hand-off never
/// writes one (the file keeps its content under `_<name>`).
const LOADED_NAMES: &[&str] = &[
    "agents.md",
    "claude.md",
    "skill.md",
    "opencode.json",
    "opencode.jsonc",
    "anysola.json",
    "anysola.jsonc",
];

const WINDOWS_RESERVED: &[&str] = &[
    "con", "prn", "aux", "nul", "conin$", "conout$", "com0", "com1", "com2", "com3", "com4",
    "com5", "com6", "com7", "com8", "com9", "com¹", "com²", "com³", "lpt0", "lpt1", "lpt2", "lpt3",
    "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9", "lpt¹", "lpt²", "lpt³",
];

/// A file name safe on every system the app runs on: the last path part only; no control,
/// bidi or zero-width characters; none of `<>:"/\|?*`; no trailing dot or space; not a Windows
/// device name; not hidden (no leading dot) and not a name the agent loads (both get a leading
/// `_`); at most [`NAME_CAP`] characters with the extension kept; `file` when nothing is left.
pub fn safe_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let mut out: String = base
        .chars()
        .filter(|c| !hidden(*c))
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    out = out.trim().trim_end_matches(['.', ' ']).to_string();
    if out.is_empty() || out.chars().all(|c| c == '.') {
        out = "file".into();
    }
    let lower = fold(&out);
    let stem = lower.split('.').next().unwrap_or("").trim_end();
    if out.starts_with('.')
        || LOADED_NAMES.contains(&lower.as_str())
        || WINDOWS_RESERVED.contains(&stem)
    {
        out = format!("_{out}");
    }
    cap_name(&out, NAME_CAP)
}

/// A name as a case-insensitive file system compares it: upper then lower case, so `ſ` (which
/// NTFS takes for `S`) and `ı` (`I`) match their ASCII letters.
fn fold(name: &str) -> String {
    name.chars()
        .flat_map(char::to_uppercase)
        .flat_map(char::to_lowercase)
        .collect()
}

/// At most `cap` characters and [`NAME_BYTES`] bytes (file systems count bytes), extension kept.
fn cap_name(name: &str, cap: usize) -> String {
    if name.chars().count() <= cap && name.len() <= NAME_BYTES {
        return name.to_string();
    }
    let (stem, ext) = split_ext(name);
    let ext = if ext.chars().count() <= 16 && ext.len() <= 64 {
        ext
    } else {
        ""
    };
    let mut stem: String = stem.chars().take(cap - ext.chars().count()).collect();
    while stem.len() + ext.len() > NAME_BYTES {
        stem.pop();
    }
    format!("{}{ext}", stem.trim_end_matches(['.', ' ']))
}

/// `("name", ".ext")`; a leading dot is not an extension.
fn split_ext(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(at) if at > 0 => (&name[..at], &name[at..]),
        _ => (name, ""),
    }
}

/// The `n`th spelling of a name: `name`, `name-2.ext`, `name-3.ext`…
fn numbered(name: &str, n: usize) -> String {
    if n <= 1 {
        return name.to_string();
    }
    let (stem, ext) = split_ext(name);
    format!("{stem}-{n}{ext}")
}

/// A folder name from a title: lowercase ASCII letters, digits and dashes, at most 48
/// characters; `chat` when nothing is left.
pub fn folder_name(title: &str) -> String {
    let mut out = String::new();
    for c in title.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
        if out.len() >= 48 {
            break;
        }
    }
    let out = out.trim_matches('-').to_string();
    // `safe_name` settles device names (`con` → `_con`).
    if out.is_empty() {
        "chat".into()
    } else {
        safe_name(&out)
    }
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FetchError {
    /// 404: used, expired, or never there.
    Gone,
    /// 429.
    RateLimited,
    /// No connection, or no answer in time: the ticket may still be good.
    Offline,
    /// Anything else, in words (never the URL).
    Failed(&'static str),
}

impl FetchError {
    pub fn message(&self) -> &'static str {
        match self {
            FetchError::Gone => {
                "This link was already used or has expired. Open it again from Chat."
            }
            FetchError::RateLimited => {
                "Too many hand-offs in a short time. Wait a minute, then open it again from Chat."
            }
            FetchError::Offline => {
                "Anysola Chat couldn’t be reached. Check your connection and try again."
            }
            FetchError::Failed(message) => message,
        }
    }

    /// Whether trying the same link again can work (the ticket wasn't spent).
    pub fn retry(&self) -> bool {
        matches!(self, FetchError::Offline | FetchError::Failed(SERVER))
    }

    /// A short kind for the log.
    pub fn kind(&self) -> &'static str {
        match self {
            FetchError::Gone => "gone",
            FetchError::RateLimited => "rate_limited",
            FetchError::Offline => "offline",
            FetchError::Failed(_) => "failed",
        }
    }
}

const SERVER: &str = "Anysola Chat had a problem sending this. Try again in a moment.";
const TOO_BIG: &str = "This hand-off is larger than 5 MB, so it can’t be opened here.";

/// Fetches and checks a ticket (no cookies, no account token, no redirects).
pub async fn fetch(src: &str) -> Result<Payload, FetchError> {
    let http = reqwest::Client::builder()
        .user_agent(crate::version::user_agent())
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|_| FetchError::Failed(SERVER))?;
    let mut response = http
        .get(src)
        .header("accept", "application/json")
        .send()
        .await
        .map_err(transport)?;
    match response.status().as_u16() {
        200 => {}
        404 | 410 => return Err(FetchError::Gone),
        429 => return Err(FetchError::RateLimited),
        500..=599 => return Err(FetchError::Failed(SERVER)),
        _ => return Err(FetchError::Failed(BAD_PAYLOAD)),
    }
    if response
        .content_length()
        .is_some_and(|n| n > MAX_BODY as u64)
    {
        return Err(FetchError::Failed(TOO_BIG));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(transport)? {
        if body.len() + chunk.len() > MAX_BODY {
            return Err(FetchError::Failed(TOO_BIG));
        }
        body.extend_from_slice(&chunk);
    }
    parse_payload(&body).map_err(FetchError::Failed)
}

fn transport(error: reqwest::Error) -> FetchError {
    // The error's text would carry the URL (the token): only its kind is kept.
    let error = error.without_url();
    if error.is_connect() || error.is_timeout() || error.is_request() {
        FetchError::Offline
    } else {
        FetchError::Failed(SERVER)
    }
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/// Where a hand-off goes.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Target {
    /// A new folder `name` (made safe, numbered when taken) in `parent`.
    New { parent: PathBuf, name: String },
    /// A folder that exists.
    Existing { folder: PathBuf },
}

/// What a hand-off writes, by final name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    pub folder: PathBuf,
    /// The folder is made by the write.
    pub create: bool,
    pub transcript: String,
    /// One per payload file, in order.
    pub files: Vec<String>,
}

/// The names a write would use now (a file that appears meanwhile moves the write on to the
/// next free name; nothing is overwritten). `forbidden`: folders a hand-off never goes into
/// (the app's own data).
pub fn plan(target: &Target, payload: &Payload, forbidden: &[PathBuf]) -> Result<Plan, String> {
    let (folder, create) = match target {
        Target::New { parent, name } => {
            if !parent.is_dir() {
                return Err(format!("{} isn’t a folder.", parent.display()));
            }
            let name = folder_name(name);
            let free = (1..10_000)
                .map(|n| parent.join(numbered(&name, n)))
                .find(|p| std::fs::symlink_metadata(p).is_err())
                .ok_or("No free folder name was found.")?;
            (free, true)
        }
        Target::Existing { folder } => {
            if !folder.is_dir() {
                return Err(format!("{} isn’t a folder.", folder.display()));
            }
            (folder.clone(), false)
        }
    };
    let probe = if create {
        folder.parent().map(Path::to_path_buf).unwrap_or_default()
    } else {
        folder.clone()
    };
    let real =
        crate::paths::canonicalize(&probe).map_err(|e| format!("{}: {e}", probe.display()))?;
    for no in forbidden {
        let no = crate::paths::canonicalize(no).unwrap_or_else(|_| no.clone());
        if real.starts_with(&no) {
            return Err("That folder holds Anysola Code’s own data. Pick another.".into());
        }
    }
    // Inside a project's own settings (agents, commands) or a repository's `.git` (hooks), a
    // file would be loaded or run, not read.
    let inside = |p: &Path| {
        p.components().any(|c| {
            let c = fold(&c.as_os_str().to_string_lossy());
            c == ".git" || crate::config::DOT_DIRS.contains(&c.as_str())
        })
    };
    if inside(&real) || (!create && inside(&folder)) {
        return Err(
            "That folder is part of a project’s settings or of Git’s own data. Pick another."
                .into(),
        );
    }
    let mut taken = HashSet::new();
    let mut pick = |name: &str| -> String {
        let mut n = 1;
        loop {
            let candidate = numbered(name, n);
            let key = fold(&candidate);
            if !taken.contains(&key)
                && (create || std::fs::symlink_metadata(folder.join(&candidate)).is_err())
            {
                taken.insert(key);
                return candidate;
            }
            n += 1;
        }
    };
    let transcript = pick(TRANSCRIPT);
    let files = payload.files.iter().map(|f| pick(&f.name)).collect();
    Ok(Plan {
        folder,
        create,
        transcript,
        files,
    })
}

/// What was written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Written {
    pub folder: PathBuf,
    pub transcript: String,
    pub files: Vec<String>,
}

/// Writes a hand-off: the folder (when new), the transcript, then each file, every one created
/// fresh (never over a file or a link that is there). On a failure what this write made is
/// removed again and nothing else is touched.
pub fn write(target: &Target, payload: &Payload, forbidden: &[PathBuf]) -> Result<Written, String> {
    let plan = plan(target, payload, forbidden)?;
    if plan.create {
        std::fs::create_dir(&plan.folder)
            .map_err(|e| format!("Can’t create {}: {e}", plan.folder.display()))?;
    }
    let mut made: Vec<PathBuf> = Vec::new();
    let result = (|| -> Result<Written, String> {
        let mut taken = HashSet::new();
        let transcript = create_new(
            &plan.folder,
            TRANSCRIPT,
            transcript_text(payload).as_bytes(),
            &mut taken,
            &mut made,
        )?;
        let mut files = Vec::new();
        for file in &payload.files {
            files.push(create_new(
                &plan.folder,
                &file.name,
                file.content.as_bytes(),
                &mut taken,
                &mut made,
            )?);
        }
        Ok(Written {
            folder: plan.folder.clone(),
            transcript,
            files,
        })
    })();
    if result.is_err() {
        for path in made.iter().rev() {
            let _ = std::fs::remove_file(path);
        }
        if plan.create {
            let _ = std::fs::remove_dir(&plan.folder);
        }
    }
    result
}

/// Creates the first free numbering of `name` (`name`, `name-2.ext`…) in `folder` with `bytes`:
/// the same order [`plan`] picks in, so with nothing changed meanwhile it gets the planned name.
/// Never opens a file or link that is there.
fn create_new(
    folder: &Path,
    name: &str,
    bytes: &[u8],
    taken: &mut HashSet<String>,
    made: &mut Vec<PathBuf>,
) -> Result<String, String> {
    for n in 1..10_000 {
        let candidate = numbered(name, n);
        if taken.contains(&fold(&candidate)) {
            continue;
        }
        let path = folder.join(&candidate);
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut out) => {
                taken.insert(fold(&candidate));
                made.push(path.clone());
                out.write_all(bytes)
                    .and_then(|()| out.sync_all())
                    .map_err(|e| format!("Can’t write {candidate}: {e}"))?;
                mark_downloaded(&path);
                return Ok(candidate);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                taken.insert(fold(&candidate));
            }
            Err(e) => return Err(format!("Can’t write {candidate}: {e}")),
        }
    }
    Err(format!("No free name was found for {name}."))
}

/// Windows: the file came from the internet (Mark of the Web, zone 3), so opening a script or
/// shortcut from it warns as a download does. Not every file system keeps it (FAT): best effort.
fn mark_downloaded(path: &Path) {
    #[cfg(windows)]
    {
        let mut stream = path.as_os_str().to_owned();
        stream.push(":Zone.Identifier");
        let _ = std::fs::write(
            std::path::PathBuf::from(stream),
            "[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://chat.anysola.com/\r\n",
        );
    }
    #[cfg(not(windows))]
    let _ = path;
}

/// The transcript file: the conversation's title, the summary, then the turns as Chat gave them.
pub fn transcript_text(payload: &Payload) -> String {
    let mut out = format!("# {}\n\n", payload.conversation_title);
    if !payload.summary.is_empty() {
        out.push_str(&format!("> {}\n\n", payload.summary));
    }
    out.push_str(payload.transcript.trim_end());
    out.push('\n');
    out
}

#[cfg(test)]
mod tests;
