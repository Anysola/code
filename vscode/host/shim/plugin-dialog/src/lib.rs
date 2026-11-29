//! `tauri-plugin-dialog` for the VS Code host: the pickers are VS Code's (`dialog.open`,
//! `dialog.save` of `vscode/PROTOCOL.md`).

use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Error};

pub fn init() -> TauriPlugin {
    TauriPlugin
}

/// A chosen file.
#[derive(Debug, Clone)]
pub struct FilePath(PathBuf);

impl FilePath {
    pub fn into_path(self) -> Result<PathBuf, Error> {
        Ok(self.0)
    }
}

pub trait DialogExt {
    fn dialog(&self) -> Dialog;
}

impl DialogExt for AppHandle {
    fn dialog(&self) -> Dialog {
        Dialog(self.clone())
    }
}

pub struct Dialog(AppHandle);

impl Dialog {
    pub fn file(&self) -> FileDialogBuilder {
        FileDialogBuilder {
            handle: self.0.clone(),
            title: None,
            directory: None,
            file_name: None,
            filters: Vec::new(),
        }
    }
}

pub struct FileDialogBuilder {
    handle: AppHandle,
    title: Option<String>,
    directory: Option<PathBuf>,
    file_name: Option<String>,
    filters: Vec<(String, Vec<String>)>,
}

impl FileDialogBuilder {
    pub fn set_title(mut self, title: impl Into<String>) -> Self {
        self.title = Some(title.into());
        self
    }

    pub fn set_directory(mut self, directory: impl AsRef<Path>) -> Self {
        self.directory = Some(directory.as_ref().to_path_buf());
        self
    }

    pub fn set_file_name(mut self, name: impl Into<String>) -> Self {
        self.file_name = Some(name.into());
        self
    }

    pub fn add_filter(mut self, name: impl Into<String>, extensions: &[&str]) -> Self {
        self.filters.push((
            name.into(),
            extensions.iter().map(|e| e.to_string()).collect(),
        ));
        self
    }

    fn args(&self, directory: bool) -> Value {
        let mut args = serde_json::Map::new();
        if directory {
            args.insert("directory".into(), json!(true));
            args.insert("multiple".into(), json!(false));
        }
        if let Some(title) = &self.title {
            args.insert("title".into(), json!(title));
        }
        let default = match (&self.directory, &self.file_name) {
            (Some(dir), Some(name)) => Some(dir.join(name)),
            (Some(dir), None) => Some(dir.clone()),
            (None, Some(name)) => Some(PathBuf::from(name)),
            (None, None) => None,
        };
        if let Some(default) = default {
            args.insert("defaultPath".into(), json!(default.to_string_lossy()));
        }
        if !self.filters.is_empty() {
            let filters: Vec<_> = self
                .filters
                .iter()
                .map(|(name, extensions)| json!({"name": name, "extensions": extensions}))
                .collect();
            args.insert("filters".into(), Value::Array(filters));
        }
        Value::Object(args)
    }

    fn ask(
        self,
        kind: &'static str,
        directory: bool,
        done: impl FnOnce(Option<FilePath>) + Send + 'static,
    ) {
        let mut args = self.args(directory);
        if kind == "dialog.open" {
            args["directory"] = json!(directory);
            args["multiple"] = json!(false);
        }
        self.handle.request(kind, args, move |answer| {
            let path = match answer {
                Ok(Value::String(path)) => Some(FilePath(PathBuf::from(path))),
                Ok(Value::Array(paths)) => paths
                    .first()
                    .and_then(Value::as_str)
                    .map(|p| FilePath(PathBuf::from(p))),
                Ok(_) => None,
                Err(error) => {
                    eprintln!("host: the dialog failed: {error}");
                    None
                }
            };
            done(path);
        });
    }

    pub fn pick_file(self, done: impl FnOnce(Option<FilePath>) + Send + 'static) {
        self.ask("dialog.open", false, done);
    }

    pub fn pick_folder(self, done: impl FnOnce(Option<FilePath>) + Send + 'static) {
        self.ask("dialog.open", true, done);
    }

    pub fn save_file(self, done: impl FnOnce(Option<FilePath>) + Send + 'static) {
        self.ask("dialog.save", false, done);
    }
}
