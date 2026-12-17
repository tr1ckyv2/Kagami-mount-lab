// SPDX-License-Identifier: MIT
#![forbid(unsafe_code)]

pub mod children;

use std::io::{self, BufRead, Read};

const MAX_SNAPSHOT_BYTES: usize = 8 * 1024 * 1024;
const MAX_LINE_BYTES: usize = 64 * 1024;
const MAX_LINES: usize = 65_536;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Summary {
    pub mounts: usize,
    pub overlay: usize,
    pub tmpfs: usize,
    pub other: usize,
    pub malformed: usize,
}

/// Counts filesystem classes in an already captured mountinfo snapshot.
/// Never follows mount paths or reports any input identifiers or paths.
pub fn summarize(mut input: impl BufRead) -> io::Result<Summary> {
    let mut summary = Summary::default();
    let mut line = Vec::with_capacity(256);
    let mut bytes = 0;
    let mut rows = 0;
    loop {
        line.clear();
        let len = (&mut input)
            .take((MAX_LINE_BYTES + 1) as u64)
            .read_until(b'\n', &mut line)?;
        if len == 0 {
            return Ok(summary);
        }
        bytes += len;
        rows += 1;
        if len > MAX_LINE_BYTES || bytes > MAX_SNAPSHOT_BYTES || rows > MAX_LINES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "snapshot exceeds audit limits",
            ));
        }
        match filesystem_type(&line) {
            Some(kind) => {
                summary.mounts += 1;
                match kind {
                    b"overlay" => summary.overlay += 1,
                    b"tmpfs" => summary.tmpfs += 1,
                    _ => summary.other += 1,
                }
            }
            None => summary.malformed += 1,
        }
    }
}

fn decimal(field: &[u8]) -> bool {
    !field.is_empty() && field.iter().all(u8::is_ascii_digit)
}

