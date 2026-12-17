// SPDX-License-Identifier: MIT
//! Read-only inspection of the prepared payload and its frozen evidence.
use crate::{fields, invalid, policy::rows, valid_domain};
use std::fs::{self, File};
use std::io::{self, BufReader, Write};
use std::path::Path;

const PAYLOAD_BUDGET: usize = 192 * 1024 * 1024;
const EVIDENCE_BUDGET: usize = 192 * 1024 * 1024;
const SMALL_FILE: usize = 256 * 1024;
const MAX_SOURCES: usize = 16;
const IP_SAMPLE_LIMIT: usize = 8;

fn open(path: &Path) -> io::Result<(BufReader<File>, u64)> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() {
        return Err(invalid("expected a regular Hosts snapshot"));
    }
    let file = File::open(path)?;
    let opened = file.metadata()?;
    if !opened.is_file() {
        return Err(invalid("expected a regular Hosts snapshot"));
    }
    Ok((BufReader::new(file), opened.len()))
}

fn valid_query(domain: &[u8]) -> bool {
    domain.contains(&b'.') && valid_domain(domain) && !domain.iter().any(u8::is_ascii_uppercase)
}

fn alias_matches(alias: &[u8], domain: &[u8]) -> bool {
    alias
        .strip_suffix(b".")
        .unwrap_or(alias)
        .eq_ignore_ascii_case(domain)
}

fn matching_host<'a>(row: &'a [u8], domain: &[u8]) -> Option<&'a [u8]> {
    let mut columns = fields(row);
    let ip = columns.next()?;
    if ip.starts_with(b"#") {
        return None;
    }
    columns
        .take_while(|alias| !alias.starts_with(b"#"))
        .any(|alias| alias_matches(alias, domain))
        .then_some(ip)
}

pub fn status(path: &Path, domain: &[u8], mut output: impl Write) -> io::Result<()> {
    if !valid_query(domain) {
        return Err(invalid("invalid Hosts domain"));
    }
    let (file, _) = open(path)?;
    let (mut blocked, mut redirected) = (false, false);
    let mut first = Vec::<Vec<u8>>::new();
    let mut settled = false;
    rows(file, PAYLOAD_BUDGET, |row| {
        if settled {
            // Continue reading for limit and I/O checks, not for more matches.
            return Ok(());
        }
        if let Some(ip) = matching_host(row, domain).filter(|ip| {
            ip.len() <= 45
                && ip.iter().any(|b| matches!(b, b'.' | b':'))
                && ip
                    .iter()
                    .all(|b| b.is_ascii_hexdigit() || matches!(b, b'.' | b':'))
        }) {
            if matches!(ip, b"0.0.0.0" | b"127.0.0.1" | b"::" | b"::1") {
                blocked = true;
            } else {
                redirected = true;
            }
            if first.len() < IP_SAMPLE_LIMIT && !first.iter().any(|v| v == ip) {
                first.push(ip.to_vec());
            }
            settled = blocked && redirected && first.len() == IP_SAMPLE_LIMIT;
        }
        Ok(())
    })?;
    let verdict = match (blocked, redirected) {
        (true, true) => "mixed",
        (true, false) => "blocked",
        (false, true) => "redirected",
        (false, false) => "not_listed",
    };
    writeln!(output, "{verdict}")?;
    for ip in first {
        output.write_all(&ip)?;
        output.write_all(b"\n")?;
    }
    output.flush()
}

fn contains(path: &Path, mut test: impl FnMut(&[u8]) -> bool) -> io::Result<bool> {
    let (file, _) = open(path)?;
    let mut matched = false;
    rows(file, SMALL_FILE, |row| {
        // Keep reading to enforce limits even after this file has matched.
        if !matched {
            matched = test(row);
        }
        Ok(())
    })?;
    Ok(matched)
}

fn sources(dir: &Path, domain: &[u8]) -> io::Result<Vec<(String, String)>> {
    let folder = dir.join("feeds");
    match fs::symlink_metadata(&folder) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
        Ok(meta) if !meta.is_dir() => return Err(invalid("invalid feed evidence")),
        Ok(_) => (),
    }
    let source_path = folder.join("sources");
    let source_file = match open(&source_path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
        Ok((file, _)) => file,
    };
    let mut sources: Vec<(String, String, String)> = Vec::new();
    rows(source_file, 16 * 1024, |line| {
        let mut words = fields(line);
        let (Some(index), Some(origin), Some(hash), None) =
            (words.next(), words.next(), words.next(), words.next())
        else {
            return Err(invalid("invalid feed evidence"));
        };
        if sources.len() == MAX_SOURCES
            || index.len() > 2
            || !index.iter().all(u8::is_ascii_digit)
            || origin.len() > 253
            || !origin
                .iter()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
            || hash.len() != 64
            || !hash
                .iter()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(b))
        {
            return Err(invalid("invalid feed evidence"));
        }
        let ascii = |raw| String::from_utf8_lossy(raw).into_owned();
        let index = ascii(index);
        if !matches!(index.parse::<usize>(), Ok(1..=MAX_SOURCES)) {
            return Err(invalid("invalid feed index"));
        }
        sources.push((index, ascii(origin), ascii(hash)));
        Ok(())
    })?;
    let mut matches = Vec::new();
    let mut budget = EVIDENCE_BUDGET;
    for (index, origin, filename) in &sources {
        let (file, bytes) = open(&folder.join(filename))?;
        if bytes > budget as u64 || sources.iter().filter(|(_, _, f)| f == filename).count() != 1 {
            return Err(invalid("feed evidence budget or identity check failed"));
        }
        // Freeze this source's byte budget at the opened file length so
        // the total remains bounded even if evidence changes while read.
        let mut matched = false;
        rows(file, bytes as usize, |row| {
            if !matched {
                matched = fields(row).nth(1) == Some(domain);
            }
            Ok(())
        })?;
        budget -= bytes as usize;
        if matched {
            matches.push((index.to_owned(), origin.to_owned()));
        }
    }
    Ok(matches)
}

