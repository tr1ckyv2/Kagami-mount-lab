// SPDX-License-Identifier: MIT
#![cfg(target_os = "linux")]
#![forbid(unsafe_code)]

use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs::{self, DirBuilder},
    os::unix::fs::{symlink, DirBuilderExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

const BIN: &str = env!("CARGO_BIN_EXE_kagami-hosts-normalize");
const SOURCES: &str = "https://fixture.invalid/hosts\nhttps://another.invalid/hosts\n";
const APPEND: &[u8] = b"0.0.0.0 a.example\n0.0.0.0 b.example\n";
static NEXT: AtomicU64 = AtomicU64::new(0);

fn executable(path: &Path, body: &str) {
    fs::write(path, body).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
}

struct Fixture {
    root: PathBuf,
    module: PathBuf,
    helper: PathBuf,
    vars: BTreeMap<&'static str, OsString>,
}

impl Fixture {
    fn new() -> Self {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = NEXT.fetch_add(1, Ordering::Relaxed);
        let root =
            std::env::temp_dir().join(format!("kagami-shadow-{}-{now}-{seq}", std::process::id()));
        DirBuilder::new().mode(0o700).create(&root).unwrap();
        let module = root.join("module with spaces");
        let f = Self {
            helper: module.join("bin/kagami-hosts-normalize"),
            module,
            root,
            vars: BTreeMap::new(),
        };
        fs::create_dir_all(f.module.join("bin")).unwrap();
        let script = include_str!("../../../module/hosts-feeds.sh");
        let old = "/data/adb/kagami_mount_lab";
        assert_eq!(script.matches(old).count(), 1);
        let script = script.replace(old, "./fixture-data");
        fs::create_dir(f.root.join("fixture-data")).unwrap();
        fs::write(f.module.join("hosts-feeds.sh"), script).unwrap();
        fs::write(
            f.module.join("hosts-sources.txt"),
            "https://fixture.invalid/hosts\n",
        )
        .unwrap();
        fs::write(
            f.root.join("feed"),
            b"B.example\na.example\n::1 A.Example\n",
        )
        .unwrap();
        executable(
            &f.root.join("curl"),
            r#"#!/bin/sh
set -eu
while [ "$#" -gt 0 ]; do
    case "$1" in
        -D) headers=$2; shift;;
        -o) body=$2; shift;;
    esac
    shift
done
printf 'HTTP/1.1 200 OK\r\nETag: "fixture"\r\n\r\n' > "$headers"
cp ./feed "$body"
printf '200:0'
"#,
        );
        f
    }

    fn run(&self, args: &[&str]) -> Output {
        let path = std::env::join_paths(
            std::iter::once(self.root.clone())
                .chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())),
        )
        .unwrap();
        let runner = Command::new("sh")
            .args(["-c", "command -v timeout"])
            .output()
            .unwrap();
        assert!(runner.status.success());
        let runner = String::from_utf8(runner.stdout).unwrap();
        assert!(Path::new(runner.trim()).is_absolute());
        let run = Command::new(runner.trim())
            .args(["-k", "1", "20", "sh"])
            .arg(self.module.join("hosts-feeds.sh"))
            .args(args)
            .current_dir(&self.root)
            .env("PATH", path)
            .env("LC_ALL", "C")
            .env("KAGAMI_HOSTS_ENGINE", "legacy")
            .env("KAGAMI_HOSTS_RUST_SHADOW", "1")
            .envs(&self.vars)
            .output()
            .unwrap();
        assert!(
            !matches!(run.status.code(), None | Some(124 | 137)),
            "{run:?}"
        );
        run
    }

    fn ok(&self, args: &[&str]) -> Output {
        let run = self.run(args);
        assert!(run.status.success(), "{args:?}: {run:?}");
        run
    }

    fn assert_result(&self, shadow: Option<&str>) {
        let result = self.ok(&["refresh"]);
        assert!(result.stdout.is_empty(), "{result:?}");
        if let Some(status) = shadow {
            assert_eq!(
                result.stderr,
                format!("Hosts Rust shadow: {status}\n").as_bytes()
            );
        } else {
            assert!(!String::from_utf8_lossy(&result.stderr).contains("Hosts Rust shadow"));
        }
        assert_eq!(self.ok(&["append"]).stdout, APPEND);
        for entry in fs::read_dir(self.root.join("fixture-data/hosts-cache")).unwrap() {
            assert!(!entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".download."));
        }
    }

    fn real_helper(&self) {
        fs::copy(BIN, &self.helper).unwrap();
        fs::set_permissions(&self.helper, fs::Permissions::from_mode(0o700)).unwrap();
    }

    fn primary(&mut self) -> PathBuf {
        self.vars.insert("KAGAMI_HOSTS_ENGINE", "rust".into());
        let awk = Command::new("sh")
            .args(["-c", "command -v awk"])
            .output()
            .unwrap();
        assert!(awk.status.success());
        let awk = String::from_utf8(awk.stdout).unwrap();
        assert!(Path::new(awk.trim()).is_absolute());
        self.vars.insert("REAL_AWK", awk.trim().into());
        executable(
            &self.root.join("awk"),
            r#"#!/bin/sh
case "$1" in
  *'if(!found) exit 42'*) printf '%s\n' run >> ./normalizer.calls;;
esac
exec "$REAL_AWK" "$@"
"#,
        );
        self.root.join("normalizer.calls")
    }

    fn two_sources(&self) {
        fs::write(self.module.join("hosts-sources.txt"), SOURCES).unwrap();
    }

    fn feed(&self, bytes: &[u8]) {
        fs::write(self.root.join("feed"), bytes).unwrap();
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn primary_uses_real_rust_without_awk_for_fresh_and_changed_feed() {
    let mut f = Fixture::new();
    let calls = f.primary();
    f.real_helper();
    f.assert_result(None);
    assert!(!calls.exists());
    f.feed(b"NEW.example\n");
    f.ok(&["refresh"]);
    assert_eq!(f.ok(&["append"]).stdout, b"0.0.0.0 new.example\n");
    assert!(!calls.exists());
}

#[test]
fn primary_failure_falls_back_once_for_both_sources() {
    let mut f = Fixture::new();
    let calls = f.primary();
    f.two_sources();
    executable(
        &f.helper,
        r#"#!/bin/sh
[ "$1" = --feed-sort-v1 ] || exit 9
printf '%s\n' run >> ./rust.calls
printf partial
exit 2
"#,
    );
    f.assert_result(None);
    assert_eq!(fs::read(f.root.join("rust.calls")).unwrap(), b"run\n");
    assert_eq!(fs::read(calls).unwrap(), b"run\nrun\n");
}

#[test]
fn primary_empty_input_preserves_previous_cache_and_records_invalid_status() {
    let mut f = Fixture::new();
    let calls = f.primary();
    f.real_helper();
    f.assert_result(None);
    f.feed(b"# empty\n");
    assert!(!f.run(&["refresh"]).status.success());
    assert!(
        String::from_utf8_lossy(&f.ok(&["status", "health-v2"]).stdout).contains("failed invalid")
    );
    assert_eq!(f.ok(&["append"]).stdout, APPEND);
    assert_eq!(fs::read(calls).unwrap(), b"run\n");
}

#[test]
fn primary_input_row_limit_retries_using_awk() {
    let mut f = Fixture::new();
    let calls = f.primary();
    f.real_helper();
    f.feed(&b"a.example\n".repeat(400_001));
    f.ok(&["refresh"]);
    assert_eq!(f.ok(&["append"]).stdout, b"0.0.0.0 a.example\n");
    assert_eq!(fs::read(calls).unwrap(), b"run\n");
}

#[test]
fn primary_falls_back_for_missing_empty_and_timed_out_helper() {
    let mut f = Fixture::new();
    let calls = f.primary();
    f.assert_result(None);
    executable(&f.helper, "#!/bin/sh\nexit 0\n");
    f.assert_result(None);
    executable(
        &f.root.join("timeout"),
        r#"#!/bin/sh
[ "$1 $2 $3" = "-k 1 3" ] && [ "$5" = --feed-sort-v1 ] || exit 9
touch ./timed-out
printf partial
exit 124
"#,
    );
    f.assert_result(None);
    assert_eq!(fs::read(calls).unwrap(), b"run\nrun\nrun\n");
    assert!(f.root.join("timed-out").exists());
}

#[test]
fn real_shadow_matches_once_even_with_two_feeds() {
    let f = Fixture::new();
    f.real_helper();
    f.assert_result(Some("match"));
    let f = Fixture::new();
    f.real_helper();
    f.two_sources();
    f.assert_result(Some("match"));
    let health = f.ok(&["status", "health-v2"]);
    assert_eq!(
        String::from_utf8_lossy(&health.stdout)
            .matches("updated unknown")
            .count(),
        2
    );
}

#[test]
fn disabling_shadow_never_invokes_helper() {
    let mut f = Fixture::new();
    f.vars.insert("KAGAMI_HOSTS_RUST_SHADOW", "0".into());
    executable(&f.helper, "#!/bin/sh\ntouch ./marker\nexit 2\n");
    f.assert_result(None);
    assert!(!f.root.join("marker").exists());
}

#[test]
fn shadow_does_not_call_missing_or_symlink_helper() {
    let f = Fixture::new();
    f.assert_result(Some("unavailable"));
    symlink(BIN, &f.helper).unwrap();
    f.assert_result(Some("unavailable"));
}

#[test]
fn shadow_mismatch_and_failure_never_change_the_published_result() {
    let f = Fixture::new();
    executable(&f.helper, "#!/bin/sh\nprintf '0.0.0.0 wrong.example\\n'\n");
    f.assert_result(Some("mismatch"));
    executable(
        &f.helper,
        "#!/bin/sh\nprintf 'partial\\n'; echo private >&2; exit 2\n",
    );
    f.assert_result(Some("failed"));
}

#[test]
fn legacy_empty_input_keeps_earlier_cache_and_skips_shadow() {
    let f = Fixture::new();
    f.real_helper();
    f.assert_result(Some("match"));
    f.feed(b"# empty\n");
    let result = f.run(&["refresh"]);
    assert!(!result.status.success());
    assert!(!String::from_utf8_lossy(&result.stderr).contains("Hosts Rust shadow"));
    assert_eq!(f.ok(&["append"]).stdout, APPEND);
}

#[test]
fn timed_out_shadow_never_changes_the_published_result() {
    let f = Fixture::new();
    executable(&f.helper, "#!/bin/sh\nexit 0\n");
    executable(
        &f.root.join("timeout"),
        r#"#!/bin/sh
[ "$1 $2 $3" = "-k 1 10" ] && [ "$5" = --sorted ] || exit 9
touch ./timed-out
printf partial
exit 124
"#,
    );
    f.assert_result(Some("failed"));
    assert!(f.root.join("timed-out").exists());
}
