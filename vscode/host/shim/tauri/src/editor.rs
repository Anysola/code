//! The `diagnostics` request of `vscode/PROTOCOL.md`: after the agent writes a file, core asks
//! this provider what VS Code shows for it. Every live window is asked (a tool call inside a turn
//! does not reliably carry the invoking client); the first answer that is not `unknown` wins;
//! a window that does not own the path answers `unknown` at once; a hard timeout ends the wait
//! and the answer is then `Unknown`, never `Clean`.

use std::path::Path;
use std::time::Duration;

use anysola_core::editor::{BoxFuture, EditorAnswer, EditorDiagnostics};
use anysola_core::lsp::{Diagnostic, Severity};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::{AppHandle, Rank};

/// The whole wait for the windows' answers. A window gives up by itself after at most 3.5 s
/// (and says `unknown`), so this only ends the wait for a window that does not answer at all.
const WAIT: Duration = Duration::from_secs(4);
/// Items of one answer looked at; the rest is dropped.
const MAX_ITEMS: usize = 200;
/// Characters of a message or a source kept (core's formatter cuts again, to one line of 400).
const MAX_TEXT: usize = 2000;
/// Characters of a source kept.
const SOURCE_MAX: usize = 100;

pub struct Editor(pub AppHandle);

impl EditorDiagnostics for Editor {
    fn diagnose<'a>(&'a self, path: &'a Path, text: &'a str) -> BoxFuture<'a, EditorAnswer> {
        Box::pin(async move {
            let Some(path) = path.to_str() else {
                return EditorAnswer::Unknown;
            };
            let args = request_args(path, text);
            // Problems from any window win at once; a Clean waits until every window has answered
            // (or the wait ends), so a window with problems is never outvoted by one that has none.
            let answer = self
                .0
                .request_first("diagnostics", args, WAIT, |value| match parse(value) {
                    Some(EditorAnswer::Problems(_)) => Rank::Win,
                    Some(_) => Rank::Hold,
                    None => Rank::Ignore,
                })
                .await;
            answer
                .and_then(|value| parse(&value))
                .unwrap_or(EditorAnswer::Unknown)
        })
    }
}

/// `{path, sha256, length}`: the real path, the SHA-256 (hex) of the written text's UTF-8 bytes and
/// its length in UTF-16 code units (what `TextDocument.getText().length` counts). Never the text.
pub fn request_args(path: &str, text: &str) -> Value {
    let digest = Sha256::digest(text.as_bytes());
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    json!({"path": path, "sha256": hex, "length": text.encode_utf16().count()})
}

fn cut(text: &str, limit: usize) -> String {
    text.chars().take(limit).collect()
}

fn item(value: &Value) -> Option<Diagnostic> {
    let line = u32::try_from(value.get("line")?.as_u64()?)
        .ok()
        .filter(|n| *n >= 1)?;
    let col = u32::try_from(value.get("col")?.as_u64()?)
        .ok()
        .filter(|n| *n >= 1)?;
    let severity = match value.get("severity")?.as_str()? {
        "error" => Severity::Error,
        "warning" => Severity::Warning,
        _ => return None,
    };
    let message = cut(value.get("message")?.as_str()?, MAX_TEXT);
    let source = match value.get("source") {
        None | Some(Value::Null) => None,
        Some(Value::String(source)) => Some(cut(source, SOURCE_MAX)),
        Some(_) => return None,
    };
    Some(Diagnostic {
        line,
        col,
        severity,
        message,
        source,
    })
}

/// A window's answer (`ok` of its reply): `{"diagnostics": [...]}`. `None` for `null` (unknown)
/// and for anything that is not that shape, so it can never win. An empty list is `Clean`; a list
/// of which no item is well-formed is not trusted as clean (`None`).
pub fn parse(ok: &Value) -> Option<EditorAnswer> {
    let list = ok.get("diagnostics")?.as_array()?;
    if list.is_empty() {
        return Some(EditorAnswer::Clean);
    }
    let kept: Vec<Diagnostic> = list.iter().take(MAX_ITEMS).filter_map(item).collect();
    if kept.is_empty() {
        None
    } else {
        Some(EditorAnswer::Problems(kept))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn args_are_the_hash_and_the_utf16_length() {
        let args = request_args("/w/a.ts", "a😀\n");
        assert_eq!(args["path"], "/w/a.ts");
        // a (1) + the emoji (2 UTF-16 units) + newline (1).
        assert_eq!(args["length"], 4);
        assert_eq!(
            request_args("/w/a.ts", "")["sha256"],
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert!(args.get("text").is_none());
    }

    #[test]
    fn unknown_and_junk_never_win() {
        assert_eq!(parse(&Value::Null), None);
        assert_eq!(parse(&json!({})), None);
        assert_eq!(parse(&json!({"diagnostics": "x"})), None);
        assert_eq!(parse(&json!("clean")), None);
        // Items that are all malformed are not taken as "clean".
        assert_eq!(
            parse(
                &json!({"diagnostics": [{"line": 0, "col": 1, "severity": "error", "message": "m"}]})
            ),
            None
        );
    }

    #[test]
    fn empty_is_clean_and_items_are_parsed_strictly() {
        assert_eq!(
            parse(&json!({"diagnostics": []})),
            Some(EditorAnswer::Clean)
        );
        let answer = parse(&json!({"diagnostics": [
            {"line": 2, "col": 3, "severity": "warning", "message": "w", "source": "eslint"},
            {"line": 1, "col": 1, "severity": "info", "message": "dropped"},
            {"line": "1", "col": 1, "severity": "error", "message": "dropped"},
            {"line": 4, "col": 5, "severity": "error"},
            {"line": 4, "col": 5, "severity": "error", "message": "e", "source": 7},
            {"line": 9, "col": 1, "severity": "error", "message": "e"}
        ]}));
        assert_eq!(
            answer,
            Some(EditorAnswer::Problems(vec![
                Diagnostic {
                    line: 2,
                    col: 3,
                    severity: Severity::Warning,
                    message: "w".into(),
                    source: Some("eslint".into()),
                },
                Diagnostic {
                    line: 9,
                    col: 1,
                    severity: Severity::Error,
                    message: "e".into(),
                    source: None,
                },
            ]))
        );
    }

    #[test]
    fn lists_and_messages_are_capped() {
        let many: Vec<Value> = (0..500)
            .map(|n| json!({"line": n + 1, "col": 1, "severity": "error", "message": "x".repeat(10_000)}))
            .collect();
        let Some(EditorAnswer::Problems(list)) = parse(&json!({"diagnostics": many})) else {
            panic!("problems");
        };
        assert_eq!(list.len(), MAX_ITEMS);
        assert_eq!(list[0].message.chars().count(), MAX_TEXT);
    }
}
