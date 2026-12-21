// SPDX-License-Identifier: MIT
#![cfg(target_os = "linux")]
#![forbid(unsafe_code)]

use std::{
    fs::{self, DirBuilder},
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::PathBuf,
    process::{Command, Output},
    sync::atomic::{AtomicU64, Ordering},
    time::{Instant, SystemTime, UNIX_EPOCH},
};

const BIN: &str = env!("CARGO_BIN_EXE_kagami-hosts-normalize");
const PROXY: &str = "#!/bin/sh\nprintf '%s\\n' \"$1\" >> ./calls\nexec ./bin/normalizer \"$@\"\n";
static SEQ: AtomicU64 = AtomicU64::new(0);

struct Fixture {
    root: PathBuf,
    data: PathBuf,
    helper: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let root =
            std::env::temp_dir().join(format!("kagami-manual-{}-{now}-{seq}", std::process::id()));
        DirBuilder::new().mode(0o700).create(&root).unwrap();
        let f = Self {
            data: root.join("data/kagami_mount_lab"),
            helper: root.join("bin/kagami-hosts-normalize"),
            root,
        };
        fs::create_dir_all(f.root.join("data/modules")).unwrap();
        fs::create_dir(f.root.join("bin")).unwrap();
        for (name, script) in [
            ("hosts.sh", include_str!("../../../module/hosts.sh")),
            (
                "hosts-feeds.sh",
                include_str!("../../../module/hosts-feeds.sh"),
            ),
        ] {
            let script = script.replace("/data/adb", "./data");
            assert!(!script.contains("/data/adb"));
            let script = if name == "hosts.sh" {
                let stock = "\nstock=/system/etc/hosts\n";
                assert_eq!(script.matches(stock).count(), 1);
                script.replace(stock, "\nstock=./stock.hosts\n")
            } else {
                script
            };
            fs::write(f.root.join(name), script).unwrap();
        }
        fs::write(f.root.join("stock.hosts"), b"127.0.0.1 localhost\n").unwrap();
        fs::write(f.root.join("hosts-sources.txt"), b"").unwrap();
        let real = f.root.join("bin/normalizer");
        fs::copy(BIN, &real).unwrap();
        fs::set_permissions(real, fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(&f.helper, PROXY).unwrap();
        fs::set_permissions(&f.helper, fs::Permissions::from_mode(0o700)).unwrap();
        f
    }

    fn run(&self, args: &[&str], engine: &str) -> Output {
        let output = Command::new("timeout")
            .args(["-k", "1", "10", "sh"])
            .args(args)
            .current_dir(&self.root)
            .env("KAGAMI_HOSTS_ENGINE", engine)
            .env("LC_ALL", "C")
            .env("PATH", format!("./bin:{}", std::env::var("PATH").unwrap()))
            .output()
            .unwrap();
        assert!(
            !matches!(output.status.code(), None | Some(124 | 137)),
            "{output:?}"
        );
        output
    }

