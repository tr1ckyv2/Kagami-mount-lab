// SPDX-License-Identifier: Apache-2.0
use std::io::{self, Read, Write};

const MAX_HEADERS: usize = 128 * 1024;

fn space_trim(mut value: &[u8]) -> &[u8] {
    while matches!(value.first(), Some(b' ' | b'\t')) {
        value = &value[1..];
    }
    while matches!(value.last(), Some(b' ' | b'\t')) {
        value = &value[..value.len() - 1];
    }
    value
}

fn etag(value: &[u8]) -> bool {
    let tag = value.strip_prefix(b"W/").unwrap_or(value);
    value.len() <= 512
        && tag.len() >= 2
        && tag.first() == Some(&b'"')
        && tag.last() == Some(&b'"')
        && tag[1..tag.len() - 1]
            .iter()
            .all(|byte| matches!(byte, b'!' | b'#'..=b'~'))
}

fn last_modified(value: &[u8]) -> bool {
    value.len() == 29
        && value
            .iter()
            .zip(b"Ull, DD Ull DDDD DD:DD:DD GMT")
            .all(|(byte, pattern)| match pattern {
                b'U' => byte.is_ascii_uppercase(),
                b'l' => byte.is_ascii_lowercase(),
                b'D' => byte.is_ascii_digit(),
                _ => byte == pattern,
            })
}

fn validator(input: &[u8]) -> Option<(&'static str, &[u8])> {
    let (mut tag, mut modified) = (None, None);
    for line in input.split(|&byte| byte == b'\n') {
        if line.starts_with(b"HTTP/") {
            (tag, modified) = (None, None);
            continue;
        }
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        if let Some(colon) = line.iter().position(|&byte| byte == b':') {
            let name = &line[..colon];
            let value = space_trim(&line[colon + 1..]);
            if name.eq_ignore_ascii_case(b"etag") && etag(value) {
                tag = Some(("ETag", value));
            } else if name.eq_ignore_ascii_case(b"last-modified") && last_modified(value) {
                modified = Some(("Last-Modified", value));
            }
        }
    }
    tag.or(modified)
}

pub fn run(
    mode: &str,
    argument: Option<&str>,
    input: impl Read,
    mut out: impl Write,
) -> io::Result<()> {
    let result = match (mode, argument) {
        ("validator", None) => {
            let mut bytes = Vec::new();
            input
                .take((MAX_HEADERS + 1) as u64)
                .read_to_end(&mut bytes)?;
            if bytes.len() <= MAX_HEADERS {
                if let Some((key, value)) = validator(&bytes) {
                    write!(out, "{key}: ")?;
                    out.write_all(value)?;
                    writeln!(out)?;
                }
            }
            return Ok(());
        }
        ("conditional", Some("304:0")) => "check-identity",
        ("conditional", Some(code)) if code.starts_with('3') && code.ends_with(":0") => "retry",
        ("conditional", Some(_)) => "continue",
        ("failure", Some("28")) => "timeout",
        ("failure", Some("22" | "47")) => "http",
        ("failure", Some("63")) => "invalid",
        ("failure", Some("23" | "26")) => "disk",
        ("failure", Some(_)) => "network",
        _ => return Err(io::ErrorKind::InvalidInput.into()),
    };
    writeln!(out, "{result}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validators_use_only_final_response_and_prefer_etag() {
        let age = b"Mon, 07 Sep 2026 12:34:56 GMT";
        assert_eq!(
            validator(b"HTTP/2 302\r\nETag: \"redirect\"\r\nHTTP/2 200\r\nLAST-MODIFIED: Mon, 07 Sep 2026 12:34:56 GMT \r\n"),
            Some(("Last-Modified", &age[..]))
        );
        assert_eq!(
            validator(b"last-modified: Mon, 07 Sep 2026 12:34:56 GMT\netag: \tW/\"!#~\"\r\n"),
            Some(("ETag", &b"W/\"!#~\""[..]))
        );
    }

    #[test]
    fn malformed_header_values_are_not_replayed() {
        for headers in [
            &b"etag: \"a\rb\""[..],
            &b"etag: \"a b\""[..],
            &b"etag: \"a\xffb\""[..],
            &b"etag: \"a\"b\""[..],
            &b"etag: \"only-redirect\"\nHTTP/2 200"[..],
            &b"last-modified: mon, 07 Sep 2026 12:34:56 GMT"[..],
        ] {
            assert_eq!(validator(headers), None);
        }
        let oversized = vec![b'x'; MAX_HEADERS + 1];
        let mut out = Vec::new();
        run("validator", None, oversized.as_slice(), &mut out).unwrap();
        assert!(out.is_empty());
    }

    #[test]
    fn preserves_conditional_and_failure_decisions() {
        for (mode, input, expected) in [
            ("conditional", "304:0", "check-identity"),
            ("conditional", "302:0", "retry"),
            ("conditional", "304:1", "continue"),
            ("conditional", "200:0", "continue"),
            ("failure", "28", "timeout"),
            ("failure", "22", "http"),
            ("failure", "47", "http"),
            ("failure", "63", "invalid"),
            ("failure", "23", "disk"),
            ("failure", "26", "disk"),
            ("failure", "5", "network"),
        ] {
            let mut out = Vec::new();
            run(mode, Some(input), io::empty(), &mut out).unwrap();
            assert_eq!(out, format!("{expected}\n").as_bytes());
        }
    }
}
