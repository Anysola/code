//! `tauri-plugin-opener` for the VS Code host: VS Code opens it (`opener.url`, `opener.path`).

use std::path::Path;

use serde_json::json;
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Error};

pub fn init() -> TauriPlugin {
    TauriPlugin
}

pub trait OpenerExt {
    fn opener(&self) -> Opener;
}

impl OpenerExt for AppHandle {
    fn opener(&self) -> Opener {
        Opener(self.clone())
    }
}

pub struct Opener(AppHandle);

impl Opener {
    pub fn open_url(
        &self,
        url: impl Into<String>,
        _with: Option<impl Into<String>>,
    ) -> Result<(), Error> {
        self.0
            .request_wait("opener.url", json!({"url": url.into()}))
            .map(|_| ())
            .map_err(Error::new)
    }

    pub fn open_path(
        &self,
        path: impl Into<String>,
        _with: Option<impl Into<String>>,
    ) -> Result<(), Error> {
        self.0
            .request_wait("opener.path", json!({"path": path.into(), "reveal": false}))
            .map(|_| ())
            .map_err(Error::new)
    }

    pub fn reveal_item_in_dir<P: AsRef<Path>>(&self, path: P) -> Result<(), Error> {
        let path = path.as_ref().to_string_lossy().into_owned();
        self.0
            .request_wait("opener.path", json!({"path": path, "reveal": true}))
            .map(|_| ())
            .map_err(Error::new)
    }
}
