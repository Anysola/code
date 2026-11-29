//! Life before `main`. Order: `--version`; client and data folder names; (serve mode) the
//! VS Code/Electron environment dropped; the data folder checked (a link, or the desktop's
//! folder, exit 4) and created (`~/.anysola-vscode`); the single-instance lock (a second host
//! exits 3); the stdio isolation: 0 and 1 go to the null device and, in serve mode, stderr to
//! `log/host-stderr.log` (nobody reads a detached host's stdio); the first-start import of
//! personal config from `~/.anysola`; last, the flag `verify` checks (exit 5 if it is missing). With `--stdio` (tests, dev) private copies of fd 0/1 are kept: they are the one
//! client, no hello. Either way every child the agent starts inherits /dev/null (NUL), never the
//! protocol channel.
//!
//! This runs from a `ctor`, which is only linked when something of this module's object file is
//! referenced: `serving` and `data_dir` are called by `App::run`.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use anysola_core::paths::Paths;

use crate::sys;

static STDIO_MODE: AtomicBool = AtomicBool::new(false);

/// Serve mode (the default): one shared host on a socket/pipe. False with `--stdio`.
pub fn serving() -> bool {
    !STDIO_MODE.load(Ordering::SeqCst)
}

/// This host's data folder (`~/.anysola-vscode`).
pub fn data_dir() -> PathBuf {
    Paths::from_env().data
}

#[cfg(target_os = "linux")]
fn arguments() -> Vec<String> {
    // std's own argv capture may not have run yet this early.
    match std::fs::read("/proc/self/cmdline") {
        Ok(raw) => raw
            .split(|b| *b == 0)
            .filter(|a| !a.is_empty())
            .map(|a| String::from_utf8_lossy(a).into_owned())
            .collect(),
        Err(_) => std::env::args().collect(),
    }
}

#[cfg(not(target_os = "linux"))]
fn arguments() -> Vec<String> {
    std::env::args().collect()
}

/// Set when the ctor ran to its end: the host never serves without it.
static PREPARED: AtomicBool = AtomicBool::new(false);

/// Fails closed: called by `Builder::build`. The ctor ran, this process is the VS Code client,
/// and its data folder is `.anysola-vscode`; anything else must not serve (and must not touch
/// the desktop's database).
pub fn verify() -> Result<(), String> {
    if !PREPARED.load(Ordering::SeqCst) {
        return Err("the start-up checks did not run".into());
    }
    if anysola_core::version::client() != "vscode" {
        return Err("this process is not marked as the vscode client".into());
    }
    let data = data_dir();
    if data.file_name().and_then(|n| n.to_str()) != Some(".anysola-vscode") {
        return Err(format!("the data folder is {}", data.display()));
    }
    Ok(())
}

fn fatal(code: i32, message: &str) -> ! {
    eprintln!("anysola-code-host: {message}");
    std::process::exit(code);
}

/// Serve mode: the first window's VS Code/Electron variables would reach every session's
/// children (the host is shared and outlives that window).
fn drop_editor_environment() {
    let doomed: Vec<_> = std::env::vars_os()
        .map(|(name, _)| name)
        .filter(|name| {
            let upper = name.to_string_lossy().to_ascii_uppercase();
            upper == "ELECTRON_RUN_AS_NODE"
                || upper.starts_with("VSCODE_")
                || upper.starts_with("ELECTRON_")
        })
        .collect();
    for name in doomed {
        std::env::remove_var(name);
    }
}