pub fn why(dir: &Path, domain: &[u8], mut output: impl Write) -> io::Result<()> {
    if !valid_query(domain) {
        return Err(invalid("invalid Hosts domain"));
    }
    let stock = contains(&dir.join("stock"), |row| {
        matching_host(row, domain).is_some()
    })?;
    let allow = contains(&dir.join("allow"), |row| row == domain)?;
    let deny = contains(&dir.join("deny"), |row| row == domain)?;
    let manual = contains(&dir.join("manual"), |row| {
        fields(row).nth(1) == Some(domain)
    })?;
    let feeds = sources(dir, domain)?;
    let reason = if allow {
        "allow"
    } else if deny {
        "deny"
    } else if manual {
        "manual"
    } else if !feeds.is_empty() {
        "feed"
    } else {
        "none"
    };
    writeln!(output, "reason {reason}")?;
    if stock {
        writeln!(output, "stock")?;
    }
    for (index, origin) in feeds {
        writeln!(output, "feed {index} {origin}")?;
    }
    output.flush()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{path::PathBuf, time::SystemTime};

    struct Evidence(PathBuf);
    impl Evidence {
        fn new() -> Self {
            let nanos = SystemTime::UNIX_EPOCH.elapsed().unwrap().as_nanos();
            let root = std::env::temp_dir()
                .join(format!("kagami-hosts-why-{}-{nanos}", std::process::id()));
            fs::create_dir(&root).unwrap();
            let fixture = Self(root);
            fs::create_dir(fixture.0.join("feeds")).unwrap();
            fixture.write("stock", b"192.0.2.1 CHECK.EXAMPLE.\n");
            fixture.write("allow", b"check.example\n");
            fixture.write("deny", b"check.example\n");
            fixture.write("manual", b"0.0.0.0 check.example\n");
            fixture
        }
        fn write(&self, path: &str, bytes: &[u8]) {
            fs::write(self.0.join(path), bytes).unwrap();
        }
    }
    impl Drop for Evidence {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn first_match_per_file_preserves_all_source_evidence_and_priority() {
        let f = Evidence::new();
        let one = "a".repeat(64);
        let two = "b".repeat(64);
        let manifest = format!("2 two.example {two}\n1 one.example {one}\n");
        f.write("feeds/sources", manifest.as_bytes());
        f.write(
            &format!("feeds/{two}"),
            b"0.0.0.0 check.example\n0.0.0.0 other.example\n",
        );
        f.write(
            &format!("feeds/{one}"),
            b"0.0.0.0 other.example\n0.0.0.0 check.example\n",
        );
        let mut out = Vec::new();
        why(&f.0, b"check.example", &mut out).unwrap();
        assert_eq!(
            out,
            b"reason allow\nstock\nfeed 2 two.example\nfeed 1 one.example\n"
        );
    }

    #[test]
    fn a_match_does_not_bypass_the_rest_of_the_file_budget() {
        let f = Evidence::new();
        let id = "a".repeat(64);
        f.write("feeds/sources", format!("1 one.example {id}\n").as_bytes());
        let mut too_long = b"0.0.0.0 check.example\n".to_vec();
        too_long.extend(std::iter::repeat(b'x').take(crate::MAX_LINE_BYTES + 1));
        f.write(&format!("feeds/{id}"), &too_long);
        let mut out = Vec::new();
        let err = why(&f.0, b"check.example", &mut out).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
        assert!(out.is_empty());
    }

    #[test]
    fn full_ip_sample_still_allows_a_later_mixed_verdict() {
        use std::fmt::Write as _;
        let f = Evidence::new();
        let mut rows = String::new();
        let mut expected = String::from("mixed\n");
        for i in 1..=IP_SAMPLE_LIMIT {
            writeln!(rows, "192.0.2.{i} CHECK.EXAMPLE. # alias").unwrap();
            writeln!(expected, "192.0.2.{i}").unwrap();
        }
        rows.push_str("192.0.2.9 check.example\n127.0.0.1 check.example\n::1 check.example\n");
        f.write("payload", rows.as_bytes());
        let mut out = Vec::new();
        status(&f.0.join("payload"), b"check.example", &mut out).unwrap();
        assert_eq!(out, expected.as_bytes());
    }

    #[test]
    fn settled_status_still_checks_remaining_line_lengths() {
        let f = Evidence::new();
        let mut bytes = b"0.0.0.0 check.example\n".to_vec();
        for i in 1..IP_SAMPLE_LIMIT {
            bytes.extend_from_slice(format!("192.0.2.{i} check.example\n").as_bytes());
        }
        bytes.resize(bytes.len() + crate::MAX_LINE_BYTES + 1, b'x');
        f.write("payload", &bytes);
        let mut out = Vec::new();
        let err = status(&f.0.join("payload"), b"check.example", &mut out).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
        assert!(out.is_empty());
    }
}