    fn save(&self, kind: &str, value: &str, engine: &str) -> (i32, Option<Vec<u8>>) {
        let (output, name) = if kind == "manual" {
            (
                self.run(&["./hosts.sh", "save", "overlay", value], engine),
                "hosts.settings".to_owned(),
            )
        } else {
            (
                self.run(&["./hosts-feeds.sh", kind, value], engine),
                format!("hosts.{kind}"),
            )
        };
        let saved = match fs::read(self.data.join(name)) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => panic!("cannot inspect saved rules: {e}"),
        };
        (output.status.code().unwrap(), saved)
    }

    fn prepare(&self, engine: &str) -> Output {
        self.run(&["./hosts.sh", "prepare"], engine)
    }
    fn calls(&self) -> String {
        fs::read_to_string(self.root.join("calls")).unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn manual_values_match_the_existing_awk_save_grammar() {
    let f = Fixture::new();
    let valid = [
        "",
        "\t\n",
        "a.example",
        "Z.Example\r\n192.0.2.1 Z.example\n::1 Z.example",
        "0.0.0.0 lower.example\nlower.example\n:: first.example",
        "  1.2  \n x.localhost",
    ];
    let invalid = [
        "first.example\n999.0.0.1 second.example",
        "0.01.2.3 a.example",
        "2001:db8::1 a.example",
        "*.example",
        "comment.example # comment",
        "two..example",
        "address.example default",
        "é.example",
    ];
    for (i, value) in valid.into_iter().chain(invalid).enumerate() {
        let old = f.save("manual", value, "legacy");
        let new = f.save("manual", value, "rust");
        assert_eq!(old, new, "{value:?}");
        assert_eq!(new.0 == 0, i < valid.len(), "{value:?}");
    }
    assert_eq!(
        f.calls(),
        "--manual-entries-v1\n".repeat(valid.len() + invalid.len())
    );
}

#[test]
fn allow_and_deny_preserve_saved_bytes_on_validation_failure() {
    let f = Fixture::new();
    for kind in ["allow", "deny"] {
        for value in [
            "",
            "\t\n",
            "A.Example\na.example\nz.example\n",
            "x.localhost",
        ] {
            let legacy = f.save(kind, value, "legacy");
            assert_eq!(legacy.0, 0, "{kind}: {value:?}");
            assert_eq!(f.save(kind, value, "rust"), legacy);
        }
        for value in [
            "valid.example\nupper.example ",
            " a.example",
            "1.2.3.4",
            "broken..example",
            "a.example\r\n",
            "||ad.example^",
        ] {
            for engine in ["legacy", "rust"] {
                assert_eq!(
                    f.save(kind, "saved.example", engine),
                    (0, Some(b"saved.example\n".to_vec()))
                );
                let result = f.save(kind, value, engine);
                assert_ne!(result.0, 0, "{kind}: {value:?}");
                assert_eq!(result.1.as_deref(), Some(&b"saved.example\n"[..]));
            }
        }
    }
}

#[test]
fn prepare_consumes_saved_manual_rules() {
    let f = Fixture::new();
    assert_eq!(
        f.save("manual", "Ad.example", "legacy"),
        (0, Some(b"overlay\n0.0.0.0 ad.example\n".to_vec()))
    );
    let result = f.prepare("rust");
    assert!(result.status.success(), "{result:?}");
    assert_eq!(
        fs::read(f.data.join("run/hosts-payload/system/etc/hosts")).unwrap(),
        b"127.0.0.1 localhost\n\n0.0.0.0 ad.example\n"
    );
    assert_eq!(f.calls(), "--manual-entries-v1\n--prepare-hosts-v1\n");
}

#[test]
fn prepare_preserves_precedence_counts_and_rust_order() {
    let f = Fixture::new();
    assert_eq!(f.save("manual", "allowed.example\ndenied.example\n192.0.2.4 manual.example\n::1 multi.example\n0.0.0.0 multi.example", "legacy").0, 0);
    fs::write(
        f.data.join("hosts.allow"),
        b"allowed.example\nboth.example\n",
    )
    .unwrap();
    fs::write(
        f.data.join("hosts.deny"),
        b"denied.example\nsecond-denied.example\nboth.example\n",
    )
    .unwrap();
    fs::write(
        f.root.join("hosts-sources.txt"),
        b"https://example.test/hosts\n",
    )
    .unwrap();
    let cache = f.data.join("hosts-cache");
    fs::create_dir(&cache).unwrap();
    // Existing cache key for the fixed test URL.
    fs::write(
        cache.join("9f94d083bdd9cf772db1b17550790e970e10600ddaf489285dfb8e4de62cc1da"),
        concat!(
            "0.0.0.0 manual.example\n0.0.0.0 multi.example\n0.0.0.0 allowed.example\n",
            "0.0.0.0 denied.example\n0.0.0.0 both.example\n0.0.0.0 feed.example\n",
            "127.0.0.1 feed.example\n192.0.2.8 mapped.example\ninvalid extra fields here\n",
        ),
    )
    .unwrap();
    let [legacy, rust] = ["legacy", "rust"].map(|engine| {
        let result = f.prepare(engine);
        assert!(result.status.success(), "{result:?}");
        assert_eq!(fs::read(f.data.join("hosts.count")).unwrap(), b"4\n");
        fs::read_to_string(f.data.join("run/hosts.full")).unwrap()
    });
    let sorted = |s: &str| {
        let mut rows: Vec<_> = s.lines().map(str::to_owned).collect();
        rows.sort_unstable();
        rows
    };
    assert_eq!(sorted(&legacy), sorted(&rust)); // Compare the multiset, not AWK hash iteration order.
    assert!(rust.starts_with(
        "127.0.0.1 localhost\n\n0.0.0.0 denied.example\n0.0.0.0 second-denied.example\n"
    ));
    assert!(
        rust.ends_with("0.0.0.0 feed.example\n127.0.0.1 feed.example\n192.0.2.8 mapped.example\n")
    );
    assert_eq!(
        f.calls(),
        "--manual-entries-v1\n--prepare-legacy-hosts-v1\n"
    );
}

#[test]
fn failed_feed_or_assembly_keeps_the_previous_payload_unmodified() {
    let f = Fixture::new();
    assert_eq!(f.save("manual", "saved.example", "legacy").0, 0);
    assert!(f.prepare("rust").status.success());
    let full = f.data.join("run/hosts.full");
    let before = fs::read(&full).unwrap();
    assert_eq!(f.save("manual", "changed.example", "legacy").0, 0);
    let feed = f.root.join("hosts-feeds.sh");
    let original = fs::read(&feed).unwrap();
    fs::write(
        &feed,
        "#!/bin/sh\nprintf '0.0.0.0 partial.example\\n'\nexit 1\n",
    )
    .unwrap();
    assert!(!f.prepare("rust").status.success());
    assert_eq!(fs::read(&full).unwrap(), before);
    assert!(!f.data.join("run/hosts-ready").exists());
    fs::write(feed, original).unwrap();
    fs::write(
        &f.helper,
        concat!(
            "#!/bin/sh\n",
            "if [ \"$1\" = --prepare-hosts-v1 ]; then echo partial; exit 124; fi\n",
            "exec ./bin/normalizer \"$@\"\n"
        ),
    )
    .unwrap();
    assert!(!f.prepare("rust").status.success());
    assert_eq!(fs::read(full).unwrap(), before);
    assert!(!f.data.join("run/hosts-ready").exists());
}

#[test]
fn failed_save_helper_does_not_publish_partial_output() {
    let f = Fixture::new();
    let original = f.save("manual", "original.example", "rust");
    assert_eq!(original.0, 0);
    fs::write(&f.helper, "#!/bin/sh\nprintf partial; exit 124\n").unwrap();
    let result = f.save("manual", "changed.example", "rust");
    assert_ne!(result.0, 0);
    assert_eq!(result.1, original.1);
    assert_eq!(f.save("deny", "changed.example", "rust"), (1, None));
}

#[test]
fn missing_helper_leaves_legacy_save_available() {
    let f = Fixture::new();
    fs::remove_file(&f.helper).unwrap();
    assert_eq!(
        f.save("manual", "a.example", "rust"),
        (0, Some(b"overlay\n0.0.0.0 a.example\n".to_vec()))
    );
    assert_eq!(
        f.save("allow", "a.example", "rust"),
        (0, Some(b"a.example\n".to_vec()))
    );
    assert!(!f.root.join("calls").exists());
}

struct FusedFixture {
    base: Fixture,
    sources: Vec<String>,
}

impl FusedFixture {
    fn new() -> Self {
        let base = Fixture::new();
        let path = Command::new("sh")
            .args(["-c", "command -v sort"])
            .output()
            .unwrap();
        assert!(path.status.success());
        let sort = String::from_utf8(path.stdout).unwrap();
        let sort = sort.trim();
        assert!(sort.starts_with('/') && !sort.contains('\''));
        let proxy = base.root.join("bin/sort");
        fs::write(
            &proxy,
            format!("#!/bin/sh\nprintf '%s\\n' \"$*\" >> sort-calls\nexec '{sort}' \"$@\"\n"),
        )
        .unwrap();
        fs::set_permissions(&proxy, fs::Permissions::from_mode(0o700)).unwrap();
        fs::create_dir_all(base.data.join("hosts-cache")).unwrap();
        fs::write(
            base.data.join("hosts.settings"),
            b"overlay\n192.0.2.123 custom.example\n",
        )
        .unwrap();
        fs::write(base.data.join("hosts.allow"), b"allow.example\n").unwrap();
        fs::write(base.data.join("hosts.deny"), b"deny.example\n").unwrap();
        Self {
            base,
            sources: Vec::new(),
        }
    }

    fn source(&mut self, bytes: &[u8], sorted: bool) -> PathBuf {
        let url = format!("https://source{}.example/hosts", self.sources.len() + 1);
        // Use the existing host fixture's shell dependency to derive the real feed key.
        let hash = Command::new("sh")
            .args(["-c", "printf %s \"$1\" | sha256sum", "sha", &url])
            .output()
            .unwrap();
        assert!(hash.status.success());
        let hash = String::from_utf8(hash.stdout).unwrap();
        let key = hash.split_whitespace().next().unwrap();
        assert!(key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()));
        self.sources.push(url);
        fs::write(
            self.base.root.join("hosts-sources.txt"),
            format!("{}\n", self.sources.join("\n")),
        )
        .unwrap();
        let cache = self.base.data.join("hosts-cache").join(key);
        fs::write(&cache, bytes).unwrap();
        if sorted {
            fs::write(cache.with_extension("sorted"), []).unwrap();
        }
        cache
    }

    fn payload(&self) -> (Vec<u8>, Vec<u8>) {
        (
            fs::read(self.base.data.join("run/hosts.full")).unwrap(),
            fs::read(self.base.data.join("hosts.count")).unwrap(),
        )
    }

    fn prepare(&self, engine: &str) {
        let result = self.base.prepare(engine);
        assert!(result.status.success(), "{result:?}");
    }
}

