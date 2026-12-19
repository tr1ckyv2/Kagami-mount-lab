// SPDX-License-Identifier: MIT
#![forbid(unsafe_code)]

use std::{
    fs::{self, DirBuilder},
    io::Write,
    os::unix::fs::DirBuilderExt,
    path::PathBuf,
    process::{Command, Output, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};

const SCRIPT: &str = include_str!("../../../module/hosts-feeds.sh");
const BIN: &str = env!("CARGO_BIN_EXE_kagami-hosts-normalize");
const ROOT: &str = "https://Fixture.invalid/";

struct Fixture {
    root: PathBuf,
    saved: PathBuf,
    helper: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("kagami-url-{}-{nonce}", std::process::id()));
        DirBuilder::new().mode(0o700).create(&root).unwrap();
        let fixture = Self {
            saved: root.join("state/hosts.sources"),
            helper: root.join("bin/kagami-hosts-normalize"),
            root,
        };
        for dir in ["state", "bin"] {
            fs::create_dir(fixture.root.join(dir)).unwrap();
        }
        fs::copy(BIN, &fixture.helper).unwrap();
        let binding = "\nbase=/data/adb/kagami_mount_lab\n";
        assert_eq!(SCRIPT.matches(binding).count(), 1);
        fs::write(
            fixture.root.join("hosts-feeds.sh"),
            SCRIPT.replace(binding, "\nbase=./state\n"),
        )
        .unwrap();
        fixture
    }

    fn save(&self, engine: &str, value: &str) -> Output {
        // Only the local settings command is exercised; it does not fetch any feeds.
        Command::new("timeout")
            .args(["-k", "1", "6", "sh", "./hosts-feeds.sh", "save", value])
            .current_dir(&self.root)
            .env("KAGAMI_HOSTS_ENGINE", engine)
            .output()
            .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn rust_and_legacy_validate_existing_grammar_and_preserve_previous_file_on_error() {
    let f = Fixture::new();
    let list = |n| {
        (0..n)
            .map(|i| format!("{ROOT}{i}"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let mut cases = vec![
        ("".into(), true),
        ("\n\t  \n".into(), true),
        (ROOT.into(), true),
        (format!("{ROOT}ü?x=%20#tag\n{ROOT}\n{ROOT}"), true),
        (format!("{}{ROOT}", "\n".repeat(15)), true),
        (format!("{}{ROOT}", "\n".repeat(16)), false),
        (list(16), true),
        (list(17), false),
        (format!("{ROOT}{}", "a".repeat(2048 - ROOT.len())), true),
        (format!("{ROOT}{}", "a".repeat(2049 - ROOT.len())), false),
    ];
    cases.extend(
        [
            "http://fixture.invalid/",
            "https://fixture.invalid",
            "HTTPS://fixture.invalid/",
            "https://user@fixture.invalid/",
            "https://fixture.invalid:443/",
            "https://[::1]/",
            "https:///file",
            "https://fixture.invalid/file\r",
            "https://fixture.invalid/a b",
            "\x1bhttps://fixture.invalid/",
        ]
        .into_iter()
        .map(|value| (format!("{ROOT}\n{value}"), false)),
    );

    for (value, valid) in cases {
        let observed = ["legacy", "rust"].map(|engine| {
            fs::write(&f.saved, b"keep\n").unwrap();
            let result = f.save(engine, &value);
            assert_ne!(
                result.status.code(),
                Some(124),
                "settings command timed out"
            );
            (result.status.success(), fs::read(&f.saved).unwrap())
        });
        assert_eq!(observed[0], observed[1], "{value:?}");
        assert_eq!(observed[1].0, valid, "{value:?}");
        if !valid {
            assert_eq!(observed[1].1, b"keep\n");
        }
    }
    let value = format!("{ROOT}b\n{ROOT}a\n{ROOT}b");
    assert!(f.save("rust", &value).status.success());
    assert_eq!(
        fs::read_to_string(&f.saved).unwrap(),
        format!("{ROOT}b\n{ROOT}a\n")
    );
}

#[test]
fn bounded_direct_input_never_returns_a_partial_success() {
    let mut child = Command::new(BIN)
        .arg("--source-urls-v1")
        .env("PATH", "")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let input = format!("{ROOT}\n{}", " ".repeat(40_960));
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    let result = child.wait_with_output().unwrap();
    assert!(!result.status.success());
    assert!(result.stdout.is_empty());
}

#[test]
fn missing_helper_keeps_the_legacy_save_path() {
    let f = Fixture::new();
    fs::remove_file(&f.helper).unwrap();
    let result = f.save("rust", "https://fixture.invalid/file");
    assert!(result.status.success(), "{result:?}");
    assert_eq!(
        fs::read(&f.saved).unwrap(),
        b"https://fixture.invalid/file\n"
    );
}
