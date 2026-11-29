//! The VS Code host's key (`~/.anysola-vscode/host.json`) never comes back from the agent's read
//! and search tools, even when every rule allows them: with it, a sandboxed command could reach
//! the host's socket and open an unsandboxed terminal. From the 1.8.0 review.

mod common;

use anysola_core::api::{Prompt, Target};
use anysola_core::session::TurnOptions;
use anysola_testkit::sse::Stream;
use anysola_testkit::{FakeGateway, Recorded, Reply};
use common::*;
use serde_json::{Value, json};

const SECRET: &str = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9";

fn results(request: &Recorded) -> Vec<Value> {
    request.json()["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|m| m["content"].as_array().cloned().unwrap_or_default())
        .filter(|b| b["type"] == "tool_result")
        .collect()
}

#[test]
fn read_grep_and_glob_never_return_the_host_key() {
    // The paths are only known once the home exists: the calls read them from a cell.
    let paths: std::sync::Arc<std::sync::OnceLock<(String, String, String)>> = Default::default();
    let cell = paths.clone();
    let gateway = FakeGateway::start(move |request, _| {
        if request.is_title() {
            return text(request, "title");
        }
        let (key, dir, home) = cell.get().expect("paths set").clone();
        let calls = [
            ("read", json!({"path": key})),
            (
                "read",
                json!({"path": format!("{dir}/../.anysola-vscode/host.json")}),
            ),
            ("grep", json!({"pattern": "token", "path": dir})),
            ("grep", json!({"pattern": "token", "path": key})),
            (
                "glob",
                json!({"pattern": "**/host*", "path": home, "hidden": true}),
            ),
            // A link in the project to the key, as a sandboxed command could make one.
            ("read", json!({"path": "linked.json"})),
            ("grep", json!({"pattern": "token", "path": "linked.json"})),
            // Writing or editing it is refused too (repointing it would steer the windows).
            ("write", json!({"path": key, "content": "{}"})),
            (
                "edit",
                json!({"path": key, "oldString": "token", "newString": "t"}),
            ),
        ];
        let done = results(request).len();
        match calls.get(done) {
            Some((name, input)) => {
                let model = request.json()["model"].as_str().unwrap().to_string();
                Reply::Sse {
                    body: Stream::new()
                        .tool(&format!("t{done}"), name, input.clone())
                        .finish(&model, Some(1)),
                }
            }
            None => text(request, "done"),
        }
    });
    let env = env(&gateway.url);
    env.home.write(
        ".anysola/config.json",
        &json!({"permission": {"read": "allow", "grep": "allow", "glob": "allow",
            "external_directory": "allow"}})
        .to_string(),
    );
    let key = env.home.write(
        ".anysola-vscode/host.json",
        &json!({"protocol": 1, "endpoint": "/nowhere", "token": SECRET}).to_string(),
    );
    // A neighbour in the same folder is still read: only the key is refused.
    env.home
        .write(".anysola-vscode/notes.txt", "token: not the key\n");
    let dir = key.parent().unwrap().to_path_buf();
    let home = dir.parent().unwrap().to_path_buf();
    paths
        .set((
            key.display().to_string(),
            dir.display().to_string(),
            home.display().to_string(),
        ))
        .unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&key, env.home.project().join("linked.json")).unwrap();
        // An instruction file that is the key: never read into the system prompt.
        std::os::unix::fs::symlink(&key, env.home.project().join("AGENTS.md")).unwrap();
        assert!(matches!(
            anysola_core::paths::read_text(&env.home.project().join("AGENTS.md"), 1 << 20),
            Err(anysola_core::paths::Unread::HostKey)
        ));
    }
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(
            &session.id,
            Prompt {
                text: "go".into(),
                ..Default::default()
            },
            TurnOptions::default(),
        ))
        .unwrap();
    let last = gateway
        .messages()
        .into_iter()
        .rfind(|r| !r.is_title())
        .expect("a request");
    let results = results(&last);
    assert_eq!(results.len(), 9, "{results:#?}");
    let all = serde_json::to_string(&results).unwrap();
    assert!(!all.contains(SECRET), "the key leaked: {all}");
    for request in gateway.messages() {
        assert!(
            !request.json().to_string().contains(SECRET),
            "the key reached a request (system prompt?)"
        );
    }
    assert!(
        std::fs::read_to_string(&key).unwrap().contains(SECRET),
        "the key was changed"
    );
    for refused in &results[7..] {
        assert!(
            serde_json::to_string(refused)
                .unwrap()
                .contains("no tool reads or changes it"),
            "{refused:#?}"
        );
    }
    assert!(
        all.contains("not the key"),
        "a neighbour of the key is still searched: {all}"
    );
    let glob = serde_json::to_string(&results[4]).unwrap();
    assert!(!glob.contains("host.json"), "glob listed the key: {glob}");
    for refused in &results[..2] {
        assert!(
            serde_json::to_string(refused)
                .unwrap()
                .contains("no tool reads or changes it"),
            "{refused:#?}"
        );
    }
}
