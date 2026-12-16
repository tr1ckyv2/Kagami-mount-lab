// SPDX-License-Identifier: MIT
//! Durable publication of one private, immutable Hosts cache generation.
//! Existing refresh and snapshot locks are held by the calling shell.
#![forbid(unsafe_code)]
use std::{
    env,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::unix::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawFd,
    },
    path::{Path, PathBuf},
    process::ExitCode,
};

#[path = "generation/health.rs"]
mod health;
#[path = "generation/worker.rs"]
mod worker;

const MAX_SOURCES: usize = 16;
const MAX_FILES: usize = MAX_SOURCES * 5;
const MAX_GEN_BYTES: u64 = 16 * 64 * 1024 * 1024;
const MAX_CACHE_ENTRIES: usize = 512;
const GEN_LEN: usize = 11;

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid Hosts generation")
}

fn generation(name: &[u8]) -> bool {
    name.len() == GEN_LEN
        && name.starts_with(b".gen.")
        && name[b".gen.".len()..].iter().all(u8::is_ascii_alphanumeric)
}

fn valid_leaf(name: &[u8]) -> bool {
    name.len() >= 64
        && name[..64]
            .iter()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(b))
        && matches!(
            &name[64..],
            b"" | b".validator" | b".outcome" | b".sorted" | b".times"
        )
}

fn open(path: &Path, directory: bool) -> io::Result<File> {
    let found = fs::symlink_metadata(path)?;
    if (directory && !found.is_dir()) || (!directory && !found.is_file()) {
        return Err(invalid());
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(all(
        any(target_os = "linux", target_os = "android"),
        any(target_arch = "x86_64", target_arch = "aarch64")
    ))]
    options.custom_flags(0o4000); // O_NONBLOCK on these Linux/Android architectures.
    let file = options.open(path)?;
    let live = file.metadata()?;
    if found.dev() != live.dev()
        || found.ino() != live.ino()
        || (directory && !live.is_dir())
        || (!directory && !live.is_file())
    {
        return Err(invalid());
    }
    Ok(file)
}

fn pinned(file: &File) -> PathBuf {
    PathBuf::from(format!("/proc/self/fd/{}", file.as_raw_fd()))
}

fn read_pointer(path: &Path) -> io::Result<Vec<u8>> {
    let mut result = Vec::with_capacity(GEN_LEN + 1);
    open(path, false)?
        .take((GEN_LEN + 2) as u64)
        .read_to_end(&mut result)?;
    if result.len() != GEN_LEN + 1 || result.pop() != Some(b'\n') || !generation(&result) {
        return Err(invalid());
    }
    Ok(result)
}

fn candidate(root: &Path, name: &str) -> PathBuf {
    root.join(format!(".publish-{name}"))
}

fn stage(root_fd: &File, root: &Path, name: &str) -> io::Result<()> {
    let dir = open(&root.join(name), true)?;
    let mut bytes = 0u64;
    for (index, entry) in fs::read_dir(pinned(&dir))?.enumerate() {
        let entry = entry?;
        if index >= MAX_FILES || !valid_leaf(entry.file_name().as_bytes()) {
            return Err(invalid());
        }
        let file = open(&entry.path(), false)?;
        bytes = bytes
            .checked_add(file.metadata()?.len())
            .filter(|b| *b <= MAX_GEN_BYTES)
            .ok_or_else(invalid)?;
        file.sync_all()?;
    }
    dir.sync_all()?;
    let pending = candidate(root, name);
    let mut pointer = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&pending)?;
    let result = (|| {
        writeln!(pointer, "{name}")?;
        pointer.sync_all()?;
        // Both the new directory entry and its candidate pointer must be
        // durable before publication touches the only current pointer.
        root_fd.sync_all()
    })();
    if result.is_err() {
        let _ = fs::remove_file(pending);
    }
    result
}

