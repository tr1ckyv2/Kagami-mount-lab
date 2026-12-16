// SPDX-License-Identifier: MIT
use super::{generation, invalid, open, pinned};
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

pub fn dispatch(
    mode: &str,
    root: &Path,
    mut args: impl Iterator<Item = OsString>,
) -> io::Result<()> {
    let generation_name = name(&mut args)?;
    let source = name(&mut args)?;
    if !hash_ok(&source) || (generation_name != "legacy" && !generation(generation_name.as_bytes()))
    {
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
    let times_name = format!("{source}.times");
    let outcome_name = format!("{source}.outcome");
    let (checked, succeeded) = times(&first_line(&dir, &times_name).unwrap_or_default());
    if mode == "read-health" && args.next().is_none() {
        let stamp = open(&dir.join(&source), false)
            .and_then(|f| f.metadata())
            .ok()
            .filter(|m| m.len() != 0)
            .map_or(0, |m| m.mtime());
        let line = first_line(&dir, &outcome_name).unwrap_or_default();
        let (value, reason) = fields(&line);
        let (value, reason) = outcome(value, reason);
        println!("{stamp} {checked} {succeeded} {value} {reason}");
        return Ok(());
    }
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
    let (checked, succeeded) = next_times(succeeded, now, value);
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
}
