//! A stand-in for the `tauri` crate, for the VS Code host. The desktop shell's `main.rs` (and
//! every module under it) compiles against this: the "window" is the VS Code extension, the
//! "IPC" is the newline-delimited JSON protocol of `vscode/PROTOCOL.md` over the process's own
//! stdin/stdout.
//!
//! Surface: only what the shell uses (see `briefs-vscode/A-surface.md`). Window things that VS
//! Code has no counterpart for (focus, minimize, close, window state) are inert.
#![allow(dead_code)]

pub mod async_runtime;
mod editor;
mod endpoint;
mod host;
mod stdio;
mod sys;

use std::any::{Any, TypeId};
use std::collections::HashMap;
use std::ops::Deref;
use std::sync::{Mutex, OnceLock};

use serde::Serialize;

pub use anysola_host_tauri_macros::{command, generate_context, generate_handler};
pub use host::{App, AppHandle, Builder, Rank, RunEvent};

pub type Result<T> = std::result::Result<T, Error>;

/// Any failure the shim reports: a message.
#[derive(Debug, Clone)]
pub struct Error(pub String);

impl Error {
    pub fn new(message: impl Into<String>) -> Self {
        Error(message.into())
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

/// What `generate_context!()` stands for.
#[derive(Default)]
pub struct Context(());

impl Context {
    pub fn new() -> Self {
        Context(())
    }
}

/// The app's version (the Anysola release the host was built from).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Version(String);

impl std::fmt::Display for Version {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

pub struct PackageInfo {
    pub name: String,
    pub version: Version,
}

/// A value the app put in the state with `manage`: it lives as long as the process.
pub struct State<'r, T: Send + Sync + 'static>(&'r T);

impl<'r, T: Send + Sync + 'static> State<'r, T> {
    pub fn inner(&self) -> &'r T {
        self.0
    }
}

impl<T: Send + Sync + 'static> Clone for State<'_, T> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<T: Send + Sync + 'static> Copy for State<'_, T> {}

impl<T: Send + Sync + 'static> Deref for State<'_, T> {
    type Target = T;
    fn deref(&self) -> &T {
        self.0
    }
}

/// Things that hold an `AppHandle`.
pub trait Manager {
    fn app_handle(&self) -> &AppHandle;

    /// The managed `T`; panics (naming the type) when the app never managed one, as Tauri does.
    fn state<T: Send + Sync + 'static>(&self) -> State<'static, T> {
        self.try_state::<T>().unwrap_or_else(|| {
            panic!(
                "state not managed for type `{}`; call `.manage()` first",
                std::any::type_name::<T>()
            )
        })
    }

    fn try_state<T: Send + Sync + 'static>(&self) -> Option<State<'static, T>> {
        self.app_handle().managed::<T>().map(State)
    }

    /// VS Code has no windows of the app's own.
    fn get_webview_window(&self, _label: &str) -> Option<WebviewWindow> {
        None
    }
}

/// Sends an event to the extension (every webview of it).
pub trait Emitter {
    fn emit<S: Serialize + Clone>(&self, event: &str, payload: S) -> Result<()>;
}

#[derive(Clone)]
pub struct Window {
    handle: AppHandle,
}

impl Window {
    pub fn destroy(&self) -> Result<()> {
        Ok(())
    }
}

impl Manager for Window {
    fn app_handle(&self) -> &AppHandle {
        &self.handle
    }
}

#[derive(Clone)]
pub struct WebviewWindow {
    handle: AppHandle,
}

impl WebviewWindow {
    pub fn unminimize(&self) -> Result<()> {
        Ok(())
    }
    pub fn set_focus(&self) -> Result<()> {
        Ok(())
    }
    pub fn is_focused(&self) -> Result<bool> {
        Ok(false)
    }
}

impl Manager for WebviewWindow {
    fn app_handle(&self) -> &AppHandle {
        &self.handle
    }
}

/// Never delivered: VS Code closes the host by closing its stdin.
pub enum WindowEvent {
    CloseRequested { api: CloseRequestApi },
    Focused(bool),
}

pub struct CloseRequestApi(());

impl CloseRequestApi {
    pub fn prevent_close(&self) {}
}

pub mod plugin {
    /// What `.plugin(..)` takes. The plugins of the shell (dialog, notification, opener,
    /// single-instance, updater, window-state) need no setup here: their `Ext` traits talk to
    /// the extension directly.
    pub trait Plugin: Send + 'static {}

    pub struct TauriPlugin;

    impl Plugin for TauriPlugin {}
}

/// Used by the macros and the plugin shims; not an API.
#[doc(hidden)]
pub mod __private {
    use std::future::Future;
    use std::pin::Pin;

    use serde::de::DeserializeOwned;
    use serde::Serialize;
    pub use serde_json::Value;

    pub type DispatchFuture = Pin<Box<dyn Future<Output = Result<Value, Value>> + Send>>;
    pub type Dispatcher = fn(crate::AppHandle, Value) -> DispatchFuture;
    pub type Handlers = Vec<(&'static str, Dispatcher)>;

    /// One argument of an invoke, by its camelCase key: a missing key reads as `null`, which an
    /// `Option` takes as `None` and anything else refuses.
    pub fn argument<T: DeserializeOwned>(
        command: &str,
        args: &Value,
        key: &str,
    ) -> Result<T, Value> {
        let found = args.get(key);
        serde_json::from_value(found.cloned().unwrap_or(Value::Null)).map_err(|error| {
            Value::String(match found {
                None => format!("missing argument {key}"),
                Some(_) => format!("invalid argument {key} for command {command}: {error}"),
            })
        })
    }

    fn encode<T: Serialize>(value: T) -> Result<Value, Value> {
        serde_json::to_value(value)
            .map_err(|e| Value::String(format!("the answer can't be serialized: {e}")))
    }

    /// A command's `Result`: `Ok` and `Err` each serialized as they are.
    pub fn finish_result<T: Serialize, E: Serialize>(answer: Result<T, E>) -> Result<Value, Value> {
        match answer {
            Ok(value) => encode(value),
            Err(error) => Err(encode(error).unwrap_or_else(|e| e)),
        }
    }

    /// A command that returns a plain value (or nothing).
    pub fn finish_value<T: Serialize>(value: T) -> Result<Value, Value> {
        encode(value)
    }
}

pub(crate) type StateMap = Mutex<HashMap<TypeId, &'static (dyn Any + Send + Sync)>>;

pub(crate) fn package_info() -> &'static PackageInfo {
    static INFO: OnceLock<PackageInfo> = OnceLock::new();
    INFO.get_or_init(|| PackageInfo {
        name: "anysola-code".to_string(),
        version: Version(anysola_core::version::VERSION.to_string()),
    })
}
