// SPDX-License-Identifier: Apache-2.0
//! Host-only comparison of the two read-only conflict scanners.
#![forbid(unsafe_code)]

use std::{
    env,
    fs::{self, DirBuilder, File},
    os::unix::fs::{symlink, DirBuilderExt},
    path::{Path, PathBuf},
    process::{Command, Output},
    thread,
    time::{Duration, Instant, SystemTime},
};

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let n = SystemTime::UNIX_EPOCH.elapsed().unwrap().as_nanos();
        let root = env::temp_dir().join(format!("kagami-conflicts-{}-{n}", std::process::id()));
        DirBuilder::new().mode(0o700).create(&root).unwrap();
        Self(root)
    }

    fn row(&self, module: &str, name: &str, link: bool) {
        let path = self.0.join(module).join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        if link {
            symlink("/this-is-never-opened/nonexistent", &path).unwrap();
        } else {
            File::create(path).unwrap();
        }
    }

    fn run(&self, bin: &Path, engine: &str, modules: &[&str]) -> Output {
        let stdout = self.0.join("stdout");
        let stderr = self.0.join("stderr");
        let mut child = Command::new(bin)
            .arg(engine)
            .arg(&self.0)
            .args(modules)
            .stdout(File::create(&stdout).unwrap())
            .stderr(File::create(&stderr).unwrap())
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(12);
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                panic!("{engine} conflict scanner fixture timed out");
            }
            thread::sleep(Duration::from_millis(1));
        };
        Output {
            status,
            stdout: fs::read(stdout).unwrap(),
            stderr: fs::read(stderr).unwrap(),
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

// Find the starts of the outer array's rows, ignoring JSON string contents.
fn rows(json: &str) -> Vec<usize> {
    let mut starts = Vec::new();
    let (mut depth, mut quoted, mut escape) = (0i32, false, false);
    for (i, b) in json.bytes().enumerate() {
        if escape {
            escape = false;
        } else if quoted {
            match b {
                b'\\' => escape = true,
                b'"' => quoted = false,
                _ => (),
            }
        } else {
            match b {
                b'"' => quoted = true,
                b'{' => {
                    if depth == 1 {
                        starts.push(i);
                    }
                    depth += 1;
                }
                b'[' => depth += 1,
                b'}' | b']' => depth -= 1,
                _ => (),
            }
            assert!(depth >= 0);
        }
    }
    assert!(!quoted && depth == 0);
    starts
}

fn check(bin: &Path) {
    let f = Fixture::new();
    for (module, name) in [
        ("one", "system/etc/target"),
        ("two", "system/etc/target/subdir"),
        ("three", "system/etc/target/subdir/file"),
        ("one", "system/etc/key"),
        ("two", "system/etc/key"),
        ("three", "vendor/ü-test/quote\""),
        ("one", "vendor/ü-test/quote\""),
    ] {
        f.row(module, name, false);
    }
    f.row("two", "system/etc/link", true);
    f.row("three", "system/etc/link", true);
    let names = ["two", "three", "one", "two"];
    let old = f.run(bin, "legacy", &names);
    let new = f.run(bin, "rust", &names);
    assert!(
        old.status.success() && new.status.success(),
        "{old:?} / {new:?}"
    );
    assert_eq!(old.stdout, new.stdout);
    let json = std::str::from_utf8(&new.stdout).unwrap();
    assert!(json.starts_with('[') && json.trim_end().ends_with(']'));
    let starts = rows(json);
    assert_eq!(starts.len(), 5);
    let last = &json[starts[4]..];
    let (_, descendants) = last.split_once("\"descendants\"").unwrap();
    assert!(descendants.contains("\"file\":\"/system/etc/target/subdir/file\""));

    f.row("real", "system/file", false);
    symlink(f.0.join("real"), f.0.join("alias")).unwrap();
    fs::create_dir(f.0.join("other")).unwrap();
    symlink(f.0.join("real/system"), f.0.join("other/system")).unwrap();
    for name in ["alias", "other"] {
        let after = f.run(bin, "rust", &[name]);
        assert_eq!(after.status.code(), Some(1));
        assert!(after.stdout.is_empty());
    }

    fs::create_dir(f.0.join("empty")).unwrap();
    let empty = f.run(bin, "rust", &["empty"]);
    assert!(empty.status.success());
    assert_eq!(empty.stdout, b"[]\n");
    let timeout = f.run(bin, "timeout", &["empty"]);
    assert_eq!(timeout.status.code(), Some(124));
    assert!(timeout.stdout.is_empty());
    f.row("empty", &format!("system/{}file", "d/".repeat(65)), false);
    let deep = f.run(bin, "rust", &["empty"]);
    assert_eq!(deep.status.code(), Some(1));
    assert!(deep.stdout.is_empty());
    println!("Conflict fixture parity, link handling, depth and timeout checks passed");
}

fn benchmark(bin: &Path) {
    let f = Fixture::new();
    let modules: Vec<_> = (0..32).map(|i| format!("m{i:02}")).collect();
    for (i, name) in modules.iter().enumerate() {
        for j in 0..1500 {
            f.row(
                name,
                &format!("system/etc/group{:02}/file{:05}", j / 75, j + i * 100),
                false,
            );
        }
    }
    let names: Vec<_> = modules.iter().map(String::as_str).collect();
    let mut baseline = None;
    let mut samples = [Vec::new(), Vec::new()];
    for n in 0..12 {
        let engine = n % 2;
        let start = Instant::now();
        let output = f.run(bin, ["legacy", "rust"][engine], &names);
        let elapsed = start.elapsed().as_secs_f64() * 1000.0;
        assert!(output.status.success(), "{:?}", output.stderr);
        let reference = baseline.get_or_insert_with(|| output.stdout.clone());
        assert_eq!(&output.stdout, reference);
        if n >= 2 {
            samples[engine].push(elapsed);
        }
    }
    let medians = samples.map(|mut results| {
        results.sort_by(f64::total_cmp);
        results[2]
    });
    println!(
        "Exact 48,000-file JSON: C++ {:.1} ms / Rust {:.1} ms (host, 1 ms polling)",
        medians[0], medians[1]
    );
}

fn main() {
    let mut args: Vec<_> = env::args_os().skip(1).collect();
    let bench = args.iter().any(|p| p == "--benchmark");
    args.retain(|p| p != "--benchmark");
    assert_eq!(args.len(), 1, "usage: test-conflicts BINARY [--benchmark]");
    let bin = fs::canonicalize(&args[0]).unwrap();
    if bench {
        benchmark(&bin);
    } else {
        check(&bin);
    }
}
