// SPDX-License-Identifier: MIT
#![forbid(unsafe_code)]

use std::io::{self, BufRead, Read, Write};
pub mod inspect;
pub mod legacy;
pub mod manual;
pub mod merge;
pub mod policy;
pub mod source_urls;
#[cfg(unix)]
pub mod stage;

const MAX_INPUT_BYTES: usize = 32 * 1024 * 1024;
const MAX_LINE_BYTES: usize = 256 * 1024;
const MAX_OUTPUT_BYTES: usize = 64 * 1024 * 1024;
const PREFIX: &[u8] = b"0.0.0.0 ";

fn invalid(reason: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, reason)
}

fn fields(row: &[u8]) -> impl Iterator<Item = &[u8]> + Clone {
    row.split(|byte| matches!(byte, b' ' | b'\t'))
        .filter(|field| !field.is_empty())
}

fn rpz_owner<'a>(owner: &'a [u8], mut rest: impl Iterator<Item = &'a [u8]>) -> Option<&'a [u8]> {
    if !owner
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
    {
        return None;
    }
    let mut token = rest.next()?;
    if token.iter().all(u8::is_ascii_digit) {
        token = rest.next()?;
    }
    if token.eq_ignore_ascii_case(b"IN") {
        token = rest.next()?;
    }
    if !token.eq_ignore_ascii_case(b"CNAME") || rest.next()? != b"." || rest.next().is_some() {
        return None;
    }
    Some(owner.strip_suffix(b".").unwrap_or(owner))
}

fn valid_domain(domain: &[u8]) -> bool {
    domain_ok::<false>(domain)
}

fn canonical_domain(domain: &[u8]) -> bool {
    domain_ok::<true>(domain)
}

fn domain_ok<const LOWERCASE: bool>(domain: &[u8]) -> bool {
    if domain.len() > 253 || domain.iter().all(|b| *b == b'.' || b.is_ascii_digit()) {
        return false;
    }
    let mut labels = domain.rsplit(|b| *b == b'.');
    let last = labels.next().unwrap_or_default();
    let label_ok = |label: &[u8]| {
        !label.is_empty()
            && label.len() <= 63
            && label[0].is_ascii_alphanumeric()
            && label[label.len() - 1].is_ascii_alphanumeric()
            && label.iter().all(|b| {
                if LOWERCASE {
                    b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-'
                } else {
                    b.is_ascii_alphanumeric() || *b == b'-'
                }
            })
    };
    !last.eq_ignore_ascii_case(b"localhost")
        && label_ok(last)
        && labels.next().map(label_ok).unwrap_or(false)
        && labels.all(label_ok)
}

/// Converts a downloaded Hosts/domain/RPZ text snapshot to newline-terminated
/// Hosts rows. Keeps original order and duplicates; sorting is a separate
/// caller operation. On error, callers must discard any partial stdout.
pub fn normalize(mut input: impl BufRead, mut output: impl Write) -> io::Result<usize> {
    let mut row = Vec::with_capacity(256);
    let mut canonical = [0; PREFIX.len() + 253 + 1];
    canonical[..PREFIX.len()].copy_from_slice(PREFIX);
    let mut read_bytes = 0;
    let mut written = 0;
    let mut count = 0;
    loop {
        row.clear();
        let size = (&mut input)
            .take((MAX_LINE_BYTES + 1) as u64)
            .read_until(b'\n', &mut row)?;
        if size == 0 {
            output.flush()?;
            return Ok(count);
        }
        read_bytes += size;
        if size > MAX_LINE_BYTES || read_bytes > MAX_INPUT_BYTES {
            return Err(invalid("host snapshot exceeds input limits"));
        }
        let row = row.strip_suffix(b"\n").unwrap_or(&row);
        let row = row.strip_suffix(b"\r").unwrap_or(row);
        if row.iter().any(|&b| b < 0x20 && b != b'\t') {
            return Err(invalid("unsupported control byte in host snapshot"));
        }
        let comment = row.iter().enumerate().find_map(|(i, &byte)| {
            (byte == b'#' && (i == 0 || matches!(row[i - 1], b' ' | b'\t'))).then_some(i)
        });
        let mut fields = fields(&row[..comment.unwrap_or(row.len())]);
        let Some(first) = fields.next() else {
            continue;
        };
        let mut emit = |domain: &[u8]| {
            if valid_domain(domain) {
                written += PREFIX.len() + domain.len() + 1;
                if written > MAX_OUTPUT_BYTES {
                    return Err(invalid("host snapshot exceeds output limit"));
                }
                let end = PREFIX.len() + domain.len();
                let name = &mut canonical[PREFIX.len()..end];
                name.copy_from_slice(domain);
                name.make_ascii_lowercase();
                canonical[end] = b'\n';
                output.write_all(&canonical[..=end])?;
                count += 1;
            }
            Ok(())
        };
        if matches!(first, b"0.0.0.0" | b"127.0.0.1" | b"::" | b"::1") {
            for domain in fields {
                emit(domain)?;
            }
        } else if fields.clone().next().is_none() {
            emit(first)?;
        } else if let Some(domain) = rpz_owner(first, fields) {
            emit(domain)?;
        }
    }
}

