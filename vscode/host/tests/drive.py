#!/usr/bin/env python3
"""Drives `anysola-code-host` over its protocol (vscode/PROTOCOL.md) and checks it.

    python3 vscode/host/tests/drive.py [path/to/anysola-code-host] [--require-selftest]

The binary defaults to $ANYSOLA_HOST_BIN, then the shared cargo target dir (debug, then release).
Everything runs with an ISOLATED HOME (fresh temp dirs; the real ~/.anysola and ~/.anysola-vscode
are never touched) and no gateway. Part 1 is the shared host (serve mode: host.json, unix socket,
hello/token, several clients, single instance, idle exit, first-start import); part 2 is the
`--stdio` mode. Exit code 0 = every check passed. Unix only (AF_UNIX).
"""
import base64
import hashlib
import hmac
import http.server
import json
import os
import queue
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time

failures = []


def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name + ((" -- " + str(detail)[:600]) if detail and not ok else ""))
    if not ok:
        failures.append(name)


def find_binary(args):
    paths = [a for a in args if not a.startswith("--")]
    if paths:
        return paths[0]
    if os.environ.get("ANYSOLA_HOST_BIN"):
        return os.environ["ANYSOLA_HOST_BIN"]
    target = os.environ.get("CARGO_TARGET_DIR", "/home/ubuntu/anysola-code/rust/target")
    for profile in ("debug", "release"):
        candidate = os.path.join(target, profile, "anysola-code-host")
        if os.path.exists(candidate):
            return candidate
    sys.exit("no anysola-code-host binary: build it or pass its path")


def env_for(home, selftest=True):
    env = {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "HOME": home,
        "USERPROFILE": home,
        "XDG_CONFIG_HOME": os.path.join(home, ".config"),
        "XDG_DATA_HOME": os.path.join(home, ".local", "share"),
        "XDG_CACHE_HOME": os.path.join(home, ".cache"),
        "LANG": "C.UTF-8",
    }
    if selftest:
        env["ANYSOLA_HOST_SELFTEST"] = "1"
    return env


class Client:
    """One protocol client: lines in/out, over a socket or over a process's pipes."""

    def __init__(self, reader, writer):
        self.reader, self.writer = reader, writer
        self.lines = queue.Queue()
        self.next_id = 0
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        try:
            for raw in self.reader:
                try:
                    self.lines.put(json.loads(raw))
                except ValueError:
                    self.lines.put({"garbage": raw.decode("utf-8", "replace")})
        except (OSError, ValueError):
            pass
        self.lines.put(None)

    def send(self, message):
        self.writer.write((json.dumps(message) + "\n").encode())
        self.writer.flush()

    def get(self, timeout=20):
        message = self.lines.get(timeout=timeout)
        if message is None:
            raise RuntimeError("the host closed the connection")
        return message

    def drain(self, seconds):
        """Everything that arrives within `seconds`."""
        got, end = [], time.time() + seconds
        while time.time() < end:
            try:
                m = self.lines.get(timeout=max(0.05, end - time.time()))
            except queue.Empty:
                break
            if m is None:
                break
            got.append(m)
        return got

    def invoke(self, cmd, args=None, on_request=None, timeout=30):
        """Sends an invoke; returns (reply, events, requests). `on_request(req)` answers a host
        request (default: ok null)."""
        self.next_id += 1
        ident = self.next_id
        message = {"id": ident, "cmd": cmd}
        if args is not None:
            message["args"] = args
        self.send(message)
        events, requests = [], []
        deadline = time.time() + timeout
        while True:
            m = self.get(max(0.1, deadline - time.time()))
            if "garbage" in m:
                raise RuntimeError("a non-JSON line: " + m["garbage"][:200])
            if m.get("id") == ident and ("ok" in m or "err" in m):
                return m, events, requests
            if "event" in m:
                events.append(m)
            elif "req" in m:
                requests.append(m)
                self.send({"re": m["req"], **(on_request(m) if on_request else {"ok": None})})


def connect(info, token=None, hello=True, nonce="auto"):
    sock = socket.socket(socket.AF_UNIX)
    sock.settimeout(60)
    sock.connect(info["endpoint"])
    client = Client(sock.makefile("rb"), sock.makefile("wb"))
    client.sock = sock
    client.nonce = os.urandom(32).hex() if nonce == "auto" else nonce
    client.token = info["token"]
    client.data = os.path.dirname(os.path.join(info["endpoint"]))
    client.challenge = None
    if hello:
        # The token never goes over the connection: the host proves it over our nonce, we prove
        # it over the host's (PROTOCOL.md "Handshake"). `token` is what we prove with.
        body = {"protocol": 2}
        if client.nonce is not None:
            body["nonce"] = client.nonce
        client.send({"hello": body})
        try:
            m = client.get(10)
        except RuntimeError:
            m = None
            client.closed_early = True
        if m and m.get("event") == "challenge":
            client.challenge = m["payload"]
            theirs = str(m["payload"].get("nonce"))
            proof = hmac.new((token or info["token"]).encode(), ("client:" + theirs).encode(), "sha256").hexdigest()
            client.send({"auth": {"proof": proof}})
    return client


def closed_without_ready(client, wait=10):
    # A close seen while `connect` waited for the challenge was taken there already.
    if client.challenge is None and getattr(client, "closed_early", False):
        return None
    try:
        m = client.get(wait)
    except RuntimeError:
        return None
    return m


def hangup(client):
    client.sock.shutdown(socket.SHUT_RDWR)
    client.sock.close()


def start_host(binary, home, extra_env=None):
    env = env_for(home)
    env.update(extra_env or {})
    host = subprocess.Popen([binary], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, env=env, cwd=home)
    info_path = os.path.join(home, ".anysola-vscode", "host.json")
    if not wait_for(info_path, 30):
        host.kill()
        raise RuntimeError("no host.json")
    return host, info_path, json.load(open(info_path))


def tree_state(root):
    """Names, sizes and content hashes under root, to see that nothing changed."""
    state = {}
    for base, dirs, files in os.walk(root):
        for name in dirs + files:
            path = os.path.join(base, name)
            rel = os.path.relpath(path, root)
            if os.path.islink(path):
                state[rel] = ("link", os.readlink(path))
            elif os.path.isfile(path):
                state[rel] = ("file", hashlib.sha256(open(path, "rb").read()).hexdigest())
            else:
                state[rel] = ("dir",)
    return state


