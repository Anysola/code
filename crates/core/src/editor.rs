//! The editor's own diagnostics for a file the agent just wrote (VS Code's Problems), asked
//! before the language servers of [`crate::lsp`]. A host that has an editor (the VS Code
//! extension's) registers one provider at start with [`set_editor_diagnostics`]; with none (the
//! desktop app, tests) nothing here runs and the after-edit path is exactly the LSP one.

use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};

use crate::lsp::Diagnostic;

/// What the editor says about a file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EditorAnswer {
    /// Checked: these errors and warnings (possibly none listed by the editor's own filter, which
    /// [`crate::lsp::format_diagnostics`] then shows as nothing).
    Problems(Vec<Diagnostic>),
    /// Checked, and there is nothing to report: the language servers are not asked.
    Clean,
    /// The editor cannot say (timeout, error, unsaved or other text, not its file, no editor): the
    /// language servers are asked as before. Never a timeout turned into `Clean`.
    Unknown,
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Diagnostics from an editor. `path` is the file's real path and `text` what was written
/// (without a byte-order mark).
pub trait EditorDiagnostics: Send + Sync {
    fn diagnose<'a>(&'a self, path: &'a Path, text: &'a str) -> BoxFuture<'a, EditorAnswer>;
}

static PROVIDER: OnceLock<Arc<dyn EditorDiagnostics>> = OnceLock::new();

/// Registers the process's editor. A second call is ignored.
pub fn set_editor_diagnostics(provider: Arc<dyn EditorDiagnostics>) {
    let _ = PROVIDER.set(provider);
}

pub(crate) fn editor_diagnostics() -> Option<&'static Arc<dyn EditorDiagnostics>> {
    PROVIDER.get()
}
