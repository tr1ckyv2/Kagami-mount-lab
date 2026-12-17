// SPDX-License-Identifier: Apache-2.0
//! Host-only parity and timing for the existing read-only partition collector.
#![forbid(unsafe_code)]

use std::{
    env,
    fmt::Write as _,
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
        let stamp = SystemTime::UNIX_EPOCH.elapsed().unwrap().as_nanos();
        let root =
            env::temp_dir().join(format!("kagami-partitions-{}-{stamp}", std::process::id()));
        DirBuilder::new().mode(0o700).create(&root).unwrap();
        let fixture = Self(root);
        fixture.dir("system-root");
        fixture.dir("modules");
        fixture
    }

    fn dir(&self, name: &str) -> PathBuf {
        let path = self.0.join(name);
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn module(&self, id: &str, payloads: &[&str]) -> PathBuf {
        let folder = self.dir(&format!("modules/{id}"));
        File::create(folder.join("module.prop")).unwrap();
        for payload in payloads {
            let directory = folder.join(payload);
            fs::create_dir_all(&directory).unwrap();
            File::create(directory.join("file")).unwrap();
        }
        folder
    }

    fn invoke(&self, binary: &Path, table: &str) -> Output {
        let snapshot = self.0.join("snapshot");
        let stdout = self.0.join("stdout");
        let stderr = self.0.join("stderr");
        fs::write(&snapshot, table).unwrap();
        let mut child = Command::new(binary)
            .args([self.0.join("modules"), self.0.join("system-root"), snapshot])
            .stdout(File::create(&stdout).unwrap())
            .stderr(File::create(&stderr).unwrap())
            .spawn()
            .unwrap();
        // Files avoid pipe backpressure while enforcing the historical deadline.
        let deadline = Instant::now() + Duration::from_secs(15);
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                panic!("partition fixture timed out: {}", binary.display());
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

fn expected(output: &Output, code: i32, stdout: &[u8]) {
    assert_eq!(output.status.code(), Some(code), "{:?}", output.stderr);
    assert_eq!(output.stdout, stdout);
}

fn parity(legacy: &Path, rust: &Path) {
    let f = Fixture::new();
    for target in [
        "vendor",
        "odm",
        "product-real",
        "system",
        "tmpfs",
        "overlay",
        "other",
    ] {
        f.dir(&format!("system-root/{target}"));
    }
    symlink("product-real", f.0.join("system-root/product")).unwrap();
    f.module("enabled", &["vendor", "system/product", "tmpfs", "overlay"]);
    f.module("partial", &["system/odm"]);
    f.module("inactive", &["other"]);
    f.module("empty", &[]);
    f.dir("modules/empty/other");
    File::create(f.dir("modules/unfinished/other").join("file")).unwrap();
    let table = "mount / /vendor /dev/block/by-name/vendor\n\
        mount / /product-real /dev/block/by-name/product\n\
        mount / /odm /dev/root\nmount / /other /dev/block/by-name/other\n\
        mount / /tmpfs tmpfs\nmount / /overlay overlay\nmount /not-root /system /dev/block/subtree\n\
        configured product\nconfigured tmpfs\nconfigured system\nconfigured ../other\n\
        module enabled mounted\nmodule partial partial\nmodule inactive inactive\n\
        module unfinished mounted\nmodule empty mounted\n";
    let stdout = b"discovered odm\ndiscovered product\ndiscovered vendor\ninvalid ../other\ninvalid system\ninvalid tmpfs\n";
    for binary in [legacy, rust] {
        expected(&f.invoke(binary, table), 0, stdout);
    }
}

fn rust_errors(rust: &Path) {
    let f = Fixture::new();
    let outside = f.dir("outside");
    File::create(outside.join("file")).unwrap();
    symlink(&outside, f.0.join("system-root/bad")).unwrap();
    f.dir("system-root/vendor");
    let module = f.module("valid", &["bad"]);
    symlink(&outside, module.join("vendor")).unwrap();
    let table = "mount / /vendor /dev/root\nmount / /bad /dev/root\n\
                 configured vendor\nconfigured bad\nmodule valid mounted\n";
    expected(&f.invoke(rust, table), 0, b"invalid bad\n");

    let f = Fixture::new();
    symlink("loop", f.0.join("system-root/loop")).unwrap();
    let failed = f.invoke(rust, "mount / /loop /dev/root\n");
    expected(&failed, 1, b"");
    assert!(!String::from_utf8_lossy(&failed.stderr).contains(f.0.to_str().unwrap()));
}

fn benchmark(binaries: [&Path; 2]) {
    let f = Fixture::new();
    for target in ["vendor", "product", "odm", "oem"] {
        f.dir(&format!("system-root/{target}"));
    }
    let mut table = String::from("mount / /vendor /dev/root\nmount / /product /dev/root\n");
    for n in 0..1400 {
        let id = format!("m{n:04}");
        f.module(&id, &["vendor", "odm", "system/product", "system/oem"]);
        writeln!(table, "module {id} mounted").unwrap();
    }
    let mut baseline = None;
    let mut runs = [Vec::new(), Vec::new()];
    for n in 0..12 {
        let engine = n % 2;
        let start = Instant::now();
        let actual = f.invoke(binaries[engine], &table);
        let ms = start.elapsed().as_secs_f64() * 1000.0;
        assert!(actual.status.success(), "{:?}", actual.stderr);
        let reference = baseline.get_or_insert_with(|| actual.stdout.clone());
        assert_eq!(&actual.stdout, reference);
        if n >= 2 {
            runs[engine].push(ms);
        }
    }
    let medians = runs.map(|mut results| {
        results.sort_by(f64::total_cmp);
        results[2]
    });
    println!(
        "Identical 1,400-module host fixture: C++ {:.1} ms, Rust {:.1} ms (end to end, 1 ms polling)",
        medians[0], medians[1]
    );
}

fn main() {
    let mut paths = Vec::new();
    let mut bench = false;
    for arg in env::args_os().skip(1) {
        if arg == "--benchmark" {
            bench = true;
        } else {
            paths.push(arg);
        }
    }
    assert_eq!(
        paths.len(),
        2,
        "usage: test-partitions LEGACY RUST [--benchmark]"
    );
    let legacy = fs::canonicalize(&paths[0]).unwrap();
    let rust = fs::canonicalize(&paths[1]).unwrap();
    if bench {
        benchmark([&legacy, &rust]);
    } else {
        parity(&legacy, &rust);
        rust_errors(&rust);
        println!("3 scenarios passed (4 fixture invocations)");
    }
}