def run_checks(client, work, version):
    """The command-level checks, the same over either transport."""
    if getattr(client, "nonce", None):
        ch = client.challenge or {}
        want = hmac.new(client.token.encode(), ("host:" + client.nonce).encode(), "sha256").hexdigest()
        check("the challenge proves the host knows the token: HMAC-SHA256(token, 'host:' + our nonce)",
              ch.get("proof") == want and ch.get("protocol") == 2 and len(str(ch.get("nonce"))) == 64, ch)
    ready = client.get(30)
    check("then the ready event",
          ready.get("event") == "ready" and ready.get("payload", {}).get("protocol") == 2
          and ready["payload"].get("version") == version and "proof" not in ready["payload"], ready)

    reply, _, _ = client.invoke("about")
    check("about", reply.get("ok", {}).get("version") == version
          and reply["ok"].get("os") and reply["ok"].get("arch"), reply)
    reply, _, _ = client.invoke("auth_status")
    check("auth_status (signed out, isolated home)", reply.get("ok", {}).get("signedIn") is False, reply)
    reply, _, _ = client.invoke("prefs_get")
    check("prefs_get returns the prefs object", isinstance(reply.get("ok"), dict), reply)
    if getattr(client, "nonce", None):  # serve mode: the first-start file is there
        check("prefs_get: appearance.theme is system, other sections default",
              reply["ok"]["appearance"]["theme"] == "system" and reply["ok"]["appearance"]["textSize"] == "default"
              and "general" in reply["ok"], reply)
        # An unreadable file would be moved to desktop.json.bak by the next save: it must not be.
        saved, _, _ = client.invoke("prefs_set", {"prefs": reply["ok"]})
        check("... and not flagged invalid (a save moves no file aside)", "ok" in saved and not any(
            n.endswith(".bak") for n in os.listdir(client.data)), saved)
    reply, _, _ = client.invoke("sessions")
    check("sessions", isinstance(reply.get("ok"), (list, dict)), reply)
    reply, _, _ = client.invoke("folder_info", {"directory": work}, timeout=60)
    check("folder_info on a git repo", isinstance(reply.get("ok"), dict), reply)
    reply, _, _ = client.invoke("keep_open")
    check("a plain (blocking) command returning nothing answers null", "ok" in reply and reply["ok"] is None, reply)
    reply, _, _ = client.invoke("no_such_command")
    check("unknown command", reply.get("err") == "unknown command: no_such_command", reply)
    reply, _, _ = client.invoke("rename_session", {"title": "x"})
    check("missing required argument", reply.get("err") == "missing argument sessionId", reply)
    reply, _, _ = client.invoke("rename_session", {"sessionId": 7, "title": "x"})
    check("wrongly typed argument", isinstance(reply.get("err"), str) and "sessionId" in reply["err"], reply)
    reply, _, _ = client.invoke("rename_session", {"sessionId": "ses_none", "title": "  "})
    check("a command's own Err is the err string", reply.get("err") == "A session needs a name.", reply)

    reply, _, reqs = client.invoke("notify_test")
    check("notify request sent", reply.get("ok") is None and len(reqs) == 1
          and reqs[0]["kind"] == "notify" and reqs[0]["args"]["body"] == "Notifications are on.", (reply, reqs))
    reply, _, reqs = client.invoke("reveal", {"directory": work})
    check("opener.path request, blocking command waits for the answer",
          reply.get("ok") is None and len(reqs) == 1 and reqs[0]["kind"] == "opener.path"
          and reqs[0]["args"] == {"path": work, "reveal": False}, (reply, reqs))
    reply, _, reqs = client.invoke("reveal", {"directory": work}, on_request=lambda r: {"err": "no file manager"})
    check("a failed host request fails the command", "no file manager" in str(reply.get("err")), reply)
    reply, _, reqs = client.invoke("import_session", {"directory": work})
    check("dialog.open request; cancelled picker = null",
          "ok" in reply and reply["ok"] is None and len(reqs) == 1 and reqs[0]["kind"] == "dialog.open"
          and reqs[0]["args"]["directory"] is False, (reply, reqs))

    ids = []
    for _ in range(20):
        client.next_id += 1
        ids.append(client.next_id)
        client.send({"id": client.next_id, "cmd": "auth_status"})
    seen, end = set(), time.time() + 20
    while len(seen) < len(ids) and time.time() < end:
        m = client.get()
        if m.get("id") in ids:
            seen.add(m["id"])
    check("20 concurrent invokes answered", seen == set(ids), len(seen))


def wait_for(path, seconds):
    end = time.time() + seconds
    while time.time() < end:
        if os.path.exists(path):
            return True
        time.sleep(0.05)
    return False


def make_repo(work):
    env = {**os.environ, "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t",
           "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"}
    for cmd in (["init", "-q", "-b", "main"], ["add", "a.txt"], ["commit", "-q", "-m", "init"]):
        if cmd[0] == "add":
            open(os.path.join(work, "a.txt"), "w").write("hi\n")
        subprocess.run(["git", *cmd], cwd=work, check=True, capture_output=True, env=env)


def plant_desktop(home):
    desktop = os.path.join(home, ".anysola")
    os.makedirs(os.path.join(desktop, "skills", "x"))
    os.makedirs(os.path.join(desktop, "log"))
    open(os.path.join(desktop, "config.json"), "w").write('{"planted": true}\n')
    open(os.path.join(desktop, "AGENTS.md"), "w").write("planted instructions\n")
    open(os.path.join(desktop, "skills", "x", "SKILL.md"), "w").write("planted skill\n")
    open(os.path.join(desktop, "anysola.db"), "w").write("not a database\n")
    open(os.path.join(desktop, "desktop.json"), "w").write("{}\n")
    open(os.path.join(desktop, "log", "anysola.log"), "w").write("log\n")
    os.symlink("/etc/hostname", os.path.join(desktop, "skills", "link.md"))
    with open(os.path.join(desktop, "skills", "big.md"), "wb") as big:
        big.truncate(5 * 1024 * 1024)
    # A hard link to a file elsewhere, a FIFO (must not block), 2100 small files, and 17 x 4 MiB.
    outside = os.path.join(home, "outside-secret.txt")
    open(outside, "w").write("secret\n")
    os.link(outside, os.path.join(desktop, "skills", "hard.md"))
    os.mkfifo(os.path.join(desktop, "skills", "fifo.md"))


