// SPDX-License-Identifier: Apache-2.0
//! Read-only counters for entries already selected by the native status caller.
use crate::{borrowed, Bytes};
use std::{ffi::OsStr, fs, os::unix::ffi::OsStrExt, path::Path};

#[repr(C)]
pub struct LiveCounts {
    total: usize,
    files: usize,
    directories: usize,
    unclassified: usize,
    overlay: usize,
    tmpfs: usize,
}

impl LiveCounts {
    fn observe(&mut self, target: &[u8], kind: &[u8]) {
        self.total = self.total.wrapping_add(1);
        match kind {
            b"overlay" => self.overlay = self.overlay.wrapping_add(1),
            b"tmpfs" => self.tmpfs = self.tmpfs.wrapping_add(1),
            _ => (),
        }
        // Match lstat on the old bounded, NUL-terminated pathname buffer.
        let prefix = target.split(|&b| b == 0).next().unwrap_or_default();
        let file_type = if prefix.is_empty() {
            None
        } else {
            fs::symlink_metadata(Path::new(OsStr::from_bytes(prefix)))
                .ok()
                .map(|metadata| metadata.file_type())
        };
        let count = match file_type {
            Some(kind) if kind.is_file() => &mut self.files,
            Some(kind) if kind.is_dir() => &mut self.directories,
            _ => &mut self.unclassified,
        };
        *count = count.wrapping_add(1);
    }
}

/// # Safety
/// Byte views are readable for the call; counts points to an exclusive live C-layout record.
#[no_mangle]
pub unsafe extern "C" fn kagami_observe_mount_count(
    counts: *mut LiveCounts,
    target: Bytes,
    kind: Bytes,
) {
    let Some(counts) = (unsafe { counts.as_mut() }) else {
        return;
    };
    // Length limits match the native fixed buffer and known filesystem labels.
    let target = unsafe { borrowed(target.data, target.len, libc::PATH_MAX as usize - 1) }
        .unwrap_or_default();
    let kind = unsafe { borrowed(kind.data, kind.len, b"overlay".len()) }.unwrap_or_default();
    counts.observe(target, kind);
}
