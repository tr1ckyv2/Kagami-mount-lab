// SPDX-License-Identifier: Apache-2.0
//! Discovery of staged/installed directory names and parsing of display fields.
//! No backend selection, rule parsing, mounts, or writes.
use super::{borrowed, Bytes};
use std::{
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io,
    os::unix::{
        ffi::OsStrExt,
        fs::OpenOptionsExt,
        io::{AsRawFd, FromRawFd},
    },
    path::Path,
    ptr,
};

const MAX_ENTRIES: usize = 65_536;
const RESERVED: usize = 32;
const MAX_PATH: usize = 4096;
type IndexEmit = extern "C" fn(*mut libc::c_void, *const u8, usize, usize) -> i32;

fn errno(error: io::Error) -> i32 {
    error.raw_os_error().unwrap_or(libc::EIO)
}

fn scan(
    root: &[u8],
    staged: bool,
    seen: &mut usize,
    limit: usize,
    rows: &mut usize,
    buffer: &mut Vec<u8>,
) -> Result<(), i32> {
    if root.is_empty() {
        return Ok(());
    }
    if root.contains(&0) {
        return Err(libc::EINVAL);
    }
    let root = Path::new(OsStr::from_bytes(root));
    let fd = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NONBLOCK)
        .open(root)
    {
        Ok(fd) => fd,
        Err(e) if matches!(e.raw_os_error(), Some(libc::ENOENT | libc::ENOTDIR)) => return Ok(()),
        Err(e) => return Err(errno(e)),
    };
    let proc_path = format!("/proc/self/fd/{}", fd.as_raw_fd());
    for item in fs::read_dir(&proc_path).map_err(errno)? {
        let item = item.map_err(errno)?;
        *seen += 1;
        if *seen > limit {
            return Err(libc::EOVERFLOW);
        }
        let kind = item.file_type().map_err(errno)?;
        let directory = if kind.is_symlink() {
            // Match the native directory index's symlink classification.
            // Stat only: do not enumerate the symlink's target or read files.
            match fs::metadata(item.path()) {
                Ok(meta) => meta.is_dir(),
                Err(e) if e.kind() == io::ErrorKind::NotFound => false,
                Err(e) => return Err(errno(e)),
            }
        } else {
            kind.is_dir()
        };
        if !directory {
            continue;
        }
        let name = item.file_name();
        let name = name.as_bytes();
        if name.is_empty() || name.len() > 255 || name.contains(&0) {
            return Err(libc::EINVAL);
        }
        buffer.push(if staged { b'1' } else { b'0' });
        buffer.extend_from_slice(name);
        buffer.push(0);
        *rows += 1;
    }
    Ok(())
}

/// # Safety
/// Nonempty roots must be valid readable slices during the synchronous call;
/// emit must not unwind and must consume the borrowed packet immediately.
#[no_mangle]
pub unsafe extern "C" fn kagami_read_module_index(
    root: Bytes,
    staged: Bytes,
    runtime_count: usize,
    emit: IndexEmit,
    context: *mut libc::c_void,
) -> i32 {
    let run = || -> Result<(), i32> {
        let limit = MAX_ENTRIES
            .checked_sub(RESERVED)
            .and_then(|n| n.checked_sub(runtime_count))
            .ok_or(libc::EOVERFLOW)?;
        let root = unsafe { borrowed(root.data, root.len, MAX_PATH).map_err(|_| libc::EINVAL)? };
        let staged =
            unsafe { borrowed(staged.data, staged.len, MAX_PATH).map_err(|_| libc::EINVAL)? };
        let mut buffer = Vec::new();
        let mut seen = 0;
        let mut count = 0;
        scan(root, false, &mut seen, limit, &mut count, &mut buffer)?;
        scan(staged, true, &mut seen, limit, &mut count, &mut buffer)?;
        let error = emit(context, buffer.as_ptr(), buffer.len(), count);
        if error == 0 {
            Ok(())
        } else {
            Err(error)
        }
    };
    match std::panic::catch_unwind(run) {
        Ok(Ok(())) => 0,
        Ok(Err(code)) => code,
        Err(_) => libc::EIO,
    }
}

#[repr(C)]
pub struct Fields {
    name: Bytes,
    version: Bytes,
    author: Bytes,
    description: Bytes,
}

fn span(bytes: Option<&[u8]>) -> Bytes {
    match bytes {
        Some(bytes) => Bytes {
            data: bytes.as_ptr(),
            len: bytes.len(),
        },
        None => Bytes {
            data: ptr::null(),
            len: 0,
        },
    }
}

/// # Safety
/// Input must be readable for len bytes; out must point to a writable Fields.
/// Returned slices borrow the input and must not outlive it.
#[no_mangle]
pub unsafe extern "C" fn kagami_parse_module_fields(
    data: *const u8,
    len: usize,
    out: *mut Fields,
) -> i32 {
    if out.is_null() {
        return libc::EINVAL;
    }
    let Ok(bytes) = (unsafe { borrowed(data, len, kagami_module_props::MAX_BYTES) }) else {
        return libc::EOVERFLOW;
    };
    let Ok(fields) = kagami_module_props::parse(bytes) else {
        return libc::EOVERFLOW;
    };
    let result = Fields {
        name: span(fields.name),
        version: span(Some(fields.version)),
        author: span(Some(fields.author)),
        description: span(Some(fields.description)),
    };
    // SAFETY: valid, writable storage supplied by the synchronous caller.
    unsafe { ptr::write(out, result) };
    0
}

/// Read only the existing display fields from an already open module directory.
/// Returns -1 when file metadata is unavailable, keeping the caller's previous
/// output untouched, and a positive errno for a hard error.
/// # Safety
/// The descriptor remains valid for the call. Scratch must point to writable
/// storage of capacity bytes, and out to a disjoint writable Fields record.
/// Result views must not outlive the caller's scratch buffer.
#[no_mangle]
pub unsafe extern "C" fn kagami_read_module_fields_at(
    directory: libc::c_int,
    scratch: *mut u8,
    capacity: usize,
    out: *mut Fields,
) -> i32 {
    const LIMIT: usize = kagami_module_props::MAX_BYTES;
    if scratch.is_null() || out.is_null() || capacity < LIMIT + 1 {
        return libc::ENOBUFS;
    }
    // SAFETY: fixed NUL-terminated pathname and a live directory descriptor.
    let fd = unsafe {
        libc::openat(
            directory,
            b"module.prop\0".as_ptr().cast(),
            libc::O_RDONLY | libc::O_CLOEXEC | libc::O_NONBLOCK,
        )
    };
    if fd < 0 {
        return -1;
    }
    // SAFETY: openat returned a new owned descriptor.
    let file = unsafe { File::from_raw_fd(fd) };
    if !matches!(file.metadata(), Ok(info) if info.is_file()) {
        return -1;
    }
    let mut used = 0;
    loop {
        // Read only to the initialized prefix bound. Use a raw pointer because
        // caller-provided scratch outside that prefix need not be initialized.
        let count =
            unsafe { libc::read(file.as_raw_fd(), scratch.add(used).cast(), LIMIT + 1 - used) };
        if count < 0 && io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
            continue;
        }
        if count <= 0 {
            break;
        }
        used += count as usize;
        if used > LIMIT {
            return libc::EOVERFLOW;
        }
    }
    // SAFETY: only bytes written by read are parsed, and out remains writable.
    unsafe { kagami_parse_module_fields(scratch, used, out) }
}