def serve_part(binary, require_selftest):
    home = tempfile.mkdtemp(prefix="anysola-host-home-")
    work = tempfile.mkdtemp(prefix="anysola-host-repo-")
    print("\n== serve mode ==\nhome:", home, "\nrepo:", work)
    data = os.path.join(home, ".anysola-vscode")
    procs = []
    try:
        make_repo(work)
        plant_desktop(home)
        before = tree_state(os.path.join(home, ".anysola"))
        version = subprocess.run([binary, "--version"], capture_output=True, text=True, timeout=10,
                                 env=env_for(home)).stdout.strip()
        check("--version prints the version and touches nothing", bool(version)
              and not os.path.exists(data), (version, os.listdir(home)))

        host = subprocess.Popen([binary], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, env=env_for(home), cwd=home)
        procs.append(host)
        info_path = os.path.join(data, "host.json")
        check("host.json appears", wait_for(info_path, 30))
        info = json.load(open(info_path))
        check("host.json has protocol, version, pid, endpoint, 64-hex token",
              info.get("protocol") == 2 and info.get("version") == version and info.get("pid") == host.pid
              and os.path.exists(info.get("endpoint", "")) and len(info.get("token", "")) == 64
              and set(info["token"]) <= set("0123456789abcdef"), info)
        check("host.json is 0600, data folder 0700",
              oct(os.stat(info_path).st_mode & 0o777) == "0o600" and oct(os.stat(data).st_mode & 0o777) == "0o700")
        check("socket is not world-accessible", os.stat(info["endpoint"]).st_mode & 0o077 == 0)

        # First-start import: personal config only; ~/.anysola read-only.
        same = lambda a, b: os.path.exists(b) and open(a).read() == open(b).read()
        d = os.path.join(home, ".anysola")
        check("first start imported config.json, AGENTS.md and the skills folder",
              same(d + "/config.json", data + "/config.json") and same(d + "/AGENTS.md", data + "/AGENTS.md")
              and same(d + "/skills/x/SKILL.md", data + "/skills/x/SKILL.md"))
        check("... but no database, desktop.json, logs, symlinks or files over 4 MiB",
              not any(os.path.exists(data + "/" + n) and open(data + "/" + n, "rb").read().startswith(m)
                      for n, m in (("anysola.db", b"not a database"), ("desktop.json", b"{}\n"),
                                   ("log/anysola.log", b"log\n")))
              and not os.path.lexists(data + "/skills/link.md") and not os.path.exists(data + "/skills/big.md"))
        prefs_file = data + "/desktop.json"
        check("first start wrote desktop.json = appearance.theme system, 0600 (the planted desktop.json is not copied)",
              os.path.isfile(prefs_file) and json.load(open(prefs_file)) == {"appearance": {"theme": "system"}}
              and oct(os.stat(prefs_file).st_mode & 0o777) == "0o600")
        check("IMPORTED_FROM_DESKTOP marker written", os.path.isfile(data + "/IMPORTED_FROM_DESKTOP"))
        check("import skipped a hard-linked file and a FIFO",
              not os.path.lexists(data + "/skills/hard.md") and not os.path.lexists(data + "/skills/fifo.md"))
        check("imported files are private (0600)", oct(os.stat(data + "/config.json").st_mode & 0o777) == "0o600")

        # Single instance: a second host (either mode) exits 3 at once.
        second = subprocess.run([binary], stdin=subprocess.DEVNULL, capture_output=True, env=env_for(home),
                                cwd=home, timeout=15)
        check("a second host on the same folder exits 3", second.returncode == 3, second.returncode)
        second = subprocess.run([binary, "--stdio"], stdin=subprocess.DEVNULL, capture_output=True,
                                env=env_for(home), cwd=home, timeout=15)
        check("... also with --stdio", second.returncode == 3, second.returncode)
        check("the first host is still alive and its host.json intact",
              host.poll() is None and json.load(open(info_path)) == info)

        # Bad hello: wrong token, no hello, an endless line: closed, no ready.
        bad = connect(info, token="0" * 64)
        try:
            m = bad.get(10)
        except RuntimeError:
            m = None
        check("a wrong client proof is closed without a ready", m is None and bad.challenge is not None, m)
        token_hello = connect(info, hello=False)
        token_hello.send({"hello": {"protocol": 1, "token": info["token"], "nonce": os.urandom(32).hex()}})
        m = closed_without_ready(token_hello)
        check("the old hello (protocol 1, token sent) is closed without a challenge", m is None, m)
        silent = connect(info, hello=False)
        t0 = time.time()
        try:
            m = silent.get(15)
        except RuntimeError:
            m = None
        check("no hello within 5 s is closed", m is None and 4 <= time.time() - t0 <= 9, (m, time.time() - t0))
        flood = connect(info, hello=False)
        try:
            flood.writer.write(b"x" * 10000)
            flood.writer.flush()
        except OSError:
            pass
        try:
            m = flood.get(10)
        except RuntimeError:
            m = None
        check("an oversized hello line is closed", m is None, m)

        for label, kwargs in (("a missing nonce", {"nonce": None}), ("a short nonce", {"nonce": "ab" * 16}),
                              ("a non-hex nonce", {"nonce": "zz" * 32})):
            c = connect(info, **kwargs)
            m = closed_without_ready(c)
            check(label + " is closed without a ready", m is None, m)

        # A client in another mount namespace (what the shell sandbox gives every command) is
        # never served, even with the right token: it gets no challenge.
        probe = ("import json,os,socket,sys\n"
                 "s=socket.socket(socket.AF_UNIX);s.settimeout(8);s.connect(sys.argv[1])\n"
                 "s.sendall((json.dumps({'hello':{'protocol':2,'nonce':os.urandom(32).hex()}})+'\\n').encode())\n"
                 "try:\n d=s.recv(4096)\nexcept Exception:\n d=b''\n"
                 "print('CHALLENGE' if b'challenge' in d else 'NOTHING')\n")
        plain = subprocess.run([sys.executable, "-c", probe, info["endpoint"]], capture_output=True, text=True, timeout=30)
        check("a client in the host's own namespace gets a challenge (the probe works)", "CHALLENGE" in plain.stdout,
              (plain.stdout, plain.stderr[-300:]))
        # A peer that is not dumpable can't have its namespace read: served when it is not the host's
        # descendant (an editor's helper), refused when it is (what a sandboxed command would be).
        nodump = ("import ctypes;ctypes.CDLL(None).prctl(4,0,0,0,0)\n" + probe)
        other = subprocess.run([sys.executable, "-c", nodump, info["endpoint"]], capture_output=True, text=True, timeout=30)
        check("a non-dumpable client that is not the host's child is served", "CHALLENGE" in other.stdout,
              (other.stdout, other.stderr[-300:]))
        child = connect(info)
        child.get(10)
        script = os.path.join(work, "nodump-probe.py")
        open(script, "w").write(nodump)
        reply, _, _ = child.invoke("terminal_open", {"directory": work, "cols": 120, "rows": 24}, timeout=30)
        tid = reply.get("ok", {}).get("id") if isinstance(reply.get("ok"), dict) else None
        child.invoke("terminal_write", {"id": tid, "data": "%s %s %s\r" % (sys.executable, script, info["endpoint"])})
        seen = read_terminal_text(child, tid, 10)
        check("a non-dumpable client that is the host's descendant is refused", "NOTHING" in seen and "CHALLENGE" not in seen,
              seen[-300:])
        child.invoke("terminal_close", {"id": tid})
        hangup(child)
        userns = subprocess.run(["unshare", "-Urm", "true"], capture_output=True)
        if userns.returncode == 0:
            other = subprocess.run(["unshare", "-Urm", sys.executable, "-c", probe, info["endpoint"]],
                                   capture_output=True, text=True, timeout=30)
            check("a client in another mount namespace is never served", "NOTHING" in other.stdout,
                  (other.stdout, other.stderr[-300:]))
        elif os.environ.get("ANYSOLA_REQUIRE_USERNS") == "1":
            check("ANYSOLA_REQUIRE_USERNS=1 but `unshare -Urm` can't run here", False, userns.stderr[-300:])
        else:
            print("skip the other-namespace check: `unshare -Urm` can't run here")

        # Two clients.
        a = connect(info)
        run_checks(a, work, version)
        b = connect(info)
        ready = b.get(10)
        check("second client gets its own ready", ready.get("event") == "ready", ready)

        # Results only to the invoker (ids are per client, so use distinct commands).
        reply, _, _ = a.invoke("about")
        b.next_id += 1
        b.send({"id": b.next_id, "cmd": "prefs_get"})
        mine = b.get(10)
        seen_b = b.drain(0.5)
        check("a client's result goes to it only",
              mine.get("id") == b.next_id and isinstance(mine.get("ok"), dict)
              and not any("id" in m for m in seen_b), (mine, seen_b))
        a_stray = [m for m in a.drain(0.5) if "id" in m]
        check("... and the other client's result did not reach the first", not a_stray, a_stray)

        # Broadcast events: a terminal's output reaches both, in order.
        reply, a_events, _ = a.invoke("terminal_open", {"directory": work, "cols": 80, "rows": 24}, timeout=30)
        tid = reply.get("ok", {}).get("id") if isinstance(reply.get("ok"), dict) else None
        check("terminal_open answers an id", bool(tid), reply)
        a.invoke("terminal_write", {"id": tid, "data": "echo broadcast-probe\r"})
        time.sleep(1.0)
        ev_a = [m for m in a_events + a.drain(1.0) if m.get("event") == "core"
                and m["payload"].get("type") == "terminalData" and m["payload"].get("id") == tid]
        ev_b = [m for m in b.drain(1.0) if m.get("event") == "core"
                and m["payload"].get("type") == "terminalData" and m["payload"].get("id") == tid]
        # The late client missed what was emitted before the drain: compare what both saw.
        check("events reach every client", len(ev_a) > 0 and len(ev_b) > 0, (len(ev_a), len(ev_b)))
        common = [m["payload"]["data"] for m in ev_b]
        tail_a = [m["payload"]["data"] for m in ev_a][-len(common):] if common else []
        check("... in the same order", common == tail_a, (len(common), len(tail_a)))

        # Events the shim adds after a command that changes what every window shows.
        a.drain(0.3), b.drain(0.3)
        reply, _, _ = a.invoke("delete_all_sessions", {})
        got_a = [m for m in a.drain(1.0) if m.get("event") == "sessionsChanged"]
        got_b = [m for m in b.drain(0.5) if m.get("event") == "sessionsChanged"]
        check("delete_all_sessions: sessionsChanged reaches every client", "ok" in reply and len(got_a) == 1 and len(got_b) == 1, (reply, got_a, got_b))
        reply, _, _ = a.invoke("rename_session", {"sessionId": "ses_none", "title": "  "})
        stray = [m for m in a.drain(0.5) + b.drain(0.2) if m.get("event") == "sessionsChanged"]
        check("a failed rename_session sends no sessionsChanged", "err" in reply and not stray, (reply, stray))
        reply, _, _ = a.invoke("logout")
        got_a = [m for m in a.drain(1.0) if m.get("event") == "authChanged"]
        got_b = [m for m in b.drain(0.5) if m.get("event") == "authChanged"]
        check("logout: authChanged reaches every client", "ok" in reply and len(got_a) == 1 and len(got_b) == 1, (reply, got_a, got_b))
        reply, _, _ = a.invoke("login_wait")
        stray = [m for m in a.drain(0.5) + b.drain(0.2) if m.get("event") == "authChanged"]
        check("a cancelled/absent sign-in sends no authChanged", reply.get("ok") == {"signedIn": False} and not stray, (reply, stray))

        # One answer over the client limit: that command gets an error, the connection stays.
        with open(os.path.join(data, "AGENTS.md"), "wb") as big:
            big.write(b"a" * (65 * 1024 * 1024))
        reply, _, _ = a.invoke("personal_instructions", timeout=60)
        check("an answer over the client limit is an err, not a disconnect", reply.get("err") == "The answer was too large.", str(reply)[:200])
        os.truncate(os.path.join(data, "AGENTS.md"), 0)
        reply, _, _ = a.invoke("about")
        check("... and the client is still served", reply.get("ok", {}).get("version") == version, reply)
        b.drain(0.5)

        # A host request goes to the client whose invoke runs.
        b.send({"id": 900, "cmd": "notify_test"})
        req = b.get(10)
        a_got = a.drain(0.5)
        check("a host request goes to the invoking client only",
              req.get("req") is not None and req.get("kind") == "notify"
              and not any(m.get("kind") == "notify" for m in a_got), (req, a_got))
        b.send({"re": req["req"], "ok": None})
        b.get(10)
        a.invoke("terminal_close_all")

        # Terminals belong to the client that opened them.
        reply, ev, _ = a.invoke("terminal_open", {"directory": work, "cols": 200, "rows": 24})
        tid2 = reply["ok"]["id"]
        a.invoke("terminal_write", {"id": tid2, "data": "echo PID=$$\r"})
        time.sleep(1.5)
        text = read_terminal_text(a, tid2, 1.0) + "".join(
            base64.b64decode(m["payload"]["data"]).decode("utf-8", "replace") for m in ev
            if m.get("payload", {}).get("type") == "terminalData" and m["payload"].get("id") == tid2)
        found = __import__("re").findall(r"PID=(\d+)", text)
        pid = int(found[-1]) if found else None
        check("A's terminal shell is running", pid is not None and os.path.exists("/proc/%d" % pid), text[-200:])
        for cmd, arg in (("terminal_write", {"id": tid2, "data": "x"}), ("terminal_resize", {"id": tid2, "cols": 90, "rows": 30}),
                         ("terminal_ack", {"id": tid2, "bytes": 1}), ("terminal_close", {"id": tid2})):
            reply, _, _ = b.invoke(cmd, arg)
            check("B can't %s A's terminal" % cmd.split("_")[1], reply.get("err") == "No such terminal.", reply)
        b.invoke("terminal_close_all")
        check("B's terminal_close_all leaves A's terminal alone", pid is not None and os.path.exists("/proc/%d" % pid))
        reply, _, _ = a.invoke("terminal_write", {"id": tid2, "data": ""})
        check("A still uses its own terminal", reply.get("err") is None, reply)
        hangup(a)
        gone = False
        for _ in range(100):
            if pid is not None and not os.path.exists("/proc/%d" % pid):
                gone = True
                break
            time.sleep(0.1)
        check("A disconnects: its terminal process is gone", gone, pid)
        a = connect(info)
        a.get(10)

        check("the first host is still the only one (lock held)", host.poll() is None)
        # Disconnect both: the host exits within 40 s (30 s idle), 0, host.json and socket gone.
        for c in (a, b):
            c.sock.shutdown(socket.SHUT_RDWR)
            c.sock.close()
        t0 = time.time()
        try:
            code = host.wait(timeout=40)
        except subprocess.TimeoutExpired:
            host.kill()
            code = "timeout"
        check("host exits 0 once no client for 30 s (within 40 s)", code == 0 and time.time() - t0 >= 25,
              (code, time.time() - t0))
        check("host.json and the socket are removed", not os.path.exists(info_path)
              and not os.path.exists(info["endpoint"]))

        log = open(data + "/log/host-stderr.log", "rb").read().decode("utf-8", "replace")
        if "selftest" in log:
            check("stderr went to log/host-stderr.log; a child sees /dev/null on fd 0 and 1",
                  "selftest fd0=/dev/null fd1=/dev/null" in log, log[-500:])
            check("life-before-main: client vscode, data folder .anysola-vscode",
                  "client=vscode" in log and "/.anysola-vscode" in log, log[-500:])
        elif require_selftest:
            check("fd self-test present (needs a debug build on unix)", False, log[-300:])
        else:
            print("skip fd self-test (not a debug unix build)")
        check("nothing was written under ~/.anysola", tree_state(os.path.join(home, ".anysola")) == before)
        check("the real home's data folders are not the isolated ones",
              os.path.realpath(home).startswith(tempfile.gettempdir()))
    finally:
        for p in procs:
            if p.poll() is None:
                p.kill()
        shutil.rmtree(home, ignore_errors=True)
        shutil.rmtree(work, ignore_errors=True)