/// `..` and `.` resolved without touching the file system.
fn normalize(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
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

/// Where a link ends, by reading links one at a time (relative to the link's folder),
/// whether or not the end exists. None: unreadable, or still a link after a few levels.
fn follow_links(path: &Path) -> Option<PathBuf> {
    let mut at = normalize(path);
    for _ in 0..8 {
        match std::fs::symlink_metadata(&at) {
            Ok(meta) if sys::is_link_like(&meta) => {
                let target = std::fs::read_link(&at).ok()?;
                at = normalize(&if target.is_absolute() {
                    target
                } else {
                    at.parent()?.join(target)
                });
            }
            _ => return Some(at),
        }
    }
    None
}

/// The data folder is a link, or is, holds or sits inside the desktop's folder (which may be a
/// link, even a dangling one): refuse.
fn unsafe_data_dir(data: &Path, desktop: &Path) -> Option<String> {
    if let Ok(meta) = std::fs::symlink_metadata(data) {
        if sys::is_link_like(&meta) {
            return Some(format!("{} is a link", data.display()));
        }
    }
    // The real path of a folder that may not exist yet: its parent's, plus its name.
    let real = |path: &Path| {
        std::fs::canonicalize(path).ok().or_else(|| {
            let parent = std::fs::canonicalize(path.parent()?).ok()?;
            Some(parent.join(path.file_name()?))
        })
    };
    let data = real(data)?;
    let mut places = Vec::new();
    if let Ok(meta) = std::fs::symlink_metadata(desktop) {
        if sys::is_link_like(&meta) {
            // Where the link points, read by hand: canonicalize fails on a dangling one.
            let Some(end) = follow_links(desktop) else {
                return Some(format!(
                    "{} is a link that can't be resolved",
                    desktop.display()
                ));
            };
            places.push(real(&end).unwrap_or(end));
        }
    }
    places.extend(real(desktop));
    places
        .iter()
        .find(|place| data.starts_with(place) || place.starts_with(&data))
        .map(|place| format!("{} and {} overlap", data.display(), place.display()))
}

// Not in this crate's own unit tests: they must not claim the real home's data folder.
#[cfg(not(test))]
#[ctor::ctor]
fn before_main() {
    let args = arguments();
    if args.iter().skip(1).any(|a| a == "--version") {
        println!("{}", anysola_core::version::VERSION);
        std::process::exit(0);
    }
    anysola_core::version::set_client("vscode");
    anysola_core::paths::set_data_dir_name(".anysola-vscode");
    let stdio = args.iter().skip(1).any(|a| a == "--stdio");
    STDIO_MODE.store(stdio, Ordering::SeqCst);
    if !stdio {
        drop_editor_environment();
    }

    let paths = Paths::from_env();
    let data = paths.data.clone();
    let desktop = paths.home.join(".anysola");
    if let Some(why) = unsafe_data_dir(&data, &desktop) {
        fatal(4, &format!("refusing to run: {why}"));
    }
    if let Err(e) = ensure_dir(&data) {
        fatal(1, &format!("can't create {}: {e}", data.display()));
    }
    match sys::lock(&data.join("host.lock")) {
        Ok(true) => {}
        Ok(false) => fatal(3, "another Anysola Code host already runs for this user"),
        Err(e) => fatal(1, &format!("can't lock {}: {e}", data.display())),
    }
    sys::isolate(stdio);
    if !stdio {
        let log = data.join("log");
        let redirected = std::fs::create_dir_all(&log)
            .and_then(|()| sys::redirect_stderr(&log.join("host-stderr.log")));
        if let Err(e) = redirected {
            eprintln!("anysola-code-host: no stderr log: {e}");
            // Never the extension's pipe past this point: it lets go of it once we serve, and a
            // later write to a closed pipe would panic. The null device swallows it instead.
            let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
            let _ = sys::redirect_stderr(Path::new(null));
        }
    }
    // Decided under the lock: a first start lost to another window's (which created the folder
    // and then lost the lock), or one killed half-way, is finished by the next host. Nothing is
    // imported once the marker (written last) is there or the agent has made its database.
    let first_start = !data.join("IMPORTED_FROM_DESKTOP").exists() && !paths.database().exists();
    if first_start {
        if let Err(e) = import_from_desktop(&desktop, &data) {
            eprintln!("anysola-code-host: importing the desktop config failed: {e}");
        }
        // The panel follows VS Code's light/dark theme until the user chooses otherwise (the
        // shell reads a file with only this section; the rest takes its defaults).
        if let Err(e) = write_default_prefs(&data) {
            eprintln!("anysola-code-host: writing desktop.json failed: {e}");
        }
    }
    PREPARED.store(true, Ordering::SeqCst);
}

/// `desktop.json` = `{"appearance":{"theme":"system"}}`, whole or not at all (0600), unless the
/// file exists.
fn write_default_prefs(data: &Path) -> io::Result<()> {
    use std::io::Write;
    let target = data.join("desktop.json");
    if std::fs::symlink_metadata(&target).is_ok() {
        return Ok(());
    }
    let temp = data.join("desktop.json.tmp");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&temp)?;
    file.write_all(b"{\"appearance\":{\"theme\":\"system\"}}\n")?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&temp, &target).inspect_err(|_| {
        let _ = std::fs::remove_file(&temp);
    })
}

