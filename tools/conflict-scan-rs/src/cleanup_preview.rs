// SPDX-License-Identifier: Apache-2.0
//! Offline interpretation of an ordinary backend's cleanup journal.
use super::Bytes;
use std::{collections::BTreeSet, ffi::c_void, slice};

const LIMIT: usize = 64 * 1024;
const MAX_ROWS: usize = 512;

struct Row {
    path: Vec<u8>,
    identity: [u64; 3],
}

fn space(byte: &u8) -> bool {
    matches!(byte, b' ' | 9..=13)
}

fn trimmed(line: &[u8]) -> &[u8] {
    let start = line.iter().position(|b| !space(b)).unwrap_or(line.len());
    &line[start..]
}

fn parse_line(mut line: &[u8]) -> Option<Row> {
    let mut identity = [0; 3];
    for number in &mut identity {
        line = trimmed(line);
        let len = line.iter().position(space).unwrap_or(line.len());
        let (field, rest) = line.split_at(len);
        if field.is_empty() || !field.iter().all(u8::is_ascii_digit) {
            return None;
        }
        *number = std::str::from_utf8(field).ok()?.parse().ok()?;
        line = rest;
    }
    if identity[0] == 0 || identity[2] == 0 {
        return None;
    }
    let mut tail = trimmed(line).strip_prefix(b"\"")?.iter();
    let mut path = Vec::new();
    loop {
        match tail.next()? {
            b'"' => break,
            b'\\' => path.push(*tail.next()?),
            &byte => path.push(byte),
        }
    }
    if !tail.all(space)
        || path.len() < 2
        || path.first() != Some(&b'/')
        || path.iter().any(|byte| matches!(byte, 0 | b'\r' | b'\n'))
        || path[1..]
            .split(|&byte| byte == b'/')
            .any(|part| matches!(part, b"" | b"." | b".."))
    {
        return None;
    }
    Some(Row { path, identity })
}

fn parse(content: &[u8], boot: &[u8]) -> Option<Vec<Row>> {
    if boot.is_empty() || content.len() > LIMIT {
        return None;
    }
    let mut lines = content.strip_suffix(b"\n")?.split(|&byte| byte == b'\n');
    if lines.next()?.strip_prefix(b"KAGAMI_MOUNTS_V2 ")? != boot {
        return None;
    }
    let mut unique = BTreeSet::new();
    let mut rows = Vec::new();
    for line in lines {
        if rows.len() >= MAX_ROWS {
            return None;
        }
        let row = parse_line(line)?;
        if !unique.insert(row.path.clone()) {
            return None;
        }
        rows.push(row);
    }
    (!rows.is_empty()).then_some(rows)
}

#[repr(C)]
#[derive(Default)]
pub struct CleanupCounts {
    sampled: u32,
    retained: u32,
    unmatched: u32,
}

type Probe = extern "C" fn(*const c_void, *const u8, usize, u64, u64, u64) -> u8;

unsafe fn view(value: &Bytes) -> Option<&[u8]> {
    if value.len == 0 || value.len > LIMIT || value.data.is_null() {
        return None;
    }
    // SAFETY: The FFI caller guarantees readable memory for the call.
    Some(unsafe { slice::from_raw_parts(value.data, value.len) })
}

/// # Safety
/// Both views and the callback context must remain valid for this call.
/// The callback must not unwind or retain the target pointer.
#[no_mangle]
pub unsafe extern "C" fn kagami_preview_cleanup(
    content: Bytes,
    boot: Bytes,
    probe: Option<Probe>,
    context: *const c_void,
) -> CleanupCounts {
    let (Some(content), Some(boot), Some(probe)) =
        (unsafe { view(&content) }, unsafe { view(&boot) }, probe)
    else {
        return CleanupCounts::default();
    };
    let Some(rows) = parse(content, boot) else {
        return CleanupCounts::default();
    };
    let mut result = CleanupCounts {
        sampled: 1,
        ..CleanupCounts::default()
    };
    // Match C++ probe order and only sample a completely valid journal.
    for row in rows.iter().rev() {
        let [id, device, inode] = row.identity;
        if probe(
            context,
            row.path.as_ptr(),
            row.path.len(),
            id,
            device,
            inode,
        ) != 0
        {
            result.retained += 1;
        } else {
            result.unmatched += 1;
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quoted_path_and_legacy_column_whitespace_match() {
        let row = parse_line(b"\x0b01 0\t2 \"/a b\\\\c\\\"d\" \r").unwrap();
        assert_eq!(row.identity, [1, 0, 2]);
        assert_eq!(row.path, b"/a b\\c\"d");
        for invalid in [
            b"1 2 0 \"/a\"".as_slice(),
            b"1 2 3 \"/a/.\"",
            b"+1 2 3 \"/a\"",
            b"1 2 3 \"/a\"x",
        ] {
            assert!(parse_line(invalid).is_none());
        }
    }
}
