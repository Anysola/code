//! Where Anysola Code keeps its files: everything lives under `~/.anysola/`, which is also the
//! global config directory (`config.json`, `AGENTS.md`, `agent/`, `command/`, `skills/`, `themes/`).
//! The old OpenCode XDG locations are only read (global config, import sources).

use std::env;
use std::path::{Path, PathBuf};

/// The data folders of the Anysola Code apps under home: the desktop app's and the VS Code
/// extension's host's. Each app runs on its own (its code assumes one process per database), and
/// every app protects all of them (`config::protected`): an agent in one app must not rewrite the
/// other's config, instructions, database or preferences without asking.
pub const APP_DATA_DIRS: [&str; 2] = [".anysola", ".anysola-vscode"];

static DATA_DIR: std::sync::OnceLock<&'static str> = std::sync::OnceLock::new();

/// Names this process's data folder under home, before any [`Paths`] is made: one of
/// [`APP_DATA_DIRS`]. The VS Code extension's host sets `.anysola-vscode`; anything else is ignored.
pub fn set_data_dir_name(name: &'static str) {
    if APP_DATA_DIRS.contains(&name) {
        let _ = DATA_DIR.set(name);
    }
}

#[derive(Debug, Clone)]
pub struct Paths {
    pub home: PathBuf,
    /// `~/.anysola`
    pub data: PathBuf,
    /// The 0.5.x global config directory, still read: `ANYSOLA_CONFIG_DIR` (or `OPENCODE_…`), else
    /// `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode`.
    pub legacy_config: PathBuf,
}

impl Paths {
    pub fn from_env() -> Self {
        let home = home_dir();
        Paths::under(home)
    }

    /// The layout for a given home, with the legacy config dir taken from the environment.
    pub fn under(home: PathBuf) -> Self {
        let data = home.join(DATA_DIR.get().copied().unwrap_or(APP_DATA_DIRS[0]));
        let legacy_config =
            if let Some(dir) = crate::env::var_os("CONFIG_DIR").filter(|v| !v.is_empty()) {
                PathBuf::from(dir)
            } else {
                match env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()) {
                    Some(dir) => PathBuf::from(dir).join("opencode"),
                    None => home.join(".config").join("opencode"),
                }
            };
        Paths {
            home,
            data,
            legacy_config,
        }
    }

    /// The layout for tests: everything under `home`.
    pub fn isolated(home: PathBuf) -> Self {
        Paths {
            data: home.join(".anysola"),
            legacy_config: home.join(".config").join("opencode"),
            home,
        }
    }

    /// This app's data folder and the other apps' ([`APP_DATA_DIRS`]), this one first.
    pub fn app_data_dirs(&self) -> Vec<PathBuf> {
        let mut dirs = vec![self.data.clone()];
        for name in APP_DATA_DIRS {
            let dir = self.home.join(name);
            if !dirs.contains(&dir) {
                dirs.push(dir);
            }
        }
        dirs
    }

    pub fn database(&self) -> PathBuf {
        self.data.join("anysola.db")
    }

    pub fn config_file(&self) -> PathBuf {
        self.data.join("config.json")
    }

    /// The desktop app's own preferences.
    pub fn desktop_prefs(&self) -> PathBuf {
        self.data.join("desktop.json")
    }

    pub fn log_file(&self) -> PathBuf {
        self.data.join("log").join("anysola.log")
    }

    pub fn shell_dir(&self, project_id: &str) -> PathBuf {
        self.data.join("shell").join(project_id)
    }

    /// Root folder holding per-session writable cache directories for the Linux shell sandbox.
    pub fn sandbox_cache_root(&self) -> PathBuf {
        self.data.join("sandbox-cache")
    }

    /// Persistent writable cache directory for a session's sandboxed shell commands. Returns
    /// `None` if `session_id` is empty or contains anything outside `[A-Za-z0-9_-]`.
    pub fn sandbox_cache_dir(&self, session_id: &str) -> Option<PathBuf> {
        let safe = !session_id.is_empty()
            && session_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        safe.then(|| self.sandbox_cache_root().join(session_id))
    }

    pub fn tool_output_dir(&self) -> PathBuf {
        self.data.join("tool-output")
    }

    pub fn state_dir(&self) -> PathBuf {
        self.data.join("state")
    }

    /// Records of the process groups the desktop app started (Linux; see `crate::children`).
    pub fn children_dir(&self) -> PathBuf {
        self.data.join("children")
    }

    pub fn legacy_config_dir(&self) -> PathBuf {
        self.legacy_config.clone()
    }

    /// Checkouts of git `references`.
    pub fn repos_dir(&self) -> PathBuf {
        self.data.join("repos")
    }

    /// Where plan mode writes plans: `~/.anysola/plan`.
    pub fn plan_dir(&self) -> PathBuf {
        self.data.join("plan")
    }

    /// Where 0.5.x and 1.0.0 wrote plans; plan mode may still edit them.
    pub fn legacy_plan_dir(&self) -> PathBuf {
        self.home.join(".opencode").join("plan")
    }

    /// `<os tmp>/anysola`, named in the system prompt as approved scratch space.
    pub fn temp_dir() -> PathBuf {
        env::temp_dir().join("anysola")
    }

    /// Expands `~` and `~/…` (and `~\…` on Windows) against home.
    pub fn expand_home(&self, input: &str) -> PathBuf {
        if input == "~" {
            return self.home.clone();
        }
        let rest = input.strip_prefix("~/").or_else(|| {
            if cfg!(windows) {
                input.strip_prefix("~\\")
            } else {
                None
            }
        });
        match rest {
            Some(rest) => self.home.join(rest),
            None => PathBuf::from(input),
        }
    }
}

