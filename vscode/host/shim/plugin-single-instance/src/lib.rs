//! `tauri-plugin-single-instance` for the VS Code host: every VS Code window runs its own host,
//! so there is nothing to forward to a first instance; the callback is never called.

use tauri::plugin::TauriPlugin;
use tauri::AppHandle;

pub fn init<F>(_on_second_start: F) -> TauriPlugin
where
    F: Fn(&AppHandle, Vec<String>, String) + Send + Sync + 'static,
{
    TauriPlugin
}
