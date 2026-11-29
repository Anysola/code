//! Process-level platform pieces: the single-instance lock, the private stdio, stderr's log
//! file. No dependency on the rest of the host (it is also type-checked for Windows alone).

use std::fs::File;
use std::path::Path;

#[cfg(unix)]
mod imp {
    use std::fs::File;
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::path::Path;
    use std::sync::atomic::{AtomicI32, Ordering};

    static INPUT: AtomicI32 = AtomicI32::new(-1);
    static OUTPUT: AtomicI32 = AtomicI32::new(-1);

    /// An exclusive, non-blocking lock on `path` for the life of the process; false when
    /// another process holds it.
    pub fn lock(path: &Path) -> std::io::Result<bool> {
        let file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(path)?;
        // SAFETY: flock on a descriptor we own.
        let locked = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0;
        if !locked {
            let error = std::io::Error::last_os_error();
            return match error.raw_os_error() {
                Some(code) if code == libc::EWOULDBLOCK || code == libc::EAGAIN => Ok(false),
                _ => Err(error),
            };
        }
        // Held until the process ends.
        std::mem::forget(file);
        Ok(true)
    }

    pub fn isolate(keep_private: bool) {
        // SAFETY: plain fd calls on this process's own descriptors, before any other thread.
        unsafe {
            if keep_private {
                // Private copies well above the std three, close-on-exec.
                INPUT.store(libc::fcntl(0, libc::F_DUPFD_CLOEXEC, 10), Ordering::SeqCst);
                OUTPUT.store(libc::fcntl(1, libc::F_DUPFD_CLOEXEC, 10), Ordering::SeqCst);
            }
            let null = libc::open(c"/dev/null".as_ptr(), libc::O_RDWR);
            if null >= 0 {
                libc::dup2(null, 0);
                libc::dup2(null, 1);
                if null > 2 {
                    libc::close(null);
                }
            }
        }
    }

    /// Points stderr at the log file (append).
    pub fn redirect_stderr(path: &Path) -> std::io::Result<()> {
        let file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)?;
        // SAFETY: dup2 of a descriptor we own onto fd 2.
        unsafe { libc::dup2(file.as_raw_fd(), 2) };
        Ok(())
    }

    /// Opens a file for reading without following a link at its last component and without
    /// blocking on a FIFO; the caller checks what was opened with [`is_plain_single`].
    pub fn open_nofollow(path: &Path) -> std::io::Result<File> {
        use std::os::unix::fs::OpenOptionsExt;
        std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)
    }

    /// The OPENED file is a regular file with exactly one link.
    pub fn is_plain_single(file: &File) -> std::io::Result<bool> {
        use std::os::unix::fs::MetadataExt;
        let meta = file.metadata()?;
        Ok(meta.is_file() && meta.nlink() == 1)
    }

    pub fn is_link_like(meta: &std::fs::Metadata) -> bool {
        meta.file_type().is_symlink()
    }

    pub fn take() -> (Option<File>, Option<File>) {
        let take = |slot: &AtomicI32| {
            let fd = slot.swap(-1, Ordering::SeqCst);
            // SAFETY: the descriptor was made by `isolate` and is taken once.
            (fd >= 0).then(|| unsafe { File::from_raw_fd(fd) })
        };
        (take(&INPUT), take(&OUTPUT))
    }
}

