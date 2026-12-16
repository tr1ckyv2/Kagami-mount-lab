// SPDX-License-Identifier: MIT
#![forbid(unsafe_code)]

use std::{
    collections::{hash_map::Entry, HashMap},
    env,
    ffi::OsStr,
    fs::{self, ReadDir},
    io,
    os::unix::ffi::OsStrExt,
    path::{Path, PathBuf},
    process::ExitCode,
};

const MAX_ENTRIES: usize = 250_000;
const MAX_DEPTH: usize = 64;

#[derive(Default)]
struct Counts {
    modules: usize,
    files: usize,
    conflicts: usize,
    skipped_symlinks: usize,
    errors: usize,
    entries_scanned: usize,
    truncated: bool,
}

impl Counts {
    fn complete(&self) -> bool {
        !self.truncated && self.errors == 0
    }
}

struct Frame {
    entries: ReadDir,
    module: Option<usize>,
    relative: PathBuf,
}

fn module_name(name: &OsStr) -> bool {
    let bytes = name.as_bytes();
    (1..=96).contains(&bytes.len())
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn partition(name: &OsStr) -> bool {
    matches!(
        name.as_bytes(),
        b"system" | b"vendor" | b"product" | b"system_ext" | b"odm"
    )
}

fn target(file: &Path) -> &Path {
    if let Ok(relative) = file.strip_prefix("system") {
        if let Some(first) = relative.components().next() {
            let part = first.as_os_str();
            if part != "system" && partition(part) {
                return relative;
            }
        }
    }
    file
}

fn scan(root: &Path, entry_cap: usize, depth_cap: usize) -> io::Result<Counts> {
    if !fs::symlink_metadata(root)?.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "not an offline directory",
        ));
    }
    let mut counts = Counts::default();
    let mut owners: HashMap<PathBuf, (usize, bool)> = HashMap::new();
    let mut stack = match fs::read_dir(root) {
        Ok(entries) => vec![Frame {
            entries,
            module: None,
            relative: PathBuf::new(),
        }],
        Err(_) => {
            counts.errors = 1;
            return Ok(counts);
        }
    };
    while let Some(parent) = stack.last_mut() {
        let entry = match parent.entries.next() {
            Some(Ok(entry)) => entry,
            Some(Err(_)) => {
                counts.errors += 1;
                stack.pop();
                continue;
            }
            None => {
                stack.pop();
                continue;
            }
        };
        if counts.entries_scanned == entry_cap {
            counts.truncated = true;
            break;
        }
        counts.entries_scanned += 1;
        let kind = match entry.file_type() {
            Ok(kind) => kind,
            Err(_) => {
                counts.errors += 1;
                continue;
            }
        };
        if kind.is_symlink() {
            counts.skipped_symlinks += 1;
            continue;
        }
        let name = entry.file_name();
        let (module, relative) = match parent.module {
            None if kind.is_dir() && module_name(&name) => {
                counts.modules += 1;
                (counts.modules, PathBuf::new())
            }
            None => continue,
            Some(_) if parent.relative.as_os_str().is_empty() && !partition(&name) => continue,
            Some(module) => (module, parent.relative.join(name)),
        };
        if kind.is_dir() {
            if stack.len() >= depth_cap {
                counts.truncated = true;
                continue;
            }
            match fs::read_dir(entry.path()) {
                Ok(entries) => stack.push(Frame {
                    entries,
                    module: Some(module),
                    relative,
                }),
                Err(_) => counts.errors += 1,
            }
        } else if kind.is_file() && !parent.relative.as_os_str().is_empty() {
            counts.files += 1;
            match owners.entry(target(&relative).to_owned()) {
                Entry::Vacant(slot) => {
                    slot.insert((module, false));
                }
                Entry::Occupied(mut slot) => {
                    let (first, has_conflict) = slot.get_mut();
                    if *first != module && !*has_conflict {
                        counts.conflicts += 1;
                        *has_conflict = true;
                    }
                }
            }
        }
    }
    Ok(counts)
}

fn main() -> ExitCode {
    let mut args = env::args_os().skip(1);
    let mut fail_on_conflict = false;
    let first = args.next();
    let root = if first.as_deref() == Some(OsStr::new("--fail-on-conflict")) {
        fail_on_conflict = true;
        args.next()
    } else {
        first
    };
    let Some(root) = root.filter(|_| args.next().is_none()) else {
        eprintln!("Usage: kagami-module-inventory [--fail-on-conflict] OFFLINE_DIRECTORY");
        return ExitCode::from(2);
    };
    // Strip trailing separators and dot components before checking the final
    // path element; a trailing slash can otherwise dereference a symlink.
    let root: PathBuf = Path::new(&root).components().collect();
    let Ok(report) = scan(&root, MAX_ENTRIES, MAX_DEPTH) else {
        eprintln!("Expected a readable offline directory, not a symbolic link.");
        return ExitCode::from(2);
    };
    println!(
        concat!(
            "{{\"schema_version\":1,\"kind\":\"kagami-module-inventory\",",
            "\"counts\":{{\"modules\":{},\"files\":{},\"conflicts\":{},",
            "\"skipped_symlinks\":{},\"errors\":{}}},\"conflicts\":[],",
            "\"details_included\":false,\"details_truncated\":false,",
            "\"entries_scanned\":{},\"complete\":{}}}"
        ),
        report.modules,
        report.files,
        report.conflicts,
        report.skipped_symlinks,
        report.errors,
        report.entries_scanned,
        report.complete()
    );
    ExitCode::from(if !report.complete() {
        2
    } else if fail_on_conflict && report.conflicts != 0 {
        1
    } else {
        0
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_module_ids_are_bounded_ascii() {
        for name in ["a-B_42", "x.y"] {
            assert!(module_name(OsStr::new(name)));
        }
        for name in ["", "contains space", "a/escape", "aé", &"x".repeat(97)] {
            assert!(!module_name(OsStr::new(name)));
        }
    }

    #[test]
    fn only_known_system_aliases_are_canonicalized() {
        for (raw, canonical) in [
            ("system/vendor/a", "vendor/a"),
            ("system/product/a", "product/a"),
            ("system/system_ext/a", "system_ext/a"),
            ("system/odm/a", "odm/a"),
            ("system/system/a", "system/system/a"),
            ("system/etc/vendor/a", "system/etc/vendor/a"),
        ] {
            assert_eq!(target(Path::new(raw)), Path::new(canonical));
        }
    }
}
