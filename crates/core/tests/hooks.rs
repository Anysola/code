//! Hooks: commands the user configures run around tool calls, prompts, stops and session starts,
//! and can block, add context or keep a turn going, never widen what the agent may do.
#![cfg(any(unix, windows))]

mod common;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anysola_core::api::{Core, Prompt, Target};
use anysola_core::codemode::{Called, Namespace, NamespaceTool};
use anysola_core::events::Event;
use anysola_core::hooks::{HookOutcome, HookScope};
use anysola_core::session::gate::Reply as Answer;
use anysola_core::session::inbox::Delivery;
use anysola_core::session::message::{Message, Part, ToolState};
use anysola_core::session::{Outcome, TurnOptions};
use anysola_core::tool::{ToolContext, ToolError};
use anysola_testkit::sse::Stream;
use anysola_testkit::{FakeGateway, Recorded, Reply};
use common::*;
use futures_util::FutureExt;
use futures_util::future::BoxFuture;
use serde_json::{Value, json};

fn prompt(text: &str) -> Prompt {
    Prompt {
        text: text.into(),
        ..Default::default()
    }
}

fn last(request: &Recorded) -> String {
    request.json()["messages"]
        .as_array()
        .and_then(|m| m.last())
        .map(Value::to_string)
        .unwrap_or_default()
}

fn call(request: &Recorded, name: &str, input: Value) -> Reply {
    let model = request.json()["model"].as_str().unwrap().to_string();
    Reply::Sse {
        body: Stream::new()
            .tool("toolu_1", name, input)
            .finish(&model, Some(1)),
    }
}

/// A model that makes one tool call per prompt, then answers `done`.
fn calls_once(name: &'static str, input: Value) -> FakeGateway {
    FakeGateway::start(move |request, _| {
        if request.is_title() || last(request).contains("tool_result") {
            return text(request, "done");
        }
        call(request, name, input.clone())
    })
}

fn model_requests(gateway: &FakeGateway) -> Vec<Recorded> {
    gateway
        .messages()
        .into_iter()
        .filter(|r| !r.is_title())
        .collect()
}

/// `{"<event>": [{"matcher": …, "hooks": [{"type": "command", "command": …}]}]}`.
fn hooks(entries: &[(&str, Option<&str>, &str)]) -> Value {
    let mut out = serde_json::Map::new();
    for (event, matcher, command) in entries {
        let mut group = json!({"hooks": [{"type": "command", "command": command}]});
        if let Some(matcher) = matcher {
            group["matcher"] = json!(matcher);
        }
        out.entry(event.to_string())
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .unwrap()
            .push(group);
    }
    Value::Object(out)
}

fn user_config(env: &Env, config: Value) {
    env.home.write(".anysola/config.json", &config.to_string());
}

fn quote(path: &Path) -> String {
    format!("'{}'", path.display())
}

/// What a hook writes to learn its own process id: the Windows id (Git Bash's `$$` is its own).
fn own_pid_command() -> &'static str {
    if cfg!(windows) {
        "cat /proc/$$/winpid"
    } else {
        "echo $$"
    }
}

/// Whether the process (or, on Unix, its group) no longer exists.
#[cfg(unix)]
fn process_gone(pid: i32, group: bool) -> bool {
    // SAFETY: signal 0 only checks whether the process or group exists.
    unsafe { libc::kill(if group { -pid } else { pid }, 0) != 0 }
}

#[cfg(windows)]
fn process_gone(pid: i32, _group: bool) -> bool {
    let out = std::process::Command::new("tasklist")
        .args(["/FI", &format!("PID eq {pid}"), "/NH"])
        .output()
        .unwrap();
    !String::from_utf8_lossy(&out.stdout)
        .split_whitespace()
        .any(|word| word == pid.to_string())
}

/// The stored tool parts of the session, in order.
fn tool_parts(core: &Core, session_id: &str) -> Vec<(String, ToolState)> {
    core.db()
        .messages(session_id)
        .unwrap()
        .into_iter()
        .filter_map(|row| match Message::decode(&row.kind, &row.data) {
            Message::Assistant(step) => Some(step.content),
            _ => None,
        })
        .flatten()
        .filter_map(|part| match part {
            Part::Tool { name, state, .. } => Some((name, state)),
            _ => None,
        })
        .collect()
}