/// The VS Code host's keys as files (each app data folder's `host.json`), to tell an opened
/// file or a walked entry by what it is rather than by its name: a link or a second name of a
/// key is the key. Load once per search. Unix: by device and inode; elsewhere it knows nothing
/// and [`is_host_key`]'s path rules are what hold (there is no shell sandbox there).
pub struct HostKeys {
    #[cfg(unix)]
    ids: Vec<(u64, u64)>,
}

impl HostKeys {
    pub fn load() -> Self {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let home = home_dir();
            let ids = APP_DATA_DIRS
                .iter()
                .filter_map(|d| std::fs::metadata(home.join(d).join("host.json")).ok())
                .map(|m| (m.dev(), m.ino()))
                .collect();
            HostKeys { ids }
        }
        #[cfg(not(unix))]
        HostKeys {}
    }

    /// Whether this file (its metadata, as opened or walked) is one of the keys.
    pub fn holds(&self, meta: &std::fs::Metadata) -> bool {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            self.ids.contains(&(meta.dev(), meta.ino()))
        }
        #[cfg(not(unix))]
        {
            let _ = meta;
            false
        }
    }
}

/// Whether `path` is the VS Code host's key (`host.json` of an app data folder, or its temp copy
/// `host.json.<pid>.tmp`): with it, anything that can reach the host's socket could try to drive
/// the host. The agent's read and search tools and its text loaders (instructions, skills,
/// agents, commands) never return it, whatever the permission rules say; the shell sandbox hides
/// it too, and the host serves no sandboxed command anyway (`vscode/host`, mount namespace).
pub fn is_host_key(path: &Path) -> bool {
    // By the file itself, so a link to it (made in the project by a sandboxed command) is the
    // key too: the real path, and on Unix the same file under another name.
    let real = |p: &Path| canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let named = |p: &Path| {
        let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
            return false;
        };
        let lower = name.to_ascii_lowercase();
        lower == "host.json" || (lower.starts_with("host.json.") && lower.ends_with(".tmp"))
    };
    let same = |a: &Path, b: &Path| {
        if cfg!(windows) {
            a.to_string_lossy()
                .eq_ignore_ascii_case(&b.to_string_lossy())
        } else {
            a == b
        }
    };
    let home = home_dir();
    let dirs: Vec<PathBuf> = APP_DATA_DIRS.iter().map(|d| home.join(d)).collect();
    let in_data_dir = |p: &Path| {
        named(p)
            && p.parent().is_some_and(|parent| {
                let parent_real = real(parent);
                dirs.iter()
                    .any(|d| same(parent, d) || same(&parent_real, &real(d)))
            })
    };
    if in_data_dir(path) || in_data_dir(&real(path)) {
        return true;
    }
    std::fs::metadata(path).is_ok_and(|meta| HostKeys::load().holds(&meta))
}

