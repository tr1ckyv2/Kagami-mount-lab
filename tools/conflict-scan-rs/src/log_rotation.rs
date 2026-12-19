// SPDX-License-Identifier: Apache-2.0
//! Local diagnostic log rotation. Caller retains the existing opt-in and lock.
use super::{borrowed, Bytes};
use std::{
    ffi::{OsStr, OsString},
    fs::{self, File, Metadata, OpenOptions, Permissions},
    io::{self, Read, Write},
    os::unix::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
        io::{AsRawFd, IntoRawFd},
    },
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);
const MARKER_BYTES: u64 = 255;
const MAX_BOOT: usize = 64;

#[derive(Default)]
struct Rotation {
    boot: Vec<u8>,
    pending: bool,
    device: u64,
    inode: u64,
}

fn errno(error: io::Error) -> i32 {
    error.raw_os_error().unwrap_or(libc::EIO)
}

fn invalid() -> io::Error {
    io::Error::from_raw_os_error(libc::EINVAL)
}

fn named(base: &Path, name: &OsStr, suffix: &str) -> PathBuf {
    let mut combined = OsString::from(name);
    combined.push(suffix);
    base.join(combined)
}

fn regular(metadata: &Metadata) -> io::Result<()> {
    if metadata.is_file() && metadata.nlink() == 1 {
        Ok(())
    } else {
        Err(invalid())
    }
}

fn read_marker(path: &Path) -> io::Result<Rotation> {
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Rotation::default()),
        Err(e) => return Err(e),
    };
    regular(&file.metadata()?)?;
    let mut data = Vec::with_capacity(MARKER_BYTES as usize);
    file.take(MARKER_BYTES + 1).read_to_end(&mut data)?;
    if data.len() as u64 > MARKER_BYTES {
        return Err(invalid());
    }
    let Ok(text) = std::str::from_utf8(&data) else {
        return Ok(Rotation::default());
    };
    let mut fields = text.split_ascii_whitespace();
    let (Some(boot), Some(phase), Some(device), Some(inode)) =
        (fields.next(), fields.next(), fields.next(), fields.next())
    else {
        return Ok(Rotation::default());
    };
    let (Ok(device), Ok(inode)) = (device.parse(), inode.parse()) else {
        return Ok(Rotation::default());
    };
    if (phase != "P" && phase != "R") || !valid_boot(boot.as_bytes()) {
        return Ok(Rotation::default());
    }
    Ok(Rotation {
        boot: boot.as_bytes().to_vec(),
        pending: phase == "P",
        device,
        inode,
    })
}

fn valid_boot(boot: &[u8]) -> bool {
    (1..=MAX_BOOT).contains(&boot.len()) && boot.iter().all(|b| b.is_ascii_graphic())
}

