// SPDX-License-Identifier: MIT
use std::{
    fs::{File, OpenOptions},
    io::{self, Read},
    os::unix::fs::OpenOptionsExt,
    path::Path,
};

const BLOCK: usize = 16 * 1024;

fn open_regular(path: &Path) -> io::Result<(File, u64)> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(0o404000) // O_NOFOLLOW | O_NONBLOCK on Linux/Android.
        .open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok((file, metadata.len()))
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
    // The refresh lock makes the lengths read from these open descriptors stable.
    let (lhs, len) = open_regular(lhs)?;
    let (rhs, rhs_len) = open_regular(rhs)?;
    if len != rhs_len {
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

    #[test]
    fn accepts_regular_snapshots_and_rejects_links_and_other_file_types() {
        use std::{fs, os::unix::fs::symlink, path::PathBuf, time::SystemTime};
        struct Scratch(PathBuf);
        impl Drop for Scratch {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let nanos = SystemTime::UNIX_EPOCH.elapsed().unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "kagami-feed-compare-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir(&dir).unwrap();
        let d = Scratch(dir);
        let a = d.0.join("a");
        let b = d.0.join("b");
        let link = d.0.join("linked");
        fs::write(&a, b"0.0.0.0 a.test\n").unwrap();
        fs::write(&b, b"0.0.0.0 a.test\n").unwrap();
        assert!(compare(&a, &b).unwrap());
        fs::write(&b, b"0.0.0.0 b.test\n").unwrap();
        assert!(!compare(&a, &b).unwrap());
        fs::write(&b, b"").unwrap();
        assert!(!compare(&a, &b).unwrap());
        symlink(&a, &link).unwrap();
        for path in [&link, &d.0, &d.0.join("missing")] {
            assert!(compare(&a, path).is_err());
            assert!(compare(path, &a).is_err());
        }
    }
}
