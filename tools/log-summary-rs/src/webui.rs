// SPDX-License-Identifier: MIT
//! Format the existing allow-listed KDIAG1 snapshot; never collect device data.
use std::io::{self, Read, Write};

const MAX_RECORD: usize = 512;

fn tri(value: &str) -> bool {
    matches!(value, "true" | "false" | "unknown")
}

fn digits(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn number(value: &str, max: u32, positive: bool) -> bool {
    value == "unknown"
        || (value.len() <= 6
            && digits(value)
            && matches!(value.parse::<u32>(), Ok(n) if n <= max && (!positive || n != 0)))
}

fn stamp(value: &str) -> bool {
    value == "unknown"
        || (value.len() == 24
            && value.bytes().enumerate().all(|(idx, byte)| match idx {
                4 | 7 => byte == b'-',
                10 => byte == b'T',
                13 | 16 => byte == b':',
                19 => byte == b'.',
                23 => byte == b'Z',
                _ => byte.is_ascii_digit(),
            }))
}

fn kmi(value: &str) -> bool {
    if value == "unknown" {
        return true;
    }
    if value.len() > 18 {
        return false;
    }
    let Some((android, version)) = value
        .strip_prefix("android")
        .and_then(|s| s.split_once('-'))
    else {
        return false;
    };
    let Some((major, minor)) = version.split_once('.') else {
        return false;
    };
    digits(android) && digits(major) && digits(minor)
}

fn fields(raw: &[u8]) -> Option<[&str; 21]> {
    let raw = raw.strip_suffix(b"\n").unwrap_or(raw);
    if raw.len() > MAX_RECORD || raw.contains(&b'\n') {
        return None;
    }
    let mut slots = [""; 21];
    let mut tokens = std::str::from_utf8(raw).ok()?.split('|');
    for slot in &mut slots {
        *slot = tokens.next()?;
    }
    if tokens.next().is_some()
        || slots[0] != "KDIAG1"
        || !matches!(
            slots[1],
            "checking"
                | "stale"
                | "unknown"
                | "connected"
                | "unreachable"
                | "mismatch"
                | "inactive"
                | "load-failed"
        )
        || !matches!(slots[2], "unknown" | "builtin" | "loaded" | "not-loaded")
        || !matches!(slots[3], "compatible" | "mismatch" | "unknown")
        || !matches!(slots[4], "current" | "stale" | "checking" | "unknown")
        || !matches!(slots[5], "protocol" | "query" | "load" | "none" | "unknown")
        || ![6, 9, 10, 11].iter().all(|&i| tri(slots[i]))
        || ![7, 8].iter().all(|&i| number(slots[i], 65_535, true))
        || !kmi(slots[12])
        || !matches!(slots[13], "y" | "m" | "n" | "unknown")
        || ![14, 15].iter().all(|&i| stamp(slots[i]))
        || !number(slots[16], 999_999, false)
        || !slots[17..].iter().all(|slot| number(slot, 9_999, false))
    {
        return None;
    }
    Some(slots)
}

pub fn render(input: impl Read, mut output: impl Write) -> io::Result<()> {
    let mut raw = Vec::new();
    input.take((MAX_RECORD + 2) as u64).read_to_end(&mut raw)?;
    let Some(s) = fields(&raw) else {
        return Ok(());
    };
    const PAIRS: &[(&str, &[(usize, &str)])] = &[
        (
            "Kernel Compatibility: WebUI snapshot",
            &[
                (1, "Connection"),
                (2, "Module state"),
                (3, "Protocol"),
                (6, "Reachable"),
                (7, "Controller API"),
                (8, "Kernel API"),
                (9, "Loaded"),
                (10, "Built-in"),
                (11, "Autoload"),
                (12, "Detected KMI"),
                (13, "CONFIG_NOMOUNT"),
            ],
        ),
        (
            "Controller Diagnostics: WebUI session",
            &[
                (4, "Data freshness"),
                (5, "Last error category"),
                (14, "Last check"),
                (15, "Last successful check"),
                (16, "Response time (ms)"),
                (17, "Consecutive failures"),
            ],
        ),
        (
            "Diagnostic Summary: WebUI session",
            &[
                (18, "Connection errors"),
                (19, "Protocol errors"),
                (20, "Configuration read errors"),
            ],
        ),
    ];
    for (heading, pairs) in PAIRS {
        writeln!(output, "\n[{heading}]")?;
        for (index, key) in *pairs {
            writeln!(output, "{key}={}", s[*index])?;
        }
    }
    output.flush()
}

fn payload(input: impl Read, max: usize) -> io::Result<Option<Vec<u8>>> {
    let mut bytes = Vec::new();
    input.take((max + 2) as u64).read_to_end(&mut bytes)?;
    if bytes.last() == Some(&b'\n') {
        bytes.pop();
    }
    Ok((bytes.len() <= max).then_some(bytes))
}

fn words(row: &str) -> impl Iterator<Item = &str> {
    row.split([' ', '\t']).filter(|field| !field.is_empty())
}

pub fn timing(input: impl Read, mut output: impl Write) -> io::Result<()> {
    let Some(bytes) = payload(input, 80)? else {
        return Ok(());
    };
    for row in bytes.split(|&byte| byte == b'\n') {
        if !row
            .iter()
            .all(|&byte| byte.is_ascii_digit() || byte == b' ')
        {
            continue;
        }
        let mut values = words(std::str::from_utf8(row).expect("ASCII timing record"));
        let (Some(count), Some(fps), Some(slow50), Some(slow100), Some(worst)) = (
            values.next(),
            values.next(),
            values.next(),
            values.next(),
            values.next(),
        ) else {
            continue;
        };
        let slow20 = values.next();
        if values.next().is_some() {
            continue;
        }
        writeln!(output, "[WebUI interaction timing — requestAnimationFrame]")?;
        writeln!(output, "Sampled intervals={count}")?;
        if count.bytes().any(|byte| byte != b'0') {
            writeln!(output, "Estimated FPS={fps}")?;
            if let Some(slow20) = slow20 {
                writeln!(output, "Intervals >=20ms={slow20}")?;
            }
            writeln!(output, "Intervals >=50ms={slow50}\nIntervals >=100ms={slow100}\nWorst interval (ms)={worst}")?;
        }
    }
    output.flush()
}

pub fn events(input: impl Read, mut output: impl Write) -> io::Result<()> {
    let Some(bytes) = payload(input, 8192)? else {
        return Ok(());
    };
    // Empty/invalid records still count against the historical 100-record cap.
    for row in bytes.split(|&byte| matches!(byte, b'\n' | b'|')).take(100) {
        let Ok(row) = std::str::from_utf8(row) else {
            continue;
        };
        let mut cols = words(row);
        let (Some(utc), Some(topic), Some(result), Some(duration), None) = (
            cols.next(),
            cols.next(),
            cols.next(),
            cols.next(),
            cols.next(),
        ) else {
            continue;
        };
        if !utc
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'T' | b':' | b'Z' | b'.' | b'-'))
            || !matches!(
                topic,
                "start"
                    | "status"
                    | "modules"
                    | "kasumi"
                    | "features"
                    | "hosts"
                    | "settings"
                    | "render"
                    | "config"
                    | "system"
                    | "storage"
                    | "lkm"
                    | "recovery"
                    | "userRules"
                    | "rules"
                    | "meta"
                    | "logs"
                    | "conflicts"
                    | "kasumiConflicts"
                    | "dns"
                    | "write"
                    | "performance"
                    | "script"
                    | "promise"
                    | "export"
            )
            || !matches!(
                result,
                "open"
                    | "ok"
                    | "error"
                    | "saved"
                    | "unknown"
                    | "applyFailed"
                    | "unconfirmed"
                    | "on"
                    | "off"
                    | "started"
                    | "failed"
                    | "unverified"
            )
            || !(duration == "-" || digits(duration))
        {
            continue;
        }
        writeln!(output, "{utc} {topic} {result} {duration}")?;
    }
    output.flush()
}
