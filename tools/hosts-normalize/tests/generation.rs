// SPDX-License-Identifier: MIT
#![cfg(target_os = "linux")]
#![forbid(unsafe_code)]

use std::{
    fs::{self, DirBuilder},
    os::unix::fs::{symlink, DirBuilderExt, MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

const HELPER: &str = env!("CARGO_BIN_EXE_kagami-hosts-generation");
const OLD: &str = ".gen.OLDabc";
const NEW: &str = ".gen.NEWabc";
static SEQ: AtomicU64 = AtomicU64::new(0);

const FAKE_CURL: &str = r#"#!/bin/sh
set -eu
while [ "$#" -gt 0 ]; do
    case "$1" in -D) headers=$2; shift;; -o) body=$2; shift;; esac
    shift
done
printf 'HTTP/1.1 200 OK\r\n\r\n' > "$headers"
cp ./feed "$body"
printf '200:0'
"#;

const PROXY: &str = r#"#!/bin/sh
set -eu
printf '%s\n' "$1" >> ./calls
case "${FAIL_AT:-}:$1" in
    before-publish:publish) exit 1 ;;
    after-publish:publish|after-stage:stage) "$GENERATION_HELPER" "$@"; exit 1 ;;
esac
exec "$GENERATION_HELPER" "$@"
"#;

struct Fixture {
    root: PathBuf,
    cache: PathBuf,
    script: PathBuf,
}

fn executable(path: &Path, text: &str) {
    fs::write(path, text).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
}

impl Fixture {
    fn new() -> Self {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "kagami-generation-{}-{now}-{seq}",
            std::process::id()
        ));
        DirBuilder::new().mode(0o700).create(&root).unwrap();
        let module = root.join("module with spaces");
        let f = Self {
            cache: root.join("hosts-cache"),
            script: module.join("hosts-feeds.sh"),
            root,
        };
        fs::create_dir(&f.cache).unwrap();
        fs::create_dir_all(module.join("bin")).unwrap();
        fs::write(
            &f.script,
            include_str!("../../../module/hosts-feeds.sh")
                .replace("/data/adb/kagami_mount_lab", ".")
                .replace("/data/adb", "./fixture-adb"),
        )
        .unwrap();
        fs::write(
            module.join("hosts-sources.txt"),
            b"https://fixture.invalid/hosts\n",
        )
        .unwrap();
        fs::write(f.root.join("feed"), b"first.example\n").unwrap();
        executable(&f.root.join("curl"), FAKE_CURL);
        executable(&module.join("bin/kagami-hosts-generation"), PROXY);
        f
    }

    fn shell(&self, action: &str, failure: &str, shared_lock: bool) -> Output {
        let mut cmd = Command::new("timeout");
        cmd.args(["-k", "1", "30"]);
        if shared_lock {
            cmd.args(["flock", "-s"])
                .arg(self.cache.join("snapshot.lock"));
        }
        let path = std::env::join_paths(
            std::iter::once(self.root.clone())
                .chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())),
        )
        .unwrap();
        let result = cmd
            .arg("sh")
            .arg(&self.script)
            .arg(action)
            .current_dir(&self.root)
            .env("LC_ALL", "C")
            .env("PATH", path)
            .env("KAGAMI_HOSTS_ENGINE", "rust")
            .env("GENERATION_HELPER", HELPER)
            .env("FAIL_AT", failure)
            .output()
            .unwrap();
        assert!(
            !matches!(result.status.code(), None | Some(124 | 137)),
            "{result:?}"
        );
        result
    }

    fn refresh(&self) {
        let result = self.shell("refresh", "", false);
        assert!(result.status.success(), "{result:?}");
    }

    fn append(&self, expected: &[u8]) {
        let result = self.shell("append", "", false);
        assert!(result.status.success(), "{result:?}");
        assert_eq!(result.stdout, expected);
    }

    fn call(&self, action: &str, argument: Option<&str>) -> Output {
        Command::new("timeout")
            .args(["-k", "1", "10", HELPER, action])
            .arg(&self.cache)
            .args(argument)
            .output()
            .unwrap()
    }

    fn current(&self) -> String {
        fs::read_to_string(self.cache.join("current"))
            .unwrap()
            .trim()
            .to_owned()
    }

    fn payload_inode(&self, generation: &str) -> u64 {
        fs::read_dir(self.cache.join(generation))
            .unwrap()
            .map(Result::unwrap)
            .find(|entry| entry.file_name().len() == 64)
            .unwrap()
            .metadata()
            .unwrap()
            .ino()
    }

    fn seed(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let dir = self.cache.join(name);
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("a".repeat(64)), bytes).unwrap();
        dir
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn real_refresh_and_reader_share_a_committed_generation() {
    let f = Fixture::new();
    f.refresh();
    let first = f.current();
    let inode = f.payload_inode(&first);
    f.append(b"0.0.0.0 first.example\n");
    f.refresh();
    let second = f.current();
    assert_ne!(first, second);
    assert_eq!(f.payload_inode(&second), inode);
    assert!(!f.cache.join(first).exists());
    assert_eq!(
        fs::read_to_string(f.root.join("calls")).unwrap(),
        "collect\nrecord-health\nstage\npublish\ncollect\n".repeat(2)
    );
}

