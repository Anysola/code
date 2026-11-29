//! `tauri-plugin-notification` for the VS Code host: VS Code shows it (`notify`).

use serde_json::json;
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Error};

pub fn init() -> TauriPlugin {
    TauriPlugin
}

pub trait NotificationExt {
    fn notification(&self) -> Notification;
}

impl NotificationExt for AppHandle {
    fn notification(&self) -> Notification {
        Notification(self.clone())
    }
}

pub struct Notification(AppHandle);

impl Notification {
    pub fn builder(&self) -> NotificationBuilder {
        NotificationBuilder {
            handle: self.0.clone(),
            title: String::new(),
            body: String::new(),
        }
    }
}

pub struct NotificationBuilder {
    handle: AppHandle,
    title: String,
    body: String,
}

impl NotificationBuilder {
    pub fn title(mut self, title: impl Into<String>) -> Self {
        self.title = title.into();
        self
    }

    pub fn body(mut self, body: impl Into<String>) -> Self {
        self.body = body.into();
        self
    }

    /// Sent, not waited for: the event forwarder that raises it must not stall on the window.
    pub fn show(self) -> Result<(), Error> {
        self.handle.request(
            "notify",
            json!({"title": self.title, "body": self.body}),
            |answer| {
                if let Err(error) = answer {
                    eprintln!("host: the notification failed: {error}");
                }
            },
        );
        Ok(())
    }
}