def read_terminal_text(client, tid, seconds):
    out = b""
    for m in client.drain(seconds):
        p = m.get("payload", {}) if m.get("event") == "core" else {}
        if p.get("type") == "terminalData" and p.get("id") == tid:
            out += base64.b64decode(p["data"])
    return out.decode("utf-8", "replace")


def signal_part(binary, sig, name, hygiene):
    import signal
    home = tempfile.mkdtemp(prefix="anysola-host-home-")
    work = tempfile.mkdtemp(prefix="anysola-host-repo-")
    print("\n== %s ==" % name)
    host = None
    try:
        extra = {"VSCODE_FOO": "1", "ELECTRON_RUN_AS_NODE": "1", "ELECTRON_X": "1", "KEEP_ME": "kept"} if hygiene else None
        host, info_path, info = start_host(binary, home, extra)
        if hygiene:
            c = connect(info)
            c.get(10)
            reply, events, _ = c.invoke("terminal_open", {"directory": work, "cols": 200, "rows": 24})
            tid = reply["ok"]["id"]
            c.invoke("terminal_write", {"id": tid, "data": "echo \"E[$VSCODE_FOO|$ELECTRON_RUN_AS_NODE|$ELECTRON_X|$KEEP_ME]\"\r"})
            time.sleep(1.5)
            text = read_terminal_text(c, tid, 1.5) + "".join(
                base64.b64decode(m["payload"]["data"]).decode("utf-8", "replace") for m in events
                if m.get("payload", {}).get("type") == "terminalData" and m["payload"].get("id") == tid)
            check("serve mode dropped VSCODE_*/ELECTRON_* from the env of the agent's children (others kept)",
                  "E[|||kept]" in text, text[-300:])
            c.invoke("terminal_close_all")
            hangup(c)
        host.send_signal(sig)
        try:
            code = host.wait(timeout=15)
        except subprocess.TimeoutExpired:
            host.kill()
            code = "timeout"
        check(name + ": exits 0 through the exit path", code == 0, code)
        check(name + ": host.json and socket removed", not os.path.exists(info_path)
              and not os.path.exists(info["endpoint"]))
    finally:
        if host and host.poll() is None:
            host.kill()
        shutil.rmtree(home, ignore_errors=True)
        shutil.rmtree(work, ignore_errors=True)


