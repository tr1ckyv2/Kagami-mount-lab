// SPDX-License-Identifier: MIT
#![cfg(target_os = "linux")]
#![forbid(unsafe_code)]

use std::{
    collections::BTreeSet,
    fs::{self, DirBuilder, File},
    io::{BufWriter, Write},
    os::unix::fs::{symlink, DirBuilderExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

const BIN: &str = env!("CARGO_BIN_EXE_kagami-hosts-normalize");
static SEQ: AtomicU64 = AtomicU64::new(0);

struct Stage {
    root: PathBuf,
    output: PathBuf,
}

impl Stage {
    fn new() -> Self {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let root =
            std::env::temp_dir().join(format!("kagami-stage-{}-{now}-{seq}", std::process::id()));
        DirBuilder::new().mode(0o700).create(&root).unwrap();
        Self {
            output: root.join("combined.hosts"),
            root,
        }
    }

    fn write(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let path = self.root.join(name);
        fs::write(&path, bytes).unwrap();
        path
    }

    fn command(&self, paths: &[&Path]) -> Command {
        let mut cmd = Command::new("timeout");
        cmd.args(["-k", "1", "20", BIN, "--stage-sorted"])
            .arg(&self.output)
            .args(paths)
            .current_dir(&self.root)
            .env("LC_ALL", "C");
        cmd
    }

    fn check(&self, status: &Output, code: i32) {
        assert_eq!(status.status.code(), Some(code), "{status:?}");
        assert!(status.stdout.is_empty());
        assert!(self.root.read_dir().unwrap().all(|r| !r
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".kagami-hosts-")));
    }

    fn run(&self, paths: &[&Path], code: i32) -> Output {
        let status = self.command(paths).output().unwrap();
        self.check(&status, code);
        status
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn mixed_sources_sort_and_deduplicate_all_expected_domains() {
    let f = Stage::new();
    let mut sources = vec![f.write("feed 0", b"# empty source\n")];
    let mut expected = BTreeSet::new();
    for index in 1..8 {
        let path = f.root.join(format!("feed {index}"));
        let mut file = BufWriter::new(File::create(&path).unwrap());
        file.write_all(b"# header\n").unwrap();
        // Each range overlaps the next, and repeats occur inside each source.
        for row in (0..30_000).rev() {
            let id = (row % 24_000 + index * 8_000) % 70_000;
            let prefix = ["", "127.0.0.1 ", "::1 "][index % 3];
            write!(file, "{prefix}s{id:05}.example\r\n").unwrap();
            expected.insert(id);
        }
        file.flush().unwrap();
        sources.push(path);
    }
    let paths: Vec<_> = sources.iter().map(PathBuf::as_path).collect();
    f.run(&paths, 0);
    assert!(expected.len() > 60_000);
    let mut bytes = Vec::new();
    for id in expected {
        writeln!(bytes, "0.0.0.0 s{id:05}.example").unwrap();
    }
    assert!(
        fs::read(&f.output).unwrap() == bytes,
        "staged bytes changed"
    );
    assert_eq!(
        fs::metadata(&f.output).unwrap().permissions().mode() & 0o777,
        0o600
    );
}

#[test]
fn malformed_and_empty_inputs_leave_no_output() {
    let f = Stage::new();
    let valid = f.write("valid", b"good.example\n");
    for (name, data) in [
        ("nul", b"bad\0.example\n".to_vec()),
        ("row-limit", b"a.test\n".repeat(400_001)),
        ("line-limit", vec![b'a'; 256 * 1024 + 1]),
    ] {
        f.run(&[&valid, &f.write(name, &data)], 2);
        assert!(!f.output.exists());
    }
    f.run(
        &[&f.write("empty", b"# comment\n127.0.0.1 localhost\n")],
        42,
    );
    assert!(!f.output.exists());
    assert_eq!(fs::read(&valid).unwrap(), b"good.example\n");
}

#[test]
fn existing_output_and_dangling_symlink_are_not_replaced() {
    let f = Stage::new();
    let input = f.write("input", b"example.test");
    fs::write(&f.output, b"existing").unwrap();
    f.run(&[&input], 2);
    assert_eq!(fs::read(&f.output).unwrap(), b"existing");
    fs::remove_file(&f.output).unwrap();
    let target = f.root.join("missing");
    symlink(&target, &f.output).unwrap();
    f.run(&[&input], 2);
    assert_eq!(fs::read_link(&f.output).unwrap(), target);
    assert!(!target.exists());
}

#[test]
fn only_one_concurrent_writer_publishes() {
    let f = Stage::new();
    let a = f.write("a", b"first.example\n");
    let b = f.write("b", b"second.example\n");
    let children = [&a, &b].map(|path| {
        f.command(&[path])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap()
    });
    let results = children.map(|child| child.wait_with_output().unwrap());
    let codes = [
        results[0].status.code().unwrap(),
        results[1].status.code().unwrap(),
    ];
    assert!(matches!(codes, [0, 2] | [2, 0]));
    for (out, code) in results.iter().zip(codes) {
        f.check(out, code);
    }
    let expected: &[u8] = if codes[0] == 0 {
        b"0.0.0.0 first.example\n"
    } else {
        b"0.0.0.0 second.example\n"
    };
    assert_eq!(fs::read(&f.output).unwrap(), expected);
}

#[test]
fn aggregate_limit_applies_to_individually_valid_sources() {
    let f = Stage::new();
    let valid = f.write("valid", b"valid.example\n");
    let path = f.root.join("comments");
    let mut comments = BufWriter::new(File::create(&path).unwrap());
    let mut line = vec![b'a'; 64 * 1024];
    line[0] = b'#';
    *line.last_mut().unwrap() = b'\n';
    for _ in 0..22 * 16 {
        comments.write_all(&line).unwrap();
    }
    comments.flush().unwrap();
    let result = f.run(&[&valid, &path, &path, &path], 2);
    assert!(String::from_utf8_lossy(&result.stderr).contains("total staging input limit"));
    assert!(!f.output.exists());
}

#[test]
fn nonregular_too_many_and_oversized_sources_fail_without_output() {
    let f = Stage::new();
    let valid = f.write("valid", b"valid.example\n");
    let alias = f.root.join("alias");
    symlink(&valid, &alias).unwrap();
    let fifo = f.root.join("fifo");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let huge = f.root.join("huge");
    File::create(&huge)
        .unwrap()
        .set_len(64 * 1024 * 1024 + 1)
        .unwrap();
    for path in [&alias, &fifo, &f.root, &huge] {
        f.run(&[path], 2);
        assert!(!f.output.exists());
    }
    f.run(&[valid.as_path(); 9], 2);
    assert!(!f.output.exists());
}

#[test]
fn seeded_mixed_feeds_are_byte_exact_or_not_published() {
    // Fixed seeds make a failing example reproducible without a new dependency.
    fn take(state: &mut u64) -> u64 {
        *state ^= *state << 13;
        *state ^= *state >> 7;
        *state ^= *state << 17;
        *state
    }

    for seed in 1..=64_u64 {
        let mut state = seed;
        let f = Stage::new();
        let mut expected = BTreeSet::new();
        let mut data = [Vec::new(), Vec::new()];
        for rows in &mut data {
            for _ in 0..(18 + take(&mut state) % 47) {
                let id = take(&mut state) % 45;
                let alias = take(&mut state) % 45;
                let input_kind = take(&mut state) % 8;
                match input_kind {
                    0 => {
                        write!(rows, "SeEd-{id:02}.Example").unwrap();
                        expected.insert(id);
                    }
                    1 => {
                        write!(rows, "  127.0.0.1\tSEED-{id:02}.Example seed-{alias:02}.example  # ignored.example").unwrap();
                        expected.extend([id, alias]);
                    }
                    2 => {
                        write!(rows, "\tSEED-{id:02}.EXAMPLE. 60 IN CNAME .").unwrap();
                        expected.insert(id);
                    }
                    3 => {
                        write!(rows, "::1 seed-{id:02}.example localhost").unwrap();
                        expected.insert(id);
                    }
                    4 => rows.extend_from_slice(b"  # comment.example"),
                    5 => rows.extend_from_slice(b"192.0.2.1 not-a-canonical-address.example"),
                    6 => rows.extend_from_slice(b"invalid..example"),
                    _ => rows.extend_from_slice(b"invalid.\xffexample"),
                }
                rows.extend_from_slice(if take(&mut state) % 2 == 0 {
                    b"\r\n"
                } else {
                    b"\n"
                });
            }
        }
        // Guarantee at least one accepted row, with no final newline.
        data[0].extend_from_slice(b"seed-99.example");
        expected.insert(99);
        let one = f.write("mixed feed 1", &data[0]);
        let two = f.write("mixed feed 2", &data[1]);
        let mut canonical = Vec::new();
        for id in expected {
            writeln!(canonical, "0.0.0.0 seed-{id:02}.example").unwrap();
        }
        f.run(&[&one, &two], 0);
        assert_eq!(fs::read(&f.output).unwrap(), canonical, "seed {seed}");
        fs::remove_file(&f.output).unwrap();

        // Insert a forbidden control byte into otherwise bounded data.
        let at = (take(&mut state) as usize) % data[1].len();
        data[1].insert(at, 0);
        fs::write(&two, &data[1]).unwrap();
        f.run(&[&one, &two], 2);
        assert!(!f.output.exists(), "invalid seed {seed} published output");
    }
}
