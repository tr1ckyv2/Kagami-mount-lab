// SPDX-License-Identifier: MIT
//! Bounded bytewise sort for legacy cached Hosts snapshots.
use std::io::{self, Read};

const MAX_BYTES: usize = 16 * 1024 * 1024;
const MAX_ROWS: usize = 400_000;

pub struct LegacyRows(Vec<Vec<u8>>);

impl LegacyRows {
    pub fn read(inputs: impl IntoIterator<Item = impl Read>) -> io::Result<Option<Self>> {
        let mut buffers = Vec::new();
        let mut bytes = 0;
        let mut rows = 0;
        for input in inputs {
            let mut data = Vec::new();
            input
                .take((MAX_BYTES - bytes + 1) as u64)
                .read_to_end(&mut data)?;
            bytes += data.len();
            if bytes > MAX_BYTES {
                return Ok(None);
            }
            // Preserve file boundaries, including a final unterminated record.
            rows += data.split_inclusive(|&b| b == b'\n').count();
            if rows > MAX_ROWS {
                return Ok(None);
            }
            buffers.push(data);
        }
        Ok(Some(Self(buffers)))
    }

    pub fn sorted(&self) -> Vec<&[u8]> {
        let mut rows: Vec<_> = self
            .0
            .iter()
            .flat_map(|bytes| bytes.split_inclusive(|&b| b == b'\n'))
            .map(|row| row.strip_suffix(b"\n").unwrap_or(row))
            .collect();
        rows.sort_unstable();
        rows.dedup();
        rows
    }
}
