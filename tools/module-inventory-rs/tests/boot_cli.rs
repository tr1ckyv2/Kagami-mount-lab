// SPDX-License-Identifier: MIT
#![forbid(unsafe_code)]

use std::{
    fs::{self, DirBuilder},
    os::unix::fs::{symlink, DirBuilderExt, PermissionsExt},
    path::PathBuf,
    process::{Command, Output},
    time::{SystemTime, UNIX_EPOCH},
};

const SCRIPT: &str = include_str!("../../../module/boot-history.sh");
const NO_BASELINE: &str = "{\"schema\":1,\"status\":\"no_baseline\"}\n";

struct Fixture {
    root: PathBuf,
    record: PathBuf,
    helper: PathBuf,
}

impl Fixture {
    fn new(name: &str) -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("kagami-boot-{name}-{}-{nonce}", std::process::id()));
        DirBuilder::new().mode(0o700).create(&root).unwrap();
        let fixture = Self {
            record: root.join("state/boot-inventory.v1"),
            helper: root.join("bin/kagami-boot-inventory"),
            root,
        };
        for dir in ["state", "modules", "bin"] {
            fs::create_dir(fixture.root.join(dir)).unwrap();
        }
        fs::copy(env!("CARGO_BIN_EXE_kagami-boot-inventory"), &fixture.helper).unwrap();
        let mut script = SCRIPT.to_owned();
        for (old, new) in [
            ("\nbase=/data/adb/kagami_mount_lab\n", "\nbase=./state\n"),
            ("\nmodules=/data/adb/modules\n", "\nmodules=./modules\n"),
            (
                "\nbootfile=/proc/sys/kernel/random/boot_id\n",
                "\nbootfile=./boot\n",
            ),
        ] {
            assert_eq!(
                script.matches(old).count(),
                1,
                "fixture path binding: {old}"
            );
            script = script.replace(old, new);
        }
        fs::write(fixture.root.join("boot-history.sh"), script).unwrap();
        fixture.boot(1);
        fixture
    }

    fn boot(&self, count: u8) {
        fs::write(
            self.root.join("boot"),
            format!("00000000-0000-0000-0000-{count:012x}\n"),
        )
        .unwrap();
    }

    fn module(&self, id: &str, property: &[u8]) -> PathBuf {
        let dir = self.root.join("modules").join(id);
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("module.prop"), property).unwrap();
        dir
    }

    fn run(&self, engine: &str, command: &str) -> Output {
        Command::new("timeout")
            .args(["-k", "1", "10", "sh", "./boot-history.sh", command])
            .env("KAGAMI_BOOT_INVENTORY_ENGINE", engine)
            .current_dir(&self.root)
            .output()
            .unwrap()
    }

    fn ok(&self, engine: &str, command: &str) -> Vec<u8> {
        let output = self.run(engine, command);
        assert!(output.status.success(), "{output:?}");
        assert!(output.stderr.is_empty(), "{output:?}");
        output.stdout
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn native_and_legacy_write_the_same_record_and_can_be_mixed() {
    let f = Fixture::new("parity");
    let old = f.module("sample", b"id=ignored\nversionCode=0001\r\nversionCode=7\n");
    let removed = f.module("remove.me", b"versionCode=2\n");
    let stable = f.module("Stable-Module", b"versionCode=bad\nversionCode=88\n");
    f.module("longversion", b"versionCode=1234567890123\nversionCode=7\n");
    symlink(f.root.join("absent"), stable.join("skip_mount")).unwrap();
    symlink(&old, f.root.join("modules/symbolic")).unwrap();

    assert_eq!(f.ok("rust", "compare"), NO_BASELINE.as_bytes());
    f.ok("legacy", "capture");
    let reference = fs::read(&f.record).unwrap();
    fs::remove_file(&f.record).unwrap();
    f.ok("rust", "capture");
    assert_eq!(fs::read(&f.record).unwrap(), reference);
    assert_eq!(
        fs::metadata(&f.record).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert_eq!(f.ok("rust", "compare"), NO_BASELINE.as_bytes());

    f.boot(2);
    fs::write(old.join("remove"), []).unwrap();
    fs::write(old.join("disable"), []).unwrap();
    fs::remove_file(removed.join("module.prop")).unwrap();
    f.module("added", b"versionCode=42\n");
    let expected =
        b"{\"schema\":1,\"status\":\"observed\",\"added\":1,\"changed\":1,\"removed\":1}\n";
    for _ in 0..2 {
        for engine in ["legacy", "rust"] {
            assert_eq!(f.ok(engine, "compare"), expected);
        }
        f.ok("rust", "capture");
    }
    let captured = fs::read(&f.record).unwrap();
    f.ok("rust", "capture");
    assert_eq!(fs::read(&f.record).unwrap(), captured);
    f.boot(3);
    let unchanged =
        b"{\"schema\":1,\"status\":\"observed\",\"added\":0,\"changed\":0,\"removed\":0}\n";
    assert_eq!(f.ok("rust", "compare"), unchanged);
    f.ok("legacy", "capture");
    assert_eq!(f.ok("rust", "compare"), unchanged);
}

#[test]
fn oversized_or_malformed_records_are_not_overwritten() {
    let f = Fixture::new("bounds");
    for i in 0..257 {
        f.module(&format!("item-{i}"), b"versionCode=1\n");
    }
    assert_eq!(f.run("rust", "capture").status.code(), Some(1));
    assert!(!f.record.exists());
    for entry in fs::read_dir(f.root.join("modules")).unwrap() {
        fs::remove_dir_all(entry.unwrap().path()).unwrap();
    }

    for bad in [
        vec![b'@'; 80_001],
        b"@current bad\n@complete\n".to_vec(),
        b"@current 00000000-0000-0000-0000-000000000001\nsample 1 enabled\nsample 1 enabled\n@complete\n".to_vec(),
        b"@current 00000000-0000-0000-0000-000000000001\nsample 1 enabled\n".to_vec(),
    ] {
        fs::write(&f.record, &bad).unwrap();
        for command in ["capture", "compare"] {
            let result = f.run("rust", command);
            assert_eq!(result.status.code(), Some(1), "{result:?}");
            assert!(result.stdout.is_empty());
            assert_eq!(fs::read(&f.record).unwrap(), bad);
        }
    }
}

#[test]
fn missing_helper_retains_the_legacy_fallback() {
    let f = Fixture::new("fallback");
    fs::remove_file(&f.helper).unwrap();
    f.module("sample", b"versionCode=3\n");
    f.ok("rust", "capture");
    let record = fs::read_to_string(&f.record).unwrap();
    assert!(record.lines().any(|row| row == "sample 3 enabled"));
}

#[test]
fn seeded_inventory_records_are_accepted_or_rejected_without_partial_output() {
    use std::io::Write;

    fn draw(state: &mut u64) -> u64 {
        *state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1);
        *state >> 32
    }

    let f = Fixture::new("seeded");
    f.boot(2);
    for seed in 1..=32_u64 {
        let mut state = seed;
        let rows = 3 + draw(&mut state) % 20;
        let mut body = b"@current 00000000-0000-0000-0000-000000000001\n".to_vec();
        for row in 0..rows {
            let version = draw(&mut state);
            let status =
                ["enabled", "disabled", "removing", "skip_mount"][(draw(&mut state) % 4) as usize];
            writeln!(body, "item-{row:02}\t{version} {status}").unwrap();
        }
        let accepted = [body.as_slice(), b"@complete\n"].concat();
        fs::write(&f.record, &accepted).unwrap();
        assert_eq!(
            f.ok("rust", "compare"),
            format!("{{\"schema\":1,\"status\":\"observed\",\"added\":0,\"changed\":0,\"removed\":{rows}}}\n").as_bytes(),
            "seed {seed}",
        );
        assert_eq!(fs::read(&f.record).unwrap(), accepted);

        let mut damaged = match seed % 4 {
            0 => [body.as_slice(), b"item-00 1 enabled\n@complete\n"].concat(),
            1 => body,
            2 => [body.as_slice(), b"other 1 private-value\n@complete\n"].concat(),
            _ => [body.as_slice(), b"other \xff enabled\n@complete\n"].concat(),
        };
        if seed % 8 == 1 {
            // Exercise the record size guard without accepting a valid prefix.
            damaged.resize(80_001, b'x');
        }
        fs::write(&f.record, &damaged).unwrap();
        for action in ["compare", "capture"] {
            let result = f.run("rust", action);
            assert_eq!(
                result.status.code(),
                Some(1),
                "seed {seed}, {action}: {result:?}"
            );
            assert!(result.stdout.is_empty());
            assert!(!String::from_utf8_lossy(&result.stderr).contains("private-value"));
            assert_eq!(fs::read(&f.record).unwrap(), damaged);
            assert_eq!(f.record.parent().unwrap().read_dir().unwrap().count(), 1);
        }
    }
}
