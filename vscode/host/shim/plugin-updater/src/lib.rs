//! `tauri-plugin-updater` for the VS Code host: updates come from the Marketplace, so a check
//! always finds none and an install is refused. (The extension answers `update_check` and
//! `update_install` itself; this only has to be there for the shell to compile.)

use std::str::FromStr;

use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Error};

#[derive(Default)]
pub struct Builder;

impl Builder {
    pub fn new() -> Self {
        Builder
    }

    pub fn build(self) -> TauriPlugin {
        TauriPlugin
    }
}

/// A manifest address.
#[derive(Debug, Clone)]
pub struct Url(#[allow(dead_code)] String);

impl FromStr for Url {
    type Err = Error;

    fn from_str(text: &str) -> Result<Self, Error> {
        Ok(Url(text.to_string()))
    }
}

pub trait UpdaterExt {
    fn updater_builder(&self) -> UpdaterBuilder;
}

impl UpdaterExt for AppHandle {
    fn updater_builder(&self) -> UpdaterBuilder {
        UpdaterBuilder
    }
}

pub struct UpdaterBuilder;

impl UpdaterBuilder {
    pub fn on_before_exit<F: Fn() + Send + Sync + 'static>(self, _hook: F) -> Self {
        self
    }

    pub fn endpoints(self, _endpoints: Vec<Url>) -> Result<Self, Error> {
        Ok(self)
    }

    pub fn build(self) -> Result<Updater, Error> {
        Ok(Updater)
    }
}

pub struct Updater;

impl Updater {
    pub async fn check(&self) -> Result<Option<Update>, Error> {
        Ok(None)
    }
}

#[derive(Clone)]
pub struct Update {
    pub version: String,
}

impl Update {
    pub async fn download_and_install<C, D>(&self, _chunk: C, _done: D) -> Result<(), Error>
    where
        C: FnMut(usize, Option<u64>),
        D: FnOnce(),
    {
        Err(Error::new("Updates come from the VS Code Marketplace."))
    }
}