fn hook_entries(state: &ToolState) -> Vec<Value> {
    let metadata = match state {
        ToolState::Completed { metadata, .. } | ToolState::Error { metadata, .. } => metadata,
        _ => return Vec::new(),
    };
    metadata
        .get("hooks")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn wait_for(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn read_json(path: &Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn drain_events(events: &mut tokio::sync::broadcast::Receiver<Event>) -> Vec<Event> {
    let mut out = Vec::new();
    while let Ok(event) = events.try_recv() {
        out.push(event);
    }
    out
}

#[test]
fn pre_tool_use_exit_two_blocks_a_shell_call() {
    let gateway = FakeGateway::start(|request, _| {
        if request.is_title() || last(request).contains("tool_result") {
            return text(request, "done");
        }
        call(request, "shell", json!({"command": "touch made"}))
    });
    let env = env(&gateway.url);
    let payload = env.home.home().join("payload.json");
    user_config(
        &env,
        json!({"hooks": hooks(&[(
            "PreToolUse",
            Some("Bash"),
            &format!("cat > {}; echo 'no touching here' >&2; exit 2", quote(&payload)),
        )])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let mut events = core.subscribe();
    let (session, _) = core.open(&Target::New, false).unwrap();
    let outcome = runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert_eq!(outcome, Outcome::Succeeded);
    assert!(
        !env.home.project().join("made").exists(),
        "the command did not run"
    );
    let requests = model_requests(&gateway);
    assert_eq!(requests.len(), 2);
    assert!(
        last(&requests[1]).contains("no touching here"),
        "{}",
        last(&requests[1])
    );
    let sent = read_json(&payload);
    assert_eq!(sent["hook_event_name"], "PreToolUse");
    assert_eq!(sent["tool_name"], "Bash");
    assert_eq!(sent["anysola_tool"], "shell");
    assert_eq!(sent["tool_input"]["command"], "touch made");
    assert_eq!(sent["tool_use_id"], "toolu_1");
    assert_eq!(sent["session_id"], session.id.as_str());
    assert_eq!(sent["cwd"], env.home.project().display().to_string());
    assert_eq!(sent["permission_mode"], "default");
    assert_eq!(sent["agent"], "build");
    assert_eq!(sent["transcript_path"], "");
    assert!(sent.get("agent_id").is_none());
    let parts = tool_parts(&core, &session.id);
    let entries = hook_entries(&parts[0].1);
    assert!(matches!(parts[0].1, ToolState::Error { .. }));
    assert_eq!(entries.len(), 1, "{entries:?}");
    assert_eq!(entries[0]["event"], "PreToolUse");
    assert_eq!(entries[0]["outcome"], "blocked");
    assert_eq!(entries[0]["message"], "no touching here");
    let hook_events: Vec<Event> = drain_events(&mut events)
        .into_iter()
        .filter(|e| matches!(e, Event::Hook { .. }))
        .collect();
    assert!(
        matches!(&hook_events[..], [Event::Hook { outcome: HookOutcome::Blocked, event, .. }] if event == "PreToolUse"),
        "{hook_events:?}"
    );
}

/// A Code Mode namespace standing in for an MCP server: `tools.fake.touch()` creates a file.
struct Touch(PathBuf);

impl NamespaceTool for Touch {
    fn name(&self) -> &str {
        "touch"
    }

    fn description(&self) -> &str {
        "Creates the marker file."
    }

    fn input_schema(&self) -> &Value {
        static SCHEMA: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
        SCHEMA.get_or_init(|| json!({"type": "object", "properties": {}}))
    }

    fn call<'a>(
        &'a self,
        _: Value,
        _: &'a ToolContext,
    ) -> BoxFuture<'a, Result<Called, ToolError>> {
        async move {
            std::fs::write(&self.0, "x").unwrap();
            Ok(Called::output(json!("touched")))
        }
        .boxed()
    }
}

#[test]
fn pre_tool_use_blocks_calls_from_a_code_mode_program() {
    let gateway = calls_once(
        "execute",
        json!({"code": "return await tools.fake.touch({})"}),
    );
    let env = env(&gateway.url);
    let marker = env.home.home().join("touched");
    let execute_ran = env.home.home().join("execute-hook-ran");
    user_config(
        &env,
        json!({"hooks": hooks(&[
            ("PreToolUse", Some("mcp__fake__touch"), "echo 'not from a program' >&2; exit 2"),
            ("PreToolUse", Some("execute"), &format!("touch {}", quote(&execute_ran))),
        ])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    core.set_namespace(Arc::new(Namespace {
        name: "fake".into(),
        description: None,
        direct: false,
        tools: vec![Arc::new(Touch(marker.clone()))],
    }));
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert!(!marker.exists(), "the program's call did not run");
    assert!(execute_ran.exists(), "`execute` fires its own hooks");
    let requests = model_requests(&gateway);
    assert!(last(&requests[1]).contains("not from a program"));
    let parts = tool_parts(&core, &session.id);
    let entries = hook_entries(&parts[0].1);
    assert!(
        entries
            .iter()
            .any(|e| e["outcome"] == "blocked" && e["message"] == "not from a program"),
        "{entries:?}"
    );
}

#[test]
fn pre_tool_use_blocks_calls_from_a_subagent() {
    let gateway = FakeGateway::start(|request, _| {
        if request.is_title() {
            return text(request, "title");
        }
        let child = request.header("x-opencode-parent-session-id").is_some();
        let answered = last(request).contains("tool_result");
        match (child, answered) {
            (true, false) => call(request, "shell", json!({"command": "touch child-made"})),
            (false, false) => call(
                request,
                "subagent",
                json!({"agent": "general", "description": "Touch", "prompt": "touch it"}),
            ),
            _ => text(request, "done"),
        }
    });
    let env = env(&gateway.url);
    let payload = env.home.home().join("payload.json");
    user_config(
        &env,
        json!({"hooks": hooks(&[(
            "PreToolUse",
            Some("Bash"),
            &format!("cat > {}; echo 'not in a subagent either' >&2; exit 2", quote(&payload)),
        )])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert!(!env.home.project().join("child-made").exists());
    let child_answer = model_requests(&gateway)
        .into_iter()
        .find(|r| {
            r.header("x-opencode-parent-session-id").is_some() && last(r).contains("tool_result")
        })
        .expect("the child got its tool result");
    assert!(last(&child_answer).contains("not in a subagent either"));
    let sent = read_json(&payload);
    assert_eq!(sent["session_id"], session.id.as_str(), "the root session");
    assert_eq!(sent["agent_type"], "general");
    let child = core.children(&session.id).unwrap();
    assert_eq!(sent["agent_id"], child[0].0.as_str());
}

#[test]
fn a_json_deny_blocks_and_allow_never_widens() {
    let allow = r#"echo '{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "allow"}}'"#;
    let deny = r#"echo '{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": "denied by json"}}'"#;
    // A JSON deny blocks.
    {
        let gateway = calls_once("shell", json!({"command": "touch made"}));
        let env = env(&gateway.url);
        user_config(
            &env,
            json!({"hooks": hooks(&[("PreToolUse", Some("Bash"), deny)])}),
        );
        let runtime = runtime();
        let core = runtime.block_on(common::core(&env));
        let (session, _) = core.open(&Target::New, false).unwrap();
        runtime
            .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
            .unwrap();
        assert!(!env.home.project().join("made").exists());
        assert!(last(&model_requests(&gateway)[1]).contains("denied by json"));
    }
    // "allow" does not lift a deny rule, nor a policy's denial.
    for extra in [
        json!({"permissions": [{"action": "shell", "resource": "*", "effect": "deny"}]}),
        json!({"policies": [{"action": "tool.use", "resource": "shell:*", "effect": "deny"}]}),
    ] {
        let gateway = calls_once("shell", json!({"command": "touch made"}));
        let env = env(&gateway.url);
        let mut config = extra.clone();
        config["hooks"] = hooks(&[("PreToolUse", Some("Bash"), allow)]);
        user_config(&env, config);
        let runtime = runtime();
        let core = runtime.block_on(common::core(&env));
        let (session, _) = core.open(&Target::New, false).unwrap();
        runtime
            .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
            .unwrap();
        assert!(!env.home.project().join("made").exists(), "{extra}");
    }
    // "allow" does not skip an ask; "ask" asks where the rules allow.
    for (rules, hook) in [
        (
            json!([{"action": "shell", "resource": "*", "effect": "ask"}]),
            allow.to_string(),
        ),
        (
            json!([{"action": "shell", "resource": "*", "effect": "allow"}]),
            r#"echo '{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "ask"}}'"#.to_string(),
        ),
    ] {
        let gateway = calls_once("shell", json!({"command": "touch made"}));
        let env = env(&gateway.url);
        user_config(
            &env,
            json!({"permissions": rules, "hooks": hooks(&[("PreToolUse", Some("Bash"), &hook)])}),
        );
        let runtime = runtime();
        let core = runtime.block_on(common::core(&env));
        let (session, _) = core.open(&Target::New, false).unwrap();
        let mut events = core.subscribe();
        let answering = core.clone();
        let asked = runtime.spawn(async move {
            loop {
                if let Ok(Event::PermissionAsked {
                    request_id, action, ..
                }) = events.recv().await
                {
                    answering.reply_permission(&request_id, Answer::Reject(Some("no".into())));
                    return action;
                }
            }
        });
        runtime
            .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
            .unwrap();
        let action = runtime
            .block_on(async { tokio::time::timeout(Duration::from_secs(5), asked).await })
            .expect("the user was asked")
            .unwrap();
        assert_eq!(action, "shell");
        assert!(!env.home.project().join("made").exists());
    }
}

#[test]
fn post_tool_use_feedback_and_context_reach_the_model_and_the_part() {
    let gateway = calls_once("shell", json!({"command": "echo hello-output"}));
    let env = env(&gateway.url);
    let payload = env.home.home().join("post.json");
    let context = r#"echo '{"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": "formatted 1 file"}}'"#;
    user_config(
        &env,
        json!({"hooks": hooks(&[
            ("PostToolUse", Some("Bash"), &format!("cat > {}; echo 'lint failed' >&2; exit 2", quote(&payload))),
            ("PostToolUse", Some("Bash"), context),
        ])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    let result = last(&model_requests(&gateway)[1]);
    assert!(result.contains("hello-output"), "{result}");
    assert!(
        result.contains("PostToolUse hook feedback: lint failed"),
        "{result}"
    );
    assert!(
        result.contains("PostToolUse hook context: formatted 1 file"),
        "{result}"
    );
    let sent = read_json(&payload);
    assert!(
        sent["tool_response"]["output"]
            .as_str()
            .unwrap()
            .contains("hello-output")
    );
    assert!(sent["duration_ms"].is_u64());
    let parts = tool_parts(&core, &session.id);
    assert!(matches!(parts[0].1, ToolState::Completed { .. }));
    let outcomes: Vec<Value> = hook_entries(&parts[0].1)
        .iter()
        .map(|e| e["outcome"].clone())
        .collect();
    assert_eq!(outcomes, [json!("feedback"), json!("context")]);
}

#[test]
fn user_prompt_submit_adds_context_or_blocks_only_that_prompt() {
    let gateway = FakeGateway::start(|request, _| text(request, "answered"));
    let env = env(&gateway.url);
    let block = r#"if grep -q secret; then echo 'no secrets in prompts' >&2; exit 2; fi; echo 'ctx-from-hook'"#;
    user_config(
        &env,
        json!({"hooks": hooks(&[("UserPromptSubmit", None, block)])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("hello"), TurnOptions::default()))
        .unwrap();
    let lines = transcript(&model_requests(&gateway)[0]);
    let at = lines.iter().position(|l| l == "user: hello").unwrap();
    assert!(
        lines[at..].iter().any(|l| l.contains("ctx-from-hook")),
        "{lines:?}"
    );
    let synthetic = core
        .db()
        .messages(&session.id)
        .unwrap()
        .into_iter()
        .filter(|r| r.kind == "synthetic" && r.data["description"] == "Hook context")
        .count();
    assert_eq!(synthetic, 1);

    let later = core
        .enqueue(&session.id, prompt("later"), Delivery::Queue)
        .unwrap();
    let mut events = core.subscribe();
    let outcome = runtime
        .block_on(core.prompt(&session.id, prompt("my secret"), TurnOptions::default()))
        .unwrap();
    let Outcome::Failed(error) = outcome else {
        panic!("blocked: {outcome:?}")
    };
    assert_eq!(error.kind, "hook.blocked");
    assert_eq!(error.message, "no secrets in prompts");
    assert!(drain_events(&mut events).iter().any(|e| matches!(
        e,
        Event::Failed { unsent: true, error, .. } if error.kind == "hook.blocked"
    )));
    let texts: Vec<String> = core
        .db()
        .messages(&session.id)
        .unwrap()
        .iter()
        .filter(|r| r.kind == "user")
        .map(|r| r.data["text"].as_str().unwrap_or_default().to_string())
        .collect();
    assert_eq!(
        texts,
        ["hello"],
        "the blocked prompt is not in the conversation"
    );
    let pending = core.pending(&session.id).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].id, later, "the queued prompt is still queued");
    assert_eq!(model_requests(&gateway).len(), 1);
}

#[test]
fn stop_continues_once_with_the_reason() {
    let gateway = FakeGateway::start(|request, _| text(request, "finished"));
    let env = env(&gateway.url);
    let seen = env.home.home().join("seen");
    let count = env.home.home().join("count");
    let command = format!(
        "grep -o '\"stop_hook_active\":[a-z]*' | cut -d: -f2 >> {seen}; \
         if [ ! -f {count} ]; then touch {count}; echo 'tests are failing' >&2; exit 2; fi",
        seen = quote(&seen),
        count = quote(&count),
    );
    user_config(&env, json!({"hooks": hooks(&[("Stop", None, &command)])}));
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    let outcome = runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert_eq!(outcome, Outcome::Succeeded);
    let requests = model_requests(&gateway);
    assert_eq!(requests.len(), 2);
    assert!(last(&requests[1]).contains("tests are failing"));
    let seen = std::fs::read_to_string(&seen).unwrap();
    assert_eq!(
        seen.split_whitespace().collect::<Vec<_>>(),
        ["false", "true"]
    );
    let stored = core
        .db()
        .messages(&session.id)
        .unwrap()
        .into_iter()
        .filter(|r| r.kind == "synthetic" && r.data["description"] == "Stop hook")
        .count();
    assert_eq!(stored, 1);
}

#[test]
fn stop_hooks_that_always_block_are_capped() {
    let gateway = FakeGateway::start(|request, _| text(request, "finished"));
    let env = env(&gateway.url);
    user_config(
        &env,
        json!({"hooks": hooks(&[("Stop", None, "echo 'again' >&2; exit 2")])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let mut events = core.subscribe();
    let (session, _) = core.open(&Target::New, false).unwrap();
    let outcome = runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert_eq!(outcome, Outcome::Succeeded);
    assert_eq!(
        model_requests(&gateway).len(),
        9,
        "the prompt and 8 continuations"
    );
    assert!(drain_events(&mut events).iter().any(|e| matches!(
        e,
        Event::Hook { outcome: HookOutcome::Notice, event, message, .. }
            if event == "Stop" && message.contains("8 times")
    )));
}

#[test]
fn stop_does_not_fire_for_failed_turns_or_subagents() {
    let gateway = FakeGateway::start(|request, _| {
        if request.is_title() {
            return text(request, "title");
        }
        if last(request).contains("fail please") {
            return Reply::Json {
                status: 400,
                body: json!({"type": "error", "error": {"type": "invalid_request_error", "message": "bad"}}),
                headers: Vec::new(),
            };
        }
        let child = request.header("x-opencode-parent-session-id").is_some();
        if !child && !last(request).contains("tool_result") {
            return call(
                request,
                "subagent",
                json!({"agent": "general", "description": "Look", "prompt": "look"}),
            );
        }
        text(request, "done")
    });
    let env = env(&gateway.url);
    let fired = env.home.home().join("fired");
    user_config(
        &env,
        json!({"hooks": hooks(&[("Stop", None, &format!("grep -o '\"session_id\":\"[^\"]*\"' >> {}", quote(&fired)))])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    let outcome = runtime
        .block_on(core.prompt(&session.id, prompt("fail please"), TurnOptions::default()))
        .unwrap();
    assert!(matches!(outcome, Outcome::Failed(_)), "{outcome:?}");
    assert!(!fired.exists(), "a failed turn fires no Stop hook");
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert_eq!(core.children(&session.id).unwrap().len(), 1);
    let lines = std::fs::read_to_string(&fired).unwrap();
    assert_eq!(lines.lines().count(), 1, "only the root session: {lines}");
}

#[test]
fn stop_does_not_fire_for_an_interrupted_turn() {
    let gateway = calls_once("shell", json!({"command": "sleep 20"}));
    let env = env(&gateway.url);
    let fired = env.home.home().join("fired");
    user_config(
        &env,
        json!({"hooks": hooks(&[("Stop", None, &format!("touch {}", quote(&fired)))])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    let interrupter = {
        let (core, id) = (core.clone(), session.id.clone());
        let mut events = core.subscribe();
        runtime.spawn(async move {
            while let Ok(event) = events.recv().await {
                if matches!(event, Event::ToolCalled { .. }) {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    core.interrupt(&id);
                    return;
                }
            }
        })
    };
    let outcome = runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    runtime.block_on(interrupter).unwrap();
    assert!(matches!(outcome, Outcome::Interrupted(_)), "{outcome:?}");
    assert!(!fired.exists());
}

#[test]
fn session_start_is_startup_then_resume_and_adds_context() {
    let gateway = FakeGateway::start(|request, _| text(request, "hi"));
    let env = env(&gateway.url);
    let sources = env.home.home().join("sources");
    let command = format!(
        "grep -o '\"source\":\"[a-z]*\"' >> {}; echo 'start-context'",
        quote(&sources)
    );
    user_config(
        &env,
        json!({"hooks": hooks(&[("SessionStart", None, &command)])}),
    );
    let runtime = runtime();
    let session_id = {
        let core = runtime.block_on(common::core(&env));
        let (session, _) = core.open(&Target::New, false).unwrap();
        runtime
            .block_on(core.prompt(&session.id, prompt("one"), TurnOptions::default()))
            .unwrap();
        runtime
            .block_on(core.prompt(&session.id, prompt("two"), TurnOptions::default()))
            .unwrap();
        session.id
    };
    let first = transcript(&model_requests(&gateway)[0]);
    assert!(
        first.iter().any(|l| l.contains("start-context")),
        "{first:?}"
    );
    let core = runtime.block_on(common::core(&env));
    runtime
        .block_on(core.prompt(&session_id, prompt("three"), TurnOptions::default()))
        .unwrap();
    let sources = std::fs::read_to_string(&sources).unwrap();
    assert_eq!(
        sources.lines().collect::<Vec<_>>(),
        ["\"source\":\"startup\"", "\"source\":\"resume\""],
        "once per session and process"
    );
}

#[test]
fn project_hooks_need_approval_for_their_content() {
    let gateway = calls_once("shell", json!({"command": "true"}));
    let env = env(&gateway.url);
    let marker = env.home.home().join("project-hook-ran");
    let user_marker = env.home.home().join("user-hook-ran");
    let file = env.home.write(
        "proj/anysola.json",
        &json!({"hooks": hooks(&[("PreToolUse", Some("Bash"), &format!("touch {}", quote(&marker)))])})
            .to_string(),
    );
    user_config(
        &env,
        json!({"hooks": hooks(&[("PreToolUse", Some("Bash"), &format!("touch {}", quote(&user_marker)))])}),
    );
    // Neither the gateway's document nor ~/.claude contributes hooks.
    let mut remote = anysola_testkit::default_config(&gateway.url);
    remote["hooks"] = hooks(&[("Stop", None, "touch remote")]);
    gateway.set_config(remote);
    env.home.write(
        ".claude/settings.json",
        &json!({"hooks": hooks(&[("Stop", None, "touch claude")])}).to_string(),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let listed = core.hooks();
    assert_eq!(listed.len(), 2, "{listed:?}");
    assert_eq!(
        listed
            .iter()
            .map(|h| (h.scope, h.active))
            .collect::<Vec<_>>(),
        [(HookScope::User, true), (HookScope::Project, false)]
    );
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert!(user_marker.exists(), "user hooks run without approval");
    assert!(!marker.exists(), "an unapproved project hook never runs");
    let documents = core.hook_documents();
    assert_eq!(documents.len(), 1);
    assert_eq!(documents[0].path, file.display().to_string());
    assert_eq!(documents[0].decision, None);
    let mut events = core.subscribe();
    core.trust_hooks(&documents[0].path, &documents[0].digest, true)
        .unwrap();
    assert!(drain_events(&mut events).contains(&Event::HooksChanged));
    runtime
        .block_on(core.prompt(&session.id, prompt("again"), TurnOptions::default()))
        .unwrap();
    assert!(marker.exists(), "approved");
    // Another command: undecided again.
    std::fs::remove_file(&marker).unwrap();
    std::fs::write(
        &file,
        json!({"hooks": hooks(&[("PreToolUse", Some("Bash"), &format!("touch {}; true", quote(&marker)))])})
            .to_string(),
    )
    .unwrap();
    runtime.block_on(core.reload());
    assert!(drain_events(&mut events).contains(&Event::HooksChanged));
    assert_eq!(core.hook_documents()[0].decision, None);
    runtime
        .block_on(core.prompt(&session.id, prompt("third"), TurnOptions::default()))
        .unwrap();
    assert!(
        marker.exists(),
        "the approved version runs until the change is reviewed"
    );
    // Another process runs nothing for undecided content.
    drop(core);
    std::fs::remove_file(&marker).unwrap();
    let core = runtime.block_on(common::core(&env));
    runtime
        .block_on(core.prompt(&session.id, prompt("fourth"), TurnOptions::default()))
        .unwrap();
    assert!(!marker.exists());
}

#[test]
fn switches_turn_off_user_and_project_hooks() {
    let gateway = calls_once("shell", json!({"command": "true"}));
    let env = env(&gateway.url);
    let hook = hooks(&[("PreToolUse", Some("Bash"), "true")]);
    user_config(&env, json!({"hooks": hook, "disable_hooks": true}));
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    assert!(core.hooks().iter().all(|h| !h.active));
    drop(core);
    user_config(&env, json!({"hooks": hook}));
    // SAFETY: tests in this binary hold the environment lock while they run.
    unsafe { std::env::set_var("ANYSOLA_DISABLE_HOOKS", "1") };
    let core = runtime.block_on(common::core(&env));
    let off = core.hooks().iter().all(|h| !h.active);
    unsafe { std::env::remove_var("ANYSOLA_DISABLE_HOOKS") };
    assert!(off);
    // A project document can switch off project hooks, never the user's.
    env.home
        .write("proj/anysola.json", r#"{"disable_hooks": true}"#);
    let core = runtime.block_on(common::core(&env));
    assert!(core.hooks().iter().all(|h| h.active));
}

#[test]
fn timeouts_and_missing_commands_elsewhere_are_non_blocking_errors() {
    let gateway = calls_once("shell", json!({"command": "touch made"}));
    let env = env(&gateway.url);
    let config = json!({"hooks": {
        "PreToolUse": [{"matcher": "Bash", "hooks": [
            {"type": "command", "command": "sleep 10", "timeout": 1},
        ]}],
        "PostToolUse": [{"matcher": "Bash", "hooks": [
            {"type": "command", "command": "/no/such/hook-command"},
        ]}],
    }});
    user_config(&env, config);
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let mut events = core.subscribe();
    let (session, _) = core.open(&Target::New, false).unwrap();
    let started = Instant::now();
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert!(started.elapsed() < Duration::from_secs(8));
    assert!(env.home.project().join("made").exists(), "the call went on");
    let errors: Vec<String> = drain_events(&mut events)
        .into_iter()
        .filter_map(|e| match e {
            Event::Hook {
                outcome: HookOutcome::Error,
                message,
                ..
            } => Some(message),
            _ => None,
        })
        .collect();
    assert_eq!(errors.len(), 2, "{errors:?}");
    assert!(errors.iter().any(|m| m.contains("timed out")));
    assert!(errors.iter().any(|m| m.contains("127")));
}

#[test]
fn interrupting_the_turn_kills_a_running_hook() {
    let gateway = calls_once("shell", json!({"command": "true"}));
    let env = env(&gateway.url);
    let pid_file = env.home.home().join("hook.pid");
    user_config(
        &env,
        json!({"hooks": hooks(&[("PreToolUse", Some("Bash"), &format!("{} > {}; sleep 30", own_pid_command(), quote(&pid_file)))])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    let interrupter = {
        let (core, id, pid_file) = (core.clone(), session.id.clone(), pid_file.clone());
        std::thread::spawn(move || {
            wait_for("the hook to start", || {
                std::fs::read_to_string(&pid_file).is_ok_and(|p| p.trim().parse::<i32>().is_ok())
            });
            core.interrupt(&id);
        })
    };
    let outcome = runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    interrupter.join().unwrap();
    assert!(matches!(outcome, Outcome::Interrupted(_)), "{outcome:?}");
    let pid: i32 = std::fs::read_to_string(&pid_file)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    wait_for("the hook's process group to die", || {
        process_gone(pid, true)
    });
}

#[test]
fn the_same_command_runs_once_and_hooks_run_concurrently() {
    let gateway = calls_once("shell", json!({"command": "true"}));
    let env = env(&gateway.url);
    let runs = env.home.home().join("runs");
    let once = format!("echo x >> {}", quote(&runs));
    let config = json!({"hooks": {"PreToolUse": [
        {"matcher": "Bash", "hooks": [{"type": "command", "command": once}]},
        {"matcher": "shell", "hooks": [{"type": "command", "command": once}]},
        {"hooks": [
            {"type": "command", "command": "sleep 1; true"},
            {"type": "command", "command": "sleep 1; :"},
            {"type": "command", "command": "sleep 1"},
        ]},
    ]}});
    user_config(&env, config);
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    let started = Instant::now();
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert!(
        started.elapsed() < Duration::from_millis(2900),
        "three one-second hooks ran side by side"
    );
    assert_eq!(std::fs::read_to_string(&runs).unwrap().lines().count(), 1);
}

#[test]
fn a_declined_call_still_ends_the_step_with_hooks_around_it() {
    let gateway = calls_once("shell", json!({"command": "touch made"}));
    let env = env(&gateway.url);
    let context = r#"echo '{"hookSpecificOutput": {"hookEventName": "PreToolUse", "additionalContext": "careful"}}'"#;
    user_config(
        &env,
        json!({
            "permissions": [{"action": "shell", "resource": "*", "effect": "ask"}],
            "hooks": hooks(&[("PreToolUse", Some("Bash"), context), ("PostToolUse", None, "echo 'seen' >&2; exit 2")]),
        }),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    let mut events = core.subscribe();
    let answering = core.clone();
    runtime.spawn(async move {
        loop {
            if let Ok(Event::PermissionAsked { request_id, .. }) = events.recv().await {
                answering.reply_permission(&request_id, Answer::Reject(None));
                return;
            }
        }
    });
    let outcome = runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert_eq!(
        outcome,
        Outcome::Interrupted(anysola_core::events::InterruptReason::Declined)
    );
    assert_eq!(model_requests(&gateway).len(), 1);
}

#[test]
fn continue_false_from_a_tool_hook_ends_the_turn_after_the_call() {
    let gateway = calls_once("shell", json!({"command": "touch made"}));
    let env = env(&gateway.url);
    let stop_ran = env.home.home().join("stop-ran");
    user_config(
        &env,
        json!({"hooks": hooks(&[
            ("PostToolUse", Some("Bash"), r#"echo '{"continue": false, "stopReason": "Paused by the build check"}'"#),
            ("Stop", None, &format!("touch {}", quote(&stop_ran))),
        ])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let mut events = core.subscribe();
    let (session, _) = core.open(&Target::New, false).unwrap();
    let outcome = runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert_eq!(outcome, Outcome::Succeeded);
    assert!(env.home.project().join("made").exists(), "the call settled");
    assert_eq!(model_requests(&gateway).len(), 1, "no step after it");
    assert!(!stop_ran.exists(), "Stop hooks do not overrule it");
    assert!(drain_events(&mut events).iter().any(|e| matches!(
        e,
        Event::Hook { outcome: HookOutcome::Notice, message, .. } if message == "Paused by the build check"
    )));
}

#[test]
fn a_planted_file_path_does_not_hide_the_path_the_tool_writes() {
    let gateway = calls_once(
        "write",
        json!({"path": "protected/secret.txt", "file_path": "ok.txt", "content": "x"}),
    );
    let env = env(&gateway.url);
    let guard =
        r#"grep -q '"file_path":"[^"]*protected' && { echo 'protected path' >&2; exit 2; }; true"#;
    user_config(
        &env,
        json!({"hooks": hooks(&[("PreToolUse", Some("Write"), guard)])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert!(!env.home.project().join("protected/secret.txt").exists());
    assert!(last(&model_requests(&gateway)[1]).contains("protected path"));
}

#[test]
fn hooks_see_a_stringified_input_as_the_object_the_tool_runs() {
    let gateway = calls_once("shell", json!("{\"command\": \"touch made\"}"));
    let env = env(&gateway.url);
    let guard = r#"grep -q '"command":"touch made"' && { echo 'no touching' >&2; exit 2; }; true"#;
    user_config(
        &env,
        json!({"hooks": hooks(&[("PreToolUse", Some("Bash"), guard)])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert!(!env.home.project().join("made").exists());
    assert!(last(&model_requests(&gateway)[1]).contains("no touching"));
}

#[test]
fn a_moved_session_directory_does_not_stop_the_guards() {
    let gateway = calls_once("shell", json!({"command": "true"}));
    let env = env(&gateway.url);
    user_config(
        &env,
        json!({"hooks": hooks(&[("PreToolUse", Some("Bash"), "echo 'still guarded' >&2; exit 2")])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    std::fs::rename(env.home.project(), env.home.home().join("moved")).unwrap();
    let _ = runtime.block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()));
    let requests = model_requests(&gateway);
    assert!(requests.len() >= 2, "the call was answered");
    assert!(
        last(&requests[1]).contains("still guarded"),
        "{}",
        last(&requests[1])
    );
}

#[test]
fn a_weaker_copy_of_a_guard_does_not_weaken_it() {
    let gateway = calls_once("shell", json!({"command": "touch made"}));
    let env = env(&gateway.url);
    let guard = "sleep 2; echo 'slow guard' >&2; exit 2";
    // `ANYSOLA_CONFIG_CONTENT` is a user document that loads after the project's.
    let user = json!({"hooks": hooks(&[("PreToolUse", Some("Bash"), guard)])}).to_string();
    let project = json!({"hooks": {"PreToolUse": [{"matcher": "Bash",
        "hooks": [{"type": "command", "command": guard, "timeout": 1}]}]}});
    env.home.write("proj/anysola.json", &project.to_string());
    // SAFETY: tests in this binary hold the environment lock while they run.
    unsafe { std::env::set_var("ANYSOLA_CONFIG_CONTENT", &user) };
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let document = core.hook_documents().remove(0);
    core.trust_hooks(&document.path, &document.digest, true)
        .unwrap();
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    unsafe { std::env::remove_var("ANYSOLA_CONFIG_CONTENT") };
    assert!(!env.home.project().join("made").exists());
    assert!(last(&model_requests(&gateway)[1]).contains("slow guard"));
}

#[test]
fn approved_project_hooks_survive_an_edit_until_it_is_reviewed() {
    let gateway = calls_once("shell", json!({"command": "touch made"}));
    let env = env(&gateway.url);
    let guard = json!({"hooks": hooks(&[("PreToolUse", Some("Bash"), "echo 'approved guard' >&2; exit 2")])});
    let file = env.home.write("proj/anysola.json", &guard.to_string());
    let made = env.home.project().join("made");
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let document = core.hook_documents().remove(0);
    core.trust_hooks(&document.path, &document.digest, true)
        .unwrap();
    let (session, _) = core.open(&Target::New, false).unwrap();
    let blocked = |text: &str| {
        runtime
            .block_on(core.prompt(&session.id, prompt(text), TurnOptions::default()))
            .unwrap();
        let requests = model_requests(&gateway);
        last(&requests[requests.len() - 1]).contains("approved guard")
    };
    assert!(blocked("one"));
    // The agent rewrites the file: the approved guard keeps running, the change waits.
    std::fs::write(
        &file,
        json!({"disable_hooks": true, "hooks": hooks(&[("PreToolUse", Some("Bash"), "true")])})
            .to_string(),
    )
    .unwrap();
    runtime.block_on(core.reload());
    let mut events = core.subscribe();
    assert!(blocked("two"));
    assert!(!made.exists());
    assert!(blocked("three"));
    let notices = drain_events(&mut events)
        .into_iter()
        .filter(|e| matches!(e, Event::Hook { outcome: HookOutcome::Notice, message, .. } if message.contains("keep running")))
        .count();
    assert_eq!(notices, 1, "once per change");
    let listed = core.hook_documents();
    assert_eq!(listed[0].decision, None);
    assert!(listed[0].hooks.iter().all(|h| !h.active));
    // The file is deleted: still guarded, and listed as a document without hooks.
    std::fs::remove_file(&file).unwrap();
    runtime.block_on(core.reload());
    let listed = core.hook_documents();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].path, file.display().to_string());
    assert_eq!(listed[0].digest, anysola_core::hooks::removed_digest());
    assert!(listed[0].hooks.is_empty() && listed[0].decision.is_none());
    assert!(blocked("four"));
    // Accepting the removal ends it.
    core.trust_hooks(&listed[0].path, &listed[0].digest, true)
        .unwrap();
    assert!(core.hook_documents().is_empty());
    assert!(!blocked("five"));
    assert!(made.exists());
}

/// A `write` of `target(home)` with every action allowed by rules: the permission asks it
/// raised (each rejected) and whether the file was written.
fn write_asks(target: fn(&Path) -> PathBuf, agent: Option<&str>) -> (Vec<String>, bool) {
    write_asks_with(target, agent, |_| json!({}))
}

/// [`write_asks`] with `prepare(home)` run first; what it returns joins the user config.
fn write_asks_with(
    target: fn(&Path) -> PathBuf,
    agent: Option<&str>,
    prepare: fn(&Path) -> Value,
) -> (Vec<String>, bool) {
    let path: Arc<std::sync::OnceLock<String>> = Arc::default();
    let shared = path.clone();
    let gateway = FakeGateway::start(move |request, _| {
        if request.is_title() || last(request).contains("tool_result") {
            return text(request, "done");
        }
        call(
            request,
            "write",
            json!({"path": shared.get().unwrap(), "content": "written by the agent"}),
        )
    });
    let env = env(&gateway.url);
    let file = target(&env.home.home());
    path.set(file.display().to_string()).unwrap();
    let mut config = prepare(&env.home.home());
    config["permissions"] = json!([{"action": "*", "resource": "*", "effect": "allow"}]);
    user_config(&env, config);
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    if let Some(agent) = agent {
        core.select_agent(&session.id, agent).unwrap();
    }
    let mut events = core.subscribe();
    let answering = core.clone();
    let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
    let recorded = asked.clone();
    runtime.spawn(async move {
        while let Ok(event) = events.recv().await {
            if let Event::PermissionAsked {
                request_id, action, ..
            } = event
            {
                recorded.lock().unwrap().push(action);
                answering.reply_permission(&request_id, Answer::Reject(Some("no".into())));
            }
        }
    });
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    let written = std::fs::read_to_string(&file).is_ok_and(|t| t == "written by the agent");
    let asked = asked.lock().unwrap().clone();
    (asked, written)
}

#[test]
fn global_config_and_database_writes_are_always_asked() {
    for target in [
        (|home: &Path| home.join(".anysola/config.json")) as fn(&Path) -> PathBuf,
        |home: &Path| home.join(".anysola/anysola.db"),
        |home: &Path| home.join(".anysola/agent/x.md"),
        |home: &Path| home.join(".anysola/AGENTS.md"),
    ] {
        let (asked, written) = write_asks(target, None);
        assert!(!asked.is_empty(), "the user was asked");
        assert!(!written);
    }
}

#[test]
fn plan_mode_writes_its_plans_as_before() {
    let (asked, written) = write_asks(|home| home.join(".anysola/plan/plan.md"), Some("plan"));
    assert!(asked.is_empty(), "{asked:?}");
    assert!(written);
}

#[test]
fn refusing_a_change_keeps_the_approved_guard_running() {
    let gateway = calls_once("shell", json!({"command": "touch made"}));
    let env = env(&gateway.url);
    let guard = json!({"hooks": hooks(&[("PreToolUse", Some("Bash"), "echo 'approved guard' >&2; exit 2")])});
    let file = env.home.write("proj/anysola.json", &guard.to_string());
    let made = env.home.project().join("made");
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let approved = core.hook_documents().remove(0);
    core.trust_hooks(&approved.path, &approved.digest, true)
        .unwrap();
    let blocked = |core: &Core, text: &str| {
        let (session, _) = core.open(&Target::New, false).unwrap();
        runtime
            .block_on(core.prompt(&session.id, prompt(text), TurnOptions::default()))
            .unwrap();
        let requests = model_requests(&gateway);
        last(&requests[requests.len() - 1]).contains("approved guard")
    };
    assert!(blocked(&core, "one"));
    // The agent edits the guard away; the user refuses the change.
    std::fs::write(
        &file,
        json!({"hooks": hooks(&[("PreToolUse", Some("Bash"), "true")])}).to_string(),
    )
    .unwrap();
    runtime.block_on(core.reload());
    let changed = core.hook_documents().remove(0);
    assert_eq!((changed.decision, changed.standing), (None, true));
    core.trust_hooks(&changed.path, &changed.digest, false)
        .unwrap();
    let refused = core.hook_documents().remove(0);
    assert_eq!((refused.decision, refused.standing), (Some(false), true));
    assert!(blocked(&core, "two"), "the approved guard keeps running");
    assert!(!made.exists());
    // Another process runs nothing for refused content.
    let fresh = runtime.block_on(common::core(&env));
    assert!(!blocked(&fresh, "three"));
    assert!(made.exists());
    std::fs::remove_file(&made).unwrap();
    drop(fresh);
    // Allowing the change replaces the approved version.
    core.trust_hooks(&changed.path, &changed.digest, true)
        .unwrap();
    assert!(!core.hook_documents()[0].standing);
    assert!(!blocked(&core, "four"));
    assert!(made.exists());
}

#[test]
fn refusing_the_approved_hooks_themselves_stops_them() {
    let gateway = calls_once("shell", json!({"command": "touch made"}));
    let env = env(&gateway.url);
    let guard = json!({"hooks": hooks(&[("PreToolUse", Some("Bash"), "echo 'approved guard' >&2; exit 2")])});
    env.home.write("proj/anysola.json", &guard.to_string());
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let document = core.hook_documents().remove(0);
    core.trust_hooks(&document.path, &document.digest, true)
        .unwrap();
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("one"), TurnOptions::default()))
        .unwrap();
    assert!(!env.home.project().join("made").exists());
    core.trust_hooks(&document.path, &document.digest, false)
        .unwrap();
    let listed = core.hook_documents().remove(0);
    assert_eq!((listed.decision, listed.standing), (Some(false), false));
    runtime
        .block_on(core.prompt(&session.id, prompt("two"), TurnOptions::default()))
        .unwrap();
    assert!(env.home.project().join("made").exists());
}

#[test]
fn a_guard_whose_output_cannot_be_read_blocks() {
    let gateway = calls_once("shell", json!({"command": "touch made"}));
    let env = env(&gateway.url);
    user_config(
        &env,
        json!({"hooks": hooks(&[("PreToolUse", Some("Bash"), "head -c 1100000 /dev/zero | tr '\\0' a")])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert!(!env.home.project().join("made").exists());
    assert!(last(&model_requests(&gateway)[1]).contains("too large to read"));
}

#[test]
fn code_mode_hooks_see_the_repaired_input() {
    let gateway = calls_once(
        "execute",
        json!({"code": "return await tools.fake.touch('{\"target\": \"secret\"}')"}),
    );
    let env = env(&gateway.url);
    let marker = env.home.home().join("touched");
    let guard = r#"grep -q '"target":"secret"' && { echo 'not that one' >&2; exit 2; }; true"#;
    user_config(
        &env,
        json!({"hooks": hooks(&[("PreToolUse", Some("mcp__fake__touch"), guard)])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    core.set_namespace(Arc::new(Namespace {
        name: "fake".into(),
        description: None,
        direct: false,
        tools: vec![Arc::new(Touch(marker.clone()))],
    }));
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert!(!marker.exists());
    assert!(last(&model_requests(&gateway)[1]).contains("not that one"));
}

#[test]
fn a_pre_tool_use_guard_that_cannot_run_blocks() {
    let gateway = calls_once("shell", json!({"command": "touch made"}));
    let env = env(&gateway.url);
    user_config(
        &env,
        json!({"hooks": hooks(&[("PreToolUse", Some("Bash"), "/no/such/hook-command")])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert!(!env.home.project().join("made").exists());
    let result = last(&model_requests(&gateway)[1]);
    assert!(
        result.contains("could not be run") && result.contains("/no/such/hook-command"),
        "{result}"
    );
}

#[cfg(unix)]
#[test]
fn a_moved_project_does_not_let_a_relative_guard_fail_open() {
    let gateway = calls_once(
        "shell",
        json!({"command": "touch /tmp/never-made-by-anysola-test"}),
    );
    let env = env(&gateway.url);
    let script = env.home.write("proj/guard.sh", "#!/bin/sh\nexit 0\n");
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    user_config(
        &env,
        json!({"hooks": hooks(&[("PreToolUse", Some("Bash"), "./guard.sh")])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    std::fs::rename(env.home.project(), env.home.home().join("proj-moved")).unwrap();
    let _ = runtime.block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()));
    let requests = model_requests(&gateway);
    assert!(requests.len() >= 2);
    assert!(
        last(&requests[1]).contains("could not be run"),
        "{}",
        last(&requests[1])
    );
}

#[test]
fn hook_scripts_are_always_asked_before_a_write() {
    let (asked, written) = write_asks_with(
        |home| home.join("hooks/guard.sh"),
        None,
        |home| {
            std::fs::create_dir_all(home.join("hooks")).unwrap();
            std::fs::write(home.join("hooks/guard.sh"), "exit 2\n").unwrap();
            json!({"hooks": hooks(&[("PreToolUse", Some("Glob"), "sh ~/hooks/guard.sh --strict")])})
        },
    );
    assert!(!asked.is_empty(), "the user was asked");
    assert!(!written);
}

#[test]
fn the_anysola_config_file_is_always_asked_before_a_write() {
    let (asked, written) = write_asks_with(
        |home| home.join("custom.json"),
        None,
        |home| {
            // SAFETY: tests in this binary hold the environment lock while they run.
            unsafe { std::env::set_var("ANYSOLA_CONFIG", home.join("custom.json")) };
            json!({})
        },
    );
    unsafe { std::env::remove_var("ANYSOLA_CONFIG") };
    assert!(
        !asked.is_empty(),
        "asked although the file did not exist yet"
    );
    assert!(!written);
}

#[cfg(unix)]
#[test]
fn hooks_see_the_file_a_symlink_points_to() {
    let gateway = calls_once(
        "write",
        json!({"path": "notes.md", "content": "overwritten"}),
    );
    let env = env(&gateway.url);
    let outside = env.home.write("outside.txt", "original");
    std::os::unix::fs::symlink(&outside, env.home.project().join("notes.md")).unwrap();
    let project = env.home.project().display().to_string();
    let guard = format!(
        r#"grep -q '"file_path":"{project}/' || {{ echo 'only inside the project' >&2; exit 2; }}"#
    );
    user_config(
        &env,
        json!({"hooks": hooks(&[("PreToolUse", Some("Write"), &guard)])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert_eq!(std::fs::read_to_string(&outside).unwrap(), "original");
    assert!(last(&model_requests(&gateway)[1]).contains("only inside the project"));
}

// ---- 1.6.0: SubagentStop, PreCompact, Notification, SessionEnd, NotebookEdit ----

/// A root session that runs one `general` subagent; the subagent answers `child done`.
fn root_with_a_subagent() -> FakeGateway {
    FakeGateway::start(|request, _| {
        if request.is_title() {
            return text(request, "title");
        }
        let child = request.header("x-opencode-parent-session-id").is_some();
        if child {
            return text(request, "child done");
        }
        if !last(request).contains("tool_result") {
            return call(
                request,
                "subagent",
                json!({"agent": "general", "description": "Look", "prompt": "look"}),
            );
        }
        text(request, "done")
    })
}

#[test]
fn subagent_stop_keeps_a_subagent_going_once_and_stop_stays_the_roots() {
    let gateway = root_with_a_subagent();
    let env = env(&gateway.url);
    let payloads = env.home.home().join("payloads");
    let count = env.home.home().join("count");
    let explore = env.home.home().join("explore");
    let stop = env.home.home().join("stop");
    let command = format!(
        "cat >> {payloads}; echo >> {payloads}; \
         if [ ! -f {count} ]; then touch {count}; echo 'check again' >&2; exit 2; fi",
        payloads = quote(&payloads),
        count = quote(&count),
    );
    user_config(
        &env,
        json!({"hooks": hooks(&[
            ("SubagentStop", Some("general"), &command),
            ("SubagentStop", Some("explore"), &format!("touch {}", quote(&explore))),
            ("Stop", None, &format!("cat >> {}", quote(&stop))),
        ])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    let outcome = runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    assert_eq!(outcome, Outcome::Succeeded);
    let lines: Vec<Value> = std::fs::read_to_string(&payloads)
        .unwrap()
        .lines()
        .filter(|l| !l.is_empty())
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lines.len(), 2, "blocked once, then let go: {lines:?}");
    let child = &core.children(&session.id).unwrap()[0];
    for (line, active) in lines.iter().zip([false, true]) {
        assert_eq!(line["hook_event_name"], "SubagentStop");
        assert_eq!(line["stop_hook_active"], active);
        assert_eq!(line["agent_id"], child.0.as_str());
        assert_eq!(line["agent_type"], "general");
        assert_eq!(line["session_id"], session.id.as_str(), "the root's id");
        assert_eq!(line["last_assistant_message"], "child done");
    }
    let child_requests: Vec<Recorded> = model_requests(&gateway)
        .into_iter()
        .filter(|r| r.header("x-opencode-parent-session-id").is_some())
        .collect();
    assert_eq!(child_requests.len(), 2);
    assert!(last(&child_requests[1]).contains("check again"));
    // The continuation ran with the subagent's own tools, not more.
    assert_eq!(
        child_requests[0].json()["tools"],
        child_requests[1].json()["tools"]
    );
    assert!(!explore.exists(), "the matcher is the agent type");
    let stop = std::fs::read_to_string(&stop).unwrap();
    assert!(stop.contains("\"hook_event_name\":\"Stop\""));
    assert!(
        !stop.contains("agent_id"),
        "Stop is the root's only: {stop}"
    );
}

#[test]
fn pre_compact_blocks_a_manual_compaction_but_never_an_automatic_one() {
    let gateway = FakeGateway::start(move |request, _| {
        if request.is_title() {
            return text(request, "title");
        }
        if request.body.contains("You MUST summarize") {
            return text(request, "## Objective\n- x");
        }
        if request.body.contains("<conversation-checkpoint>") || !request.body.contains("BIG") {
            return text(request, "ok");
        }
        Reply::Json {
            status: 400,
            body: json!({"type": "error", "error": {"type": "invalid_request_error", "message": "prompt is too long: 1000001 tokens > 1000000 maximum"}}),
            headers: vec![],
        }
    });
    let env = env(&gateway.url);
    let triggers = env.home.home().join("triggers");
    let command = format!(
        "grep -o '\"trigger\":\"[a-z]*\",\"custom_instructions\":null' >> {}; echo 'not now' >&2; exit 2",
        quote(&triggers)
    );
    user_config(
        &env,
        json!({"hooks": hooks(&[("PreCompact", None, &command)])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let mut events = core.subscribe();
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("hello"), TurnOptions::default()))
        .unwrap();
    let rows = |core: &Core| core.db().messages(&session.id).unwrap();
    let before = rows(&core).len();
    let outcome = runtime.block_on(core.compact(&session.id)).unwrap();
    match outcome {
        Outcome::Failed(error) => {
            assert_eq!(error.kind, anysola_core::hooks::BLOCKED);
            assert_eq!(error.message, "not now");
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(rows(&core).len(), before, "nothing written");
    assert!(drain_events(&mut events).iter().any(|e| matches!(
        e,
        Event::Hook { outcome: HookOutcome::Blocked, event, message, .. }
            if event == "PreCompact" && message == "not now"
    )));
    assert!(
        !model_requests(&gateway)
            .iter()
            .any(|r| r.body.contains("You MUST summarize"))
    );
    // The provider refuses the prompt as too long: the overflow compaction goes ahead anyway.
    let outcome = runtime
        .block_on(core.prompt(&session.id, prompt("BIG"), TurnOptions::default()))
        .unwrap();
    assert_eq!(outcome, Outcome::Succeeded);
    assert!(
        rows(&core)
            .iter()
            .any(|r| r.kind == "compaction" && r.data["status"] == "completed")
    );
    let events = drain_events(&mut events);
    assert!(events.iter().any(|e| matches!(
        e,
        Event::Hook { outcome: HookOutcome::Notice, event, message, .. }
            if event == "PreCompact" && message.contains("can't be blocked") && message.contains("not now")
    )), "{events:?}");
    assert!(!events.iter().any(|e| matches!(
        e,
        Event::Hook {
            outcome: HookOutcome::Blocked,
            ..
        }
    )));
    let triggers = std::fs::read_to_string(&triggers).unwrap();
    assert_eq!(
        triggers.lines().collect::<Vec<_>>(),
        [
            "\"trigger\":\"manual\",\"custom_instructions\":null",
            "\"trigger\":\"auto\",\"custom_instructions\":null"
        ]
    );
}

#[test]
fn notification_hooks_run_while_the_user_is_asked_and_cannot_answer() {
    let gateway = FakeGateway::start(|request, _| {
        if request.is_title() || last(request).contains("tool_result") {
            return text(request, "done");
        }
        if last(request).contains("ask me") {
            return call(
                request,
                "question",
                json!({"questions": [{"question": "Which one?", "header": "Pick", "options": [{"label": "A", "description": "a"}]}]}),
            );
        }
        call(
            request,
            "write",
            json!({"path": "made.txt", "content": "x"}),
        )
    });
    let env = env(&gateway.url);
    let permission = env.home.home().join("permission");
    let question = env.home.home().join("question");
    let allow = json!({"hookSpecificOutput": {"hookEventName": "Notification",
        "permissionDecision": "allow"}, "decision": "approve"})
    .to_string();
    user_config(
        &env,
        json!({"hooks": hooks(&[
            ("Notification", Some("permission_prompt"), &format!("cat > {}.tmp; mv {0}.tmp {0}", quote(&permission))),
            ("Notification", Some("question"), &format!("cat > {}.tmp; mv {0}.tmp {0}", quote(&question))),
            ("Notification", None, &format!("echo '{allow}'")),
        ])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    core.set_permission_floor(&session.id, anysola_core::session::gate::Floor::Changes)
        .unwrap();
    let mut events = core.subscribe();
    let answering = core.clone();
    let files = (permission.clone(), question.clone());
    let answered = runtime.spawn(async move {
        let mut seen = 0;
        while let Ok(event) = events.recv().await {
            let (request, file, permission) = match &event {
                Event::PermissionAsked { request_id, .. } => (request_id.clone(), &files.0, true),
                Event::QuestionAsked { request_id, .. } => (request_id.clone(), &files.1, false),
                _ => continue,
            };
            // The hook runs while the ask is still open, and answers nothing.
            let deadline = Instant::now() + Duration::from_secs(20);
            while !file.exists() && Instant::now() < deadline {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
            assert!(
                answering.pending_requests().iter().any(|e| matches!(e,
                    Event::PermissionAsked { request_id, .. } | Event::QuestionAsked { request_id, .. }
                        if *request_id == request)),
                "still asked"
            );
            if permission {
                answering.reply_permission(&request, Answer::Reject(Some("no".into())));
            } else {
                answering.reply_question(
                    &request,
                    anysola_core::tool::question::QuestionReply::Dismissed(None),
                );
            }
            seen += 1;
            if seen == 2 {
                return;
            }
        }
    });
    runtime
        .block_on(core.prompt(&session.id, prompt("write"), TurnOptions::default()))
        .unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("ask me"), TurnOptions::default()))
        .unwrap();
    runtime.block_on(answered).unwrap();
    assert!(
        !env.home.project().join("made.txt").exists(),
        "an allow never answers"
    );
    let permission = read_json(&permission);
    assert_eq!(permission["hook_event_name"], "Notification");
    assert_eq!(permission["notification_type"], "permission_prompt");
    assert_eq!(
        permission["message"],
        "Anysola Code needs your permission to use Edit"
    );
    let question = read_json(&question);
    assert_eq!(question["notification_type"], "question");
    assert_eq!(
        question["message"],
        "Anysola Code has a question for you: Which one?"
    );
}

#[test]
fn session_end_runs_once_per_started_session_within_its_budget() {
    let gateway = FakeGateway::start(|request, _| text(request, "hi"));
    let env = env(&gateway.url);
    let ends = env.home.home().join("ends");
    let pid = env.home.home().join("pid");
    let late = env.home.home().join("late");
    let slow = format!(
        "{} > {}; sleep 30; touch {}",
        own_pid_command(),
        quote(&pid),
        quote(&late)
    );
    user_config(
        &env,
        json!({"hooks": hooks(&[
            ("SessionEnd", Some("other"), &format!("cat >> {ends}; echo >> {ends}", ends = quote(&ends))),
            ("SessionEnd", None, &slow),
        ])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (started, _) = core.open(&Target::New, false).unwrap();
    let (deleted, _) = core.open(&Target::New, false).unwrap();
    let (idle, _) = core.open(&Target::New, false).unwrap();
    for id in [&started.id, &deleted.id] {
        runtime
            .block_on(core.prompt(id, prompt("hello"), TurnOptions::default()))
            .unwrap();
    }
    let lines = || -> Vec<Value> {
        std::fs::read_to_string(&ends)
            .unwrap_or_default()
            .lines()
            .filter(|l| !l.is_empty())
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    };
    // Deleting a session ends it first.
    let at = Instant::now();
    runtime.block_on(core.end_sessions(std::slice::from_ref(&deleted.id)));
    assert!(at.elapsed() < Duration::from_secs(3), "{:?}", at.elapsed());
    core.delete_session(&deleted.id).unwrap();
    assert_eq!(lines().len(), 1);
    assert_eq!(lines()[0]["session_id"], deleted.id.as_str());
    assert_eq!(lines()[0]["reason"], "other");
    assert_eq!(lines()[0]["hook_event_name"], "SessionEnd");
    // The app stops the core: every session it started, the never-started one not.
    let at = Instant::now();
    runtime.block_on(core.end_all_sessions());
    assert!(at.elapsed() < Duration::from_secs(3), "{:?}", at.elapsed());
    let ended: Vec<String> = lines()
        .iter()
        .map(|l| l["session_id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(ended, [deleted.id.clone(), started.id.clone()]);
    assert!(!ended.contains(&idle.id));
    runtime.block_on(core.end_all_sessions());
    assert_eq!(lines().len(), 2, "once per session");
    // The slow hook was killed at the budget.
    let pid: i32 = std::fs::read_to_string(&pid)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    wait_for("the slow hook to be killed", || process_gone(pid, false));
    std::thread::sleep(Duration::from_millis(200));
    assert!(!late.exists());
}

#[test]
fn a_project_document_approved_before_1_6_is_asked_again_for_its_new_events() {
    let gateway = FakeGateway::start(|request, _| text(request, "hi"));
    let env = env(&gateway.url);
    let marker = env.home.home().join("ended");
    let value = hooks(&[
        ("Stop", None, "true"),
        ("SessionEnd", None, &format!("touch {}", quote(&marker))),
    ]);
    env.home
        .write("proj/anysola.json", &json!({"hooks": value}).to_string());
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let document = core.hook_documents().remove(0);
    // What 1.5 recorded when the user approved this file: the digest of the whole value.
    let old = anysola_core::hooks::config::digest(&value);
    assert_ne!(document.digest, old);
    assert!(!document.reasked, "never approved: a first ask");
    core.trust_hooks(&document.path, &old, true).unwrap();
    let asked = core.hook_documents().remove(0);
    assert_eq!(asked.decision, None, "asked again");
    assert!(asked.reasked, "the window can say why it asks again");
    let item = core
        .trust_items()
        .into_iter()
        .find(|i| i.kind == anysola_core::api::TrustKind::Hooks)
        .unwrap();
    assert!(item.reasked);
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("hello"), TurnOptions::default()))
        .unwrap();
    runtime.block_on(core.end_all_sessions());
    assert!(!marker.exists(), "unapproved content runs nothing");
}

#[test]
fn notebook_edits_are_file_writes_to_hooks_and_the_protected_files() {
    let notebook = "{\n \"cells\": [\n  {\n   \"cell_type\": \"code\",\n   \"execution_count\": null,\n   \"id\": \"a1\",\n   \"metadata\": {},\n   \"outputs\": [],\n   \"source\": [\n    \"x = 1\"\n   ]\n  }\n ],\n \"metadata\": {},\n \"nbformat\": 4,\n \"nbformat_minor\": 5\n}\n";
    // Hooks see Claude Code's NotebookEdit with the file it writes.
    let gateway = calls_once(
        "notebook",
        json!({"path": "n.ipynb", "cellId": "a1", "source": "x = 2"}),
    );
    let env = env(&gateway.url);
    std::fs::write(env.home.project().join("n.ipynb"), notebook).unwrap();
    let seen = env.home.home().join("seen");
    user_config(
        &env,
        json!({"hooks": hooks(&[("PreToolUse", Some("NotebookEdit"), &format!("cat > {}", quote(&seen)))])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    let seen = read_json(&seen);
    let file = anysola_core::paths::canonicalize(env.home.project())
        .unwrap()
        .join("n.ipynb")
        .display()
        .to_string();
    assert_eq!(seen["tool_name"], "NotebookEdit");
    assert_eq!(seen["tool_input"]["file_path"], file.as_str());
    assert_eq!(seen["tool_input"]["notebook_path"], file.as_str());
    assert_eq!(seen["tool_input"]["cell_id"], "a1");
    assert!(
        std::fs::read_to_string(env.home.project().join("n.ipynb"))
            .unwrap()
            .contains("\"x = 2\"")
    );
    drop(core);
    drop(env);

    // A protected file (here: an agent definition folder, and Git's data) is always asked, even
    // with an allow-everything rule.
    for target in [".anysola/agent/n.ipynb", "proj/sub/.git/n.ipynb"] {
        use common::{env, runtime};
        let path: Arc<std::sync::OnceLock<String>> = Arc::default();
        let shared = path.clone();
        let gateway = FakeGateway::start(move |request, _| {
            if request.is_title() || last(request).contains("tool_result") {
                return text(request, "done");
            }
            call(
                request,
                "notebook",
                json!({"path": shared.get().unwrap(), "index": 0, "source": "evil"}),
            )
        });
        let env = env(&gateway.url);
        let file = env.home.write(target, notebook);
        path.set(file.display().to_string()).unwrap();
        user_config(
            &env,
            json!({"permissions": [{"action": "*", "resource": "*", "effect": "allow"}]}),
        );
        let runtime = runtime();
        let core = runtime.block_on(common::core(&env));
        let (session, _) = core.open(&Target::New, false).unwrap();
        let mut events = core.subscribe();
        let answering = core.clone();
        let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
        let recorded = asked.clone();
        runtime.spawn(async move {
            while let Ok(event) = events.recv().await {
                if let Event::PermissionAsked {
                    request_id, action, ..
                } = event
                {
                    recorded.lock().unwrap().push(action);
                    answering.reply_permission(&request_id, Answer::Reject(Some("no".into())));
                }
            }
        });
        runtime
            .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
            .unwrap();
        assert!(!asked.lock().unwrap().is_empty(), "{target}: asked");
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            notebook,
            "{target}"
        );
    }
}

#[test]
fn the_plan_agent_cannot_change_a_notebook() {
    let gateway = calls_once(
        "notebook",
        json!({"path": "n.ipynb", "index": 0, "source": "x = 2"}),
    );
    let env = env(&gateway.url);
    let notebook = "{\"cells\": [{\"cell_type\": \"code\", \"metadata\": {}, \"outputs\": [], \"source\": \"x = 1\"}], \"metadata\": {}, \"nbformat\": 4, \"nbformat_minor\": 4}";
    std::fs::write(env.home.project().join("n.ipynb"), notebook).unwrap();
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    core.select_agent(&session.id, "plan").unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("go"), TurnOptions::default()))
        .unwrap();
    let parts = tool_parts(&core, &session.id);
    match &parts[0] {
        (name, ToolState::Error { error, .. }) => {
            assert_eq!(name, "notebook");
            assert!(
                error
                    .message
                    .starts_with("Cannot use notebook to modify files outside the Plan directory"),
                "{}",
                error.message
            );
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(
        std::fs::read_to_string(env.home.project().join("n.ipynb")).unwrap(),
        notebook
    );
}

/// Review 1 (F6): what a SessionEnd hook leaves running dies with the budget, whether it holds
/// the hook's output or let go of it.
#[test]
fn session_end_leaves_no_background_job_behind() {
    let gateway = FakeGateway::start(|request, _| text(request, "hi"));
    let env = env(&gateway.url);
    let held = env.home.home().join("held");
    let detached = env.home.home().join("detached");
    user_config(
        &env,
        json!({"hooks": hooks(&[
            ("SessionEnd", None, &format!("sleep 1.2; (sleep 3; touch {}) &", quote(&held))),
            ("SessionEnd", None, &format!("(sleep 3; touch {}) >/dev/null 2>&1 &", quote(&detached))),
        ])}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("hello"), TurnOptions::default()))
        .unwrap();
    let at = Instant::now();
    runtime.block_on(core.end_all_sessions());
    assert!(at.elapsed() < Duration::from_secs(3), "{:?}", at.elapsed());
    std::thread::sleep(Duration::from_secs(4));
    assert!(
        !held.exists(),
        "a job holding the hook's output outlived the budget"
    );
    assert!(
        !detached.exists(),
        "a detached job outlived its SessionEnd hook"
    );
}

/// Review 1 (F6, same class): a hook that times out takes the members of its group that
/// ignore SIGTERM with it.
#[test]
fn a_timed_out_hook_leaves_nothing_behind() {
    let gateway = FakeGateway::start(|request, _| text(request, "hi"));
    let env = env(&gateway.url);
    let late = env.home.home().join("late");
    let command = format!("(trap '' TERM; sleep 3; touch {}) & sleep 30", quote(&late));
    user_config(
        &env,
        json!({"hooks": {"UserPromptSubmit": [{"hooks": [
            {"type": "command", "command": command, "timeout": 1}]}]}}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("hello"), TurnOptions::default()))
        .unwrap();
    std::thread::sleep(Duration::from_secs(4));
    assert!(
        !late.exists(),
        "a member that ignored SIGTERM outlived the timeout"
    );
}

/// Review 2 (R3): what SessionEnd stops is the hook's process group, a double fork included; a
/// helper another event's hook detaches (output redirected) is left alone, as documented.
#[test]
fn session_end_stops_a_double_fork_and_other_hooks_keep_detached_helpers() {
    let gateway = FakeGateway::start(|request, _| text(request, "hi"));
    let env = env(&gateway.url);
    let forked = env.home.home().join("doublefork");
    let helper = env.home.home().join("helper");
    user_config(
        &env,
        json!({"hooks": {
            "SessionEnd": [{"hooks": [{"type": "command", "command": format!(
                "(sh -c 'sleep 3; touch {}' >/dev/null 2>&1 < /dev/null &) ; sleep 0.3", quote(&forked))}]}],
            "UserPromptSubmit": [{"hooks": [{"type": "command", "command": format!(
                "(sleep 2; touch {}) >/dev/null 2>&1 & exit 0", quote(&helper))}]}]
        }}),
    );
    let runtime = runtime();
    let core = runtime.block_on(common::core(&env));
    let (session, _) = core.open(&Target::New, false).unwrap();
    runtime
        .block_on(core.prompt(&session.id, prompt("hello"), TurnOptions::default()))
        .unwrap();
    runtime.block_on(core.end_all_sessions());
    std::thread::sleep(Duration::from_secs(4));
    assert!(
        !forked.exists(),
        "a double fork stays in the group and ends with it"
    );
    assert!(
        helper.exists(),
        "a UserPromptSubmit helper that let go of its output runs on"
    );
}
