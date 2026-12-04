//! Running one hook command: the `shell` tool's shell and process group, the event on stdin,
//! stdout and stderr read apart. The hook and its process group are killed on a timeout, an
//! interrupted turn, a dropped call and the process's own exit, the same way the `shell` tool's
//! commands are. After the hook exits on its own, whatever it left holding its output pipes is
//! killed too; a child it detached with its output redirected elsewhere survives, as in Claude
//! Code.

use std::ffi::OsString;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

use super::output::Ran;
use crate::tool::shell::exec;

/// What is kept of each stream; the rest is read and dropped.
const MAX_OUTPUT: usize = 1 << 20;
/// How long output is still read after the hook exited while something it started holds a pipe.
const PIPE_GRACE: Duration = Duration::from_secs(1);

pub struct Job<'a> {
    pub shell: &'a str,
    pub command: &'a str,
    pub cwd: &'a Path,
    pub env: Vec<(OsString, OsString)>,
    pub input: Vec<u8>,
    /// Seconds.
    pub timeout: u64,
    /// Whatever the hook leaves running is killed once it exits, even a job that let go of its
    /// output (SessionEnd: nothing of a session outlives its end).
    pub leave_nothing: bool,
}

/// Kills the hook's process tree if its run is dropped before the hook was reaped (a Code Mode
/// program's pending call is aborted, not cancelled).
struct Group {
    pid: u32,
    live: bool,
    /// The leader exited but what it started may still hold its pipes: until the output is
    /// drained (and the group's leftovers killed), dropping the run kills the group.
    draining: bool,
    _tracked: crate::teardown::Tracked,
    /// Its record until it is reaped (see `crate::children`).
    _ours: crate::children::Ours,
    /// Windows: the Job the hook runs in. A process group does not exist there, and a job the hook
    /// backgrounds and leaves behind is no longer reachable from its parent, so only the Job finds it.
    #[cfg(windows)]
    tree: Option<crate::children::Tree>,
    #[cfg(windows)]
    killed: std::sync::atomic::AtomicBool,
}

impl Group {
    fn new(
        pid: u32,
        command: &str,
        child: &tokio::process::Child,
        mark: crate::children::Mark,
    ) -> Group {
        exec::register(pid);
        Group {
            pid,
            live: true,
            draining: false,
            _tracked: crate::teardown::track(format!("hook {pid} running: {command}")),
            _ours: crate::children::adopt_tokio(child, crate::children::Leads::Group, mark),
            #[cfg(windows)]
            tree: None,
            #[cfg(windows)]
            killed: std::sync::atomic::AtomicBool::new(false),
        }
    }

    /// Windows: the hook's Job, attached right after spawning.
    #[cfg(windows)]
    fn hold(&mut self, tree: crate::children::Tree) {
        self.tree = Some(tree);
    }

    fn reaped(&mut self) {
        self.live = false;
        exec::unregister(self.pid);
    }

    /// The leader exited on its own: its group is killed if the run is dropped before
    /// [`Group::drained`] (a SessionEnd pass running out of time, an aborted call).
    fn leader_exited(&mut self) {
        self.reaped();
        self.draining = true;
    }

    fn drained(&mut self) {
        self.draining = false;
    }

    /// Whatever is left in the group (a job the hook put in the background), killed.
    fn kill_leftovers(&self) {
        // The group's id stays taken while any member lives, so this reaches only them.
        #[cfg(unix)]
        exec::signal_group(self.pid, libc::SIGKILL);
        #[cfg(windows)]
        if let Some(tree) = &self.tree {
            if tree.kill() {
                self.killed
                    .store(true, std::sync::atomic::Ordering::Relaxed);
            }
        }
    }
}

impl Drop for Group {
    fn drop(&mut self) {
        #[cfg(windows)]
        if let Some(tree) = self.tree.take() {
            if self.live || self.draining {
                // Dropped before the run was done: the hook and what it started die with it.
                let _ = tree.kill();
            } else if !self.killed.load(std::sync::atomic::Ordering::Relaxed) && !tree.is_empty() {
                // A finished hook that left a detached helper running (a SessionEnd hook that must
                // leave nothing was killed above): closing the Job's handle would kill it, so the
                // handle stays open until the app ends, as a detached process group survives on Unix.
                std::mem::forget(tree);
            }
        }
        if self.live {
            exec::unregister(self.pid);
            // Never waited for: a drop must not hold up its thread (on Windows `taskkill` would,
            // once per hook, past the exit's grace).
            exec::force_kill_detached(self.pid);
        } else if self.draining {
            self.kill_leftovers();
        }
    }
}