#[test]
fn interruptions_preserve_or_recover_the_last_committed_pointer() {
    let f = Fixture::new();
    f.refresh();
    let first = f.current();
    fs::write(f.root.join("feed"), b"second.example\n").unwrap();
    for failure in ["after-stage", "before-publish"] {
        assert!(
            !f.shell("refresh", failure, false).status.success(),
            "{failure}"
        );
        assert_eq!(f.current(), first);
        f.append(b"0.0.0.0 first.example\n");
    }
    assert!(!f.shell("refresh", "after-publish", false).status.success());
    let second = f.current();
    assert_ne!(first, second);
    f.append(b"0.0.0.0 second.example\n");
    assert!(f.cache.join(&first).exists());
    f.refresh();
    assert!(!f.cache.join(first).exists());
    assert!(!f.cache.join(second).exists());
    f.append(b"0.0.0.0 second.example\n");
}

#[test]
fn a_shared_reader_lock_leaves_the_active_snapshot_untouched() {
    let f = Fixture::new();
    f.refresh();
    let first = f.current();
    fs::write(f.root.join("feed"), b"replacement.example\n").unwrap();
    let result = f.shell("refresh", "", true);
    assert_eq!(result.status.code(), Some(75), "{result:?}");
    assert_eq!(f.current(), first);
    f.append(b"0.0.0.0 first.example\n");
}

#[test]
fn invalid_stage_does_not_change_the_active_generation_or_link_target() {
    let f = Fixture::new();
    let old = f.seed(OLD, b"old");
    let new = f.seed(NEW, b"new");
    fs::write(f.cache.join("current"), format!("{OLD}\n")).unwrap();
    assert_eq!(f.call("publish", Some(NEW)).status.code(), Some(1));
    let outside = f.root.join("outside");
    fs::write(&outside, b"private").unwrap();
    symlink(&outside, new.join(format!("{}.validator", "a".repeat(64)))).unwrap();
    assert_eq!(f.call("stage", Some(NEW)).status.code(), Some(1));
    assert_eq!(f.current(), OLD);
    assert_eq!(fs::read(outside).unwrap(), b"private");
    assert_eq!(fs::read(old.join("a".repeat(64))).unwrap(), b"old");
}

#[test]
fn cleanup_rejects_symlinked_pointer_and_preserves_unowned_tree() {
    let f = Fixture::new();
    f.seed(OLD, b"old");
    f.seed(NEW, b"new");
    let unknown = f.cache.join(".gen.STRAng");
    fs::create_dir(&unknown).unwrap();
    fs::write(unknown.join("unowned"), b"keep").unwrap();
    let outside = f.root.join("outside");
    fs::write(&outside, format!("{OLD}\n")).unwrap();
    let current = f.cache.join("current");
    symlink(outside, &current).unwrap();
    assert_eq!(f.call("collect", None).status.code(), Some(1));
    assert!(f.cache.join(NEW).exists());
    fs::remove_file(&current).unwrap();
    fs::write(current, format!("{OLD}\n")).unwrap();
    let result = f.call("collect", None);
    assert!(result.status.success(), "{result:?}");
    assert!(!f.cache.join(NEW).exists());
    assert!(f.cache.join(OLD).exists());
    assert_eq!(fs::read(unknown.join("unowned")).unwrap(), b"keep");
}
