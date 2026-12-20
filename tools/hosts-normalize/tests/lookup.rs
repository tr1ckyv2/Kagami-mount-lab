// SPDX-License-Identifier: MIT
#![cfg(target_os = "linux")]
#![forbid(unsafe_code)]

use std::{
    fs::{self, DirBuilder},
    os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt},
    path::PathBuf,
    process::{Command, Output},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

const SCRIPT: &str = include_str!("../../../module/hosts.sh");
const BIN: &str = env!("CARGO_BIN_EXE_kagami-hosts-normalize");
static SEQ: AtomicU64 = AtomicU64::new(0);

struct Fixture {
    root: PathBuf,
    marker: PathBuf,
    ready: PathBuf,
    helper: PathBuf,
    feeds: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "kagami-lookup-{}-{nonce}-{seq}",
            std::process::id()
        ));
        DirBuilder::new().mode(0o700).create(&root).unwrap();
        let run = root.join("data/kagami_mount_lab/run");
        let evidence = run.join(".hosts-evidence.XYZabc");
        let f = Self {
            marker: run.join("hosts-evidence.current"),
            ready: run.join("hosts-ready"),
            helper: root.join("bin/kagami-hosts-normalize"),
            feeds: evidence.join("feeds"),
            root,
        };
        fs::create_dir_all(&f.feeds).unwrap();
        fs::create_dir(f.root.join("bin")).unwrap();
        fs::copy(BIN, &f.helper).unwrap();
        fs::set_permissions(&f.helper, fs::Permissions::from_mode(0o700)).unwrap();

        let root = f.root.to_str().unwrap();
        assert!(root
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_.-".contains(&b)));
        assert!(SCRIPT.contains("base=/data/adb/kagami_mount_lab"));
        let script = SCRIPT.replace("/data/adb", &format!("{root}/data"));
        assert!(!script.contains("/data/adb"));
        fs::write(f.root.join("hosts.sh"), script).unwrap();

        let boot = fs::read_to_string("/proc/sys/kernel/random/boot_id").unwrap();
        fs::write(&f.ready, format!("{} overlay\n", boot.trim())).unwrap();
        for (file, data) in [
            ("allow", "allow.example\n"),
            ("deny", "allow.example\ndeny.example\n"),
            ("manual", "192.0.2.3 manual.example\n"),
            (
                "stock",
                "127.0.0.1 localhost Stock.Example. # not.example\n",
            ),
        ] {
            fs::write(evidence.join(file), data).unwrap();
        }
        let first = "a".repeat(64);
        let second = "b".repeat(64);
        fs::write(
            f.feeds.join("sources"),
            format!("1 first.example {first}\n2 second.example {second}\n"),
        )
        .unwrap();
        fs::write(
            f.feeds.join(first),
            "0.0.0.0 allow.example\n0.0.0.0 feed.example\n",
        )
        .unwrap();
        fs::write(
            f.feeds.join(second),
            "0.0.0.0 feed.example\n0.0.0.0 manual.example\n",
        )
        .unwrap();
        let mut entries = String::from(concat!(
            "127.0.0.1 localhost Stock.Example. # not.example\n",
            "0.0.0.0 deny.example feed.example\n192.0.2.3 manual.example\n",
            "  # 192.0.2.4 feed.example\ninvalid feed.example\n192.0.2.2 # feed.example\n",
            "::1 multi.example\n192.0.2.1 multi.example\n192.0.2.1 multi.example\n",
        ));
        for n in 2..=15 {
            entries.push_str(&format!("192.0.2.{n} multi.example\n"));
        }
        for n in 1..=15 {
            entries.push_str(&format!("192.0.2.{n} capped.example\n"));
        }
        entries.push_str("0.0.0.0 capped.example\n");
        let full = run.join("hosts.full");
        fs::write(&full, entries).unwrap();
        let stat = fs::metadata(full).unwrap();
        fs::write(
            &f.marker,
            format!(
                "{} {}:{}:{} .hosts-evidence.XYZabc\n",
                boot.trim(),
                stat.ino(),
                stat.size(),
                stat.mtime(),
            ),
        )
        .unwrap();
        f
    }

    fn run(&self, mode: &str, domain: &str, engine: &str) -> Output {
        // These commands only examine the private synthetic cache.
        let result = Command::new("timeout")
            .args(["-k", "1", "8", "sh", "./hosts.sh", mode, domain])
            .current_dir(&self.root)
            .env("LC_ALL", "C")
            .env("KAGAMI_HOSTS_ENGINE", engine)
            .output()
            .unwrap();
        assert!(
            !matches!(result.status.code(), None | Some(124 | 137)),
            "{mode} timed out"
        );
        result
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn assert_success(output: Output, expected: &[u8]) {
    assert!(output.status.success(), "{output:?}");
    assert_eq!(output.stdout, expected);
}

#[test]
fn status_matches_legacy_with_ip_cap_and_duplicate_addresses() {
    let f = Fixture::new();
    for domain in [
        "Stock.Example.",
        "deny.example",
        "feed.example",
        "manual.example",
        "not.example",
        "multi.example",
        "capped.example",
        "unknown.example",
    ] {
        let legacy = f.run("inspect-domain", domain, "legacy");
        assert!(legacy.status.success(), "{domain}: {legacy:?}");
        assert_success(f.run("inspect-domain", domain, "rust"), &legacy.stdout);
    }
    let capped = f.run("inspect-domain", "capped.example", "rust");
    let text = String::from_utf8(capped.stdout).unwrap();
    assert_eq!(text.lines().next(), Some("mixed"));
    assert_eq!(text.lines().count(), 9);
    assert!(!text.lines().any(|line| line == "0.0.0.0"));
}

#[test]
fn reasons_preserve_rule_priority_and_feed_order() {
    let f = Fixture::new();
    for (domain, expected) in [
        ("allow.example", "reason allow\nfeed 1 first.example\n"),
        ("deny.example", "reason deny\n"),
        ("manual.example", "reason manual\nfeed 2 second.example\n"),
        (
            "feed.example",
            "reason feed\nfeed 1 first.example\nfeed 2 second.example\n",
        ),
        ("STOCK.example.", "reason none\nstock\n"),
        ("absent.example", "reason none\n"),
    ] {
        for engine in ["legacy", "rust"] {
            assert_success(
                f.run("inspect-domain-why", domain, engine),
                expected.as_bytes(),
            );
        }
    }
}

#[test]
fn invalid_snapshot_boot_and_domains_preserve_existing_gates() {
    let f = Fixture::new();
    fs::write(&f.marker, "bad marker\n").unwrap();
    assert_success(
        f.run("inspect-domain-why", "feed.example", "rust"),
        b"unverified\n",
    );
    fs::remove_file(&f.ready).unwrap();
    for mode in ["inspect-domain", "inspect-domain-why"] {
        assert_success(f.run(mode, "feed.example", "rust"), b"not_ready\n");
    }
    for domain in ["invalid", "bad..example", "1.2.3", "x.example\n"] {
        let result = f.run("inspect-domain", domain, "rust");
        assert!(!result.status.success());
        assert!(result.stdout.is_empty());
    }
}

#[test]
fn late_failure_never_exposes_partial_report_or_private_path() {
    let f = Fixture::new();
    fs::remove_file(f.feeds.join("b".repeat(64))).unwrap();
    let result = f.run("inspect-domain-why", "feed.example", "rust");
    assert!(!result.status.success());
    assert!(result.stdout.is_empty());
    assert!(!String::from_utf8_lossy(&result.stderr).contains(f.root.to_str().unwrap()));
}

#[test]
fn changed_marker_invalidates_even_a_successful_analysis() {
    let f = Fixture::new();
    fs::rename(&f.helper, f.helper.with_file_name("actual-rust-helper")).unwrap();
    fs::write(
        &f.helper,
        concat!(
            "#!/bin/sh\n",
            "printf 'new marker\\n' > ./data/kagami_mount_lab/run/hosts-evidence.current\n",
            "exec ./bin/actual-rust-helper \"$@\"\n",
        ),
    )
    .unwrap();
    fs::set_permissions(&f.helper, fs::Permissions::from_mode(0o700)).unwrap();
    assert_success(
        f.run("inspect-domain-why", "feed.example", "rust"),
        b"unverified\n",
    );
}

#[test]
fn absent_rust_helper_still_uses_legacy_inspection() {
    let f = Fixture::new();
    fs::remove_file(&f.helper).unwrap();
    assert_success(
        f.run("inspect-domain", "deny.example", "rust"),
        b"blocked\n0.0.0.0\n",
    );
}
