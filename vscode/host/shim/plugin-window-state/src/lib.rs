//! `tauri-plugin-window-state` for the VS Code host: VS Code keeps its own window state.

use tauri::plugin::TauriPlugin;

#[derive(Default)]
pub struct Builder(());

impl Builder {
    pub fn build(self) -> TauriPlugin {
        TauriPlugin
    }
}
