// SPDX-License-Identifier: MIT

use crate::{fields, invalid, PREFIX};
use std::{
    collections::HashSet,
    io::{self, Read, Write},
};

const MAX_RULE_BYTES: usize = 256 * 1024;

#[derive(Clone, Copy)]
pub enum Kind {
    ManualEntries,
    ExactDomains,
}

fn domain_valid(domain: &[u8]) -> bool {
    domain.len() <= 253
        && domain.contains(&b'.')
        && domain.split(|&b| b == b'.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && label[0].is_ascii_alphanumeric()
                && label[label.len() - 1].is_ascii_alphanumeric()
                && label
                    .iter()
                    .all(|b| b.is_ascii_alphanumeric() || *b == b'-')
        })
}

fn ipv4_or_loopback(ip: &[u8]) -> bool {
    if matches!(ip, b"::" | b"::1") {
        return true;
    }
    let mut count = 0;
    for octet in ip.split(|&b| b == b'.') {
        count += 1;
        if !(1..=3).contains(&octet.len())
            || (octet.len() > 1 && octet[0] == b'0')
            || !octet.iter().all(u8::is_ascii_digit)
        {
            return false;
        }
        let number = octet.iter().fold(0u16, |n, b| n * 10 + u16::from(b - b'0'));
        if number > 255 {
            return false;
        }
    }
    count == 4
}

/// Normalize ordinary user-authored Hosts entries or an exact-domain list.
/// Reject invalid input atomically before emitting any rows. The two input
/// grammars intentionally differ to match the existing settings forms.
pub fn normalize_rules(input: impl Read, mut out: impl Write, kind: Kind) -> io::Result<usize> {
    let mut source = Vec::new();
    input
        .take(MAX_RULE_BYTES as u64 + 1)
        .read_to_end(&mut source)?;
    if source.len() > MAX_RULE_BYTES {
        return Err(invalid("Hosts rules exceed the input limit"));
    }
    let mut seen = HashSet::new();
    let mut rows = Vec::new();
    for line in source.split(|&b| b == b'\n') {
        let line = match kind {
            Kind::ManualEntries => line.strip_suffix(b"\r").unwrap_or(line),
            Kind::ExactDomains => line,
        };
        let mut tokens = fields(line);
        let Some(first) = tokens.next() else { continue };
        let mut row = match kind {
            Kind::ManualEntries => {
                let (ip, host) = match tokens.next() {
                    None => (&PREFIX[..PREFIX.len() - 1], first),
                    Some(host) if tokens.next().is_none() && ipv4_or_loopback(first) => {
                        (first, host)
                    }
                    _ => return Err(invalid("invalid manual Hosts entry")),
                };
                if !domain_valid(host) {
                    return Err(invalid("invalid manual Hosts hostname"));
                }
                let mut row = Vec::with_capacity(ip.len() + 1 + host.len());
                row.extend_from_slice(ip);
                row.push(b' ');
                row.extend_from_slice(host);
                row
            }
            Kind::ExactDomains => {
                if !domain_valid(line) || line.iter().all(|&b| b.is_ascii_digit() || b == b'.') {
                    return Err(invalid("expected an exact domain"));
                }
                line.to_vec()
            }
        };
        row.make_ascii_lowercase();
        if seen.insert(row.clone()) {
            rows.push(row);
        }
    }
    for row in &rows {
        out.write_all(row)?;
        out.write_all(b"\n")?;
    }
    out.flush()?;
    Ok(rows.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn demands_valid_octets_and_preserves_distinct_manual_addresses() {
        for bad in [
            b"256.0.0.1".as_slice(),
            b"00.0.0.0",
            b"1.2.3",
            b"1.2.3.4.5",
            b"::2",
        ] {
            assert!(!ipv4_or_loopback(bad));
        }
        let mut out = Vec::new();
        normalize_rules(
            &b"Z.Example\r\n 192.0.2.1 z.example\n0.0.0.0 z.example\n::1 a.example"[..],
            &mut out,
            Kind::ManualEntries,
        )
        .unwrap();
        assert_eq!(
            out,
            b"0.0.0.0 z.example\n192.0.2.1 z.example\n::1 a.example\n"
        );
    }

    #[test]
    fn invalid_or_excessive_input_does_not_emit_a_good_prefix() {
        let mut out = Vec::new();
        assert!(normalize_rules(
            &b"valid.example\na.example "[..],
            &mut out,
            Kind::ExactDomains
        )
        .is_err());
        assert!(normalize_rules(
            &vec![b' '; MAX_RULE_BYTES + 1][..],
            &mut out,
            Kind::ExactDomains
        )
        .is_err());
        assert!(out.is_empty());
    }
}