def caps_part(binary):
    import signal
    print("\n== first-start import caps ==")
    for label, plant, verdict in (
        ("2100 small files: at most 2000 copied",
         lambda d: [open(os.path.join(d, "agents", "a%04d.md" % i), "w").write("x\n") for i in range(2100)],
         lambda data: 1500 < len(os.listdir(data + "/agents")) <= 2000),
        ("17 files of 4 MiB: at most 64 MiB (16 files) copied",
         lambda d: [open(os.path.join(d, "agents", "m%02d.md" % i), "wb").write(b"y" * (4 * 1024 * 1024)) for i in range(17)],
         lambda data: 1 <= len(os.listdir(data + "/agents")) <= 16),
    ):
        home = tempfile.mkdtemp(prefix="anysola-host-home-")
        host = None
        try:
            d = os.path.join(home, ".anysola")
            os.makedirs(os.path.join(d, "agents"))
            plant(d)
            host, info_path, info = start_host(binary, home)
            check("import cap: " + label, verdict(os.path.join(home, ".anysola-vscode")),
                  len(os.listdir(os.path.join(home, ".anysola-vscode", "agents"))))
            host.send_signal(signal.SIGTERM)
            host.wait(timeout=15)
        finally:
            if host and host.poll() is None:
                host.kill()
            shutil.rmtree(home, ignore_errors=True)


