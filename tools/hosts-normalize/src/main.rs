// SPDX-License-Identifier: MIT
#![forbid(unsafe_code)]

use kagami_hosts_normalize::{
    merge::{merge_sorted, MAX_MERGE_SOURCES},
    normalize, normalize_sorted,
};
use std::{
    env,
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::{self, BufReader, BufWriter, Write},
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

enum Feed {
    Stdin,
    Sorted,
    Legacy,
}

fn prepare_hosts(mut args: impl Iterator<Item = OsString>, feed: Feed) -> io::Result<bool> {
    let files = !matches!(feed, Feed::Stdin);
    let bad_args = || {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "expected evidence directory and count path",
        )
    };
    let evidence = args.next().ok_or_else(bad_args)?;
    let count = args.next().ok_or_else(bad_args)?;
    let sources = args.take(MAX_MERGE_SOURCES + 1).collect::<Vec<_>>();
    if (files && (sources.is_empty() || sources.len() > MAX_MERGE_SOURCES))
        || (!files && !sources.is_empty())
    {
        return Err(bad_args());
    }
    let open = |name| {
        let path = Path::new(&evidence).join(name);
        if !fs::metadata(&path)?.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "expected a regular evidence file",
            ));
        }
        Ok(BufReader::new(File::open(path)?))
    };
    let (allow, deny, manual) = (open("allow")?, open("deny")?, open("manual")?);
    let out = BufWriter::with_capacity(64 * 1024, io::stdout().lock());
    let n = if files {
        let folder = Path::new(&evidence).join("feeds");
        let mut readers = Vec::with_capacity(sources.len());
        for source in &sources {
            let name = Path::new(source)
                .strip_prefix(&folder)
                .ok()
                .and_then(Path::to_str)
                .ok_or_else(bad_args)?;
            if name.len() != 64
                || !name
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            {
                return Err(bad_args());
            }
            let path = folder.join(name);
            if !fs::symlink_metadata(&path)?.is_file() {
                return Err(bad_args());
            }
            let file = File::open(path)?;
            if !file.metadata()?.is_file() {
                return Err(bad_args());
            }
            readers.push(BufReader::with_capacity(64 * 1024, file));
        }
        if matches!(feed, Feed::Sorted) {
            kagami_hosts_normalize::policy::reduce_sorted(allow, deny, manual, readers, out)?
        } else {
            let Some(rows) = kagami_hosts_normalize::legacy::LegacyRows::read(readers)? else {
                return Ok(false);
            };
            kagami_hosts_normalize::policy::reduce_legacy(allow, deny, manual, rows.sorted(), out)?
        }
    } else {
        kagami_hosts_normalize::policy::reduce(allow, deny, manual, io::stdin().lock(), out)?
    };
    let mut counter = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(count)?;
    writeln!(counter, "{n}")?;
    Ok(true)
}

mod compare_feed;
mod http_cache;

fn main() -> ExitCode {
    let mut args = env::args_os().skip(1);
    let mode = args.next();
    if matches!(mode.as_deref(), Some(flag) if flag == "--same-feed-v1") {
        return match (args.next(), args.next(), args.next()) {
            (Some(candidate), Some(cached), None) => {
                match compare_feed::compare(Path::new(&candidate), Path::new(&cached)) {
                    Ok(equal) => ExitCode::from(u8::from(!equal)),
                    Err(_) => ExitCode::from(2),
                }
            }
            _ => ExitCode::from(2),
        };
    }
    if matches!(mode.as_deref(), Some(flag) if flag == "--http-cache-v1") {
        let operation = args.next();
        let argument = args.next();
        if let Some(operation) = operation.as_deref().and_then(|s| s.to_str()) {
            let text = argument.as_deref().and_then(|s| s.to_str());
            if args.next().is_none()
                && (argument.is_none() || text.is_some())
                && http_cache::run(operation, text, io::stdin().lock(), io::stdout().lock()).is_ok()
            {
                return ExitCode::SUCCESS;
            }
        }
        return ExitCode::from(2);
    }
    if matches!(mode.as_deref(), Some(flag) if flag == "--source-urls-v1") && args.next().is_none()
    {
        return match kagami_hosts_normalize::source_urls::validate(
            io::stdin().lock(),
            BufWriter::new(io::stdout().lock()),
        ) {
            Ok(_) => ExitCode::SUCCESS,
            Err(_) => {
                eprintln!("Invalid Hosts source list.");
                ExitCode::from(2)
            }
        };
    }

    let feed = match mode.as_deref().and_then(|flag| flag.to_str()) {
        Some("--prepare-hosts-v1") => Some(Feed::Stdin),
        Some("--prepare-sorted-hosts-v1") => Some(Feed::Sorted),
        Some("--prepare-legacy-hosts-v1") => Some(Feed::Legacy),
        _ => None,
    };
    if let Some(feed) = feed {
        return match prepare_hosts(args, feed) {
            Ok(true) => ExitCode::SUCCESS,
            Ok(false) => ExitCode::from(42),
            Err(error) => {
                eprintln!("Hosts rule assembly failed: {error}");
                ExitCode::from(2)
            }
        };
    }
    if matches!(mode.as_deref(), Some(flag) if flag == "--inspect-domain-v1" || flag == "--inspect-domain-why-v1")
    {
        let mut query = || {
            let domain = args
                .next()
                .and_then(|value| value.into_string().ok())
                .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "expected domain"))?;
            let path = args
                .next()
                .filter(|_| args.next().is_none())
                .ok_or_else(|| {
                    io::Error::new(io::ErrorKind::InvalidInput, "expected snapshot path")
                })?;
            let write = BufWriter::new(io::stdout().lock());
            let path = Path::new(&path);
            if matches!(mode.as_deref(), Some(flag) if flag == "--inspect-domain-v1") {
                kagami_hosts_normalize::inspect::status(path, domain.as_bytes(), write)
            } else {
                kagami_hosts_normalize::inspect::why(path, domain.as_bytes(), write)
            }
        };
        return match query() {
            Ok(()) => ExitCode::SUCCESS,
            Err(_) => {
                eprintln!("Hosts snapshot could not be inspected.");
                ExitCode::from(2)
            }
        };
    }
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
