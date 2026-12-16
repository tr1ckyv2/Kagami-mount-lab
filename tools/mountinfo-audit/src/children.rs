// SPDX-License-Identifier: MIT
use std::io::{self, BufRead, Read};

/// Parse the fifth field of saved mountinfo, as the ordinary OverlayFS
/// preflight does. This deliberately doesn't use the strict audit row parser.
pub fn collect(mut input: impl BufRead, root: &[u8]) -> io::Result<Vec<Vec<u8>>> {
    let mut prefix = root.to_vec();
    prefix.push(b'/');
    let mut line = Vec::with_capacity(256);
    let mut scratch = Vec::new();
    let mut paths = Vec::new();
    let (mut bytes, mut rows) = (0, 0);
    loop {
        line.clear();
        let len = (&mut input)
            .take((super::MAX_LINE_BYTES + 1) as u64)
            .read_until(b'\n', &mut line)?;
        if len == 0 {
            break;
        }
        bytes += len;
        rows += 1;
        if len > super::MAX_LINE_BYTES
            || bytes > super::MAX_SNAPSHOT_BYTES
            || rows > super::MAX_LINES
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "snapshot exceeds audit limits",
            ));
        }
        let path = line
            .split(|b| matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0c | 0x0b))
            .filter(|field| !field.is_empty())
            .nth(4);
        if let Some(path) = path {
            let decoded = decode(path, &mut scratch);
            if decoded.starts_with(&prefix) {
                paths.push(decoded.to_vec());
            }
        }
    }
    paths.sort_unstable();
    paths.dedup();
    Ok(paths)
}

fn decode<'a>(path: &'a [u8], scratch: &'a mut Vec<u8>) -> &'a [u8] {
    let Some(first) = path.iter().position(|&c| c == b'\\') else {
        return path;
    };
    scratch.clear();
    scratch.extend_from_slice(&path[..first]);
    let mut tail = &path[first..];
    while let Some((&head, rest)) = tail.split_first() {
        if let [b'\\', a @ b'0'..=b'3', b @ b'0'..=b'7', c @ b'0'..=b'7', suffix @ ..] = tail {
            scratch.push((a - b'0') * 64 + (b - b'0') * 8 + (c - b'0'));
            tail = suffix;
        } else {
            scratch.push(head);
            tail = rest;
        }
    }
    scratch
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ordinary_snapshot_keeps_only_sorted_unique_descendants() {
        let input = b"1 2 0:1 / /system-other/no rw\n1 2 0:1 / /system rw\n\
                      1 2 0:1 / /system/z rw\n1 2 0:1 / /system/a\\040b rw\n\
                      1 2 0:1 / /system/z rw\n1 2 0:1 / /system/a\\040b/c rw";
        let result = collect(&input[..], b"/system").unwrap();
        assert_eq!(
            result,
            [
                b"/system/a b".to_vec(),
                b"/system/a b/c".to_vec(),
                b"/system/z".to_vec()
            ]
        );
    }

    #[test]
    fn legacy_whitespace_and_binary_escapes() {
        let input = b"1\x0b2\x0c0:1\t/\r/system/\\000\\377\\777\\134";
        assert_eq!(
            collect(&input[..], b"/system").unwrap(),
            [b"/system/\0\xff\\777\\".to_vec()]
        );
    }

    #[test]
    fn oversized_row_is_not_a_partial_observation() {
        let mut input = b"1 2 0:1 / /system/a\n".to_vec();
        input.extend(vec![b'x'; super::super::MAX_LINE_BYTES + 1]);
        assert_eq!(
            collect(&input[..], b"/system").unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
    }
}