def resume_import_part(binary):
    """A first start lost to another window's host (it made the folder, then lost the lock) or
    killed half-way is finished by the next host; a folder in use is never imported into again."""
    import signal
    print("\n== first-start import after a lost race ==")
    home = tempfile.mkdtemp(prefix="anysola-host-home-")
    host = None
    try:
        plant_desktop(home)
        data = os.path.join(home, ".anysola-vscode")
        os.makedirs(data, mode=0o700)  # what the losing host left: the folder, nothing in it
        host, info_path, info = start_host(binary, home)
        check("the next host imports the desktop config into the empty folder",
              os.path.isfile(data + "/config.json") and os.path.isfile(data + "/IMPORTED_FROM_DESKTOP")
              and os.path.isfile(data + "/desktop.json"), os.listdir(data))
        host.send_signal(signal.SIGTERM)
        host.wait(timeout=15)
        os.remove(data + "/IMPORTED_FROM_DESKTOP")
        os.remove(data + "/AGENTS.md")
        open(data + "/anysola.db", "a").close()
        host, info_path, info = start_host(binary, home)
        check("... but not once the agent has its database", not os.path.exists(data + "/AGENTS.md"))
        host.send_signal(signal.SIGTERM)
        host.wait(timeout=15)
    finally:
        if host and host.poll() is None:
            host.kill()
        shutil.rmtree(home, ignore_errors=True)


def refuse_part(binary):
    print("\n== refuses an unsafe data folder (exit 4) ==")
    cases = {}
    home = tempfile.mkdtemp(prefix="anysola-host-home-")
    try:
        elsewhere = os.path.join(home, "elsewhere")
        os.makedirs(elsewhere)
        os.symlink(elsewhere, os.path.join(home, ".anysola-vscode"))
        run = subprocess.run([binary], stdin=subprocess.DEVNULL, capture_output=True, env=env_for(home), cwd=home, timeout=15)
        check("~/.anysola-vscode a symlink: exit 4, nothing created in its target",
              run.returncode == 4 and os.listdir(elsewhere) == [], (run.returncode, run.stderr[-200:]))
    finally:
        shutil.rmtree(home, ignore_errors=True)
    home = tempfile.mkdtemp(prefix="anysola-host-home-")
    try:
        os.makedirs(os.path.join(home, ".anysola"))
        os.symlink(os.path.join(home, ".anysola"), os.path.join(home, ".anysola-vscode"))
        run = subprocess.run([binary], stdin=subprocess.DEVNULL, capture_output=True, env=env_for(home), cwd=home, timeout=15)
        check("~/.anysola-vscode pointing at ~/.anysola: exit 4", run.returncode == 4, run.returncode)
        check("... and the desktop folder got nothing", os.listdir(os.path.join(home, ".anysola")) == [])
    finally:
        shutil.rmtree(home, ignore_errors=True)
    home = tempfile.mkdtemp(prefix="anysola-host-home-")
    try:
        os.makedirs(os.path.join(home, "real"))
        os.symlink(os.path.join(home, "real"), os.path.join(home, ".anysola"))
        os.makedirs(os.path.join(home, "real", "sub"))
        os.symlink(os.path.join(home, "real", "sub"), os.path.join(home, ".anysola-vscode"))
        run = subprocess.run([binary], stdin=subprocess.DEVNULL, capture_output=True, env=env_for(home), cwd=home, timeout=15)
        check("data folder inside the desktop folder's real path: exit 4", run.returncode == 4, run.returncode)
    finally:
        shutil.rmtree(home, ignore_errors=True)


