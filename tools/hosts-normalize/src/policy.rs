// SPDX-License-Identifier: MIT
//! Reduce private Hosts staging inputs without mounting or changing DNS.
use crate::{fields, invalid, MAX_LINE_BYTES};
use std::{
    collections::HashSet,
    io::{self, BufRead, Read, Write},
};

const MAX_RULE_BYTES: usize = 256 * 1024;
const MAX_FEED_BYTES: usize = 128 * 1024 * 1024;
const MAX_BLOCKED_NAMES: usize = 1_000_000;

pub(crate) fn rows(
    mut input: impl BufRead,
    limit: usize,
    mut visit: impl FnMut(&[u8]) -> io::Result<()>,
) -> io::Result<()> {
    let mut row = Vec::new();
    let mut remaining = limit;
    loop {
        row.clear();
        let n = input
            .by_ref()
            .take((remaining.min(MAX_LINE_BYTES) + 1) as u64)
            .read_until(b'\n', &mut row)?;
        if n == 0 {
            return Ok(());
        }
        if n > remaining || n > MAX_LINE_BYTES {
            return Err(invalid("Hosts input exceeds its processing budget"));
        }
        remaining -= n;
        visit(row.strip_suffix(b"\n").unwrap_or(&row))?;
    }
}

fn record_blocked(blocked: &mut HashSet<Vec<u8>>, host: &[u8]) -> io::Result<()> {
    if !blocked.contains(host) {
        if blocked.len() >= MAX_BLOCKED_NAMES {
            return Err(invalid("too many distinct blocked hostnames"));
        }
        blocked.insert(host.to_vec());
    }
    Ok(())
}

pub fn reduce(
    allow: impl BufRead,
    deny: impl BufRead,
    mut manual: impl BufRead,
    mut feed: impl BufRead,
    mut output: impl Write,
) -> io::Result<usize> {
    let mut allowed = HashSet::<Vec<u8>>::new();
    let mut denied = HashSet::<Vec<u8>>::new();
    let mut custom = HashSet::<Vec<u8>>::new();
    let mut blocked = HashSet::<Vec<u8>>::new();
    rows(allow, MAX_RULE_BYTES, |host| {
        allowed.insert(host.to_vec());
        Ok(())
    })?;
    // Retain the deny file's input order instead of AWK's unspecified
    // associative-array order. Manual and feed rows keep their original order.
    rows(deny, MAX_RULE_BYTES, |host| {
        if !allowed.contains(host) && denied.insert(host.to_vec()) {
            output.write_all(b"0.0.0.0 ")?;
            output.write_all(host)?;
            output.write_all(b"\n")?;
            record_blocked(&mut blocked, host)?;
        }
        Ok(())
    })?;
    for manual_phase in [true, false] {
        let mut emit = |row: &[u8]| {
            let mut tokens = fields(row);
            let (Some(ip), Some(host), None) = (tokens.next(), tokens.next(), tokens.next()) else {
                return Ok(());
            };
            if allowed.contains(host) || denied.contains(host) {
                return Ok(());
            }
            if manual_phase {
                if !custom.contains(host) {
                    custom.insert(host.to_vec());
                }
            } else if custom.contains(host) {
                return Ok(());
            }
            if matches!(ip, b"0.0.0.0" | b"127.0.0.1" | b"::" | b"::1") {
                record_blocked(&mut blocked, host)?;
            }
            output.write_all(row)?;
            output.write_all(b"\n")
        };
        if manual_phase {
            rows(&mut manual, MAX_RULE_BYTES, &mut emit)?;
        } else {
            rows(&mut feed, MAX_FEED_BYTES, &mut emit)?;
        }
    }
    output.flush()?;
    Ok(blocked.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_truncated_budget_rows_and_accepts_last_unterminated_row() {
        let mut seen = Vec::new();
        assert!(rows(&b"good\ntoo-long\n"[..], 8, |row| {
            seen.push(row.to_vec());
            Ok(())
        })
        .is_err());
        assert_eq!(seen, [b"good".to_vec()]);
        seen.clear();
        rows(&b"good"[..], 4, |row| {
            seen.push(row.to_vec());
            Ok(())
        })
        .unwrap();
        assert_eq!(seen, [b"good".to_vec()]);
        assert!(rows(
            vec![b'x'; MAX_LINE_BYTES + 1].as_slice(),
            MAX_FEED_BYTES,
            |_| { panic!("unbounded row reached the reducer") }
        )
        .is_err());
    }

    #[test]
    fn preserves_row_bytes_and_counts_a_blocked_domain_only_once() {
        let mut out = Vec::new();
        let count = reduce(
            &b"ignore.example\n"[..],
            &b"first.example\nfirst.example\nignore.example\n"[..],
            &b":: custom.example\n::1 custom.example\n"[..],
            &b"0.0.0.0 custom.example\n  127.0.0.1\tnew.example  \n::1 new.example\n127.0.0.1 ignore.example\n"[..],
            &mut out,
        )
        .unwrap();
        assert_eq!(count, 3);
        assert_eq!(
            out,
            b"0.0.0.0 first.example\n:: custom.example\n::1 custom.example\n  127.0.0.1\tnew.example  \n::1 new.example\n"
        );
    }
}
