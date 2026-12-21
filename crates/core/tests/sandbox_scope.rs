//! The shell sandbox's Landlock scope (`sandbox::scope`), without bwrap: a scoped process cannot
//! connect to an abstract Unix socket created outside it (an `xhost +local:` X11 display, an
//! abstract D-Bus bus), while an unscoped one can, and its own abstract sockets and ordinary
//! path sockets keep working. Skipped on kernels older than 6.12 (Landlock ABI < 6), unless
//! `ANYSOLA_REQUIRE_LANDLOCK_SCOPE=1` makes that a failure.
#![cfg(target_os = "linux")]

use std::os::linux::net::SocketAddrExt;
use std::os::unix::net::{SocketAddr, UnixListener};
use std::process::{Command, Stdio};

use anysola_core::tool::shell::sandbox::scope;

const CONNECT: &str = "import socket, sys\n\
p = sys.argv[1]\n\
p = '\\0' + p[1:] if p.startswith('@') else p\n\
s = socket.socket(socket.AF_UNIX)\n\
s.connect(p)\n";

/// Listens on its own abstract socket and connects to it.
const OWN: &str = "import socket\n\
a = socket.socket(socket.AF_UNIX)\n\
a.bind('\\0anysola-own-' + str(__import__('os').getpid()))\n\
a.listen(1)\n\
b = socket.socket(socket.AF_UNIX)\n\
b.connect(a.getsockname())\n";

fn runs(scoped: bool, script: &str, arg: &str) -> bool {
    let mut command = Command::new("python3");
    command
        .args(["-c", script, arg])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    if scoped {
        scope::std(&mut command);
    }
    command.status().unwrap().success()
}

#[test]
fn a_scoped_command_cannot_reach_an_outside_abstract_socket() {
    let required = std::env::var("ANYSOLA_REQUIRE_LANDLOCK_SCOPE").as_deref() == Ok("1");
    if scope::abi() < 6 {
        assert!(
            !required,
            "ANYSOLA_REQUIRE_LANDLOCK_SCOPE=1 but Landlock ABI is {}",
            scope::abi()
        );
        return;
    }
    if Command::new("python3").arg("-V").output().is_err() {
        assert!(
            !required,
            "ANYSOLA_REQUIRE_LANDLOCK_SCOPE=1 but python3 is missing"
        );
        return;
    }
    let name = format!("anysola-scope-{}", std::process::id());
    let _display =
        UnixListener::bind_addr(&SocketAddr::from_abstract_name(name.as_bytes()).unwrap()).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s");
    let _path = UnixListener::bind(&path).unwrap();
    let abstract_arg = format!("@{name}");
    let path_arg = path.to_string_lossy().into_owned();

    assert!(
        runs(false, CONNECT, &abstract_arg),
        "unscoped, the abstract socket connects (else the test proves nothing)"
    );
    assert!(
        !runs(true, CONNECT, &abstract_arg),
        "BREAK: a scoped command connected to an outside abstract socket"
    );
    assert!(
        runs(true, CONNECT, &path_arg),
        "a scoped command still connects to a path socket"
    );
    assert!(
        runs(true, OWN, ""),
        "a scoped command still uses its own abstract sockets"
    );
}