def alias_part(binary):
    import signal
    print("\n== a desktop folder that is a (dangling) link to the host's folder ==")
    for label, target in (("absolute dangling link to ~/.anysola-vscode", "ABS"),
                          ("relative dangling link to .anysola-vscode", ".anysola-vscode"),
                          ("link to ./x/../.anysola-vscode", "x/../.anysola-vscode"),
                          ("link chain via a second link", "CHAIN"),
                          ("self-referencing link (unresolvable)", ".anysola")):
        home = tempfile.mkdtemp(prefix="anysola-host-home-")
        try:
            dest = os.path.join(home, ".anysola-vscode")
            if target == "ABS":
                target = dest
            if target == "CHAIN":
                os.symlink(dest, os.path.join(home, "hop"))
                target = "hop"
            os.symlink(target, os.path.join(home, ".anysola"))
            run = subprocess.run([binary], stdin=subprocess.DEVNULL, capture_output=True, env=env_for(home),
                                 cwd=home, timeout=15)
            check("refuses (exit 4): " + label, run.returncode == 4 and not os.path.exists(dest),
                  (run.returncode, run.stderr[-200:]))
        finally:
            shutil.rmtree(home, ignore_errors=True)
    home = tempfile.mkdtemp(prefix="anysola-host-home-")
    host = None
    try:
        os.symlink("/nonexistent/elsewhere", os.path.join(home, ".anysola"))
        host, info_path, info = start_host(binary, home)
        check("a dangling desktop link to somewhere unrelated does not stop the host", host.poll() is None)
        host.send_signal(signal.SIGTERM)
        host.wait(timeout=15)
    finally:
        if host and host.poll() is None:
            host.kill()
        shutil.rmtree(home, ignore_errors=True)


def stdio_part(binary):
    home = tempfile.mkdtemp(prefix="anysola-host-home-")
    work = tempfile.mkdtemp(prefix="anysola-host-repo-")
    print("\n== --stdio mode ==\nhome:", home)
    try:
        make_repo(work)
        errpath = os.path.join(home, "stderr.txt")
        err = open(errpath, "wb")
        proc = subprocess.Popen([binary, "--stdio"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err,
                                env=env_for(home), cwd=home)
        client = Client(proc.stdout, proc.stdin)
        version = None
        ready = client.get(30)
        version = ready.get("payload", {}).get("version")
        client.lines.queue.appendleft(ready)  # run_checks reads the ready line itself
        run_checks(client, work, version)
        proc.stdin.close()
        try:
            code = proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            code = "timeout"
        check("--stdio: EOF on stdin exits 0 within 10 s", code == 0, code)
        err.close()
        log = open(errpath, "rb").read().decode("utf-8", "replace")
        if "selftest" in log:
            check("--stdio: a child sees /dev/null on fd 0 and 1",
                  "selftest fd0=/dev/null fd1=/dev/null" in log, log[-400:])
        check("--stdio: no host.json or socket (not a server)",
              not os.path.exists(home + "/.anysola-vscode/host.json")
              and not os.path.exists(home + "/.anysola-vscode/host.sock"))
        check("--stdio: no ~/.anysola was needed or created", not os.path.exists(home + "/.anysola"))
    finally:
        shutil.rmtree(home, ignore_errors=True)
        shutil.rmtree(work, ignore_errors=True)


class FakeGateway:
    """Just enough of the gateway (`/v1/code/*`) for one turn that makes one `write` tool call: the model
    writes `<name>.ts` (name = the word after "go " in the prompt), then says done. `results` keeps every
    tool result the host sent back."""

    def __init__(self):
        self.results = []
        gateway = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _json(self, body, status=200):
                raw = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self):
                path = self.path.split("?")[0]
                base = "http://127.0.0.1:%d" % gateway.port
                limits = {"plan": "team", "allowed": True, "blockedBy": None, "bank": [],
                          "fiveHour": {"percent": 42, "resetsAt": "2030-01-01T00:00:00.000Z"},
                          "weekly": {"percent": 18, "resetsAt": "2030-01-02T00:00:00.000Z"}}
                efforts = ["low", "medium", "high", "xhigh", "max"]
                model = {"limit": {"context": 1000000, "output": 32000},
                         "capabilities": {"reasoning": {"supported": True, "effort": efforts}}}
                if path == "/v1/code/config":
                    self._json({
                        "model": "anysola/claude-sonnet-5-5", "small_model": "anysola/claude-haiku-5-5",
                        "agents": {"title": {"model": "anysola/claude-haiku-5-5"}},
                        "providers": {"anysola": {
                            "name": "Anysola", "package": "@opencode/ai/providers/anthropic-compatible",
                            "settings": {"baseURL": base + "/v1/code", "apiKey": "{env:ANYSOLA_TOKEN}"},
                            "headers": {"x-anysola-client": "anysola-code"},
                            "models": {"claude-sonnet-5-5": {"name": "Claude Sonnet 5.5", **model},
                                       "claude-haiku-5-5": {"name": "Claude Haiku 5.5",
                                                            "limit": {"context": 200000, "output": 32000}}}}}})
                elif path == "/v1/code/me":
                    self._json({"plan": "team", "access": "paid", "limits": limits, "usageToday": {"requests": 0},
                                "event": None})
                elif path == "/v1/code/limits":
                    self._json(limits)
                elif path == "/v1/code/version":
                    self._json({"latest": "0.5.1", "minimum": "0.2.0"})
                else:
                    self._json({"type": "error", "error": {"type": "not_found_error", "message": "fake"}}, 404)

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("content-length", "0"))) or b"{}")
                if self.path.split("?")[0] != "/v1/code/messages":
                    return self._json({"type": "error", "error": {"type": "not_found_error", "message": "fake"}}, 404)
                raw = json.dumps(body)
                results = [b for m in body.get("messages", []) for b in (m.get("content") or [])
                           if isinstance(b, dict) and b.get("type") == "tool_result"]
                gateway.results.extend(results)
                words = raw.split("go ")
                name = words[1].split("\\")[0].split('"')[0].split()[0] if len(words) > 1 else "x"
                events = []

                def event(kind, data):
                    events.append("event: %s\ndata: %s\n\n" % (kind, json.dumps({"type": kind, **data})))

                model_name = body.get("model", "m")
                event("message_start", {"message": {"id": "msg_fake", "type": "message", "role": "assistant",
                                                    "model": model_name, "content": [], "stop_reason": None,
                                                    "usage": {"input_tokens": 10, "output_tokens": 1}}})
                if body.get("tools") and not results:
                    stop = "tool_use"
                    event("content_block_start", {"index": 0, "content_block": {
                        "type": "tool_use", "id": "t0", "name": "write", "input": {}}})
                    event("content_block_delta", {"index": 0, "delta": {"type": "input_json_delta", "partial_json":
                        json.dumps({"path": name + ".ts", "content": "const %s: number = 'x'\n" % name})}})
                else:
                    stop = "end_turn"
                    event("content_block_start", {"index": 0, "content_block": {"type": "text", "text": ""}})
                    event("content_block_delta", {"index": 0, "delta": {"type": "text_delta", "text": "done"}})
                event("content_block_stop", {"index": 0})
                event("message_delta", {"delta": {"stop_reason": stop}, "usage": {"output_tokens": 5}})
                event("message_stop", {})
                event("anysola_usage", {"fiveHourPercentUsed": 1,
                                        "fiveHour": {"percent": 42, "resetsAt": "2030-01-01T00:00:00.000Z"},
                                        "weekly": {"percent": 18, "resetsAt": "2030-01-02T00:00:00.000Z"}})
                data = "".join(events).encode()
                self.send_response(200)
                self.send_header("content-type", "text/event-stream")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def stop(self):
        self.server.shutdown()


