// SPDX-License-Identifier: Apache-2.0
//! Compare old and Rust boot status parsers on private synthetic records.
use std::{env, fs, path::Path, process::Command, time::SystemTime};

fn main() {
    let args: Vec<_> = env::args_os()
        .skip(1)
        .map(|a| fs::canonicalize(a).unwrap())
        .collect();
    assert_eq!(args.len(), 2, "usage: boot-status-parity LEGACY RUST");
    let ns = SystemTime::UNIX_EPOCH.elapsed().unwrap().as_nanos();
    let root = env::temp_dir().join(format!("kagami-boot-status-{}-{ns}", std::process::id()));
    fs::create_dir(&root).unwrap();
    struct Cleanup(std::path::PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    let root = Cleanup(root);
    let path = root.0.join("record");
    let run = |bin: &Path, mode: &str, boot: &str| {
        let output = Command::new(bin)
            .arg(mode)
            .arg(&path)
            .arg(boot)
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        output.stdout
    };
    let mut n = 0;
    let mut check = |mode: &str, boot: &str, data: &str| {
        fs::write(&path, data).unwrap();
        assert_eq!(
            run(&args[0], mode, boot),
            run(&args[1], mode, boot),
            "{mode} {boot:?} {data:?}"
        );
        n += 1;
    };
    for current in ["boot-a", "old-boot", ""] {
        for result in [
            "running", "0", "1", "127", "255", "256", "00", "+1", "-1", "none",
        ] {
            for phase in [
                "",
                "start",
                "prepare-apks",
                "prepare-hosts",
                "mount-all",
                "mount-finished",
                "controller-missing",
                "start extra",
                "mount-finished extra",
            ] {
                check(
                    "stage",
                    current,
                    &format!("\r boot-a\t{result}\u{b}{phase}\n"),
                );
            }
        }
        for state in ["ok", "failed", "skipped", "unknown"] {
            for count in [
                "",
                "0",
                "12",
                "00012",
                "+1",
                "-1",
                "18446744073709551615",
                "18446744073709551616",
                "0000000000000000000000000000000000001",
            ] {
                for note in [
                    "",
                    "cleanup_incomplete",
                    "cleanup_incomplete other",
                    "abcdefghijklmnopqrs",
                ] {
                    check(
                        "backend",
                        current,
                        &format!("\tboot-a {state} {count} {note}\n"),
                    );
                }
            }
        }
    }
    println!("{n} byte-identical boot status fixtures");
}
