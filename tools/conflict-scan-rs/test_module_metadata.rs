// SPDX-License-Identifier: Apache-2.0
//! Rootless tests for the existing read-only module index and property parser.
#![forbid(unsafe_code)]

use std::{
    env,
    ffi::OsStr,
    fs::{self, DirBuilder, File, OpenOptions},
    io::Write,
    os::unix::fs::{symlink, DirBuilderExt},
    path::{Path, PathBuf},
    process::{Command, Output},
    thread,
    time::{Duration, Instant, SystemTime},
};

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        let stamp = SystemTime::UNIX_EPOCH.elapsed().unwrap().as_nanos();
        let root = env::temp_dir().join(format!("kagami-metadata-{}-{stamp}", std::process::id()));
        DirBuilder::new().mode(0o700).create(&root).unwrap();
        Self(root)
    }
    fn dir(&self, name: &str) -> PathBuf {
        let path = self.0.join(name);
        fs::create_dir_all(&path).unwrap();
        path
    }
    fn run(&self, bin: &Path, args: &[&OsStr]) -> Output {
        let stdout = self.0.join("stdout");
        let stderr = self.0.join("stderr");
        let mut child = Command::new(bin)
            .args(args)
            .stdout(File::create(&stdout).unwrap())
            .stderr(File::create(&stderr).unwrap())
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                panic!("metadata fixture timed out: {}", bin.display());
            }
            thread::sleep(Duration::from_millis(1));
        };
        Output {
            status,
            stdout: fs::read(stdout).unwrap(),
            stderr: fs::read(stderr).unwrap(),
        }
    }
    fn parity(&self, bins: [&Path; 2], verb: &str, paths: &[&Path]) -> Output {
        let mut args = vec![OsStr::new(verb)];
        args.extend(paths.iter().map(|p| p.as_os_str()));
        let old = self.run(bins[0], &args);
        let new = self.run(bins[1], &args);
        assert_eq!(old.status.code(), new.status.code(), "{old:?} != {new:?}");
        assert_eq!(old.stdout, new.stdout);
        assert_eq!(old.stderr, new.stderr);
        new
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn index(bins: [&Path; 2]) {
    let f = Scratch::new();
    let live = f.dir("installed");
    let staged = f.dir("staged");
    for name in ["both", "live", ".dot"] {
        fs::create_dir(live.join(name)).unwrap();
    }
    for name in ["both", "pending"] {
        fs::create_dir(staged.join(name)).unwrap();
    }
    symlink(live.join("live"), live.join("symlink")).unwrap();
    symlink(live.join("missing"), live.join("broken")).unwrap();
    File::create(live.join("regular")).unwrap();
    let result = f.parity(bins, "index", &[&live, &staged]);
    assert!(result.status.success());
    assert_eq!(
        result.stdout,
        b"0.dot\n1both\n0live\n0observed\n1pending\n0symlink\n"
    );
    let missing = f.parity(bins, "index", &[&f.0.join("missing"), &f.0.join("nowhere")]);
    assert!(missing.status.success());
    assert_eq!(missing.stdout, b"0both\n0observed\n");

    symlink("loop", live.join("loop")).unwrap();
    let result = f.parity(bins, "index", &[&live, Path::new("-")]);
    assert_eq!(result.status.code(), Some(1));
    assert!(result.stdout.is_empty(), "must not return partial rows");
}

fn properties(bins: [&Path; 2]) {
    let f = Scratch::new();
    let module = f.dir("sample");
    let file = module.join("module.prop");
    let fragments: &[&[u8]] = &[
        b"name=",
        b"version=",
        b"author=",
        b"description=",
        b" Name=",
        b"#name=",
        b"ignored\n",
        b"\n",
        b"\xff\0\r\n",
        b"=foo\n",
        b"old=unchanged",
    ];
    let mut seed = 86u32;
    let mut cases = vec![
        Vec::new(),
        b"name=".to_vec(),
        b"version=two\r\nname=\xff\0".to_vec(),
    ];
    for count in 1..=64 {
        let mut case = Vec::new();
        for _ in 0..count {
            // Fixture data only: repeatable, not a security random number generator.
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            case.extend_from_slice(fragments[((seed >> 8) as usize) % fragments.len()]);
        }
        cases.push(case);
    }
    cases.push(vec![b'x'; 1024 * 1024]);
    for case in cases {
        fs::write(&file, case).unwrap();
        assert!(f.parity(bins, "props", &[&module]).status.success());
    }
    OpenOptions::new()
        .append(true)
        .open(&file)
        .unwrap()
        .write_all(b"x")
        .unwrap();
    let overflow = f.parity(bins, "props", &[&module]);
    assert_eq!(overflow.status.code(), Some(1));
    assert!(overflow.stdout.is_empty());
    assert_eq!(String::from_utf8_lossy(&overflow.stderr).trim(), "75"); // Linux EOVERFLOW
    fs::remove_file(&file).unwrap();
    assert!(Command::new("mkfifo")
        .arg(&file)
        .status()
        .unwrap()
        .success());
    let fifo = f.parity(bins, "props", &[&module]);
    assert!(fifo.status.success());
    assert_eq!(fifo.stdout, b"0|0:0:0:0:");
}

fn benchmark(bins: [&Path; 2]) {
    let f = Scratch::new();
    let installed = f.dir("installed");
    let staged = f.dir("staged");
    for (path, range) in [(&installed, 0..12_000), (&staged, 2000..6000)] {
        for i in range {
            fs::create_dir(path.join(format!("mod{i:06}"))).unwrap();
        }
    }
    let args = [
        OsStr::new("index"),
        installed.as_os_str(),
        staged.as_os_str(),
    ];
    let mut elapsed = [Vec::new(), Vec::new()];
    let mut reference = None;
    for n in 0..14 {
        let engine = n % 2;
        let tick = Instant::now();
        let actual = f.run(bins[engine], &args);
        let ms = tick.elapsed().as_secs_f64() * 1000.0;
        assert!(actual.status.success(), "{:?}", actual.stderr);
        let baseline = reference.get_or_insert_with(|| actual.stdout.clone());
        assert_eq!(&actual.stdout, baseline);
        if n >= 2 {
            elapsed[engine].push(ms);
        }
    }
    let medians = elapsed.map(|mut times| {
        times.sort_by(f64::total_cmp);
        (times[2] + times[3]) / 2.0
    });
    println!(
        "Exact 16,000-directory host fixture: C++ {:.2} ms / Rust {:.2} ms (1 ms polling)",
        medians[0], medians[1]
    );
}

fn main() {
    let mut args: Vec<_> = env::args_os().skip(1).collect();
    let bench = args.iter().any(|arg| arg == "--benchmark");
    args.retain(|arg| arg != "--benchmark");
    assert_eq!(
        args.len(),
        2,
        "usage: test-metadata LEGACY RUST [--benchmark]"
    );
    let legacy = fs::canonicalize(&args[0]).unwrap();
    let rust = fs::canonicalize(&args[1]).unwrap();
    let bins = [&*legacy, &*rust];
    if bench {
        benchmark(bins);
    } else {
        index(bins);
        properties(bins);
        println!("73 C++ / Rust case pairs passed");
    }
}