#[cfg(windows)]
mod imp {
    use std::fs::File;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle};
    use std::path::Path;
    use std::sync::atomic::{AtomicIsize, Ordering};

    use windows_sys::Win32::Foundation::{
        DuplicateHandle, SetHandleInformation, DUPLICATE_SAME_ACCESS, HANDLE, HANDLE_FLAG_INHERIT,
        INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    use windows_sys::Win32::System::Console::{
        GetStdHandle, SetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;

    const GENERIC_READ: u32 = 0x8000_0000;
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const ERROR_SHARING_VIOLATION: i32 = 32;

    static INPUT: AtomicIsize = AtomicIsize::new(0);
    static OUTPUT: AtomicIsize = AtomicIsize::new(0);

    /// An exclusive lock for the life of the process: the file is opened with no sharing, so a
    /// second open fails with a sharing violation.
    pub fn lock(path: &Path) -> std::io::Result<bool> {
        match std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .share_mode(0)
            .open(path)
        {
            Ok(file) => {
                std::mem::forget(file);
                Ok(true)
            }
            Err(error) if error.raw_os_error() == Some(ERROR_SHARING_VIOLATION) => Ok(false),
            Err(error) => Err(error),
        }
    }

    /// A non-inheritable duplicate of a std handle; 0 when there is none.
    fn private_copy(which: u32) -> isize {
        // SAFETY: handle calls on this process's own handles.
        unsafe {
            let handle = GetStdHandle(which);
            if handle.is_null() || handle == INVALID_HANDLE_VALUE {
                return 0;
            }
            let mut copy: HANDLE = std::ptr::null_mut();
            let me = GetCurrentProcess();
            if DuplicateHandle(me, handle, me, &mut copy, 0, 0, DUPLICATE_SAME_ACCESS) == 0 {
                return 0;
            }
            copy as isize
        }
    }

    pub fn isolate(keep_private: bool) {
        if keep_private {
            INPUT.store(private_copy(STD_INPUT_HANDLE), Ordering::SeqCst);
            OUTPUT.store(private_copy(STD_OUTPUT_HANDLE), Ordering::SeqCst);
        }
        // The originals must not reach a child through handle inheritance either.
        uninherit(STD_INPUT_HANDLE);
        uninherit(STD_OUTPUT_HANDLE);
        uninherit(STD_ERROR_HANDLE);
        let name: Vec<u16> = "NUL\0".encode_utf16().collect();
        // Inheritable: the children get this one as their std handles.
        let inheritable = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: std::ptr::null_mut(),
            bInheritHandle: 1,
        };
        // SAFETY: `name` is NUL-terminated and outlives the call.
        unsafe {
            let null = CreateFileW(
                name.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                &inheritable,
                OPEN_EXISTING,
                0,
                std::ptr::null_mut(),
            );
            if null != INVALID_HANDLE_VALUE {
                SetStdHandle(STD_INPUT_HANDLE, null);
                SetStdHandle(STD_OUTPUT_HANDLE, null);
            }
        }
    }

    /// Points stderr at the log file (append). The handle stays open for the process.
    pub fn redirect_stderr(path: &Path) -> std::io::Result<()> {
        let file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)?;
        // SAFETY: a handle we own, kept open (leaked) for the process.
        unsafe { SetStdHandle(STD_ERROR_HANDLE, file.as_raw_handle() as HANDLE) };
        std::mem::forget(file);
        Ok(())
    }

    /// Opens a file for reading, a reparse point (link, junction) itself rather than its target;
    /// the caller checks what was opened with [`is_plain_single`].
    pub fn open_nofollow(path: &Path) -> std::io::Result<File> {
        std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
    }

    /// The OPENED file is not a reparse point or folder and has exactly one link.
    pub fn is_plain_single(file: &File) -> std::io::Result<bool> {
        // SAFETY: a zeroed out-struct for a handle we own.
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle() as HANDLE, &mut info) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
        let bad = FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY;
        Ok(info.dwFileAttributes & bad == 0 && info.nNumberOfLinks == 1)
    }

    pub fn is_link_like(meta: &std::fs::Metadata) -> bool {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }

    /// Makes a std handle non-inheritable (the original, once a private copy is made).
    fn uninherit(which: u32) {
        // SAFETY: handle calls on this process's own std handle.
        unsafe {
            let handle = GetStdHandle(which);
            if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
                SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0);
            }
        }
    }

    pub fn take() -> (Option<File>, Option<File>) {
        let take = |slot: &AtomicIsize| {
            let handle = slot.swap(0, Ordering::SeqCst);
            // SAFETY: the handle was duplicated by `isolate` and is taken once.
            (handle != 0).then(|| unsafe { File::from_raw_handle(handle as *mut _) })
        };
        (take(&INPUT), take(&OUTPUT))
    }
}

/// Exclusive lock on `path` for the process's life; `Ok(false)` when another process holds it.
pub fn lock(path: &Path) -> std::io::Result<bool> {
    imp::lock(path)
}

/// 0 and 1 go to the null device. With `keep_private`, private (close-on-exec) copies of the
/// original stdin/stdout are kept for [`take`] (the `--stdio` client).
pub fn isolate(keep_private: bool) {
    imp::isolate(keep_private);
}

pub fn redirect_stderr(path: &Path) -> std::io::Result<()> {
    imp::redirect_stderr(path)
}

/// Opens `path` for reading without following a link at its end.
pub fn open_nofollow(path: &Path) -> std::io::Result<File> {
    imp::open_nofollow(path)
}

/// The opened file is a plain file with one link (no link, folder, FIFO, device, hard link).
pub fn is_plain_single(file: &File) -> std::io::Result<bool> {
    imp::is_plain_single(file)
}

/// A symlink or (Windows) any reparse point.
pub fn is_link_like(meta: &std::fs::Metadata) -> bool {
    imp::is_link_like(meta)
}

/// The private (stdin, stdout) of `--stdio`, once.
pub fn take() -> (Option<File>, Option<File>) {
    imp::take()
}