/// For a walk that does not follow links: whether this entry is a key, by its metadata first
/// (cheap) and by its path only when its name could be one.
pub fn walked_host_key(path: &Path, meta: &std::fs::Metadata, keys: &HostKeys) -> bool {
    keys.holds(meta)
        || path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.to_ascii_lowercase().starts_with("host.json"))
            && is_host_key(path)
}

pub(crate) fn home_dir() -> PathBuf {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    env::var_os(var)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/"))
}

/// [`std::fs::canonicalize`] without the Windows verbatim prefix (`\\?\C:\…` → `C:\…`,
/// `\\?\UNC\h\s` → `\\h\s`), whatever its length: git can't take verbatim paths (`worktree add`
/// fails on them), nor can shells and users read them. Rust's own file calls put the prefix
/// back for an over-long path, and git runs with `core.longpaths` for the worktrees.
pub fn canonicalize(path: impl AsRef<Path>) -> std::io::Result<PathBuf> {
    Ok(plain(&std::fs::canonicalize(path)?))
}

/// A path without Windows' verbatim prefix (`\\?\C:\x` → `C:\x`, `\\?\UNC\h\s` → `\\h\s`),
/// whatever its length, so it compares with and reads like the paths users write.
pub fn plain(path: &Path) -> PathBuf {
    PathBuf::from(plain_text(&path.to_string_lossy()))
}

pub(crate) fn plain_text(text: &str) -> String {
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => rest.to_string(),
        _ => text.to_string(),
    }
}

/// A stored path key (a saved answer's resource, a trust decision's document) without the
/// verbatim prefix, in either separator form (`\\?\C:\x`, `//?/C:/x` → `C:\x`, `C:/x`;
/// `…?\UNC\h\s` → `\\h\s`): keys recorded before paths lost the prefix match the paths of now.
pub fn plain_key(text: &str) -> String {
    if let Some(rest) = text.strip_prefix("//?/UNC/") {
        return format!("//{rest}");
    }
    match text.strip_prefix("//?/") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => rest.to_string(),
        _ => plain_text(text),
    }
}

/// The most read from a markdown or instruction file (agents, commands, skills, `AGENTS.md`).
pub const TEXT_CAP: u64 = 4 << 20;
/// The most read from a project's config document.
pub const DOCUMENT_CAP: u64 = 1 << 20;

/// Why [`read_text`] skipped a file.
#[derive(Debug)]
pub enum Unread {
    /// Not a regular file after following symlinks (a device, a pipe, a folder).
    NotAFile,
    /// The VS Code host's key ([`is_host_key`]), by its path or as opened.
    HostKey,
    TooLarge,
    Io(std::io::Error),
}

