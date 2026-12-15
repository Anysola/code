//! "Open in Code" from Anysola Chat: the `anysola-code://handoff?src=…` link arrives as a
//! program argument (a cold start) or through the single-instance plugin (the app was open).
//! The link, the fetch, the payload checks and the writing are `anysola_core::handoff`; here the
//! hand-off waits for the window, which asks the user where it goes before anything is written.
//!
//! The payload stays in this process: the window gets the titles, file names and sizes, and
//! answers with the hand-off's id and a folder. Neither the ticket URL nor the content is logged.

use std::sync::atomic::{AtomicU64, Ordering};

use anysola_core::handoff::{self, FetchError, Payload, Target};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::{Answer, App};

/// The hand-off the window shows (one at a time: a newer link replaces it).
#[derive(Default)]
pub(crate) struct Desk {
    now: std::sync::Mutex<Stage>,
}

#[derive(Default)]
enum Stage {
    #[default]
    None,
    Refused(&'static str),
    Fetching {
        id: u64,
    },
    Failed {
        id: u64,
        src: String,
        error: FetchError,
    },
    Ready {
        id: u64,
        payload: Box<Payload>,
    },
    /// Being written: a second confirm (a double click) finds nothing to write.
    Writing {
        id: u64,
    },
}

static IDS: AtomicU64 = AtomicU64::new(1);

impl Desk {
    fn lock(&self) -> std::sync::MutexGuard<'_, Stage> {
        self.now.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// The prefixes a ticket may come from: Chat's; in a debug build also a local stub server named
/// by `ANYSOLA_HANDOFF_DEV_PREFIX` (for the tour).
fn prefixes() -> Vec<String> {
    #[allow(unused_mut)]
    let mut out = vec![handoff::CHAT_PREFIX.to_string()];
    #[cfg(debug_assertions)]
    if let Ok(dev) = std::env::var("ANYSOLA_HANDOFF_DEV_PREFIX")
        && handoff::dev_prefix_ok(&dev)
    {
        out.push(dev);
    }
    out
}

/// A start's (or a second start's) arguments: a hand-off link among them is taken in.
pub(crate) fn from_args(handle: &AppHandle, args: impl IntoIterator<Item = String>) {
    if let Some(link) = handoff::link_in_args(args) {
        receive(handle, &link);
    }
}

fn receive(handle: &AppHandle, link: &str) {
    let prefixes = prefixes();
    let prefixes: Vec<&str> = prefixes.iter().map(String::as_str).collect();
    let app = handle.state::<App>();
    match handoff::source_of(link, &prefixes) {
        Err(refused) => {
            anysola_core::log::warn("hand-off link refused", &[]);
            let mut now = app.handoff.lock();
            // A refused link never takes the place of a hand-off on its way or waiting (its
            // ticket is spent): it shows as a notice beside it.
            if matches!(
                &*now,
                Stage::Fetching { .. } | Stage::Ready { .. } | Stage::Writing { .. }
            ) {
                drop(now);
                let _ = handle.emit("core", json!({"type": "notice", "message": refused}));
            } else {
                *now = Stage::Refused(refused);
                drop(now);
                changed(handle);
            }
        }
        Ok(src) => start(handle, src),
    }
    if let Some(window) = handle.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn start(handle: &AppHandle, src: String) {
    let id = IDS.fetch_add(1, Ordering::Relaxed);
    *handle.state::<App>().handoff.lock() = Stage::Fetching { id };
    changed(handle);
    let handle = handle.clone();
    tauri::async_runtime::spawn(async move {
        let result = handoff::fetch(&src).await;
        let app = handle.state::<App>();
        let mut now = app.handoff.lock();
        // Replaced or dismissed meanwhile: this answer is for nobody.
        if !matches!(&*now, Stage::Fetching { id: current, .. } if *current == id) {
            return;
        }
        *now = match result {
            Ok(payload) => {
                anysola_core::log::info(
                    "hand-off fetched",
                    &[("files", &payload.files.len().to_string())],
                );
                Stage::Ready {
                    id,
                    payload: Box::new(payload),
                }
            }
            Err(error) => {
                anysola_core::log::warn("hand-off fetch failed", &[("kind", error.kind())]);
                Stage::Failed { id, src, error }
            }
        };
        drop(now);
        changed(&handle);
    });
}

fn changed(handle: &AppHandle) {
    let _ = handle.emit("core", json!({"type": "handoff"}));
}

/// What the window shows: nothing, a refusal, the fetch, its failure, or what came (names and
/// sizes, never content).
#[tauri::command]
pub(crate) fn handoff_state(app: State<'_, App>) -> Answer {
    Ok(match &*app.handoff.lock() {
        Stage::None => Value::Null,
        Stage::Refused(message) => json!({"stage": "refused", "message": message}),
        Stage::Fetching { id } => json!({"stage": "fetching", "id": id.to_string()}),
        Stage::Writing { id } => json!({"stage": "writing", "id": id.to_string()}),
        Stage::Failed { id, error, .. } => json!({
            "stage": "failed",
            "id": id.to_string(),
            "message": error.message(),
            "retry": error.retry(),
        }),
        Stage::Ready { id, payload } => json!({
            "stage": "ready",
            "id": id.to_string(),
            "title": payload.title,
            "conversationTitle": payload.conversation_title,
            "summary": payload.summary,
            "fromName": payload.from_name,
            "transcriptBytes": handoff::transcript_text(payload).len(),
            "files": payload.files.iter().map(|f| json!({"name": f.name, "renamedFrom": f.renamed_from, "bytes": f.content.len()})).collect::<Vec<_>>(),
            "folderName": handoff::folder_name(&payload.title),
            "home": app.paths.home.display().to_string(),
        }),
    })
}

/// Fetches the same link again after a failure that didn't spend it.
#[tauri::command]
pub(crate) fn handoff_retry(handle: AppHandle, app: State<'_, App>, id: String) -> Answer {
    let src = match &*app.handoff.lock() {
        Stage::Failed {
            id: current,
            src,
            error,
        } if current.to_string() == id && error.retry() => src.clone(),
        _ => return Err("This hand-off is gone. Open it again from Chat.".into()),
    };
    start(&handle, src);
    Ok(Value::Null)
}

/// Drops the hand-off `id` (Cancel): nothing was written, and the payload goes. A newer one
/// (a link that came while the old dialog showed) stays. Without an id: a refusal, which has none.
#[tauri::command]
pub(crate) fn handoff_dismiss(app: State<'_, App>, id: Option<String>) -> Answer {
    let mut now = app.handoff.lock();
    let current = match &*now {
        Stage::None | Stage::Writing { .. } => return Ok(Value::Null),
        Stage::Refused(_) => None,
        Stage::Fetching { id } | Stage::Failed { id, .. } | Stage::Ready { id, .. } => {
            Some(id.to_string())
        }
    };
    if current == id {
        *now = Stage::None;
    }
    Ok(Value::Null)
}

fn with_ready<T>(
    app: &App,
    id: &str,
    run: impl FnOnce(&Payload) -> Result<T, String>,
) -> Result<T, String> {
    match &*app.handoff.lock() {
        Stage::Ready {
            id: current,
            payload,
        } if current.to_string() == id => run(payload),
        _ => Err("This hand-off is gone. Open it again from Chat.".into()),
    }
}

/// The names a write to `target` would use now: the folder, the transcript and each file.
#[tauri::command]
pub(crate) fn handoff_plan(app: State<'_, App>, id: String, target: Target) -> Answer {
    let forbidden = app.paths.app_data_dirs();
    let plan = with_ready(&app, &id, |payload| {
        handoff::plan(&target, payload, &forbidden)
    })?;
    Ok(json!({
        "folder": plan.folder.display().to_string(),
        "create": plan.create,
        "transcript": plan.transcript,
        "files": plan.files,
    }))
}

/// Writes the hand-off to `target` (never over anything) and drops it; the window then opens a
/// new session there. On a failure the hand-off stays, to try another folder.
#[tauri::command]
pub(crate) async fn handoff_write(app: State<'_, App>, id: String, target: Target) -> Answer {
    let forbidden = app.paths.app_data_dirs();
    let (n, payload) = {
        let mut now = app.handoff.lock();
        match std::mem::take(&mut *now) {
            Stage::Ready {
                id: current,
                payload,
            } if current.to_string() == id => {
                *now = Stage::Writing { id: current };
                (current, payload)
            }
            other => {
                *now = other;
                return Err("This hand-off is gone. Open it again from Chat.".into());
            }
        }
    };
    let kept = payload.clone();
    let result =
        tauri::async_runtime::spawn_blocking(move || handoff::write(&target, &payload, &forbidden))
            .await
            .map_err(crate::text)
            .and_then(|r| r);
    {
        let mut now = app.handoff.lock();
        if matches!(&*now, Stage::Writing { id: current } if *current == n) {
            *now = match &result {
                Ok(_) => Stage::None,
                Err(_) => Stage::Ready {
                    id: n,
                    payload: kept,
                },
            };
        }
    }
    let written = result?;
    anysola_core::log::info(
        "hand-off written",
        &[("files", &written.files.len().to_string())],
    );
    Ok(json!({
        "folder": written.folder.display().to_string(),
        "transcript": written.transcript,
        "files": written.files,
    }))
}

/// Linux AppImage: nothing installs it, so the app registers itself for `anysola-code://` links
/// the way the `.deb` does (a desktop entry, then `xdg-mime` names it the handler). Written only
/// when missing or pointing elsewhere (the AppImage moved); `xdg-mime` runs once then, waited
/// for. Other builds and systems: nothing.
pub(crate) fn register_appimage() {
    #[cfg(target_os = "linux")]
    {
        // The desktop app only (the VS Code host runs this code too), and only when this very
        // program is the AppImage's: `APPIMAGE` is inherited by whatever another AppImage starts.
        if anysola_core::version::client() != "desktop" {
            return;
        }
        let Some(image) = std::env::var_os("APPIMAGE").filter(|v| !v.is_empty()) else {
            return;
        };
        let Some(mount) = std::env::var_os("APPDIR").filter(|v| !v.is_empty()) else {
            return;
        };
        if !std::env::current_exe().is_ok_and(|exe| exe.starts_with(&mount)) {
            return;
        }
        let Some(image) = image.to_str().map(str::to_string) else {
            return;
        };
        let dir = std::env::var_os("XDG_DATA_HOME")
            .filter(|v| !v.is_empty())
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| {
                anysola_core::paths::Paths::from_env()
                    .home
                    .join(".local/share")
            })
            .join("applications");
        std::thread::spawn(move || {
            let file = dir.join(HANDLER);
            let entry = handler_entry(&image);
            if std::fs::read_to_string(&file).is_ok_and(|now| now == entry) {
                return;
            }
            if std::fs::create_dir_all(&dir).is_err() || std::fs::write(&file, &entry).is_err() {
                anysola_core::log::warn("couldn't register the link handler", &[]);
                return;
            }
            // Short and waited for: not one of the children that stop with the app.
            let done = std::process::Command::new("xdg-mime")
                .args(["default", HANDLER, "x-scheme-handler/anysola-code"])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
            if !done.is_ok_and(|s| s.success()) {
                anysola_core::log::warn("xdg-mime didn't take the link handler", &[]);
            }
        });
    }
}

#[cfg(any(target_os = "linux", test))]
const HANDLER: &str = "anysola-code-handler.desktop";

/// The AppImage's desktop entry: hidden from menus, it only takes the links.
#[cfg(any(target_os = "linux", test))]
fn handler_entry(image: &str) -> String {
    // Desktop Entry quoting: inside double quotes, `"`, `` ` ``, `$` and `\` take a backslash;
    // `%` is a field code, doubled.
    let mut quoted = String::from("\"");
    for c in image.chars() {
        match c {
            '"' | '`' | '$' | '\\' => {
                quoted.push('\\');
                quoted.push(c);
            }
            '%' => quoted.push_str("%%"),
            _ => quoted.push(c),
        }
    }
    quoted.push('"');
    // The file format escapes `\` once more.
    let exec = quoted.replace('\\', "\\\\");
    format!(
        "[Desktop Entry]\nType=Application\nName=Anysola Code\nExec={exec} %u\nNoDisplay=true\nTerminal=false\nMimeType=x-scheme-handler/anysola-code;\n"
    )
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_appimage_entry_quotes_its_path() {
        assert_eq!(
            super::handler_entry("/home/a/Apps/Anysola Code.AppImage"),
            "[Desktop Entry]\nType=Application\nName=Anysola Code\nExec=\"/home/a/Apps/Anysola Code.AppImage\" %u\nNoDisplay=true\nTerminal=false\nMimeType=x-scheme-handler/anysola-code;\n"
        );
        let odd = super::handler_entry("/x/$a`b\"c%d\\e");
        assert!(
            odd.contains(r#"Exec="/x/\\$a\\`b\\"c%%d\\\\e" %u"#),
            "{odd}"
        );
    }
}