/// Creates the data folder (private to the user); true when it did not exist.
fn ensure_dir(data: &Path) -> io::Result<bool> {
    if let Some(parent) = data.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let created = match std::fs::create_dir(data) {
        Ok(()) => true,
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists && data.is_dir() => false,
        Err(e) => return Err(e),
    };
    #[cfg(unix)]
    std::fs::set_permissions(data, std::os::unix::fs::PermissionsExt::from_mode(0o700))?;
    Ok(created)
}

const FILES: [&str; 2] = ["config.json", "AGENTS.md"];
const FOLDERS: [&str; 8] = [
    "agent", "agents", "mode", "modes", "command", "commands", "skill", "skills",
];
const LARGEST: u64 = 4 * 1024 * 1024;
const MOST_FILES: usize = 2000;
const MOST_BYTES: u64 = 64 * 1024 * 1024;
const DEEPEST: usize = 16;

#[derive(Default)]
struct Budget {
    files: usize,
    bytes: u64,
}

/// First start: the user's personal config (never the database, preferences, tokens,
/// worktrees or logs) is copied from the desktop app's folder, which is only read. Every file
/// is opened without following a link, checked on the OPENED handle (a plain file with one
/// link) and copied from that handle: a path swapped meanwhile changes nothing.
fn import_from_desktop(from: &Path, to: &Path) -> io::Result<()> {
    match std::fs::symlink_metadata(from) {
        Ok(meta) if meta.is_dir() && !sys::is_link_like(&meta) => {}
        _ => return Ok(()),
    }
    let mut budget = Budget::default();
    for name in FILES {
        copy_file(&from.join(name), &to.join(name), &mut budget);
    }
    for name in FOLDERS {
        copy_folder(&from.join(name), &to.join(name), &mut budget, 0);
    }
    let when = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    std::fs::write(
        to.join("IMPORTED_FROM_DESKTOP"),
        format!(
            "Personal config copied from {} on first start (unix time {when}): {} files, {} bytes.\n\
             config.json, AGENTS.md and the agent/mode/command/skill folders only.\n",
            from.display(),
            budget.files,
            budget.bytes
        ),
    )
}

fn copy_file(from: &Path, to: &Path, budget: &mut Budget) -> bool {
    use std::io::Read;
    if budget.files >= MOST_FILES {
        return false;
    }
    let mut source = match sys::open_nofollow(from) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return false,
        Err(e) => {
            eprintln!("import: skipped {}: {e}", from.display());
            return false;
        }
    };
    match sys::is_plain_single(&source) {
        Ok(true) => {}
        _ => {
            eprintln!(
                "import: skipped {} (not a plain file with one link)",
                from.display()
            );
            return false;
        }
    }
    let length = source.metadata().map_or(u64::MAX, |m| m.len());
    if length > LARGEST || budget.bytes + length > MOST_BYTES {
        eprintln!("import: skipped {} (too large)", from.display());
        return false;
    }
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let Ok(mut target) = options.open(to) else {
        return false;
    };
    // Bounded again while reading: the file may grow after the check.
    match io::copy(&mut (&mut source).take(LARGEST + 1), &mut target) {
        Ok(n) if n <= LARGEST => {
            budget.files += 1;
            budget.bytes += n;
            true
        }
        _ => {
            drop(target);
            let _ = std::fs::remove_file(to);
            false
        }
    }
}

/// A real folder (not a link): its plain files and real subfolders.
fn copy_folder(from: &Path, to: &Path, budget: &mut Budget, depth: usize) {
    let Ok(meta) = std::fs::symlink_metadata(from) else {
        return;
    };
    if !meta.is_dir() || sys::is_link_like(&meta) || depth > DEEPEST {
        return;
    }
    let mut made = std::fs::DirBuilder::new();
    made.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut made, 0o700);
    if made.create(to).is_err() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(from) else {
        return;
    };
    for entry in entries.flatten() {
        let (source, target) = (entry.path(), to.join(entry.file_name()));
        let Ok(kind) = std::fs::symlink_metadata(&source) else {
            continue;
        };
        if kind.is_dir() {
            copy_folder(&source, &target, budget, depth + 1);
        } else {
            copy_file(&source, &target, budget);
        }
    }
}