fn save_marker(dir: &File, root: &Path, marker: &Path, state: &Rotation) -> io::Result<()> {
    for _ in 0..16 {
        let next = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let temporary = root.join(format!(".log-rotation-{}-{next}", std::process::id()));
        let mut file = match OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&temporary)
        {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        };
        let result = (|| {
            file.write_all(&state.boot)?;
            writeln!(
                file,
                " {} {} {}",
                if state.pending { 'P' } else { 'R' },
                state.device,
                state.inode
            )?;
            file.sync_all()?;
            fs::rename(&temporary, marker)?;
            dir.sync_all()
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        return result;
    }
    Err(io::Error::from_raw_os_error(libc::EEXIST))
}

fn rotate(path: &Path, boot: &[u8]) -> io::Result<File> {
    if !valid_boot(boot) {
        return Err(invalid());
    }
    let parent = path.parent().ok_or_else(invalid)?;
    let name = path.file_name().ok_or_else(invalid)?;
    // Keep the caller's private directory pinned across marker and log renames.
    let dir = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(parent)?;
    let root = PathBuf::from(format!("/proc/self/fd/{}", dir.as_raw_fd()));
    let log = root.join(name);
    let marker = named(&root, name, ".boot");
    let mut state = read_marker(&marker)?;
    let original = match fs::symlink_metadata(&log) {
        Ok(metadata) => {
            regular(&metadata)?;
            Some(metadata)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    if state.boot != boot {
        state = Rotation {
            boot: boot.to_vec(),
            pending: true,
            device: original.as_ref().map_or(0, MetadataExt::dev),
            inode: original.as_ref().map_or(0, MetadataExt::ino),
        };
        save_marker(&dir, &root, &marker, &state)?;
    }
    if state.pending
        && original.as_ref().map_or(false, |old| {
            old.dev() == state.device && old.ino() == state.inode
        })
    {
        let now = fs::symlink_metadata(&log)?;
        regular(&now)?;
        if now.dev() != state.device || now.ino() != state.inode {
            return Err(io::Error::from_raw_os_error(libc::EAGAIN));
        }
        fs::rename(&log, named(&root, name, ".old"))?;
    }
    let file = OpenOptions::new()
        .append(true)
        .create(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(&log)?;
    regular(&file.metadata()?)?;
    file.set_permissions(Permissions::from_mode(0o600))?;
    if state.pending {
        state.pending = false;
        save_marker(&dir, &root, &marker, &state)?;
    }
    Ok(file)
}

/// # Safety
/// Nonempty input slices must be readable for this synchronous call. output_fd
/// must be writable. The caller holds the established rotation lock; on success
/// it owns the returned append-only fd.
#[no_mangle]
unsafe extern "C" fn kagami_prepare_diagnostic_log(
    path: Bytes,
    boot: Bytes,
    output_fd: *mut i32,
) -> i32 {
    if output_fd.is_null() {
        return libc::EINVAL;
    }
    let run = || -> io::Result<File> {
        let path = unsafe { borrowed(path.data, path.len, 4096).map_err(|_| invalid())? };
        let boot = unsafe { borrowed(boot.data, boot.len, MAX_BOOT).map_err(|_| invalid())? };
        rotate(Path::new(OsStr::from_bytes(path)), boot)
    };
    match std::panic::catch_unwind(run) {
        Ok(Ok(file)) => {
            // SAFETY: caller has supplied a valid output slot and takes ownership.
            unsafe { output_fd.write(file.into_raw_fd()) };
            0
        }
        Ok(Err(error)) => errno(error),
        Err(_) => libc::EIO,
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, DirBuilderExt};

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            for _ in 0..16 {
                let next = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
                let dir = std::env::temp_dir().join(format!(
                    "kagami-rotation-test-{}-{next}",
                    std::process::id()
                ));
                match fs::DirBuilder::new().mode(0o700).create(&dir) {
                    Ok(()) => return Self(dir),
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                    Err(e) => panic!("cannot create log fixture: {e}"),
                }
            }
            panic!("cannot reserve a log fixture directory");
        }

        fn path(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn appends_without_rotating_twice_in_the_same_boot() {
        let f = Fixture::new();
        let log = f.path("daemon.log");
        fs::write(&log, b"previous\n").unwrap();
        rotate(&log, b"first").unwrap().write_all(b"a\n").unwrap();
        rotate(&log, b"first").unwrap().write_all(b"b\n").unwrap();
        assert_eq!(fs::read(&log).unwrap(), b"a\nb\n");
        assert_eq!(fs::read(f.path("daemon.log.old")).unwrap(), b"previous\n");
        assert_eq!(fs::metadata(&log).unwrap().mode() & 0o777, 0o600);

        drop(rotate(&log, b"second").unwrap());
        assert!(fs::read(&log).unwrap().is_empty());
        assert_eq!(fs::read(f.path("daemon.log.old")).unwrap(), b"a\nb\n");
        assert!(!read_marker(&f.path("daemon.log.boot")).unwrap().pending);
    }

    #[test]
    fn pending_journal_recovers_on_either_side_of_rename() {
        for already_renamed in [false, true] {
            let f = Fixture::new();
            let log = f.path("daemon.log");
            let old = f.path("daemon.log.old");
            let marker = f.path("daemon.log.boot");
            fs::write(&log, b"previous\n").unwrap();
            let previous = fs::metadata(&log).unwrap();
            fs::write(
                &marker,
                format!("boot P {} {}\n", previous.dev(), previous.ino()),
            )
            .unwrap();
            if already_renamed {
                fs::rename(&log, &old).unwrap();
                fs::write(&log, b"current\n").unwrap();
            }
            rotate(&log, b"boot").unwrap().write_all(b"new\n").unwrap();
            assert_eq!(fs::metadata(&old).unwrap().ino(), previous.ino());
            assert_eq!(fs::read(&old).unwrap(), b"previous\n");
            let expected: &[u8] = if already_renamed {
                b"current\nnew\n"
            } else {
                b"new\n"
            };
            assert_eq!(fs::read(&log).unwrap(), expected);
            let state = read_marker(&marker).unwrap();
            assert_eq!(state.boot, b"boot");
            assert!(!state.pending);
        }
    }

    #[test]
    fn invalid_log_or_marker_leaves_existing_data_untouched() {
        let f = Fixture::new();
        let log = f.path("daemon.log");
        let marker = f.path("daemon.log.boot");
        let other = f.path("unrelated");
        fs::write(&other, b"untouched").unwrap();
        fs::hard_link(&other, &log).unwrap();
        assert_eq!(
            rotate(&log, b"boot").unwrap_err().raw_os_error(),
            Some(libc::EINVAL)
        );
        assert!(!marker.exists());
        assert_eq!(fs::read(&other).unwrap(), b"untouched");
        fs::remove_file(&log).unwrap();
        fs::write(&log, b"original").unwrap();
        symlink(&other, &marker).unwrap();
        assert_eq!(
            rotate(&log, b"boot").unwrap_err().raw_os_error(),
            Some(libc::ELOOP)
        );
        assert_eq!(fs::read(&other).unwrap(), b"untouched");
        fs::remove_file(&marker).unwrap();
        let oversized = vec![b'x'; MARKER_BYTES as usize + 1];
        fs::write(&marker, &oversized).unwrap();
        assert_eq!(
            rotate(&log, b"boot").unwrap_err().raw_os_error(),
            Some(libc::EINVAL)
        );
        assert_eq!(fs::read(&marker).unwrap(), oversized);
        assert_eq!(fs::read(&log).unwrap(), b"original");
        assert!(!f.path("daemon.log.old").exists());
    }
}