// On a partial refresh, keep the previous snapshot if an active source
// still depends on an old, unmarked payload.
fn guard_migration(root: &Path, staged: &str) -> io::Result<()> {
    let previous_fd = match read_pointer(&root.join("current")) {
        Ok(name) => {
            use std::ffi::OsStr;
            open(&root.join(OsStr::from_bytes(&name)), true)?
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => open(&root.join("."), true)?,
        Err(e) => return Err(e),
    };
    let candidate = open(&root.join(staged), true)?;
    let previous = pinned(&previous_fd);
    for (index, entry) in fs::read_dir(pinned(&candidate))?.enumerate() {
        let entry = entry?;
        let name = entry.file_name();
        let hash = name.as_bytes();
        if index >= MAX_FILES || !valid_leaf(hash) {
            return Err(invalid());
        }
        if hash.len() != 64 {
            continue;
        }
        let old = previous.join(&name);
        let marked = open(&old.with_extension("sorted"), false).is_ok();
        if !marked
            && open(&old, false)
                .and_then(|file| file.metadata())
                .map_or(false, |m| m.len() > 0)
        {
            println!("retain");
            return Ok(());
        }
    }
    println!("publish");
    Ok(())
}

fn publish(root_fd: &File, root: &Path, name: &str) -> io::Result<()> {
    // Validate the old pointer, but allow the pre-generation legacy cache.
    match read_pointer(&root.join("current")) {
        Ok(_) => (),
        Err(error) if error.kind() == io::ErrorKind::NotFound => (),
        Err(error) => return Err(error),
    }
    let pending = candidate(root, name);
    if read_pointer(&pending)? != name.as_bytes() {
        return Err(invalid());
    }
    let _dir = open(&root.join(name), true)?;
    fs::rename(pending, root.join("current"))?;
    // If this fails, leave both generations alone: recovery can observe
    // either pointer after power loss. Shell disarms its cleanup before call.
    root_fd.sync_all()
}

fn discard_flat(dir: &Path) -> io::Result<()> {
    let handle = open(dir, true)?;
    let mut paths = Vec::new();
    for (index, entry) in fs::read_dir(pinned(&handle))?.enumerate() {
        let entry = entry?;
        if index >= MAX_FILES
            || !valid_leaf(entry.file_name().as_bytes())
            || !entry.file_type()?.is_file()
        {
            return Err(invalid());
        }
        paths.push(entry.path());
    }
    for path in paths {
        fs::remove_file(path)?;
    }
    fs::remove_dir(dir)
}

fn collect(root_fd: &File, root: &Path) -> io::Result<()> {
    let keep = match read_pointer(&root.join("current")) {
        Ok(name) => {
            use std::ffi::OsStr;
            let _current = open(&root.join(OsStr::from_bytes(&name)), true)?;
            name
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(e),
    };
    // Recover from a prior interruption between pointer rename and sync:
    // do not remove the old tree until this pointer is known durable.
    root_fd.sync_all()?;
    let mut changed = false;
    for entry in fs::read_dir(root)?.take(MAX_CACHE_ENTRIES) {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.as_bytes();
        if name != keep && generation(name) && entry.file_type()?.is_dir() {
            // Don't remove an unexpected structure inside a generated-looking directory.
            if discard_flat(&entry.path()).is_ok() {
                changed = true;
            }
        } else if name.strip_prefix(b".publish-").map_or(false, generation)
            && entry.file_type()?.is_file()
        {
            fs::remove_file(entry.path())?;
            changed = true;
        }
    }
    if changed {
        root_fd.sync_all()?
    }
    Ok(())
}

fn run() -> io::Result<()> {
    let mut args = env::args_os().skip(1);
    let mode = args.next().ok_or_else(invalid)?;
    let cache = args.next().ok_or_else(invalid)?;
    if mode == "worker" {
        let module = args.next().ok_or_else(invalid)?;
        if args.next().is_some() {
            return Err(invalid());
        }
        return worker::run(Path::new(&cache), Path::new(&module));
    }
    let root_fd = open(Path::new(&cache), true)?;
    let root = pinned(&root_fd);
    if matches!(
        mode.to_str(),
        Some("read-health" | "record-health" | "read-health-batch")
    ) {
        return health::dispatch(mode.to_str().ok_or_else(invalid)?, &root, args);
    }
    if mode == "collect" && args.next().is_none() {
        return collect(&root_fd, &root);
    }
    let name = args
        .next()
        .and_then(|n| n.into_string().ok())
        .filter(|name| generation(name.as_bytes()))
        .ok_or_else(invalid)?;
    if args.next().is_some() {
        return Err(invalid());
    }
    if mode == "stage" {
        stage(&root_fd, &root, &name)
    } else if mode == "guard-migration" {
        guard_migration(&root, &name)
    } else if mode == "publish" {
        publish(&root_fd, &root, &name)
    } else {
        Err(invalid())
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => {
            eprintln!("Hosts cache publication could not complete.");
            ExitCode::from(1)
        }
    }
}
