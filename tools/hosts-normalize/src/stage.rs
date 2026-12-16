// SPDX-License-Identifier: MIT

use crate::{invalid, merge::merge_sorted, normalize_sorted};
use std::{
    fs::{self, DirBuilder, File, OpenOptions},
    io::{self, BufReader, BufWriter, Read},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Path, PathBuf},
    process,
    sync::atomic::{AtomicU32, Ordering},
};

pub const MAX_STAGE_SOURCES: usize = 8;
const MAX_STAGE_INPUT: u64 = 64 * 1024 * 1024;
static NEXT_WORK: AtomicU32 = AtomicU32::new(0);

struct WorkDir(PathBuf);

impl WorkDir {
    fn create(parent: &Path) -> io::Result<Self> {
        for _ in 0..128 {
            let seq = NEXT_WORK.fetch_add(1, Ordering::Relaxed);
            let path = parent.join(format!(".kagami-hosts-{}-{seq}", process::id()));
            match DirBuilder::new().mode(0o700).create(&path) {
                Ok(()) => return Ok(Self(path)),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "unable to create private Hosts staging directory",
        ))
    }
}

impl Drop for WorkDir {
    fn drop(&mut self) {
        // Best effort on I/O failure. Never remove the caller's destination.
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn open_snapshot(path: &Path) -> io::Result<File> {
    // Offline contract: the caller supplies stable files in a local workspace.
    // Refuse non-regular inputs before opening so normal FIFOs cannot block.
    if !fs::symlink_metadata(path)?.is_file() {
        return Err(invalid("expected a regular, non-symlink snapshot file"));
    }
    let file = File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(invalid("expected a regular snapshot file"));
    }
    Ok(file)
}

/// Stage stable, saved feeds in a trusted local directory. If every feed is
/// empty or any stage fails, no destination is created. A successful commit
/// cannot overwrite an existing file or symlink. Parent directory sync is
/// deliberately out of scope; this is not a power-loss durability claim.
pub fn stage_snapshots(destination: &Path, sources: &[PathBuf]) -> io::Result<usize> {
    if sources.is_empty() || sources.len() > MAX_STAGE_SOURCES {
        return Err(invalid("expected 1 to 8 saved snapshot files"));
    }
    let parent = destination
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    if destination.file_name().is_none() {
        return Err(invalid("expected a new destination filename"));
    }
    match fs::symlink_metadata(destination) {
        Ok(_) => {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "destination already exists",
            ))
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
        Err(e) => return Err(e),
    }

    let work = WorkDir::create(parent)?;
    let mut remaining = MAX_STAGE_INPUT;
    let mut sorted = Vec::with_capacity(sources.len());
    for (index, source) in sources.iter().enumerate() {
        let fd = open_snapshot(source)?;
        if fd.metadata()?.len() > remaining {
            return Err(invalid("snapshots exceed the total staging input limit"));
        }
        let mut reader = BufReader::new(fd.take(remaining + 1));
        let candidate = work.0.join(format!("source-{index}"));
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&candidate)?;
        let rows = normalize_sorted(&mut reader, BufWriter::new(file))?;
        let used = remaining + 1 - reader.into_inner().limit();
        if used > remaining {
            return Err(invalid("snapshots exceed the total staging input limit"));
        }
        remaining -= used;
        if rows != 0 {
            sorted.push(BufReader::new(File::open(candidate)?));
        }
    }
    if sorted.is_empty() {
        return Ok(0);
    }

    let merged_path = work.0.join("result");
    let merged = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&merged_path)?;
    let rows = merge_sorted(sorted, BufWriter::new(&merged))?;
    merged.sync_all()?;
    // Same directory/filesystem; creation is atomic and never replaces a file,
    // including when a different writer wins the race after the early check.
    fs::hard_link(merged_path, destination)?;
    Ok(rows)
}
