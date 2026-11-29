# anysola-code-host

The desktop app's Rust shell (`desktop/src-tauri/src/main.rs` and every module under it),
compiled as a second binary for the VS Code extension. Nothing is copied: `Cargo.toml` points
the bin at the desktop's `main.rs` and swaps `tauri` and the `tauri-plugin-*` crates for the
small local shims in `shim/`. A change to the shell (a new command, a new event) therefore shows
up in the host on the next build, and the agent keeps one security contract (permissions, trust,
hooks, worktrees) in both clients.

- `shim/tauri`: `AppHandle`/`Builder`/`State`/`Manager`/`Emitter`/`async_runtime`, and the
  protocol. The host is ONE shared process per user with its own data folder `~/.anysola-vscode`:
  `host.rs` (clients, hello/token, routing, idle exit), `endpoint.rs` (Unix socket / Windows named
  pipe, `host.json`), `sys.rs` (lock, stdio isolation), `stdio.rs` (the `ctor`: `--version`, data
  folder + first-start import from `~/.anysola`, single-instance lock, null stdio, stderr log).
  `--stdio` serves one client on the process's own stdin/stdout instead (tests, dev).
- `shim/macros`: `#[command]` (keeps the function, adds a JSON dispatcher), `generate_handler!`,
  `generate_context!`.
- `shim/plugin-*`: dialog, notification and opener turn into host requests to VS Code; updater,
  single-instance and window-state are inert.
- Protocol: `vscode/PROTOCOL.md` (frozen for v1). Which `tauri` items the shell uses and how the
  shims answer them: `~/anysola-code/briefs-vscode/A-surface.md`.

## Build and check

```sh
cargo build --locked --manifest-path vscode/host/Cargo.toml          # target/debug/anysola-code-host
cargo clippy --locked --manifest-path vscode/host/Cargo.toml --workspace --all-targets -- -D warnings
cargo fmt --manifest-path vscode/host/Cargo.toml --all --check
python3 vscode/host/tests/drive.py --require-selftest                  # isolated HOME, no gateway (~50 s: waits out the 30 s idle exit)
```

`ANYSOLA_HOST_SELFTEST=1` (debug builds, unix) makes the host start a child that inherits stdio
and log where its fd 0/1 point; `drive.py` asserts `/dev/null`.

The shell's unit tests do not run here (`test = false`): they need the real runtime types and run
in `desktop/src-tauri`.
