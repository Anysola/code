//! The host's end of `vscode/PROTOCOL.md`: `Builder`, `App`, `AppHandle`, and the clients.
//!
//! Serve mode (default): one shared host; any number of clients (VS Code windows) connect to
//! the endpoint and say hello with the token of `host.json`. Results go to the client that
//! invoked, events to all (one ordered fan-out into a queue and a writer task per client),
//! host requests to the client whose invoke is running. `--stdio`: the one client is the
//! process's own stdin/stdout, no hello.

use std::any::{Any, TypeId};
use std::cell::Cell;
use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc::UnboundedSender;
use tokio_util::sync::CancellationToken;

use crate::__private::{Dispatcher, Handlers};
use crate::endpoint::{self, Listener, Reader, Writer};
use crate::plugin::Plugin;
use crate::{
    async_runtime, stdio, Context, Emitter, Error, Manager, PackageInfo, Result, StateMap, Window,
    WindowEvent,
};

/// How `request_first` treats one answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rank {
    Win,
    Hold,
    Ignore,
}

/// A client whose queue holds more than this is dropped: it does not read.
const QUEUE_LIMIT: usize = 64 * 1024 * 1024;
const HELLO_WAIT: Duration = Duration::from_secs(5);
/// A hello is a short line; an unauthenticated peer gets no more room than this.
const HELLO_MAX: u64 = 4096;
/// A serve-mode host with no client for this long exits (counted from its start too).
const IDLE_EXIT: Duration = Duration::from_secs(30);

tokio::task_local! {
    /// The client whose invoke this task works for.
    static CLIENT: u64;
}

thread_local! {
    /// The same for a blocking thread (`spawn_blocking` carries it over).
    static BLOCKING: Cell<Option<u64>> = const { Cell::new(None) };
}

pub(crate) fn current_client() -> Option<u64> {
    BLOCKING
        .with(Cell::get)
        .or_else(|| CLIENT.try_with(|c| *c).ok())
}

/// Runs `work` (on this thread) as the client's.
pub(crate) fn with_client<R>(client: Option<u64>, work: impl FnOnce() -> R) -> R {
    struct Restore(Option<u64>);
    impl Drop for Restore {
        fn drop(&mut self) {
            BLOCKING.with(|c| c.set(self.0));
        }
    }
    let _restore = Restore(BLOCKING.with(|c| c.replace(client)));
    work()
}

pub(crate) async fn scoped<F: Future>(client: Option<u64>, future: F) -> F::Output {
    match client {
        Some(client) => CLIENT.scope(client, future).await,
        None => future.await,
    }
}

type Answer = std::result::Result<Value, String>;
type Waiting = Box<dyn FnOnce(Answer) + Send>;

struct Client {
    out: UnboundedSender<String>,
    /// Bytes queued and not yet written.
    queued: Arc<AtomicUsize>,
    kill: CancellationToken,
}

impl Client {
    fn push(&self, line: String) {
        if self.kill.is_cancelled() {
            return;
        }
        let size = line.len() + 1;
        if self.queued.fetch_add(size, Ordering::Relaxed) + size > QUEUE_LIMIT {
            eprintln!("host: dropping a client that does not read");
            self.kill.cancel();
            return;
        }
        let _ = self.out.send(line);
    }

    fn live(&self) -> bool {
        !self.kill.is_cancelled()
    }
}

#[derive(Default)]
struct Registry {
    clients: BTreeMap<u64, Client>,
    next: u64,
    /// Since when there is no client (serve mode).
    empty_since: Option<Instant>,
}

struct Inner {
    states: StateMap,
    handlers: OnceLock<HashMap<&'static str, Dispatcher>>,
    registry: Mutex<Registry>,
    /// The client that sent the latest message (0: none yet).
    latest: AtomicU64,
    /// Request id -> (client it went to, what to do with the answer).
    waiting: Mutex<HashMap<u64, (u64, Waiting)>>,
    next_request: AtomicU64,
    exit: Sender<i32>,
    /// Terminal id -> the client that opened it: only that client may use it, and it is closed
    /// when that client goes away.
    terminals: Mutex<HashMap<String, u64>>,
}

/// Cheap to clone; every clone is the same app.
#[derive(Clone)]
pub struct AppHandle {
    inner: Arc<Inner>,
}

impl Manager for AppHandle {
    fn app_handle(&self) -> &AppHandle {
        self
    }
}

impl Emitter for AppHandle {
    fn emit<S: Serialize + Clone>(&self, event: &str, payload: S) -> Result<()> {
        let payload = serde_json::to_value(payload).map_err(|e| Error::new(e.to_string()))?;
        self.broadcast(&json!({"event": event, "payload": payload}));
        Ok(())
    }
}

impl AppHandle {
    pub(crate) fn managed<T: Send + Sync + 'static>(&self) -> Option<&'static T> {
        let states = self.inner.states.lock().unwrap_or_else(|e| e.into_inner());
        states
            .get(&TypeId::of::<T>())
            .and_then(|state| state.downcast_ref::<T>())
    }

