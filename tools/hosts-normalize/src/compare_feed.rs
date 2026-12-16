// SPDX-License-Identifier: MIT
use std::{
    fs::{File, OpenOptions},
    io::{self, Read},
    os::unix::fs::OpenOptionsExt,
    path::Path,
};

const BLOCK: usize = 16 * 1024;

fn open_regular(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(0o404000) // O_NOFOLLOW | O_NONBLOCK on Linux/Android.
        .open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(file)
}

fn same_bytes(mut lhs: impl Read, mut rhs: impl Read, mut remaining: u64) -> io::Result<bool> {
    let mut a = [0; BLOCK];
    let mut b = [0; BLOCK];
    while remaining != 0 {
        let size = remaining.min(BLOCK as u64) as usize;
        lhs.read_exact(&mut a[..size])?;
        rhs.read_exact(&mut b[..size])?;
        if a[..size] != b[..size] {
            return Ok(false);
        }
        remaining -= size as u64;
    }
    // A regular input is expected to be immutable under the refresh lock.
    // If one grew, report an error instead of claiming a matching prefix.
    if lhs.take(1).read(&mut a[..1])? != 0 || rhs.take(1).read(&mut b[..1])? != 0 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(true)
}

pub fn compare(lhs: &Path, rhs: &Path) -> io::Result<bool> {
    let lhs = open_regular(lhs)?;
    let rhs = open_regular(rhs)?;
    let len = lhs.metadata()?.len();
    if len != rhs.metadata()?.len() {
        return Ok(false);
    }
    same_bytes(lhs, rhs, len)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_exact_bytes_and_detects_difference_after_the_first_block() {
        let a = vec![b'x'; BLOCK + 13];
        let mut b = a.clone();
        let size = a.len() as u64;
        assert!(same_bytes(&a[..], &b[..], size).unwrap());
        b[BLOCK + 12] = b'X';
        assert!(!same_bytes(&a[..], &b[..], size).unwrap());
        assert!(same_bytes(&[][..], &[][..], 0).unwrap());
    }

    #[test]
    fn rejects_length_changes_during_a_compare() {
        assert!(same_bytes(&b"prefix"[..], &b"prefix-more"[..], 6).is_err());
        assert!(same_bytes(&b"prefix"[..], &b"prefix"[..], 7).is_err());
    }
}
