// SPDX-License-Identifier: MIT
#![forbid(unsafe_code)]

use std::{
    fs::{self, DirBuilder},
    os::unix::fs::{symlink, DirBuilderExt},
    path::PathBuf,
    process::{Command, Output, Stdio},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const SCRIPT: &str = include_str!("../../../module/diagnostics.sh");
const BINARY: &str = env!("CARGO_BIN_EXE_kagami-log-summary");
const HEADING: &str = "Recent warning/error sequence (up to 160):";

struct Fixture {
    root: PathBuf,
    log: PathBuf,
    helper: PathBuf,
}

impl Fixture {
    fn new(name: &str) -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("kagami-log-{name}-{}-{nonce}", std::process::id()));
        DirBuilder::new().mode(0o700).create(&root).unwrap();
        let dir = root.join("bin");
        fs::create_dir(&dir).unwrap();
        let helper = dir.join("kagami-log-summary");
        fs::copy(BINARY, &helper).unwrap();
        Self {
            log: root.join("daemon.log"),
            root,
            helper,
        }
    }

    fn section(&self, engine: &str) -> String {
        // Run only the routine log-report loop, not the Android diagnostic collector.
        let marker = "for log in daemon.log daemon.log.old; do";
        let body = SCRIPT
            .split_once(marker)
            .unwrap()
            .1
            .split_once("\nif [ -n \"$ui_frames\" ]")
            .unwrap()
            .0;
        let preamble = "d=$1\nnote() { printf '%s %s\\n' \"$1\" \"$2\"; }\n";
        let result = Command::new("sh")
            .args(["-c", &format!("{preamble}{marker}{body}\n")])
            .arg(self.root.join("log-fixture"))
            .arg(&self.root)
            .env("LC_ALL", "C")
            .env("KAGAMI_LOG_SUMMARY_ENGINE", engine)
            .output()
            .unwrap();
        assert!(result.status.success(), "{result:?}");
        assert!(result.stderr.is_empty(), "{result:?}");
        String::from_utf8(result.stdout).unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn grouped_counts_and_recent_order_match_the_existing_shell_path() {
    let fixture = Fixture::new("parity");
    let rows = [
        "early-boot +01.02 [WARN] flock bad file descriptor",
        "[ERROR] DNS permission denied",
        "early-boot +12.125 [WARN] recovery readonly read-only file system raw/secret",
        "notes [ERROR] mount input/output error",
        "[INFO] finit_module",
        "[WARN] APK download timed out account=private",
        "[WARN] hostS file not found",
        "[WARN] mount resource busy",
        "[WARN] mount no space left",
        "[WARN] mount with undefined issue",
        "[INFO] [WARN] [ERROR] omitted-private-stuff",
        "irrelevant /sensitive/path",
    ];
    let mut raw = "[ERROR] old secret\n".repeat(32);
    raw.push_str(&(rows.join("\n") + "\n").repeat(100));
    fs::write(&fixture.log, raw).unwrap();
    let (legacy, native) = (fixture.section("legacy"), fixture.section("rust"));
    let (old_counts, old_events) = legacy.split_once(HEADING).unwrap();
    let (new_counts, new_events) = native.split_once(HEADING).unwrap();
    let sorted = |text: &str| {
        let mut rows: Vec<String> = text.lines().map(str::to_owned).collect();
        rows.sort_unstable();
        rows
    };
    assert_eq!(sorted(old_counts), sorted(new_counts));
    assert_eq!(old_events, new_events);
    assert_eq!(new_events.trim().lines().count(), 161);
    for private in ["secret", "account=", "private-stuff", "/sensitive/path"] {
        assert!(!native.contains(private));
    }
}

#[test]
fn byte_budget_ignores_a_partial_first_line() {
    let fixture = Fixture::new("budget");
    let raw = format!(
        "[ERROR] hosts {} [ERROR] missing file\n[WARN] mount permission denied\n",
        "/private/log/path".repeat(80_000)
    );
    fs::write(&fixture.log, raw).unwrap();
    let result = fixture.section("rust");
    assert!(result.contains("Log window limited by byte budget."));
    assert!(result.contains("WARN mount=1"));
    assert!(!result.contains("ERROR hosts"));
    assert!(!result.contains("private"));
}

fn rejected(fixture: &Fixture) -> Output {
    let mut child = Command::new(BINARY)
        .arg(&fixture.log)
        .env("PATH", "")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        if child.try_wait().unwrap().is_some() {
            return child.wait_with_output().unwrap();
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            panic!("log helper blocked on non-regular input");
        }
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn missing_helper_falls_back_and_non_regular_paths_are_rejected() {
    let fixture = Fixture::new("input");
    fs::write(&fixture.log, "[INFO] hostS\n").unwrap();
    let native = fixture.section("rust");
    fs::remove_file(&fixture.helper).unwrap();
    assert_eq!(native, fixture.section("rust"));
    fs::remove_file(&fixture.log).unwrap();

    assert!(Command::new("mkfifo")
        .arg(&fixture.log)
        .status()
        .unwrap()
        .success());
    let fifo = rejected(&fixture);
    assert_eq!(fifo.status.code(), Some(1));
    assert!(fifo.stdout.is_empty());

    fs::remove_file(&fixture.log).unwrap();
    let source = fixture.root.join("real");
    fs::write(&source, "[ERROR] test\n").unwrap();
    symlink(&source, &fixture.log).unwrap();
    let link = rejected(&fixture);
    assert_eq!(link.status.code(), Some(1));
    assert!(link.stdout.is_empty());
}