    pub fn package_info(&self) -> &'static PackageInfo {
        crate::package_info()
    }

    fn registry(&self) -> std::sync::MutexGuard<'_, Registry> {
        self.inner
            .registry
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    /// Ends the app: every client is told, the exit handler runs, the process exits.
    pub fn exit(&self, code: i32) {
        let id = self.inner.next_request.fetch_add(1, Ordering::Relaxed) + 1;
        self.broadcast(&json!({"req": id, "kind": "exit", "args": {"code": code}}));
        let _ = self.inner.exit.send(code);
    }

    /// There is no other process to start: the extension restarts the host when it needs one.
    pub fn restart(&self) -> ! {
        self.exit(0);
        loop {
            std::thread::park();
        }
    }

    /// The updater plugin's hook; nothing to clean up that `RunEvent::Exit` does not.
    pub fn cleanup_before_exit(&self) {}

    /// One line to every client, in the same order for all.
    pub fn broadcast(&self, message: &Value) {
        if let Ok(line) = serde_json::to_string(message) {
            // One line the queue can never hold: dropped (and logged), not a reason to
            // disconnect every window.
            if line.len() + 1 > QUEUE_LIMIT {
                eprintln!(
                    "host: an event of {} bytes is too large to send",
                    line.len()
                );
                return;
            }
            let registry = self.registry();
            for client in registry.clients.values() {
                client.push(line.clone());
            }
        }
    }

    /// One line to one client.
    fn send_to(&self, client: u64, message: &Value) {
        if let Ok(mut line) = serde_json::to_string(message) {
            // A single answer that could never fit in the queue is refused to that command, not
            // paid for with the client's connection (and its other windows' work).
            if line.len() + 1 > QUEUE_LIMIT {
                eprintln!(
                    "host: an answer of {} bytes is too large to send",
                    line.len()
                );
                match message.get("id") {
                    Some(id) => {
                        line = json!({"id": id, "err": "The answer was too large."}).to_string()
                    }
                    None => return,
                }
            }
            if let Some(client) = self.registry().clients.get(&client) {
                client.push(line);
            }
        }
    }

    /// The client a request goes to: the one whose invoke runs, else the one that spoke last,
    /// else any.
    fn route(registry: &Registry, latest: u64) -> Option<u64> {
        let live = |id: u64| registry.clients.get(&id).is_some_and(Client::live);
        current_client()
            .filter(|id| live(*id))
            .or(Some(latest).filter(|id| live(*id)))
            .or_else(|| {
                registry
                    .clients
                    .iter()
                    .find(|(_, c)| c.live())
                    .map(|(id, _)| *id)
            })
    }

    /// Asks VS Code for something (a request of the protocol); `done` gets the answer on the
    /// thread that reads the extension's lines, or `Err` when there is no client (at once) or
    /// the client goes away first.
    pub fn request(&self, kind: &str, args: Value, done: impl FnOnce(Answer) + Send + 'static) {
        let id = self.inner.next_request.fetch_add(1, Ordering::Relaxed) + 1;
        let line = json!({"req": id, "kind": kind, "args": args}).to_string();
        let registry = self.registry();
        let Some(client) = Self::route(&registry, self.inner.latest.load(Ordering::Relaxed)) else {
            drop(registry);
            done(Err("no VS Code window is connected".into()));
            return;
        };
        self.inner
            .waiting
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, (client, Box::new(done)));
        registry.clients[&client].push(line);
    }

    /// Asks EVERY live client the same thing. `rank` sorts each `ok` answer: `Win` is returned at
    /// once, `Hold` is kept until every client has answered or `limit` has passed (a later `Win` beats
    /// it; the first held one is returned only when EVERY client has answered), `Ignore` (and an
    /// error, or a client that left) counts for nothing. `None` when nothing was held or won, and
    /// at the deadline while any client still owes an answer: silence is never an answer. What
    /// still waits at the end, or when this future is dropped (a cancelled tool call), is removed
    /// from `waiting`, so nothing stays there. No client: `None` at once.
    pub async fn request_first(
        &self,
        kind: &str,
        args: Value,
        limit: Duration,
        rank: impl Fn(&Value) -> Rank,
    ) -> Option<Value> {
        /// Takes the request ids out of `waiting` however the future ends.
        struct Forget<'a>(&'a Inner, Vec<u64>);
        impl Drop for Forget<'_> {
            fn drop(&mut self) {
                let mut waiting = self.0.waiting.lock().unwrap_or_else(|e| e.into_inner());
                for id in &self.1 {
                    waiting.remove(id);
                }
            }
        }
        let (answers, mut received) = tokio::sync::mpsc::unbounded_channel::<Answer>();
        let mut forget = Forget(&self.inner, Vec::new());
        {
            let registry = self.registry();
            let mut waiting = self.inner.waiting.lock().unwrap_or_else(|e| e.into_inner());
            for (client, entry) in registry.clients.iter().filter(|(_, c)| c.live()) {
                let id = self.inner.next_request.fetch_add(1, Ordering::Relaxed) + 1;
                let line = json!({"req": id, "kind": kind, "args": &args}).to_string();
                let answers = answers.clone();
                waiting.insert(
                    id,
                    (
                        *client,
                        Box::new(move |answer| {
                            let _ = answers.send(answer);
                        }),
                    ),
                );
                forget.1.push(id);
                entry.push(line);
            }
        }
        // Only the waiting entries hold senders now: when the last is gone, `recv` ends.
        drop(answers);
        let deadline = tokio::time::Instant::now() + limit;
        let mut held = None;
        loop {
            match tokio::time::timeout_at(deadline, received.recv()).await {
                // Every client answered (the channel closed): a held answer stands.
                Ok(None) => return held,
                // Some client still owes an answer at the deadline: nothing is trusted, a held
                // Clean included (that window may have had problems).
                Err(_) => return None,
                Ok(Some(Ok(value))) => match rank(&value) {
                    Rank::Win => return Some(value),
                    Rank::Hold => {
                        held.get_or_insert(value);
                    }
                    Rank::Ignore => {}
                },
                Ok(Some(Err(_))) => {}
            }
        }
    }

    /// `request`, as a future.
    pub async fn request_async(&self, kind: &str, args: Value) -> Answer {
        let (sender, answer) = tokio::sync::oneshot::channel();
        self.request(kind, args, move |result| {
            let _ = sender.send(result);
        });
        answer
            .await
            .unwrap_or_else(|_| Err("VS Code did not answer".into()))
    }

    /// `request`, waiting for the answer: for the blocking calls of the plugins. A runtime
    /// worker that waits is handed over, so the others keep running.
    pub fn request_wait(&self, kind: &str, args: Value) -> Answer {
        let wait = || {
            let (sender, answer) = std::sync::mpsc::channel();
            self.request(kind, args, move |result| {
                let _ = sender.send(result);
            });
            answer
                .recv()
                .unwrap_or_else(|_| Err("VS Code did not answer".into()))
        };
        if tokio::runtime::Handle::try_current().is_ok() {
            tokio::task::block_in_place(wait)
        } else {
            wait()
        }
    }

    /// Everything queued is written (or `limit` has passed).
    fn flush(&self, limit: Duration) {
        let end = Instant::now() + limit;
        loop {
            let pending = self
                .registry()
                .clients
                .values()
                .any(|c| c.live() && c.queued.load(Ordering::Relaxed) > 0);
            if !pending || Instant::now() >= end {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// An answer from `client`; one from another client than the request went to is ignored.
    fn resolve(&self, client: u64, id: u64, answer: Answer) {
        let mut waiting = self.inner.waiting.lock().unwrap_or_else(|e| e.into_inner());
        if waiting.get(&id).is_some_and(|(to, _)| *to == client) {
            let done = waiting.remove(&id).map(|(_, done)| done);
            drop(waiting);
            if let Some(done) = done {
                done(answer);
            }
        }
    }

    /// A client is gone: what waits for it is told so; the host may now be idle.
    fn disconnect(&self, client: u64) {
        {
            let mut registry = self.registry();
            registry.clients.remove(&client);
            if registry.clients.is_empty() && stdio::serving() {
                registry.empty_since = Some(Instant::now());
            }
        }
        let gone: Vec<_> = {
            let mut waiting = self.inner.waiting.lock().unwrap_or_else(|e| e.into_inner());
            let ids: Vec<u64> = waiting
                .iter()
                .filter(|(_, (to, _))| *to == client)
                .map(|(id, _)| *id)
                .collect();
            ids.into_iter()
                .filter_map(|id| waiting.remove(&id))
                .collect()
        };
        for (_, done) in gone {
            done(Err("the VS Code window closed".into()));
        }
        self.close_terminals_of(client);
        if !stdio::serving() {
            // `--stdio`: its one client closing is the window closing.
            let _ = self.inner.exit.send(0);
        }
    }

    fn terminals(&self) -> std::sync::MutexGuard<'_, HashMap<String, u64>> {
        self.inner
            .terminals
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    /// The window left: the shells it opened end with it (through the shell's own
    /// `terminal_close`, as the window would have).
    fn close_terminals_of(&self, client: u64) {
        let ids: Vec<String> = {
            let mut terminals = self.terminals();
            let ids = terminals
                .iter()
                .filter(|(_, owner)| **owner == client)
                .map(|(id, _)| id.clone())
                .collect::<Vec<_>>();
            for id in &ids {
                terminals.remove(id);
            }
            ids
        };
        let Some(close) = self
            .inner
            .handlers
            .get()
            .and_then(|h| h.get("terminal_close"))
            .copied()
        else {
            return;
        };
        for id in ids {
            let handle = self.clone();
            async_runtime::runtime().spawn(async move {
                let _ = close(handle, json!({"id": id})).await;
            });
        }
    }

    /// One line from a client: an invoke, or the answer to a request.
    fn line(&self, client: u64, text: &str) {
        let Ok(message) = serde_json::from_str::<Value>(text) else {
            eprintln!("host: ignoring a line that is not JSON");
            return;
        };
        if let Some(id) = message.get("re").and_then(Value::as_u64) {
            let answer = match message.get("err") {
                Some(error) => Err(error
                    .as_str()
                    .map_or_else(|| error.to_string(), str::to_string)),
                None => Ok(message.get("ok").cloned().unwrap_or(Value::Null)),
            };
            self.resolve(client, id, answer);
            return;
        }
        let Some(command) = message.get("cmd").and_then(Value::as_str) else {
            eprintln!("host: ignoring a line that is neither an invoke nor an answer");
            return;
        };
        let id = message.get("id").cloned().unwrap_or(Value::Null);
        let args = message.get("args").cloned().unwrap_or(Value::Null);
        let command = command.to_string();
        let command_name = command.clone();
        let handle = self.clone();
        // A terminal belongs to the client that opened it.
        let terminal_id = args.get("id").and_then(Value::as_str).map(str::to_string);
        if matches!(
            command.as_str(),
            "terminal_write" | "terminal_resize" | "terminal_ack" | "terminal_close"
        ) {
            let mine = terminal_id
                .as_deref()
                .is_some_and(|t| self.terminals().get(t) == Some(&client));
            if !mine {
                self.send_to(client, &json!({"id": id, "err": "No such terminal."}));
                return;
            }
        }
        if command == "terminal_close_all" {
            // Every terminal of THIS window; the other windows keep theirs.
            self.close_terminals_of(client);
            self.send_to(client, &json!({"id": id, "ok": null}));
            return;
        }
        let work = async move {
            let reply = match handle
                .inner
                .handlers
                .get()
                .and_then(|h| h.get(command.as_str()))
            {
                None => json!({"id": id, "err": format!("unknown command: {command}")}),
                Some(dispatch) => {
                    let dispatch = *dispatch;
                    let worker = handle.clone();
                    // Its own task (it inherits the client): a panic (a missing state, a bug)
                    // answers `err` and nothing else.
                    match async_runtime::spawn(async move { dispatch(worker, args).await }).await {
                        Ok(Ok(ok)) => {
                            if command == "terminal_open" {
                                if let Some(opened) = ok.get("id").and_then(Value::as_str) {
                                    handle.terminals().insert(opened.to_string(), client);
                                }
                            } else if command == "terminal_close" {
                                if let Some(closed) = &terminal_id {
                                    handle.terminals().remove(closed);
                                }
                            }
                            json!({"id": id, "ok": ok})
                        }
                        Ok(Err(err)) => json!({"id": id, "err": err}),
                        Err(_) => json!({"id": id, "err": "the command panicked"}),
                    }
                }
            };
            handle.send_to(client, &reply);
            // After the answer, so the invoking window sees its result first. Every window
            // (this one too) re-reads what changed.
            if reply.get("err").is_none() {
                if let Some(event) = changed_event(&command_name, &reply) {
                    handle.broadcast(&json!({"event": event}));
                }
            }
        };
        async_runtime::runtime().spawn(scoped(Some(client), work));
    }
}

/// The event every client gets after a command that changed what all windows show: the
/// sessions' names or existence, or who is signed in or which packs they hold (PROTOCOL.md). A sign-in that was
/// cancelled (`signedIn: false`) changed nothing.
fn changed_event(command: &str, reply: &Value) -> Option<&'static str> {
    match command {
        "rename_session" | "delete_session" | "delete_all_sessions" => Some("sessionsChanged"),
        "logout" => Some("authChanged"),
        "login_wait" | "pack_login" => {
            (reply["ok"]["signedIn"] == json!(true)).then_some("authChanged")
        }
        "pack_add" => Some("authChanged"),
        _ => None,
    }
}

/// This protocol's number: in `host.json`, the hello, the challenge and `ready`.
pub const PROTOCOL: u64 = 2;

/// What a proof is computed over: who proves (`host` or `client`), then the other side's nonce.
/// The token itself never goes over the connection, so an endpoint that is not ours (a stale
/// name re-created by someone else) learns nothing it could prove with.
fn proof(token: &str, who: &str, nonce: &str) -> String {
    endpoint::hmac_sha256_hex(token.as_bytes(), format!("{who}:{nonce}").as_bytes())
}

fn is_nonce(nonce: &str) -> bool {
    nonce.len() == 64 && nonce.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The client's nonce from its hello `{"hello":{"protocol":2,"nonce":"<64 hex>"}}`.
fn hello_nonce(line: &[u8]) -> Option<String> {
    let message = serde_json::from_slice::<Value>(line).ok()?;
    let hello = &message["hello"];
    let nonce = hello["nonce"].as_str()?;
    (hello["protocol"] == PROTOCOL && is_nonce(nonce)).then(|| nonce.to_string())
}

/// Whether `{"auth":{"proof":"<hex>"}}` proves the client knows the token, over our nonce.
fn auth_ok(line: &[u8], token: &str, nonce: &str) -> bool {
    serde_json::from_slice::<Value>(line)
        .ok()
        .and_then(|m| m["auth"]["proof"].as_str().map(str::to_owned))
        .is_some_and(|given| endpoint::same_token(&given, &proof(token, "client", nonce)))
}

/// One line of the handshake: at most [`HELLO_MAX`] bytes, within [`HELLO_WAIT`].
async fn handshake_line(reader: &mut BufReader<Reader>) -> Option<Vec<u8>> {
    let mut line = Vec::new();
    let read = tokio::time::timeout(
        HELLO_WAIT,
        (&mut *reader).take(HELLO_MAX).read_until(b'\n', &mut line),
    )
    .await;
    (matches!(read, Ok(Ok(n)) if n > 0) && line.last() == Some(&b'\n')).then_some(line)
}

/// The handshake of `vscode/PROTOCOL.md`: hello (client nonce) → challenge (host proof + host
/// nonce) → auth (client proof). True once both sides have shown they know the token.
async fn handshake(reader: &mut BufReader<Reader>, writer: &mut Writer, token: &str) -> bool {
    let Some(hello) = handshake_line(reader).await else {
        return false;
    };
    let Some(theirs) = hello_nonce(&hello) else {
        return false;
    };
    let Ok(ours) = endpoint::random_hex(32) else {
        return false;
    };
    let challenge = json!({"event": "challenge", "payload": {
        "protocol": PROTOCOL,
        "proof": proof(token, "host", &theirs),
        "nonce": ours,
    }});
    let mut bytes = challenge.to_string().into_bytes();
    bytes.push(b'\n');
    let sent = tokio::time::timeout(HELLO_WAIT, async {
        writer.write_all(&bytes).await?;
        writer.flush().await
    })
    .await;
    if !matches!(sent, Ok(Ok(()))) {
        return false;
    }
    let Some(auth) = handshake_line(reader).await else {
        return false;
    };
    auth_ok(&auth, token, &ours)
}

/// One client, from its hello to its end.
async fn serve_client(handle: AppHandle, reader: Reader, writer: Writer, token: Option<Arc<str>>) {
    let mut reader = BufReader::new(reader);
    let mut writer = writer;
    if let Some(token) = token {
        if !handshake(&mut reader, &mut writer, &token).await {
            return;
        }
    }
    let (out, mut queue) = tokio::sync::mpsc::unbounded_channel::<String>();
    let queued = Arc::new(AtomicUsize::new(0));
    let kill = CancellationToken::new();
    let id = {
        let mut registry = handle.registry();
        registry.next += 1;
        let id = registry.next;
        let client = Client {
            out,
            queued: queued.clone(),
            kill: kill.clone(),
        };
        // `ready` is the first thing it gets, before any event.
        let payload = json!({"version": anysola_core::version::VERSION, "protocol": PROTOCOL});
        client.push(json!({"event": "ready", "payload": payload}).to_string());
        registry.clients.insert(id, client);
        registry.empty_since = None;
        id
    };
    handle.inner.latest.store(id, Ordering::Relaxed);

    let writing = kill.clone();
    let write_task = async_runtime::runtime().spawn(async move {
        loop {
            let line = tokio::select! {
                () = writing.cancelled() => break,
                next = queue.recv() => match next { Some(line) => line, None => break },
            };
            let size = line.len() + 1;
            let mut bytes = line.into_bytes();
            bytes.push(b'\n');
            let written = tokio::select! {
                () = writing.cancelled() => break,
                written = async { writer.write_all(&bytes).await?; writer.flush().await } => written,
            };
            queued.fetch_sub(size, Ordering::Relaxed);
            if written.is_err() {
                break;
            }
        }
        writing.cancel();
    });

    let mut raw = Vec::new();
    loop {
        raw.clear();
        let read = tokio::select! {
            () = kill.cancelled() => break,
            read = reader.read_until(b'\n', &mut raw) => read,
        };
        match read {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let text = String::from_utf8_lossy(&raw);
                let text = text.trim();
                if !text.is_empty() {
                    handle.inner.latest.store(id, Ordering::Relaxed);
                    handle.line(id, text);
                }
            }
        }
    }
    kill.cancel();
    let _ = write_task.await;
    handle.disconnect(id);
}

pub enum RunEvent {
    Ready,
    Exit,
}

type Setup =
    Box<dyn FnOnce(&mut App) -> std::result::Result<(), Box<dyn std::error::Error>> + Send>;
type OnWindowEvent = Box<dyn Fn(&Window, &WindowEvent) + Send + Sync>;

#[derive(Default)]
pub struct Builder {
    states: Vec<(TypeId, &'static (dyn Any + Send + Sync))>,
    handlers: Vec<(&'static str, Dispatcher)>,
    setup: Option<Setup>,
    on_window_event: Option<OnWindowEvent>,
}

impl Builder {
    pub fn plugin<P: Plugin>(self, _plugin: P) -> Self {
        self
    }

    pub fn manage<T: Send + Sync + 'static>(mut self, state: T) -> Self {
        let state: &'static T = Box::leak(Box::new(state));
        self.states.push((TypeId::of::<T>(), state));
        self
    }

    /// Stored, never called: VS Code has no window of ours to close.
    pub fn on_window_event<F>(mut self, handler: F) -> Self
    where
        F: Fn(&Window, &WindowEvent) + Send + Sync + 'static,
    {
        self.on_window_event = Some(Box::new(handler));
        self
    }

    pub fn setup<F>(mut self, setup: F) -> Self
    where
        F: FnOnce(&mut App) -> std::result::Result<(), Box<dyn std::error::Error>> + Send + 'static,
    {
        self.setup = Some(Box::new(setup));
        self
    }

    pub fn invoke_handler(mut self, handlers: Handlers) -> Self {
        self.handlers = handlers;
        self
    }

    pub fn build(self, _context: Context) -> Result<App> {
        // Fail closed: never serve (or touch a database) without the start-up checks.
        if let Err(why) = stdio::verify() {
            eprintln!("host: refusing to start: {why}");
            std::process::exit(5);
        }
        let (exit, exit_requested) = std::sync::mpsc::channel();
        let registry = Registry {
            // A serve-mode host that nobody ever connects to ends 30 s after its start.
            empty_since: stdio::serving().then(Instant::now),
            ..Registry::default()
        };
        let inner = Arc::new(Inner {
            states: Mutex::new(self.states.into_iter().collect()),
            handlers: OnceLock::new(),
            registry: Mutex::new(registry),
            latest: AtomicU64::new(0),
            waiting: Mutex::new(HashMap::new()),
            next_request: AtomicU64::new(0),
            exit,
            terminals: Mutex::new(HashMap::new()),
        });
        let _ = inner.handlers.set(self.handlers.into_iter().collect());
        Ok(App {
            handle: AppHandle { inner },
            setup: self.setup,
            exit_requested,
            _on_window_event: self.on_window_event,
        })
    }
}

pub struct App {
    handle: AppHandle,
    setup: Option<Setup>,
    exit_requested: Receiver<i32>,
    _on_window_event: Option<OnWindowEvent>,
}

impl Manager for App {
    fn app_handle(&self) -> &AppHandle {
        &self.handle
    }
}

impl App {
    /// Runs the setup hook, opens the endpoint (or serves the process's stdio), serves the
    /// clients until the last has been gone for 30 s (`--stdio`: until its stdin closes) or the
    /// app exits, runs the exit handler and ends the process. Never returns.
    pub fn run<F: FnMut(&AppHandle, RunEvent) + 'static>(mut self, mut callback: F) {
        if let Some(setup) = self.setup.take() {
            if let Err(error) = setup(&mut self) {
                eprintln!("host: setup failed: {error}");
                std::process::exit(1);
            }
        }
        let handle = self.handle.clone();
        // VS Code's own Problems come before the language servers after the agent's edits (in
        // `--stdio` too, so the protocol tests can drive it).
        anysola_core::editor::set_editor_diagnostics(Arc::new(crate::editor::Editor(
            handle.clone(),
        )));
        #[cfg(all(debug_assertions, unix))]
        selftest();
        watch_signals(&handle);
        let data = stdio::data_dir();
        let mut cleaner: Option<Box<dyn Fn() + Send + Sync>> = None;
        if stdio::serving() {
            let _context = async_runtime::runtime().enter();
            let mut listener = match Listener::bind(&data) {
                Ok(listener) => listener,
                Err(error) => {
                    eprintln!("host: can't open the endpoint: {error}");
                    std::process::exit(1);
                }
            };
            let token: Arc<str> = match endpoint::random_hex(32) {
                Ok(token) => token.into(),
                Err(error) => {
                    eprintln!("host: no random token: {error}");
                    std::process::exit(1);
                }
            };
            let info = json!({
                "protocol": PROTOCOL,
                "version": anysola_core::version::VERSION,
                "pid": std::process::id(),
                "endpoint": listener.address(),
                "token": &*token,
            });
            if let Err(error) = endpoint::write_info(&data, &info.to_string()) {
                eprintln!("host: can't write host.json: {error}");
                std::process::exit(1);
            }
            cleaner = Some(listener.cleaner());
            let accepting = handle.clone();
            async_runtime::runtime().spawn(async move {
                loop {
                    match listener.accept().await {
                        Ok((reader, writer)) => {
                            let handle = accepting.clone();
                            let token = Some(token.clone());
                            tokio::spawn(serve_client(handle, reader, writer, token));
                        }
                        Err(error) => {
                            eprintln!("host: accept failed: {error}");
                            tokio::time::sleep(Duration::from_millis(200)).await;
                        }
                    }
                }
            });
        } else {
            let (input, output) = crate::sys::take();
            let (Some(input), Some(output)) = (input, output) else {
                eprintln!("host: --stdio needs stdin and stdout");
                std::process::exit(1);
            };
            let _context = async_runtime::runtime().enter();
            let (reader, writer): (Reader, Writer) = (
                Box::new(tokio::fs::File::from_std(input)),
                Box::new(tokio::fs::File::from_std(output)),
            );
            async_runtime::runtime().spawn(serve_client(handle.clone(), reader, writer, None));
        }
        callback(&handle, RunEvent::Ready);
        let code = loop {
            match self.exit_requested.recv_timeout(Duration::from_secs(1)) {
                Ok(code) => break code,
                Err(RecvTimeoutError::Disconnected) => break 0,
                Err(RecvTimeoutError::Timeout) => {
                    let idle = handle
                        .registry()
                        .empty_since
                        .is_some_and(|since| since.elapsed() >= IDLE_EXIT);
                    if idle {
                        break 0;
                    }
                }
            }
        };
        // No new client from here on.
        if let Some(cleaner) = &cleaner {
            endpoint::remove_info(&data);
            cleaner();
        }
        callback(&handle, RunEvent::Exit);
        handle.flush(Duration::from_secs(3));
        std::process::exit(code);
    }
}

/// SIGTERM/SIGINT (Windows: Ctrl+C, Ctrl+Break, console close, shutdown) end the host through
/// its exit path, which also removes `host.json` and the socket; a second one ends it at once.
fn watch_signals(handle: &AppHandle) {
    let _context = async_runtime::runtime().enter();
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        for kind in [SignalKind::terminate(), SignalKind::interrupt()] {
            match signal(kind) {
                Ok(mut signals) => {
                    let handle = handle.clone();
                    async_runtime::runtime().spawn(async move {
                        signals.recv().await;
                        eprintln!("host: signal received, exiting");
                        handle.exit(0);
                        signals.recv().await;
                        std::process::exit(130);
                    });
                }
                Err(error) => eprintln!("host: can't watch a signal: {error}"),
            }
        }
    }
    #[cfg(windows)]
    {
        use tokio::signal::windows;
        macro_rules! watch {
            ($stream:expr) => {
                match $stream {
                    Ok(mut signals) => {
                        let handle = handle.clone();
                        async_runtime::runtime().spawn(async move {
                            signals.recv().await;
                            eprintln!("host: console signal received, exiting");
                            handle.exit(0);
                            signals.recv().await;
                            std::process::exit(130);
                        });
                    }
                    Err(error) => eprintln!("host: can't watch a console signal: {error}"),
                }
            };
        }
        watch!(windows::ctrl_c());
        watch!(windows::ctrl_break());
        watch!(windows::ctrl_close());
        watch!(windows::ctrl_shutdown());
    }
}