#[test]
fn fused_prepare_matches_legacy_without_sort() {
    let mut f = FusedFixture::new();
    f.source(
        b"0.0.0.0 allow.example\n0.0.0.0 custom.example\n0.0.0.0 shared.example\n",
        true,
    );
    f.source(
        b"0.0.0.0 deny.example\n0.0.0.0 other.example\n0.0.0.0 shared.example\n",
        true,
    );
    f.prepare("legacy");
    let old = f.payload();
    let sort_log = f.base.root.join("sort-calls");
    fs::remove_file(&sort_log).unwrap();
    f.prepare("rust");
    assert_eq!(f.payload(), old);
    assert_eq!(old.1, b"3\n");
    assert!(!sort_log.exists());
    assert_eq!(
        f.base.calls(),
        "--manual-entries-v1\n--prepare-sorted-hosts-v1\n"
    );
}

#[test]
fn fused_prepare_unmarked_cache_uses_legacy_ordering_reducer() {
    let mut f = FusedFixture::new();
    f.source(b"0.0.0.0 z.example\n0.0.0.0 a.example\n", false);
    f.source(b"0.0.0.0 b.example\n", true);
    f.prepare("rust");
    assert!(!f.base.root.join("sort-calls").exists());
    assert_eq!(
        f.base.calls(),
        "--manual-entries-v1\n--prepare-legacy-hosts-v1\n"
    );
    assert!(f
        .payload()
        .0
        .ends_with(b"0.0.0.0 a.example\n0.0.0.0 b.example\n0.0.0.0 z.example\n"));
}

