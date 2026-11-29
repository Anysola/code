//! Where clients of the shared host connect: a Unix socket in the data folder, or a named pipe
//! for the current user only (Windows); plus `host.json`, which tells a client where and how.
//! No dependency on the rest of the host (it is also type-checked for Windows alone).

use std::io;
use std::path::Path;

use tokio::io::{AsyncRead, AsyncWrite};

pub type Reader = Box<dyn AsyncRead + Send + Unpin>;
pub type Writer = Box<dyn AsyncWrite + Send + Unpin>;

/// `bytes` random bytes as lowercase hex.
pub fn random_hex(bytes: usize) -> io::Result<String> {
    let mut buffer = vec![0u8; bytes];
    getrandom::fill(&mut buffer).map_err(|e| io::Error::other(e.to_string()))?;
    Ok(buffer.iter().map(|b| format!("{b:02x}")).collect())
}

/// Equal in time that depends only on the length.
pub fn same_token(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

/// HMAC-SHA256 (RFC 2104) as lowercase hex.
pub fn hmac_sha256_hex(key: &[u8], message: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut block = [0u8; 64];
    if key.len() > 64 {
        block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let pad = |byte: u8| block.map(|b| b ^ byte);
    let mut inner = Sha256::new();
    inner.update(pad(0x36));
    inner.update(message);
    let mut outer = Sha256::new();
    outer.update(pad(0x5c));
    outer.update(inner.finalize());
    outer
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn hmac_matches_rfc_4231() {
        assert_eq!(
            super::hmac_sha256_hex(b"Jefe", b"what do ya want for nothing?"),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
        // A key longer than the block is hashed first (RFC 4231 case 6).
        assert_eq!(
            super::hmac_sha256_hex(
                &[0xaa; 131],
                b"Test Using Larger Than Block-Size Key - Hash Key First"
            ),
            "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"
        );
    }
}

const INFO: &str = "host.json";

/// Writes `host.json` whole or not at all (temp file, then rename); Unix mode 0600.
pub fn write_info(data: &Path, text: &str) -> io::Result<()> {
    use std::io::Write;
    let temp = data.join(format!("host.json.{}.tmp", std::process::id()));
    let mut options = std::fs::OpenOptions::new();
    options.create(true).truncate(true).write(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&temp)?;
    file.write_all(text.as_bytes())?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&temp, data.join(INFO)).inspect_err(|_| {
        let _ = std::fs::remove_file(&temp);
    })
}

pub fn remove_info(data: &Path) {
    let _ = std::fs::remove_file(data.join(INFO));
}

#[cfg(unix)]
mod imp {
    use std::io;
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    use std::os::unix::net::UnixListener as StdListener;
    use std::path::{Path, PathBuf};

    use tokio::net::UnixListener;

    use super::{random_hex, Reader, Writer};

    /// sockaddr_un has about 104 bytes of path.
    const LONGEST: usize = 100;

    pub struct Listener {
        path: PathBuf,
        /// A private folder made because the data folder's path is too long for a socket.
        dir: Option<PathBuf>,
        std: Option<StdListener>,
        tokio: Option<UnixListener>,
    }

    /// Whether the peer runs in the host's own mount namespace, by its pid at connect time
    /// (`SO_PEERCRED`). Fail-closed: a peer whose namespace can't be read is not ours. The
    /// shell sandbox (bwrap) always makes a new mount namespace, so whatever a sandboxed command
    /// learns (the key, the socket's path), it is never served. Linux only: elsewhere there is
    /// no shell sandbox to hold.
    #[cfg(target_os = "linux")]
    pub(crate) fn same_mount_namespace(stream: &tokio::net::UnixStream) -> bool {
        let ns = |who: &str| std::fs::read_link(format!("/proc/{who}/ns/mnt")).ok();
        // No namespaces to read here at all (WSL 1, some gVisor): no bwrap sandbox can run
        // either, so there is nothing to tell apart.
        let Some(ours) = ns("self") else {
            return true;
        };
        let Some(pid) = stream.peer_cred().ok().and_then(|c| c.pid()) else {
            return false;
        };
        match ns(&pid.to_string()) {
            Some(theirs) => theirs == ours,
            // A process that is not dumpable can't be read (an editor's sandboxed helper may be
            // one). Every sandboxed command is a descendant of this host (bwrap runs under it and
            // its pid namespace dies with it), so an unreadable peer is served only when it is not.
            None => !descends_from_us(pid),
        }
    }

    /// Whether `pid` is this process or one of its descendants, by the parent chain in
    /// `/proc/<pid>/stat` (readable for any process). Unknown counts as a descendant (refused).
    #[cfg(target_os = "linux")]
    fn descends_from_us(pid: i32) -> bool {
        let us = std::process::id() as i32;
        let mut at = pid;
        for _ in 0..256 {
            if at == us {
                return true;
            }
            if at <= 1 {
                return false;
            }
            let Ok(stat) = std::fs::read_to_string(format!("/proc/{at}/stat")) else {
                return true;
            };
            // `pid (comm) state ppid ...`: the name may hold spaces and parentheses.
            let Some(ppid) = stat
                .rsplit_once(')')
                .and_then(|(_, rest)| rest.split_whitespace().nth(1))
                .and_then(|p| p.parse::<i32>().ok())
            else {
                return true;
            };
            at = ppid;
        }
        true
    }

    #[cfg(not(target_os = "linux"))]
    pub(crate) fn same_mount_namespace(_: &tokio::net::UnixStream) -> bool {
        true
    }

    impl Listener {
        pub fn bind(data: &Path) -> io::Result<Self> {
            let mut path = data.join("host.sock");
            let mut dir = None;
            if path.as_os_str().len() > LONGEST {
                let made = std::env::temp_dir().join(format!("anysola-code-{}", random_hex(8)?));
                std::fs::DirBuilder::new().mode(0o700).create(&made)?;
                path = made.join("host.sock");
                dir = Some(made);
            }
            // We hold the instance lock: whatever is there is a dead host's.
            match std::fs::remove_file(&path) {
                Ok(()) => {}
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => return Err(e),
            }
            let std = StdListener::bind(&path)?;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
            std.set_nonblocking(true)?;
            Ok(Listener {
                path,
                dir,
                std: Some(std),
                tokio: None,
            })
        }

        pub fn address(&self) -> String {
            self.path.to_string_lossy().into_owned()
        }

        pub async fn accept(&mut self) -> io::Result<(Reader, Writer)> {
            if let Some(std) = self.std.take() {
                self.tokio = Some(UnixListener::from_std(std)?);
            }
            let listener = self
                .tokio
                .as_ref()
                .ok_or_else(|| io::Error::other("no listener"))?;
            loop {
                let (stream, _) = listener.accept().await?;
                if !same_mount_namespace(&stream) {
                    // A sandboxed command (bwrap always gives it a mount namespace of its own) is
                    // never served, even with the token: the sandbox would not hold otherwise.
                    continue;
                }
                let (read, write) = stream.into_split();
                return Ok((Box::new(read), Box::new(write)));
            }
        }

        pub fn cleaner(&self) -> Box<dyn Fn() + Send + Sync> {
            let (path, dir) = (self.path.clone(), self.dir.clone());
            Box::new(move || {
                let _ = std::fs::remove_file(&path);
                if let Some(dir) = &dir {
                    let _ = std::fs::remove_dir(dir);
                }
            })
        }
    }
}

#[cfg(windows)]
mod imp {
    use std::io;
    use std::path::Path;

    use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
    use windows_sys::Win32::Foundation::{CloseHandle, LocalFree, HANDLE};
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
    };
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenUser, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    use super::{random_hex, Reader, Writer};

    /// A security descriptor that only the current user can open the pipe with.
    struct Acl(SECURITY_ATTRIBUTES);

    // SAFETY: the descriptor is made once, never freed or changed.
    unsafe impl Send for Acl {}
    unsafe impl Sync for Acl {}

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// The current user's SID as text (`S-1-5-21-…`).
    fn user_sid() -> io::Result<String> {
        // SAFETY: Win32 calls with buffers sized by the first call's answer.
        unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut needed = 0u32;
            GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut needed);
            // 8-byte aligned storage for the TOKEN_USER the call writes.
            let mut buffer = vec![0u64; (needed as usize).div_ceil(8).max(1)];
            let got = GetTokenInformation(
                token,
                TokenUser,
                buffer.as_mut_ptr().cast(),
                needed,
                &mut needed,
            );
            let read = if got == 0 {
                Err(io::Error::last_os_error())
            } else {
                let user = &*(buffer.as_ptr() as *const TOKEN_USER);
                let mut text: *mut u16 = std::ptr::null_mut();
                if ConvertSidToStringSidW(user.User.Sid, &mut text) == 0 {
                    Err(io::Error::last_os_error())
                } else {
                    let mut length = 0;
                    while *text.add(length) != 0 {
                        length += 1;
                    }
                    let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, length));
                    LocalFree(text.cast());
                    Ok(sid)
                }
            };
            CloseHandle(token);
            read
        }
    }

    fn acl() -> io::Result<Acl> {
        let sddl = wide(&format!("D:P(A;;GA;;;{})", user_sid()?));
        let mut descriptor = std::ptr::null_mut();
        // SAFETY: `sddl` is NUL-terminated; the descriptor is leaked on purpose.
        let made = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                1,
                &mut descriptor,
                std::ptr::null_mut(),
            )
        };
        if made == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Acl(SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        }))
    }

    pub struct Listener {
        name: String,
        acl: Acl,
        next: Option<NamedPipeServer>,
    }

    fn create(name: &str, acl: &Acl, first: bool) -> io::Result<NamedPipeServer> {
        let mut attributes = acl.0;
        // SAFETY: `attributes` points at a live descriptor for the call.
        unsafe {
            ServerOptions::new()
                .first_pipe_instance(first)
                .reject_remote_clients(true)
                .create_with_security_attributes_raw(
                    name,
                    (&mut attributes as *mut SECURITY_ATTRIBUTES).cast(),
                )
        }
    }

    impl Listener {
        /// Must run inside the runtime's context (the pipe registers with it).
        pub fn bind(_data: &Path) -> io::Result<Self> {
            let name = format!(r"\\.\pipe\anysola-code-{}", random_hex(16)?);
            let acl = acl()?;
            let first = create(&name, &acl, true)?;
            Ok(Listener {
                name,
                acl,
                next: Some(first),
            })
        }

        pub fn address(&self) -> String {
            self.name.clone()
        }

        pub async fn accept(&mut self) -> io::Result<(Reader, Writer)> {
            let server = match self.next.take() {
                Some(server) => server,
                None => create(&self.name, &self.acl, false)?,
            };
            server.connect().await?;
            // The next client's instance exists before this one is served.
            self.next = Some(create(&self.name, &self.acl, false)?);
            let (read, write) = tokio::io::split(server);
            Ok((Box::new(read), Box::new(write)))
        }

        pub fn cleaner(&self) -> Box<dyn Fn() + Send + Sync> {
            Box::new(|| {})
        }
    }
}

/// Where the host listens.
pub struct Listener(imp::Listener);

impl Listener {
    /// Creates the endpoint in (or for) `data`; inside the runtime's context.
    pub fn bind(data: &Path) -> io::Result<Self> {
        imp::Listener::bind(data).map(Listener)
    }

    /// The socket path or pipe name, as written to `host.json`.
    pub fn address(&self) -> String {
        self.0.address()
    }

    pub async fn accept(&mut self) -> io::Result<(Reader, Writer)> {
        self.0.accept().await
    }

    /// Removes what `bind` made (the socket file); callable after the listener moved away.
    pub fn cleaner(&self) -> Box<dyn Fn() + Send + Sync> {
        self.0.cleaner()
    }
}
