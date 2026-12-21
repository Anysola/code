//! A sandboxed command can't reach the VS Code host: its key (`host.json`) reads as empty and its
//! socket (in the data folder, or wherever `host.json` says) can't be connected to, while the same
//! command outside the sandbox can; neither can an abstract socket (an `xhost +local:` X11 display)
//! where the kernel has Landlock scoping (6.12+). Runs bwrap for real; skipped where it can't start, unless
//! `ANYSOLA_REQUIRE_BWRAP=1` (CI) makes that a failure. From the 1.8.0 review.
#![cfg(target_os = "linux")]

use std::os::linux::net::SocketAddrExt;
use std::os::unix::net::SocketAddr;
use std::os::unix::net::UnixListener;
use std::path::Path;
use std::process::Command;

use anysola_core::tool::shell::sandbox::{SandboxConfig, bwrap_path, scope, wrap};

const CONNECT: &str = "import socket, sys\n\
p = sys.argv[1]\n\
p = '\\0' + p[1:] if p.startswith('@') else p\n\
s = socket.socket(socket.AF_UNIX)\n\
s.connect(p)\n";

fn connects(sandboxed: bool, root: &Path, socket: &Path) -> bool {
    let args = vec![
        "-c".into(),
        CONNECT.into(),
        socket.to_string_lossy().into_owned(),
    ];
    let cfg = SandboxConfig {
        enabled: sandboxed,
        network: true,
    };
    let (program, args, active) = wrap("python3", args, root, root, None, cfg).unwrap();
    assert_eq!(active, sandboxed);
    // The app's own spawn path: it adds the Landlock scope to `bwrap`.
    anysola_core::console::command(program)
        .args(args)
        .current_dir(root)
        .stderr(std::process::Stdio::null())
        .status()
        .unwrap()
        .success()
}

#[test]
fn a_sandboxed_command_cannot_reach_the_vscode_host() {
    if bwrap_path().is_none() {
        assert!(
            std::env::var("ANYSOLA_REQUIRE_BWRAP").as_deref() != Ok("1"),
            "ANYSOLA_REQUIRE_BWRAP=1 but bwrap can't start here"
        );
        return;
    }
    if Command::new("python3").arg("-V").output().is_err() {
        assert!(
            std::env::var("ANYSOLA_REQUIRE_BWRAP").as_deref() != Ok("1"),
            "ANYSOLA_REQUIRE_BWRAP=1 but python3 is missing"
        );
        return;
    }
    // Outside /tmp: the sandbox's private /tmp would hide the socket for the wrong reason.
    // Short: a socket path has at most ~107 bytes, and CI's checkout path is long.
    let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/sbx");
    std::fs::create_dir_all(&base).unwrap();
    let base = std::fs::canonicalize(&base).unwrap();
    let dir = tempfile::tempdir_in(&base).unwrap();
    let home = dir.path().join("home");
    let data = home.join(".anysola-vscode");
    let elsewhere = dir.path().join("s");
    let project = home.join("proj");
    for d in [&data, &elsewhere, &project] {
        std::fs::create_dir_all(d).unwrap();
    }
    // A user runtime folder with a service socket in it (systemd's and D-Bus's live there:
    // `systemd-run --user` would start anything outside the sandbox).
    let runtime = dir.path().join("r");
    std::fs::create_dir_all(&runtime).unwrap();
    // SAFETY: the only test in this binary.
    unsafe {
        std::env::set_var("HOME", &home);
        std::env::set_var("XDG_RUNTIME_DIR", &runtime);
    }
    let service = runtime.join("bus");
    let _c = UnixListener::bind(&service).unwrap();
    let in_data = data.join("host.sock");
    let named = elsewhere.join("host.sock");
    let _a = UnixListener::bind(&in_data).unwrap();
    let _b = UnixListener::bind(&named).unwrap();
    std::fs::write(
        data.join("host.json"),
        serde_json::json!({"protocol": 2, "endpoint": named, "token": "k".repeat(64)}).to_string(),
    )
    .unwrap();

    // An X11 display that lets any local client in (`xhost +local:`) listens on an abstract socket.
    let abstract_name = format!("anysola-x11-{}", std::process::id());
    let _x =
        UnixListener::bind_addr(&SocketAddr::from_abstract_name(abstract_name.as_bytes()).unwrap())
            .unwrap();
    let display = std::path::PathBuf::from(format!("@{abstract_name}"));
    let mut sockets = vec![&in_data, &named, &service];
    // As in production: scoped where the kernel has Landlock ABI 6 and bwrap is not setuid.
    if scope::applies(bwrap_path().unwrap()) {
        sockets.push(&display);
    } else {
        assert!(
            std::env::var("ANYSOLA_REQUIRE_LANDLOCK_SCOPE").as_deref() != Ok("1"),
            "ANYSOLA_REQUIRE_LANDLOCK_SCOPE=1 but the scope does not apply (ABI {})",
            scope::abi()
        );
        eprintln!(
            "Landlock scope does not apply here (ABI {}): abstract socket case skipped",
            scope::abi()
        );
    }
    for socket in sockets {
        assert!(
            connects(false, &project, socket),
            "unsandboxed, {} connects (else the test proves nothing)",
            socket.display()
        );
        assert!(
            !connects(true, &project, socket),
            "BREAK: a sandboxed command connected to {}",
            socket.display()
        );
    }
    let (program, args, _) = wrap(
        "/bin/sh",
        vec![
            "-c".into(),
            "cat \"$HOME/.anysola-vscode/host.json\"".into(),
        ],
        &project,
        &project,
        None,
        SandboxConfig {
            enabled: true,
            network: true,
        },
    )
    .unwrap();
    let out = anysola_core::console::command(program)
        .args(args)
        .output()
        .unwrap();
    assert!(
        !String::from_utf8_lossy(&out.stdout).contains("kkkk"),
        "BREAK: the sandbox showed host.json"
    );
}