fn filesystem_type(line: &[u8]) -> Option<&[u8]> {
    if line.contains(&0) {
        return None;
    }
    let mut fields = line
        .split(u8::is_ascii_whitespace)
        .filter(|field| !field.is_empty());
    if !decimal(fields.next()?) || !decimal(fields.next()?) {
        return None;
    }
    let mut device = fields.next()?.split(|byte| *byte == b':');
    if !decimal(device.next()?) || !decimal(device.next()?) || device.next().is_some() {
        return None;
    }
    // Root, mount point, and mount options. Paths remain opaque bytes.
    if [fields.next()?, fields.next()?, fields.next()?].contains(&&b"-"[..]) {
        return None;
    }
    // Optional tags may be added by new kernels. Their values do not affect counts.
    fields.find(|field| *field == b"-")?;
    let filesystem = fields.next()?;
    fields.next()?; // Mount source.
    fields.next()?; // Superblock options.
    if filesystem == b"-" || fields.next().is_some() {
        return None;
    }
    Some(filesystem)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Seek};

    const ROW: &[u8] = b"1 0 0:12 / /mnt rw shared:1 - tmpfs tmpfs rw\n";

    #[test]
    fn counts_only_structurally_valid_rows() {
        let snapshot = b"1 0 0:5 / /a rw shared:2 unknown:3 - overlay overlay rw\n\
            2 1 0:6 / /b rw - tmpfs tmpfs rw\n\
            3 1 8:1 / /c rw - ext4 /dev/block/example rw\n\
            4 1 0:7 / /d rw - overlay\n";
        assert_eq!(
            summarize(Cursor::new(snapshot)).unwrap(),
            Summary {
                mounts: 3,
                overlay: 1,
                tmpfs: 1,
                other: 1,
                malformed: 1
            }
        );
    }

    #[test]
    fn accepts_opaque_paths_and_an_unterminated_last_row() {
        let row = b"1 0 0:9 / /bytes-\xff-\\040space rw - ext4 none rw";
        assert_eq!(summarize(Cursor::new(row)).unwrap().other, 1);
    }

    #[test]
    fn rejects_missing_fields_invalid_ids_and_nul() {
        for row in [
            &b"1 0 0:0 / /a - overlay overlay rw\n"[..],
            b"1 x 0:0 / /a rw - overlay overlay rw\n",
            b"1 0 0:0:0 / /a rw - overlay overlay rw\n",
            b"1 0 0:0 / /a\0 rw - overlay overlay rw\n",
            b"1 0 0:0 / /a rw - overlay overlay rw extra\n",
        ] {
            assert_eq!(summarize(Cursor::new(row)).unwrap().malformed, 1);
        }
        assert_eq!(summarize(Cursor::new([])).unwrap(), Summary::default());
    }

    #[test]
    fn bounds_rows_and_snapshot_size() {
        let input = ROW.repeat(MAX_LINES + 1);
        assert_eq!(
            summarize(Cursor::new(&input)).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        let mut row = vec![b'x'; MAX_LINE_BYTES];
        row[MAX_LINE_BYTES - 1] = b'\n';
        let input = row.repeat(MAX_SNAPSHOT_BYTES / MAX_LINE_BYTES + 1);
        assert_eq!(
            summarize(Cursor::new(input)).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
    }

    #[test]
    fn cannot_allocate_past_the_line_limit() {
        assert_eq!(
            summarize(Cursor::new(vec![b'x'; MAX_LINE_BYTES + 2]))
                .unwrap_err()
                .kind(),
            io::ErrorKind::InvalidData
        );
    }
    #[test]
    fn buffered_and_split_rows_agree_at_every_small_capacity() {
        let raw = [
            ROW,
            b"\n2 0 8:1 / /bytes-\xff rw - ext4 none rw\n",
            b"3 0 0:0 / /a\0 rw - overlay overlay rw\n",
            b"4 1 0:7 / /tail rw - overlay overlay rw",
        ]
        .concat();
        let expected = Summary {
            mounts: 3,
            overlay: 1,
            tmpfs: 1,
            other: 1,
            malformed: 2,
        };
        for cap in 1..=raw.len() + 1 {
            let reader = io::BufReader::with_capacity(cap, Cursor::new(&raw));
            assert_eq!(summarize(reader).unwrap(), expected, "capacity {cap}");
        }
    }

    #[test]
    fn overlong_rows_stop_at_the_same_position_for_contiguous_and_split_input() {
        let mut raw = ROW.to_vec();
        raw.extend(vec![b'x'; MAX_LINE_BYTES + 9]);
        raw.push(b'\n');
        raw.extend_from_slice(ROW);
        let stop = (ROW.len() + MAX_LINE_BYTES + 1) as u64;
        let mut reader = Cursor::new(&raw);
        assert_eq!(
            summarize(&mut reader).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(reader.position(), stop);
        let mut fragmented = io::BufReader::with_capacity(73, Cursor::new(&raw));
        assert_eq!(
            summarize(&mut fragmented).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(fragmented.stream_position().unwrap(), stop);
    }

    #[test]
    fn accepts_byte_cap_and_rejects_one_byte_more_without_partial_result() {
        let mut line = b"1 0 0:1 / /x rw - tmpfs none ".to_vec();
        line.resize(MAX_LINE_BYTES - 1, b'x');
        line.push(b'\n');
        let mut bytes = line.repeat(MAX_SNAPSHOT_BYTES / MAX_LINE_BYTES);
        let rows = MAX_SNAPSHOT_BYTES / MAX_LINE_BYTES;
        assert_eq!(
            summarize(Cursor::new(&bytes)).unwrap(),
            Summary {
                mounts: rows,
                tmpfs: rows,
                ..Summary::default()
            },
        );
        bytes.push(b'\n');
        assert_eq!(
            summarize(Cursor::new(&bytes)).unwrap_err().to_string(),
            "snapshot exceeds audit limits"
        );
    }
}