/// A text file that must be a regular file (symlinks followed) of at most `cap` bytes: a
/// repository's `AGENTS.md` linked to `/dev/zero` must not exhaust memory.
pub fn read_text(path: &Path, cap: u64) -> Result<String, Unread> {
    use std::io::Read;
    let meta = std::fs::metadata(path).map_err(Unread::Io)?;
    if !meta.is_file() {
        return Err(Unread::NotAFile);
    }
    if meta.len() > cap {
        return Err(Unread::TooLarge);
    }
    let file = std::fs::File::open(path).map_err(Unread::Io)?;
    // Checked on what was opened, so a link swapped after a path check can't slip through.
    if is_host_key(path)
        || file
            .metadata()
            .is_ok_and(|opened| HostKeys::load().holds(&opened))
    {
        return Err(Unread::HostKey);
    }
    let mut bytes = Vec::new();
    file.take(cap + 1)
        .read_to_end(&mut bytes)
        .map_err(Unread::Io)?;
    if bytes.len() as u64 > cap {
        return Err(Unread::TooLarge);
    }
    String::from_utf8(bytes)
        .map_err(|e| Unread::Io(std::io::Error::new(std::io::ErrorKind::InvalidData, e)))
}

/// [`read_text`] with [`TEXT_CAP`]; a file it skips for its type or size is logged once.
pub fn read_markdown(path: &Path) -> Option<String> {
    match read_text(path, TEXT_CAP) {
        Ok(text) => Some(text),
        Err(Unread::Io(_)) => None,
        Err(reason) => {
            crate::log::warn(
                "skipped a file that is not a regular file of at most 4 MiB",
                &[
                    ("path", &path.display().to_string()),
                    ("reason", &format!("{reason:?}")),
                ],
            );
            None
        }
    }
}

/// Lexically normalizes `.` and `..` without touching the filesystem.
pub fn normalize(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push("..");
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Node's `path.join(base, rest)`: joined, then `.`/`..` and repeated separators resolved, a trailing
/// separator kept.
pub fn node_join(base: &str, rest: &str) -> String {
    if cfg!(windows) && !base.starts_with('/') {
        return normalize(&Path::new(base).join(rest)).display().to_string();
    }
    let joined = if rest.is_empty() {
        base.to_string()
    } else if base.is_empty() {
        rest.to_string()
    } else {
        format!("{base}/{rest}")
    };
    let absolute = joined.starts_with('/');
    let trailing = joined.ends_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for part in joined.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                if parts.last().is_some_and(|p| *p != "..") {
                    parts.pop();
                } else if !absolute {
                    parts.push("..");
                }
            }
            other => parts.push(other),
        }
    }
    let mut out = parts.join("/");
    if absolute {
        out.insert(0, '/');
    }
    if out.is_empty() {
        out.push('.');
    }
    if trailing && !out.ends_with('/') {
        out.push('/');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verbatim_prefixes_go_whatever_the_length() {
        let long = format!(r"\\?\C:\{}\x", "d".repeat(300));
        assert_eq!(plain_text(&long), &long[4..]);
        assert_eq!(plain_text(r"\\?\C:\Users\u"), r"C:\Users\u");
        assert_eq!(plain_text(r"\\?\UNC\host\share\x"), r"\\host\share\x");
        assert_eq!(plain_text(r"\\?\Volume{abc}\x"), r"\\?\Volume{abc}\x");
        assert_eq!(plain_text("/home/u/x"), "/home/u/x");
        assert_eq!(plain_key(r"\\?\C:\p\*"), r"C:\p\*");
        assert_eq!(plain_key("//?/C:/p/*"), "C:/p/*");
        assert_eq!(plain_key("//?/UNC/host/share/*"), "//host/share/*");
        assert_eq!(plain_key("/home/u/*"), "/home/u/*");
    }

    #[test]
    fn sandbox_cache_dir_rejects_traversal() {
        let paths = Paths::isolated(PathBuf::from("/home/u"));
        assert_eq!(
            paths.sandbox_cache_dir("ses_abc123"),
            Some(PathBuf::from("/home/u/.anysola/sandbox-cache/ses_abc123"))
        );
        for bad in ["", ".", "..", "../escape", "a/b", "a\\b", "ses space"] {
            assert_eq!(paths.sandbox_cache_dir(bad), None, "{bad:?}");
        }
    }
}