const MAX_SORT_BYTES: usize = 8 * 1024 * 1024;
const MAX_SORT_ROWS: usize = 400_000;

struct SortBuffer {
    bytes: Vec<u8>,
    limit: usize,
}

impl Write for SortBuffer {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if buf.len() > self.limit - self.bytes.len() {
            return Err(invalid(
                "normalized rows exceed the offline sort byte limit",
            ));
        }
        self.bytes.extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Normalizes a saved feed and produces canonical bytewise sorted unique rows.
/// No output is emitted until the whole feed has passed normalization and the
/// sort budget; a caller must still discard partial output on write failure.
pub fn normalize_sorted(input: impl BufRead, output: impl Write) -> io::Result<usize> {
    normalize_sorted_bounded(input, output, MAX_SORT_BYTES, MAX_SORT_ROWS)
}

fn normalize_sorted_bounded(
    input: impl BufRead,
    mut output: impl Write,
    max_bytes: usize,
    max_rows: usize,
) -> io::Result<usize> {
    let mut sorted = SortBuffer {
        bytes: Vec::new(),
        limit: max_bytes,
    };
    let count = normalize(input, &mut sorted)?;
    if count > max_rows {
        return Err(invalid("normalized rows exceed the offline sort row limit"));
    }
    let mut rows: Vec<&[u8]> = sorted.bytes.split_inclusive(|&b| b == b'\n').collect();
    rows.sort_unstable();
    rows.dedup();
    for row in &rows {
        output.write_all(row)?;
    }
    output.flush()?;
    Ok(rows.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn canonical_validation_matches_general_validation_without_uppercase() {
        let mut cases = vec![
            b"example.test".to_vec(),
            b"ABC.test".to_vec(),
            b"a-.test".to_vec(),
            b"127.0.0.1".to_vec(),
            b"a.localhost".to_vec(),
            b"a..test".to_vec(),
            Vec::new(),
        ];
        for byte in u8::MIN..=u8::MAX {
            for position in [0, 1, 3, 6] {
                let mut name = b"ab.test".to_vec();
                name[position] = byte;
                cases.push(name);
            }
        }
        for label_len in [1, 62, 63, 64, 253, 254] {
            let mut name = vec![b'a'; label_len];
            name.extend_from_slice(b".test");
            cases.push(name);
        }
        for domain in cases {
            assert_eq!(
                canonical_domain(&domain),
                valid_domain(&domain) && !domain.iter().any(u8::is_ascii_uppercase),
                "domain: {domain:?}"
            );
        }
    }

    #[test]
    fn canonical_sort_matches_c_locale_for_prefixes_and_duplicates() {
        let mut out = Vec::new();
        let payload = b"B.TEST\na.test\na.test.long\n::1 A.TEST b.test z.test\n";
        let count = normalize_sorted(Cursor::new(payload), &mut out).unwrap();
        assert_eq!(count, 4);
        assert_eq!(
            out,
            b"0.0.0.0 a.test\n0.0.0.0 a.test.long\n0.0.0.0 b.test\n0.0.0.0 z.test\n"
        );
    }

    #[test]
    fn sort_retains_max_length_rows_near_byte_budget() {
        let long_domain = [63, 63, 63, 61].map(|length| "a".repeat(length)).join(".");
        assert_eq!(long_domain.len(), 253);
        let mut payload = "repeat.example\n".repeat((MAX_SORT_BYTES - 262) / 23);
        payload.push_str(&long_domain);
        let mut out = Vec::new();
        assert_eq!(normalize_sorted(Cursor::new(payload), &mut out).unwrap(), 2);
        assert_eq!(
            out,
            format!("0.0.0.0 {long_domain}\n0.0.0.0 repeat.example\n").as_bytes()
        );
    }

    #[test]
    fn sorting_emits_nothing_if_the_budget_or_input_is_invalid() {
        for (payload, bytes, rows) in [
            (&b"a.test\nb.test\n"[..], 1, 10),
            (&b"a.test\nb.test\n"[..], 100, 1),
            (&b"a.test\n\0bad\n"[..], 100, 10),
        ] {
            let mut out = Vec::new();
            assert!(normalize_sorted_bounded(Cursor::new(payload), &mut out, bytes, rows).is_err());
            assert!(out.is_empty());
        }
    }

    #[test]
    fn valid_forms_preserve_order_duplicates_and_ascii_case() {
        let input = b"# feed\r\nSimple.TEST\n0.0.0.0 one.test\tTWO.test # inline\r\n\
            example.test. 300 IN CnAmE .\n::1 one.test\nlast.test";
        let mut out = Vec::new();
        assert_eq!(normalize(Cursor::new(input), &mut out).unwrap(), 6);
        assert_eq!(out, b"0.0.0.0 simple.test\n0.0.0.0 one.test\n0.0.0.0 two.test\n0.0.0.0 example.test\n0.0.0.0 one.test\n0.0.0.0 last.test\n");
    }

    #[test]
    fn invalid_forms_are_not_interpreted_as_bare_domains() {
        let mut out = Vec::new();
        let input = b"##Hello\ninvalid.test##banner\n*.wild.test\nA..B\n-x.test\n\
            http://url.test\n1.2.3.4\nx.localhost\n1.2.3.4 foo.test\n\
            v.test. CNAME allowed.test.\nowner.test. IN 1 CNAME .\n";
        assert_eq!(normalize(Cursor::new(input), &mut out).unwrap(), 0);
        assert!(out.is_empty());
    }

    #[test]
    fn bounds_pathological_rows_and_rejects_ambiguous_control_bytes() {
        assert!(normalize(Cursor::new(vec![b'x'; MAX_LINE_BYTES + 1]), io::sink()).is_err());
        assert!(normalize(Cursor::new(b"broken\0row.test\n"), io::sink()).is_err());
        assert!(normalize(Cursor::new(b"a.test\x0bb.test\n"), io::sink()).is_err());
    }

    #[test]
    fn label_limits_apply_to_the_whole_name() {
        let mut out = Vec::new();
        let a = "a".repeat(63);
        let supported = format!("{a}.{a}.{a}.{}", "z".repeat(61));
        let unsupported = format!("{supported}z\n{}x.test\n", a);
        assert_eq!(
            normalize(Cursor::new(supported.as_bytes()), &mut out).unwrap(),
            1
        );
        assert_eq!(normalize(Cursor::new(unsupported), &mut out).unwrap(), 0);
    }

    #[test]
    fn mixed_domain_lengths_never_emit_stale_bytes_from_reused_row() {
        let long = [63, 63, 63, 61].map(|len| "A".repeat(len)).join(".");
        let input = format!("::1 {long} X.Y {long} A.B\r\nC.TEST. IN CNAME .");
        let expected = format!(
            "0.0.0.0 {}\n0.0.0.0 x.y\n0.0.0.0 {}\n0.0.0.0 a.b\n0.0.0.0 c.test\n",
            long.to_ascii_lowercase(),
            long.to_ascii_lowercase()
        );
        let mut out = Vec::new();
        assert_eq!(normalize(Cursor::new(input), &mut out).unwrap(), 5);
        assert_eq!(out, expected.as_bytes());
    }
    #[test]
    fn comment_detection_preserves_field_boundaries_and_control_checks() {
        let input =
            b"Plain.Example\r\n0.0.0.0 Embedded.Example#tag kept.example\t# note\r\n# full row\n";
        let mut out = Vec::new();
        assert_eq!(normalize(Cursor::new(input), &mut out).unwrap(), 2);
        assert_eq!(out, b"0.0.0.0 plain.example\n0.0.0.0 kept.example\n");
        for bad in [
            b"a.example # bad\0\n".as_slice(),
            b"# marker\x0b\n",
            b"a.example\0\n",
        ] {
            assert_eq!(
                normalize(Cursor::new(bad), io::sink())
                    .unwrap_err()
                    .to_string(),
                "unsupported control byte in host snapshot"
            );
        }
    }
}
