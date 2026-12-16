// SPDX-License-Identifier: MIT
#![forbid(unsafe_code)]

use kagami_hosts_normalize::{
    merge::{merge_sorted, MAX_MERGE_SOURCES},
    normalize, normalize_sorted,
};
use std::{
    env,
    ffi::OsString,
    fs::{self, File},
    io::{self, BufReader, BufWriter},
    path::Path,
    process::ExitCode,
};

fn merge_files(mut paths: impl Iterator<Item = OsString>) -> io::Result<usize> {
    let paths: Vec<_> = paths.by_ref().take(MAX_MERGE_SOURCES + 1).collect();
    if paths.is_empty() || paths.len() > MAX_MERGE_SOURCES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "expected 1 to 32 sorted snapshots",
        ));
    }
    let mut sources = Vec::with_capacity(paths.len());
    for path in &paths {
        let path = Path::new(path);
        if !fs::metadata(path)?.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "expected a regular snapshot file",
            ));
        }
        let file = File::open(path)?;
        if !file.metadata()?.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "expected a regular snapshot file",
            ));
        }
        sources.push(BufReader::new(file));
    }
    merge_sorted(sources, BufWriter::new(io::stdout().lock()))
}

#[cfg(unix)]
fn stage_files(mut args: impl Iterator<Item = OsString>) -> io::Result<usize> {
    use kagami_hosts_normalize::stage::{stage_snapshots, MAX_STAGE_SOURCES};
    let destination = args.next().ok_or_else(|| {
        io::Error::new(io::ErrorKind::InvalidInput, "expected a destination path")
    })?;
    let paths = args
        .take(MAX_STAGE_SOURCES + 1)
        .map(Into::into)
        .collect::<Vec<_>>();
    stage_snapshots(Path::new(&destination), &paths)
}

fn main() -> ExitCode {
    let mut args = env::args_os().skip(1);
    let mode = args.next();
    let result = match mode.as_deref() {
        None => normalize(io::stdin().lock(), BufWriter::new(io::stdout().lock())),
        Some(flag) if (flag == "--sorted" || flag == "--feed-sort-v1") && args.next().is_none() => {
            normalize_sorted(io::stdin().lock(), BufWriter::new(io::stdout().lock()))
        }
        Some(flag)
            if (flag == "--manual-entries-v1" || flag == "--exact-domains-v1")
                && args.next().is_none() =>
        {
            use kagami_hosts_normalize::manual::{normalize_rules, Kind};
            let kind = if flag == "--manual-entries-v1" {
                Kind::ManualEntries
            } else {
                Kind::ExactDomains
            };
            return match normalize_rules(
                io::stdin().lock(),
                BufWriter::new(io::stdout().lock()),
                kind,
            ) {
                Ok(_) => ExitCode::SUCCESS,
                Err(_) => {
                    eprintln!("Invalid Hosts rules or output failure.");
                    ExitCode::from(1)
                }
            };
        }
        Some(flag) if flag == "--merge-sorted" => merge_files(args),
        #[cfg(unix)]
        Some(flag) if flag == "--stage-sorted" => stage_files(args),
        _ => {
            eprintln!("Usage: kagami-hosts-normalize [--sorted] < snapshot.txt\n       kagami-hosts-normalize --merge-sorted sorted-file ...\n       kagami-hosts-normalize --stage-sorted new-output snapshot ...");
            return ExitCode::from(2);
        }
    };
    match result {
        Ok(0)
            if mode
                .as_deref()
                .map(|f| f != "--merge-sorted")
                .unwrap_or(true) =>
        {
            ExitCode::from(42)
        }
        Ok(_) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Hosts processing failed: {error}");
            ExitCode::from(2)
        }
    }
}