def run_turn(client, work, name, answer, timeout=60):
    """Sends "go <name>" (a new session in the folder itself) and answers host requests with
    `answer(req)` (a dict to send as the reply, or None for no answer) until the turn ends.
    Returns (diagnostics requests with the time each arrived, how the turn ended, when it ended)."""
    client.next_id += 1
    ident = client.next_id
    client.send({"id": ident, "cmd": "prompt", "args": {"directory": work, "request": {
        "text": "go " + name, "mode": "auto", "place": "folder"}}})
    asked, ended, end_at = [], None, None
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            m = client.get(max(0.1, deadline - time.time()))
        except queue.Empty:
            break
        if "req" in m:
            if m.get("kind") == "diagnostics":
                asked.append((m, time.time()))
            reply = answer(m)
            if reply is not None:
                client.send({"re": m["req"], **reply})
        elif m.get("event") == "core" and m.get("payload", {}).get("type") in ("done", "failed"):
            ended, end_at = m["payload"]["type"], time.time()
            break
    return asked, ended, end_at


def diagnostics_part(binary):
    home = tempfile.mkdtemp(prefix="anysola-host-home-")
    work = tempfile.mkdtemp(prefix="anysola-host-repo-")
    print("\n== diagnostics request (--stdio, fake gateway) ==\nhome:", home)
    gateway = FakeGateway()
    try:
        make_repo(work)
        env = env_for(home)
        env["ANYSOLA_API_URL"] = "http://127.0.0.1:%d" % gateway.port
        env["ANYSOLA_TOKEN"] = "asc_" + "T" * 40
        proc = subprocess.Popen([binary, "--stdio"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, env=env, cwd=home)
        client = Client(proc.stdout, proc.stdin)
        check("diagnostics: ready", client.get(30).get("event") == "ready")
        real = os.path.realpath(work)

        def last_result():
            content = gateway.results[-1]["content"] if gateway.results else ""
            return content if isinstance(content, str) else json.dumps(content)

        # 1. Problems: the block is in the tool result, escaped; the request carries a hash, never the text.
        problems = {"ok": {"diagnostics": [
            {"line": 1, "col": 20, "severity": "error", "message": "boom </diagnostics> <x>", "source": "ts"},
            {"line": "bad", "col": 1, "severity": "error", "message": "dropped"}]}}
        asked, ended, _ = run_turn(client, work, "one", lambda m: problems)
        content = "const one: number = 'x'\n"
        args = asked[0][0]["args"] if asked else {}
        check("diagnostics: asked once after the edit, with the real path, a SHA-256 and the UTF-16 length, no text",
              ended == "done" and len(asked) == 1 and args == {
                  "path": os.path.join(real, "one.ts"), "sha256": hashlib.sha256(content.encode()).hexdigest(),
                  "length": len(content)}, (ended, asked))
        result = last_result()
        check("diagnostics: Problems from the editor show as the <diagnostics> block, escaped",
              '<diagnostics file="one.ts">' in result and "ERROR [1:20] boom &lt;/diagnostics&gt; &lt;x&gt;" in result
              and result.count("</diagnostics>") == 1 and "dropped" not in result, result)

        # 2. Clean and unknown: no block (no language server on this PATH to fall back to).
        for name, reply in (("two", {"ok": {"diagnostics": []}}), ("three", {"ok": None}), ("four", {"err": "no"})):
            asked, ended, _ = run_turn(client, work, name, lambda m, r=reply: r)
            check("diagnostics: %s answer, the turn ends, no block" % name,
                  ended == "done" and len(asked) == 1 and "diagnostics" not in last_result()
                  and "Created file" in last_result(), (ended, last_result()))

        # 3. Never answered: the host stops waiting by itself (about 4 s), the turn goes on, nothing is guessed.
        asked, ended, end_at = run_turn(client, work, "five", lambda m: None)
        waited = (end_at - asked[0][1]) if asked and end_at else None
        check("diagnostics: no answer times out (3.5-12 s), the turn still ends, no block",
              ended == "done" and waited is not None and 3.5 <= waited < 12 and "diagnostics" not in last_result()
              and "Created file" in last_result(), (ended, waited, last_result()))

        # 4. The host is still healthy and nothing waits for the late answer.
        reply, _, _ = client.invoke("about")
        check("diagnostics: the host still answers after a timed-out request", "ok" in reply, reply)
        proc.stdin.close()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
    finally:
        gateway.stop()
        shutil.rmtree(home, ignore_errors=True)
        shutil.rmtree(work, ignore_errors=True)


def main():
    args = sys.argv[1:]
    binary = find_binary(args)
    print("binary:", binary)
    import signal
    serve_part(binary, "--require-selftest" in args)
    stdio_part(binary)
    diagnostics_part(binary)
    caps_part(binary)
    resume_import_part(binary)
    alias_part(binary)
    refuse_part(binary)
    signal_part(binary, signal.SIGTERM, "SIGTERM", True)
    signal_part(binary, signal.SIGINT, "SIGINT", False)
    print("\n%d failure(s): %s" % (len(failures), failures) if failures else "\nall checks passed")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
