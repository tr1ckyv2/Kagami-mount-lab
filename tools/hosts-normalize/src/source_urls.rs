// SPDX-License-Identifier: MIT
//! Validate explicit Hosts feed URLs without resolving them or making requests.
use crate::{fields, invalid};
use std::io::{self, Read, Write};

const MAX_INPUT: usize = 40 * 1024;
const MAX_LINE: usize = 2048;
const MAX_ROWS: usize = 16;

pub fn validate(input: impl Read, mut out: impl Write) -> io::Result<usize> {
    let mut bytes = Vec::new();
    input.take((MAX_INPUT + 1) as u64).read_to_end(&mut bytes)?;
    if bytes.len() > MAX_INPUT {
        return Err(invalid("Hosts source list exceeds size limit"));
    }
    let mut rows: Vec<&[u8]> = Vec::new();
    for (index, row) in bytes.split(|b| *b == b'\n').enumerate() {
        if fields(row).next().is_none() {
            continue;
        }
        if index >= MAX_ROWS
            || row.len() > MAX_LINE
            || row
                .iter()
                .any(|b| b.is_ascii_whitespace() || b.is_ascii_control())
        {
            return Err(invalid("invalid Hosts source URL"));
        }
        let Some(rest) = row.strip_prefix(b"https://") else {
            return Err(invalid("invalid Hosts source URL"));
        };
        let Some(slash) = rest.iter().position(|&b| b == b'/') else {
            return Err(invalid("invalid Hosts source URL"));
        };
        if slash == 0
            || !rest[..slash]
                .iter()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
        {
            return Err(invalid("invalid Hosts source URL"));
        }
        if !rows.contains(&row) {
            rows.push(row);
        }
    }
    // Validate everything before committing any output.
    for row in &rows {
        out.write_all(row)?;
        out.write_all(b"\n")?;
    }
    out.flush()?;
    Ok(rows.len())
}
