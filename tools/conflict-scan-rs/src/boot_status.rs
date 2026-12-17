// SPDX-License-Identifier: Apache-2.0
//! Read-only decoding of the existing local boot status records.
use crate::{borrowed, Bytes, MAX_PATH};
use std::{
    ffi::OsStr,
    fs::File,
    io::{self, BufReader, Read},
    os::unix::ffi::OsStrExt,
    path::Path,
};

#[repr(C)]
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Stage {
    // Missing is 0, "running" is 1, and a numeric result is 2 + its value.
    result: u32,
    phase: u32,
}

#[repr(C)]
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Backend {
    count: usize,
    state: u32,
    cleanup: u32,
}

fn whitespace(byte: u8) -> bool {
    matches!(byte, b' ' | 9..=13)
}

fn word(
    input: &mut impl Iterator<Item = io::Result<u8>>,
    limit: usize,
) -> Result<Option<Vec<u8>>, ()> {
    let mut out = Vec::new();
    for byte in input {
        let byte = byte.map_err(|_| ())?;
        if whitespace(byte) {
            if !out.is_empty() {
                break;
            }
        } else {
            if out.len() == limit {
                return Err(());
            }
            out.push(byte);
        }
    }
    Ok((!out.is_empty()).then_some(out))
}

fn extra(input: &mut impl Iterator<Item = io::Result<u8>>) -> bool {
    input.map_while(Result::ok).any(|byte| !whitespace(byte))
}

fn decimal(input: &mut impl Iterator<Item = io::Result<u8>>) -> Option<usize> {
    let mut out = None;
    for byte in input {
        let byte = byte.ok()?;
        if whitespace(byte) {
            if out.is_some() {
                break;
            }
        } else if byte.is_ascii_digit() {
            let value = out.unwrap_or(0usize).checked_mul(10)?;
            out = Some(value.checked_add(usize::from(byte - b'0'))?);
        } else {
            return None;
        }
    }
    out
}

fn stage(source: impl Read, boot: &[u8]) -> Option<Stage> {
    let mut input = BufReader::new(source).bytes();
    if word(&mut input, boot.len()).ok()?? != boot {
        return None;
    }
    let result = word(&mut input, 7).ok()??;
    let result = if result == b"running" {
        1
    } else {
        if !result.iter().all(u8::is_ascii_digit) || (result.len() > 1 && result[0] == b'0') {
            return None;
        }
        2 + u32::from(std::str::from_utf8(&result).ok()?.parse::<u8>().ok()?)
    };
    let phase = match word(&mut input, 18).ok().flatten().as_deref() {
        Some(b"start") if result == 1 => 1,
        Some(b"prepare-apks") if result == 1 => 2,
        Some(b"prepare-hosts") if result == 1 => 3,
        Some(b"mount-all") if result == 1 => 4,
        Some(b"mount-finished") if result > 1 => 5,
        Some(b"controller-missing") if result == 129 => 6,
        _ => 0,
    };
    Some(Stage {
        result,
        phase: if extra(&mut input) { 0 } else { phase },
    })
}

fn backend(source: impl Read, boot: &[u8]) -> Option<Backend> {
    let mut input = BufReader::new(source).bytes();
    if word(&mut input, boot.len()).ok()?? != boot {
        return None;
    }
    let state = match word(&mut input, 7).ok()??.as_slice() {
        b"ok" => 1,
        b"failed" => 2,
        b"skipped" => 3,
        _ => return None,
    };
    let count = decimal(&mut input)?;
    let cleanup = match word(&mut input, 18).ok()? {
        None => 0,
        Some(raw) if state == 2 && raw == b"cleanup_incomplete" && !extra(&mut input) => 1,
        _ => return None,
    };
    Some(Backend {
        count,
        state,
        cleanup,
    })
}

unsafe fn collect<T>(
    path: Bytes,
    boot: Bytes,
    decode: impl FnOnce(File, &[u8]) -> Option<T>,
) -> Option<T> {
    // SAFETY: Both views are borrowed only for this call.
    let path = unsafe { borrowed(path.data, path.len, MAX_PATH).ok()? };
    let boot = unsafe { borrowed(boot.data, boot.len, MAX_PATH).ok()? };
    if path.contains(&0) || boot.is_empty() || boot.contains(&0) {
        return None;
    }
    let file = File::open(Path::new(OsStr::from_bytes(path))).ok()?;
    decode(file, boot)
}

/// # Safety
/// Inputs must point to live readable byte slices for this synchronous call.
#[no_mangle]
pub unsafe extern "C" fn kagami_read_mount_stage(path: Bytes, boot: Bytes) -> Stage {
    unsafe { collect(path, boot, stage) }.unwrap_or_default()
}

/// # Safety
/// Inputs must point to live readable byte slices for this synchronous call.
#[no_mangle]
pub unsafe extern "C" fn kagami_read_backend_result(path: Bytes, boot: Bytes) -> Backend {
    unsafe { collect(path, boot, backend) }.unwrap_or_default()
}
