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

struct Reducer<W> {
    output: W,
    allowed: HashSet<Vec<u8>>,
    denied: HashSet<Vec<u8>>,
    custom: HashSet<Vec<u8>>,
    blocked: HashSet<Vec<u8>>,
    canonical_blocked: usize,
}

impl<W: Write> Reducer<W> {
    fn new(
        allow: impl BufRead,
        deny: impl BufRead,
        manual: impl BufRead,
        output: W,
    ) -> io::Result<Self> {
        let mut state = Self {
            output,
            allowed: HashSet::new(),
            denied: HashSet::new(),
            custom: HashSet::new(),
            blocked: HashSet::new(),
            canonical_blocked: 0,
        };
        rows(allow, MAX_RULE_BYTES, |host| {
            state.allowed.insert(host.to_vec());
            Ok(())
        })?;
        // Keep saved deny order, not AWK hash iteration order.
        rows(deny, MAX_RULE_BYTES, |host| {
            if !state.allowed.contains(host) && state.denied.insert(host.to_vec()) {
                state.output.write_all(b"0.0.0.0 ")?;
                state.output.write_all(host)?;
                state.output.write_all(b"\n")?;
                record_blocked(&mut state.blocked, host)?;
            }
            Ok(())
        })?;
        rows(manual, MAX_RULE_BYTES, |row| state.apply_row(row, true))?;
        Ok(state)
    }

    fn apply_row(&mut self, row: &[u8], manual: bool) -> io::Result<()> {
        let mut tokens = fields(row);
        let (Some(ip), Some(host), None) = (tokens.next(), tokens.next(), tokens.next()) else {
            return Ok(());
        };
        if self.allowed.contains(host) || self.denied.contains(host) {
            return Ok(());
        }
        if manual {
            if !self.custom.contains(host) {
                self.custom.insert(host.to_vec());
            }
        } else if self.custom.contains(host) {
            return Ok(());
        }
        if matches!(ip, b"0.0.0.0" | b"127.0.0.1" | b"::" | b"::1") {
            record_blocked(&mut self.blocked, host)?;
        }
        self.output.write_all(row)?;
        self.output.write_all(b"\n")
    }

    fn apply_distinct_canonical_row(&mut self, row: &[u8]) -> io::Result<()> {
        // The merge visitor verified the prefix and newline, and emits
        // exactly one canonical 0.0.0.0 row per domain.
        let host = &row[crate::PREFIX.len()..row.len() - 1];
        if self.allowed.contains(host) || self.denied.contains(host) || self.custom.contains(host) {
            return Ok(());
        }
        if self.blocked.len() + self.canonical_blocked >= MAX_BLOCKED_NAMES {
            return Err(invalid("too many distinct blocked hostnames"));
        }
        self.canonical_blocked += 1;
        self.output.write_all(row)
    }

    fn finish(mut self) -> io::Result<usize> {
        self.output.flush()?;
        Ok(self.blocked.len() + self.canonical_blocked)
    }
}

pub fn reduce(
    allow: impl BufRead,
    deny: impl BufRead,
    manual: impl BufRead,
    feed: impl BufRead,
    output: impl Write,
) -> io::Result<usize> {
    let mut state = Reducer::new(allow, deny, manual, output)?;
    rows(feed, MAX_FEED_BYTES, |row| state.apply_row(row, false))?;
    state.finish()
}

pub fn reduce_sorted<R: BufRead>(
    allow: impl BufRead,
    deny: impl BufRead,
    manual: impl BufRead,
    feeds: Vec<R>,
    output: impl Write,
) -> io::Result<usize> {
    let mut state = Reducer::new(allow, deny, manual, output)?;
    crate::merge::visit_sorted(feeds, |row| state.apply_distinct_canonical_row(row))?;
    state.finish()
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