/// Debug builds only, `ANYSOLA_HOST_SELFTEST=1`: starts a child that inherits stdio and logs
/// where its fd 0 and 1 point, to show the protocol channel never reaches a child.
#[cfg(all(debug_assertions, unix))]
fn selftest() {
    if std::env::var_os("ANYSOLA_HOST_SELFTEST").is_none() {
        return;
    }
    let child = std::process::Command::new("sh")
        .args([
            "-c",
            "echo \"selftest fd0=$(readlink /proc/$$/fd/0) fd1=$(readlink /proc/$$/fd/1)\" >&2",
        ])
        .stdin(std::process::Stdio::inherit())
        .stdout(std::process::Stdio::inherit())
        .stderr(std::process::Stdio::inherit())
        .status();
    eprintln!(
        "selftest client={} data={} child={:?}",
        anysola_core::version::client(),
        stdio::data_dir().display(),
        child.map(|s| s.success())
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sign_ins_and_added_packs_reach_every_window() {
        let signed = json!({"ok": {"signedIn": true}});
        let none = json!({"ok": {"signedIn": false}});
        assert_eq!(changed_event("pack_login", &signed), Some("authChanged"));
        assert_eq!(changed_event("pack_login", &none), None);
        assert_eq!(changed_event("login_wait", &signed), Some("authChanged"));
        assert_eq!(
            changed_event("pack_add", &json!({"ok": {"already": false}})),
            Some("authChanged")
        );
        assert_eq!(changed_event("account", &signed), None);
    }

    /// A handle with no endpoint, and a way to play the windows.
    fn handle() -> AppHandle {
        let (exit, _) = std::sync::mpsc::channel();
        AppHandle {
            inner: Arc::new(Inner {
                states: Mutex::new(HashMap::new()),
                handlers: OnceLock::new(),
                registry: Mutex::new(Registry::default()),
                latest: AtomicU64::new(0),
                waiting: Mutex::new(HashMap::new()),
                next_request: AtomicU64::new(0),
                exit,
                terminals: Mutex::new(HashMap::new()),
            }),
        }
    }

    fn connect(handle: &AppHandle) -> (u64, tokio::sync::mpsc::UnboundedReceiver<String>) {
        let (out, lines) = tokio::sync::mpsc::unbounded_channel();
        let mut registry = handle.registry();
        registry.next += 1;
        let id = registry.next;
        registry.clients.insert(
            id,
            Client {
                out,
                queued: Arc::new(AtomicUsize::new(0)),
                kill: CancellationToken::new(),
            },
        );
        (id, lines)
    }

    fn req_id(line: &str) -> (u64, Value) {
        let request: Value = serde_json::from_str(line).unwrap();
        assert_eq!(request["kind"], "diagnostics");
        (request["req"].as_u64().unwrap(), request["args"].clone())
    }

    fn answer(handle: &AppHandle, client: u64, id: u64, ok: Value) {
        handle.line(client, &json!({"re": id, "ok": ok}).to_string());
    }

    fn nothing_waits(handle: &AppHandle) {
        assert!(
            handle.inner.waiting.lock().unwrap().is_empty(),
            "BREAK: a waiting entry leaked"
        );
    }

    fn wins(value: &Value) -> Rank {
        match value.get("diagnostics").and_then(Value::as_array) {
            Some(list) if list.is_empty() => Rank::Hold,
            Some(_) => Rank::Win,
            None => Rank::Ignore,
        }
    }

    #[tokio::test]
    async fn the_first_answer_that_is_not_unknown_wins() {
        let handle = handle();
        let (a, mut a_lines) = connect(&handle);
        let (b, mut b_lines) = connect(&handle);
        let asking = handle.clone();
        let task = tokio::spawn(async move {
            asking
                .request_first(
                    "diagnostics",
                    json!({"path": "/w/a.ts"}),
                    Duration::from_secs(5),
                    wins,
                )
                .await
        });
        let (a_id, args) = req_id(&a_lines.recv().await.unwrap());
        assert_eq!(args["path"], "/w/a.ts");
        let (b_id, _) = req_id(&b_lines.recv().await.unwrap());
        // The window that does not own the file says `unknown`; the other one answers.
        answer(&handle, a, a_id, Value::Null);
        answer(&handle, b, b_id, json!({"diagnostics": []}));
        assert_eq!(task.await.unwrap(), Some(json!({"diagnostics": []})));
        nothing_waits(&handle);
    }

    #[tokio::test]
    async fn a_clean_waits_for_the_others_and_problems_beat_it() {
        let handle = handle();
        let (a, mut a_lines) = connect(&handle);
        let (b, mut b_lines) = connect(&handle);
        let asking = handle.clone();
        let task = tokio::spawn(async move {
            asking
                .request_first("diagnostics", json!({}), Duration::from_secs(5), wins)
                .await
        });
        let (a_id, _) = req_id(&a_lines.recv().await.unwrap());
        let (b_id, _) = req_id(&b_lines.recv().await.unwrap());
        answer(&handle, a, a_id, json!({"diagnostics": []}));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(
            !task.is_finished(),
            "BREAK: a Clean decided before the other window answered"
        );
        answer(&handle, b, b_id, json!({"diagnostics": [{"x": 1}]}));
        assert_eq!(
            task.await.unwrap(),
            Some(json!({"diagnostics": [{"x": 1}]}))
        );
        nothing_waits(&handle);
    }

    #[tokio::test]
    async fn a_held_clean_stands_only_when_every_window_answered() {
        let handle = handle();
        let (a, mut a_lines) = connect(&handle);
        let (b, mut b_lines) = connect(&handle);
        let asking = handle.clone();
        let task = tokio::spawn(async move {
            asking
                .request_first("diagnostics", json!({}), Duration::from_secs(5), wins)
                .await
        });
        let (a_id, _) = req_id(&a_lines.recv().await.unwrap());
        let (b_id, _) = req_id(&b_lines.recv().await.unwrap());
        answer(&handle, a, a_id, json!({"diagnostics": []}));
        answer(&handle, b, b_id, Value::Null);
        assert_eq!(task.await.unwrap(), Some(json!({"diagnostics": []})));
        nothing_waits(&handle);
        // A window that never answers: at the deadline nothing is trusted, the Clean included.
        let (c, mut c_lines) = connect(&handle);
        let (_d, mut d_lines) = connect(&handle);
        let asking = handle.clone();
        let task = tokio::spawn(async move {
            asking
                .request_first("diagnostics", json!({}), Duration::from_millis(200), wins)
                .await
        });
        let (c_id, _) = req_id(&c_lines.recv().await.unwrap());
        req_id(&d_lines.recv().await.unwrap());
        answer(&handle, c, c_id, json!({"diagnostics": []}));
        assert_eq!(task.await.unwrap(), None);
        nothing_waits(&handle);
    }

    #[tokio::test]
    async fn a_dropped_request_removes_its_waiting_entries() {
        let handle = handle();
        let (_a, mut a_lines) = connect(&handle);
        let asking = handle.clone();
        let task = tokio::spawn(async move {
            asking
                .request_first("diagnostics", json!({}), Duration::from_secs(30), wins)
                .await
        });
        req_id(&a_lines.recv().await.unwrap());
        assert_eq!(handle.inner.waiting.lock().unwrap().len(), 1);
        // Stop: the tool future is dropped.
        task.abort();
        let _ = task.await;
        nothing_waits(&handle);
    }

    #[tokio::test]
    async fn all_unknown_errors_and_junk_give_none() {
        let handle = handle();
        let (a, mut a_lines) = connect(&handle);
        let (b, mut b_lines) = connect(&handle);
        let asking = handle.clone();
        let task = tokio::spawn(async move {
            asking
                .request_first("diagnostics", json!({}), Duration::from_secs(5), wins)
                .await
        });
        let (a_id, _) = req_id(&a_lines.recv().await.unwrap());
        let (b_id, _) = req_id(&b_lines.recv().await.unwrap());
        answer(&handle, a, a_id, json!("junk"));
        handle.line(b, &json!({"re": b_id, "err": "nope"}).to_string());
        assert_eq!(task.await.unwrap(), None);
        nothing_waits(&handle);
    }

    #[tokio::test]
    async fn a_window_that_never_answers_times_out_without_a_leak() {
        let handle = handle();
        let (_, mut lines) = connect(&handle);
        let started = Instant::now();
        let found = handle
            .request_first("diagnostics", json!({}), Duration::from_millis(150), wins)
            .await;
        assert_eq!(found, None);
        assert!(started.elapsed() < Duration::from_secs(3));
        nothing_waits(&handle);
        // The late answer is ignored.
        let (id, _) = req_id(&lines.recv().await.unwrap());
        answer(&handle, 1, id, json!({"diagnostics": []}));
        nothing_waits(&handle);
    }

    #[tokio::test]
    async fn no_window_or_a_window_that_leaves_is_none_at_once() {
        let handle = handle();
        let found = handle
            .request_first("diagnostics", json!({}), Duration::from_secs(5), wins)
            .await;
        assert_eq!(found, None);
        let (client, mut lines) = connect(&handle);
        let asking = handle.clone();
        let task = tokio::spawn(async move {
            asking
                .request_first("diagnostics", json!({}), Duration::from_secs(5), wins)
                .await
        });
        req_id(&lines.recv().await.unwrap());
        handle.disconnect(client);
        assert_eq!(task.await.unwrap(), None);
        nothing_waits(&handle);
    }
}