/// The stream as text, and whether it was longer than [`MAX_OUTPUT`].
async fn read(pipe: Option<impl AsyncRead + Unpin>) -> (String, bool) {
    let Some(mut pipe) = pipe else {
        return (String::new(), false);
    };
    let mut cut = false;
    let mut out = Vec::new();
    let mut buffer = vec![0; 16 * 1024];
    loop {
        match pipe.read(&mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                let room = MAX_OUTPUT.saturating_sub(out.len());
                cut |= n > room;
                out.extend_from_slice(&buffer[..n.min(room)]);
            }
        }
    }
    (String::from_utf8_lossy(&out).into_owned(), cut)
}

pub async fn run(job: Job<'_>, cancel: &CancellationToken) -> Ran {
    if cancel.is_cancelled() {
        return Ran::Interrupted;
    }
    let mut command = crate::console::tokio_command(job.shell);
    command
        .args(crate::tool::shell::select::args(job.shell, job.command))
        .current_dir(job.cwd)
        .env_clear()
        .envs(job.env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    let mark = crate::children::mark_tokio(&mut command);
    #[cfg(windows)]
    let prepared = crate::children::prepare_tree();
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => return Ran::NotStarted(error.to_string()),
    };
    drop(command);
    let pid = child.id().unwrap_or_default();
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut group = Group::new(pid, job.command, &child, mark);
    #[cfg(windows)]
    group.hold(prepared.attach_tokio(&child, crate::children::Mark::new()));
    // A hook that does not read its input must not block on a full pipe, nor fail us.
    let stdin = child.stdin.take();
    let input = job.input;
    tokio::spawn(async move {
        if let Some(mut stdin) = stdin {
            let _ = stdin.write_all(&input).await;
            let _ = stdin.shutdown().await;
        }
    });
    let mut stdout = tokio::spawn(read(child.stdout.take()));
    let mut stderr = tokio::spawn(read(child.stderr.take()));
    let timeout = Duration::from_secs(job.timeout.max(1));
    let status = tokio::select! {
        status = child.wait() => Some(status.ok()),
        () = tokio::time::sleep(timeout) => None,
        () = cancel.cancelled() => {
            exec::terminate(&mut child, pid).await;
            // The leader is gone; a member that outlived SIGTERM is not left behind.
            group.kill_leftovers();
            group.reaped();
            return Ran::Interrupted;
        }
    };
    let Some(status) = status else {
        exec::terminate(&mut child, pid).await;
        group.kill_leftovers();
        group.reaped();
        return Ran::TimedOut {
            seconds: job.timeout,
        };
    };
    group.leader_exited();
    // Something the hook started may still hold its pipes: it gets a moment, then the group's
    // leftovers are killed (a hook never outlives its run, nor a dropped one).
    let drained = tokio::time::timeout(PIPE_GRACE, async {
        let out = (&mut stdout).await.unwrap_or_default();
        let err = (&mut stderr).await.unwrap_or_default();
        (out, err)
    })
    .await;
    let (stdout, stderr) = match drained {
        Ok(both) => both,
        Err(_) => {
            group.kill_leftovers();
            let out = tokio::time::timeout(PIPE_GRACE, stdout).await;
            let err = tokio::time::timeout(PIPE_GRACE, stderr).await;
            (
                out.ok().and_then(Result::ok).unwrap_or_default(),
                err.ok().and_then(Result::ok).unwrap_or_default(),
            )
        }
    };
    if job.leave_nothing {
        group.kill_leftovers();
    }
    group.drained();
    let ((stdout, cut), (stderr, _)) = (stdout, stderr);
    let code = status.and_then(|s| s.code());
    if cut && code == Some(0) {
        return Ran::OutputTooLarge;
    }
    Ran::Exited {
        code,
        stdout,
        stderr,
    }
}
