// SPDX-License-Identifier: Apache-2.0
//! Host-only parity checks for the existing diagnostic log entry point.
use std::{
    env,
    fs::{self, DirBuilder},
    os::unix::fs::{symlink, DirBuilderExt, MetadataExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant, SystemTime},
};

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let token = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = env::temp_dir().join(format!("kagami-rotation-{}-{token}", std::process::id()));
        DirBuilder::new().mode(0o700).create(&dir).unwrap();
        Self(dir)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Logs {
    dir: Temp,
    log: PathBuf,
    old: PathBuf,
    marker: PathBuf,
    enabled: PathBuf,
}
impl Logs {
    fn new() -> Self {
        let dir = Temp::new();
        let enabled = dir.0.join("diagnostic-logging.enabled");
        fs::write(&enabled, b"").unwrap();
        Self {
            log: dir.0.join("daemon.log"),
            old: dir.0.join("daemon.log.old"),
            marker: dir.0.join("daemon.log.boot"),
            enabled,
            dir,
        }
    }
    fn run(&self, bin: &Path, boot: &str, code: i32) {
        let mut child = Command::new(bin)
            .arg(&self.dir.0)
            .arg(boot)
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let until = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(status) = child.try_wait().unwrap() {
                assert_eq!(status.code(), Some(code), "{} / {boot}", bin.display());
                break;
            }
            if Instant::now() >= until {
                let _ = child.kill();
                let _ = child.wait();
                panic!("diagnostic fixture timed out: {} / {boot}", bin.display());
            }
            thread::sleep(Duration::from_millis(5));
        }
    }
    fn pending(&self, boot: &str, inode_source: &Path) {
        let source = fs::metadata(inode_source).unwrap();
        fs::write(
            &self.marker,
            format!("{boot} P {} {}\n", source.dev(), source.ino()),
        )
        .unwrap();
    }
    fn ready(&self, boot: &str) {
        let record = fs::read_to_string(&self.marker).unwrap();
        let mut fields = record.split_ascii_whitespace();
        assert_eq!(fields.next(), Some(boot));
        assert_eq!(fields.next(), Some("R"));
    }
}

fn read(path: &Path, expected: &[u8]) {
    assert_eq!(fs::read(path).unwrap(), expected, "{}", path.display());
}

fn same_boot(bin: &Path) {
    let f = Logs::new();
    fs::write(&f.log, b"prior\n").unwrap();
    f.run(bin, "boot-a", 0);
    read(&f.old, b"prior\n");
    assert_eq!(fs::metadata(&f.log).unwrap().mode() & 0o777, 0o600);
    f.ready("boot-a");
    fs::write(&f.log, b"first\n").unwrap();
    f.run(bin, "boot-a", 0);
    read(&f.log, b"first\n");
    read(&f.old, b"prior\n");
    f.run(bin, "boot-b", 0);
    read(&f.old, b"first\n");
    read(&f.log, b"");
    f.ready("boot-b");
}

fn recovery(bin: &Path) {
    let f = Logs::new();
    fs::write(&f.log, b"prior\n").unwrap();
    f.pending("boot-a", &f.log);
    f.run(bin, "boot-a", 0);
    read(&f.old, b"prior\n");
    fs::write(&f.log, b"first\n").unwrap();
    f.pending("boot-a", &f.old);
    f.run(bin, "boot-a", 0);
    read(&f.old, b"prior\n");
    read(&f.log, b"first\n");
    f.ready("boot-a");
}

fn opt_in_and_link(bin: &Path) {
    let f = Logs::new();
    fs::remove_file(&f.enabled).unwrap();
    f.run(bin, "disabled", 0);
    assert!(!f.log.exists());
    assert!(!f.marker.exists());
    fs::write(&f.enabled, b"").unwrap();
    let other = f.dir.0.join("private");
    fs::write(&other, b"untouched\n").unwrap();
    fs::hard_link(&other, &f.log).unwrap();
    f.run(bin, "boot-a", 1);
    read(&other, b"untouched\n");
    assert!(!f.old.exists());
    assert!(!f.marker.exists());
}

fn rust_marker_checks(bin: &Path) {
    let f = Logs::new();
    fs::write(&f.log, b"still here\n").unwrap();
    let other = f.dir.0.join("private");
    fs::write(&other, b"untouched\n").unwrap();
    symlink(&other, &f.marker).unwrap();
    f.run(bin, "boot-a", 1);
    read(&other, b"untouched\n");
    fs::remove_file(&f.marker).unwrap();
    assert!(Command::new("mkfifo")
        .arg(&f.marker)
        .status()
        .unwrap()
        .success());
    f.run(bin, "boot-a", 1);
    read(&f.log, b"still here\n");
    assert!(!f.old.exists());
}

fn main() {
    let args: Vec<_> = env::args_os().skip(1).collect();
    assert_eq!(args.len(), 2, "usage: test-log-rotation LEGACY RUST");
    for path in &args {
        let bin = fs::canonicalize(path).unwrap();
        same_boot(&bin);
        recovery(&bin);
        opt_in_and_link(&bin);
    }
    rust_marker_checks(&fs::canonicalize(&args[1]).unwrap());
    println!("8 host scenarios passed (C++ / Rust)");
}
