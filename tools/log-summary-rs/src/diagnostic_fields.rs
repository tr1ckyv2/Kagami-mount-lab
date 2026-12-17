// SPDX-License-Identifier: MIT
//! The existing support-report field allow-list, extracted from bytes.
//! This is deliberately not a JSON parser: it preserves the previous
//! C-locale matcher, including scalar prefixes on malformed input.
use std::{
    ffi::OsStr,
    io::{self, Read, Write},
};

const LIMIT: u64 = 512 * 1024;
const MODULE: &[&[u8]] = &[
    b"version",
    b"versionCode",
    b"mount_stage_result",
    b"mount_phase",
];
const RECOVERY: &[&[u8]] = &[b"boot_attempts", b"max_attempts", b"mounting_disabled"];
const STORAGE: &[&[u8]] = &[b"size", b"used", b"avail", b"percent", b"mode"];

fn space(raw: &[u8]) -> usize {
    raw.iter()
        .take_while(|&&b| matches!(b, b' ' | b'\t' | 0x0b | 0x0c | b'\r'))
        .count()
}

fn scalar(input: &[u8]) -> Option<usize> {
    if let Some(rest) = input.strip_prefix(b"\"") {
        let size = rest
            .iter()
            .take_while(|&&b| b.is_ascii_alphanumeric() || b"_.+-".contains(&b))
            .count();
        return ((1..=32).contains(&size) && rest.get(size) == Some(&b'"')).then_some(size + 2);
    }
    for token in [b"true".as_slice(), b"false", b"null"] {
        if input.starts_with(token) {
            return Some(token.len());
        }
    }
    let size = input.iter().take_while(|b| b.is_ascii_digit()).count();
    (size > 0).then_some(size)
}

fn match_field(raw: &[u8], key: &[u8]) -> Option<(usize, usize)> {
    let rest = raw.strip_prefix(key)?.strip_prefix(b"\"")?;
    let colon = space(rest);
    let value = rest.get(colon..)?.strip_prefix(b":")?;
    let leading = space(value);
    let length = scalar(&value[leading..])?;
    let offset = key.len() + 1 + colon + 1 + leading;
    Some((offset, offset + length))
}

pub fn scan(
    mode: &str,
    choice: &OsStr,
    input: impl Read,
    mut output: impl Write,
) -> io::Result<()> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidInput, "unsupported diagnostic field");
    let choice = choice.to_str().ok_or_else(invalid)?;
    let one = mode == "--diagnostic-value-v1";
    let wanted = [choice.as_bytes()];
    let keys = if one {
        match choice {
            "mount_stage_result" | "mounting_disabled" | "boot_attempts" | "max_attempts"
            | "percent" => wanted.as_slice(),
            _ => return Err(invalid()),
        }
    } else {
        match choice {
            "Module" => MODULE,
            "Recovery" => RECOVERY,
            "Storage" => STORAGE,
            _ => return Err(invalid()),
        }
    };
    let mut data = Vec::new();
    input.take(LIMIT + 1).read_to_end(&mut data)?;
    if data.len() as u64 > LIMIT || data.contains(&0) {
        return Err(invalid());
    }
    for mut line in data.split(|&b| b == b'\n') {
        while let Some(pos) = line.iter().position(|&b| b == b'"') {
            let tail = &line[pos + 1..];
            if let Some((start, end)) = keys.iter().find_map(|key| match_field(tail, key)) {
                if one {
                    let value = &tail[start..end];
                    output.write_all(if value.starts_with(b"\"") {
                        &value[1..value.len() - 1]
                    } else {
                        value
                    })?;
                    return output.write_all(b"\n");
                }
                output.write_all(&line[pos..pos + 1 + end])?;
                output.write_all(b"\n")?;
                line = &tail[end..];
            } else {
                line = tail;
            }
        }
    }
    Ok(())
}