#[test]
fn fused_prepare_invalid_sorted_cache_cannot_publish_partial_result() {
    let mut f = FusedFixture::new();
    let feed = f.source(b"0.0.0.0 a.example\n0.0.0.0 z.example\n", true);
    f.source(b"0.0.0.0 b.example\n", true);
    f.prepare("rust");
    let before = f.payload();
    fs::write(
        feed,
        b"0.0.0.0 a.example\n0.0.0.0 z.example\n0.0.0.0 c.example\n",
    )
    .unwrap();
    assert!(!f.base.prepare("rust").status.success());
    assert_eq!(f.payload(), before);
    assert!(!f.base.data.join("run/hosts-ready").exists());
}

#[test]
fn fused_prepare_allows_missing_cache_with_no_sources() {
    let f = FusedFixture::new();
    fs::remove_dir(f.base.data.join("hosts-cache")).unwrap();
    f.prepare("rust");
    assert_eq!(f.payload().1, b"1\n");
}

#[test]
#[ignore = "opt-in rootless host timing; not an Android boot benchmark"]
fn fused_prepare_benchmark() {
    use std::io::Write;
    let mut f = FusedFixture::new();
    for start in [0, 40_000, 80_000, 120_000] {
        let mut rows = Vec::new();
        for n in start..start + 200_000 {
            writeln!(rows, "0.0.0.0 item{n:07}.example").unwrap();
        }
        f.source(&rows, true);
    }
    let mut samples = [Vec::new(), Vec::new()];
    let mut expected = None;
    for round in 0..6 {
        for (idx, engine) in ["legacy", "rust"].into_iter().enumerate() {
            let start = Instant::now();
            f.prepare(engine);
            let elapsed = start.elapsed().as_secs_f64() * 1_000.0;
            let payload = f.payload();
            assert_eq!(payload.1, b"320001\n");
            let reference = expected.get_or_insert_with(|| payload.clone());
            assert!(reference == &payload, "{engine}: mismatched payload bytes");
            if round != 0 {
                samples[idx].push(elapsed);
            }
        }
    }
    println!("Host-only, 800,000 feed rows; output bytes and counts match.");
    for (engine, mut timings) in ["legacy", "rust"].into_iter().zip(samples) {
        timings.sort_unstable_by(f64::total_cmp);
        println!(
            "{engine}: median {:.1} ms, range {:.1}–{:.1} ms",
            timings[2], timings[0], timings[4]
        );
    }
}
