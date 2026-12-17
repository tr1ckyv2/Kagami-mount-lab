// SPDX-License-Identifier: MIT
use super::{generation, invalid, open, pinned, MAX_SOURCES};
use std::{
    ffi::OsString,
    fs::{self, OpenOptions},
    io::{self, Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

fn name(args: &mut impl Iterator<Item = OsString>) -> io::Result<String> {
    args.next()
        .and_then(|arg| arg.into_string().ok())
        .ok_or_else(invalid)
}

fn hash_ok(hash: &str) -> bool {
    hash.len() == 64
        && hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn first_line(dir: &Path, leaf: &str) -> Option<String> {
    let mut bytes = Vec::new();
    open(&dir.join(leaf), false)
        .ok()?
        .take(257)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > 256 {
        return None;
    }
    let line = bytes.split(|&b| b == b'\n').next()?;
    String::from_utf8(line.to_vec()).ok()
}

fn fields(line: &str) -> (&str, &str) {
    let line = line.trim_matches([' ', '\t']);
    let (first, rest) = line.split_once([' ', '\t']).unwrap_or((line, ""));
    (first, rest.trim_start_matches([' ', '\t']))
}

fn times(line: &str) -> (u64, u64) {
    let (checked, succeeded) = fields(line);
    let parse = |s: &str| {
        if s.bytes().all(|b| b.is_ascii_digit()) {
            s.parse().unwrap_or(0)
        } else {
            0
        }
    };
    (parse(checked), parse(succeeded))
}

fn outcome(value: &str, reason: &str) -> (&'static str, &'static str) {
    let value = match value {
        "updated" => "updated",
        "unchanged" => "unchanged",
        "failed" => "failed",
        _ => "unknown",
    };
    let reason = match (value, reason) {
        ("failed", "timeout") => "timeout",
        ("failed", "network") => "network",
        ("failed", "http") => "http",
        ("failed", "invalid") => "invalid",
        ("failed", "disk") => "disk",
        _ => "unknown",
    };
    (value, reason)
}

fn next_times(previous: u64, now: u64, result: &str) -> (u64, u64) {
    (now, if result == "failed" { previous } else { now })
}

type Health = (i64, u64, u64, &'static str, &'static str);

fn source_health(dir: &Path, source: &str, with_times: bool, with_outcome: bool) -> Health {
    let stamp = open(&dir.join(source), false)
        .and_then(|file| file.metadata())
        .ok()
        .filter(|metadata| metadata.len() != 0)
        .map_or(0, |metadata| metadata.mtime());
    let (checked, succeeded) = if with_times {
        times(&first_line(dir, &format!("{source}.times")).unwrap_or_default())
    } else {
        (0, 0)
    };
    let (value, reason) = if with_outcome {
        let line = first_line(dir, &format!("{source}.outcome")).unwrap_or_default();
        let (value, reason) = fields(&line);
        outcome(value, reason)
    } else {
        ("unknown", "unknown")
    };
    (stamp, checked, succeeded, value, reason)
}

const MAX_BATCH: usize = 40 * 1024;

fn batch_rows(dir: &Path, view: &str, input: impl Read, mut output: impl Write) -> io::Result<()> {
    let mut requests = Vec::new();
    input
        .take((MAX_BATCH + 1) as u64)
        .read_to_end(&mut requests)?;
    if requests.len() > MAX_BATCH {
        return Err(invalid());
    }
    if requests.is_empty() {
        return Ok(());
    }
    if requests.pop() != Some(b'\n') {
        return Err(invalid());
    }
    // Buffer the small response so an invalid request prints no partial rows.
    let mut rows = Vec::new();
    let with_times = view == "health-v3";
    let with_outcome = matches!(view, "health-v1" | "health-v2" | "health-v3");
    for (row, bytes) in requests.split(|&b| b == b'\n').enumerate() {
        let (hash, url) = bytes.split_at(bytes.len().min(64));
        let hash = std::str::from_utf8(hash).map_err(|_| invalid())?;
        let url = url.strip_prefix(b" ").ok_or_else(invalid)?;
        if row >= MAX_SOURCES || !hash_ok(hash) || url.len() > 2048 || url.contains(&0) {
            return Err(invalid());
        }
        let (stamp, checked, succeeded, value, reason) =
            source_health(dir, hash, with_times, with_outcome);
        match view {
            "health-v3" => write!(rows, "{stamp} {checked} {succeeded} {value} {reason} ")?,
            "health-v2" => write!(rows, "{stamp} {value} {reason} ")?,
            "health-v1" => write!(rows, "{stamp} {value} ")?,
            _ => write!(rows, "{stamp} ")?,
        }
        rows.extend_from_slice(url);
        rows.push(b'\n');
    }
    output.write_all(&rows)
}

pub fn dispatch(
    mode: &str,
    root: &Path,
    mut args: impl Iterator<Item = OsString>,
) -> io::Result<()> {
    let generation_name = name(&mut args)?;
    if generation_name != "legacy" && !generation(generation_name.as_bytes()) {
        return Err(invalid());
    }
    let handle = open(
        &if generation_name == "legacy" {
            root.join(".")
        } else {
            root.join(&generation_name)
        },
        true,
    )?;
    let dir = pinned(&handle);
    if mode == "read-health-batch" {
        let view = name(&mut args)?;
        if args.next().is_some() {
            return Err(invalid());
        }
        return batch_rows(&dir, &view, io::stdin().lock(), io::stdout().lock());
    }
    let source = name(&mut args)?;
    if !hash_ok(&source) {
        return Err(invalid());
    }
    if mode == "read-health" && args.next().is_none() {
        let (stamp, checked, succeeded, value, reason) = source_health(&dir, &source, true, true);
        println!("{stamp} {checked} {succeeded} {value} {reason}");
        return Ok(());
    }
    let times_name = format!("{source}.times");
    let outcome_name = format!("{source}.outcome");
    if mode != "record-health" || generation_name == "legacy" {
        return Err(invalid());
    }
    match super::read_pointer(&root.join("current")) {
        Ok(current) if current == generation_name.as_bytes() => return Err(invalid()),
        Ok(_) => (),
        Err(error) if error.kind() == io::ErrorKind::NotFound => (),
        Err(error) => return Err(error),
    }
    let work_name = name(&mut args)?;
    let value = name(&mut args)?;
    let reason = name(&mut args)?;
    let (value, reason) = outcome(&value, &reason);
    if args.next().is_some()
        || value == "unknown"
        || !work_name.strip_prefix(".download.").map_or(false, |s| {
            s.len() == 6 && s.bytes().all(|b| b.is_ascii_alphanumeric())
        })
    {
        return Err(invalid());
    }
    let work_handle = open(&root.join(work_name), true)?;
    let work = pinned(&work_handle);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| invalid())?
        .as_secs();
    let previous = if value == "failed" {
        times(&first_line(&dir, &times_name).unwrap_or_default()).1
    } else {
        0
    };
    let (checked, succeeded) = next_times(previous, now, value);
    for (leaf, data) in [
        (outcome_name, format!("{value} {reason}\n")),
        (times_name, format!("{checked} {succeeded}\n")),
    ] {
        let temp = work.join(&leaf);
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&temp)?;
        file.write_all(data.as_bytes())?;
        drop(file);
        // Replace the linked old sidecar, never mutate its inode in place.
        fs::rename(temp, dir.join(leaf))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failure_keeps_prior_success_independent_of_check_time() {
        assert_eq!(next_times(50, 75, "failed"), (75, 50));
        assert_eq!(next_times(50, 75, "unchanged"), (75, 75));
        assert_eq!(next_times(50, 75, "updated"), (75, 75));
    }

    #[test]
    fn ignores_bad_legacy_fields_and_inapplicable_reasons() {
        assert_eq!(times("25 garbage 12"), (25, 0));
        assert_eq!(times("bad\t 12"), (0, 12));
        assert_eq!(times("18446744073709551616 12"), (0, 12));
        assert_eq!(outcome("updated", "timeout"), ("updated", "unknown"));
        assert_eq!(outcome("failed", "timeout"), ("failed", "timeout"));
    }

    #[test]
    fn oversized_or_invalid_batches_never_emit_some_rows() {
        let normal = format!("{} https://fixture.invalid/hosts\n", "a".repeat(64));
        for invalid in [
            normal.repeat(MAX_SOURCES + 1),
            format!("{normal}not-a-hash https://fixture.invalid/hosts\n"),
            format!("{normal}{} {}", "a".repeat(64), "x".repeat(MAX_BATCH)),
            format!(
                "{normal}{} https://fixture.invalid/no-newline",
                "a".repeat(64)
            ),
        ] {
            let mut out = Vec::new();
            assert!(batch_rows(
                Path::new("nonexistent"),
                "health-v3",
                invalid.as_bytes(),
                &mut out
            )
            .is_err());
            assert!(out.is_empty());
        }
    }
}
