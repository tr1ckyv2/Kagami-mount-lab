// SPDX-License-Identifier: MIT
use std::fs::{self, DirBuilder};
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::process::{Command, Output};
use std::time::{SystemTime, UNIX_EPOCH};

const BINARY: &str = env!("CARGO_BIN_EXE_kagami-source-health");
const REQUIRED: [&str; 5] = [
    "CMakeLists.txt",
    "module.yaml",
    "module/module.prop",
    "tools/webui/package-lock.json",
    "LICENSE",
];

struct Checkout(PathBuf);

impl Checkout {
    fn empty() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("kagami-health-{}-{nonce}", std::process::id()));
        DirBuilder::new().mode(0o700).create(&path).unwrap();
        Self(path)
    }

    fn write(&self, path: &str, content: impl AsRef<[u8]>) {
        let file = self.0.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, content).unwrap();
    }

    fn populate(&self) {
        for name in REQUIRED {
            self.write(name, b"");
        }
        self.write("module.yaml", "id: checkout-demo # note\n");
        self.write("module/module.prop", "id=checkout-demo\nversion=v1.2.3\n");
    }

    fn run(&self) -> Output {
        Command::new(BINARY)
            .env("PATH", "")
            .arg("--root")
            .arg(&self.0)
            .output()
            .unwrap()
    }
}

impl Drop for Checkout {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn assert_report(
    report: Output,
    code: i32,
    file_status: &str,
    identity: Option<&str>,
    version: Option<&str>,
    submodule: &str,
) {
    assert_eq!(report.status.code(), Some(code), "{report:?}");
    assert!(report.stderr.is_empty());
    let text = String::from_utf8(report.stdout).unwrap();
    let (checks, time) = text.split_once(",\"elapsed_ms\":").unwrap();
    let time = time.strip_suffix("}\n").unwrap().parse::<f64>().unwrap();
    assert!(time.is_finite() && time >= 0.0);
    let row = |name: &str, status: &str, detail: &str| {
        format!(r#"{{"name":"{name}","status":"{status}","detail":"{detail}"}}"#)
    };
    let mut rows: Vec<_> = REQUIRED
        .iter()
        .map(|name| row(name, file_status, "Required source file"))
        .collect();
    if let Some(status) = identity {
        rows.push(row(
            "module identity",
            status,
            "Manifest and module.prop must agree",
        ));
    }
    if let Some(status) = version {
        rows.push(row("release version", status, "Expected vX.Y.Z"));
    }
    rows.push(row(
        "lkmloader checkout",
        submodule,
        "Submodule files required for full build",
    ));
    assert_eq!(
        checks,
        format!(r#"{{"schema_version":1,"checks":[{}]"#, rows.join(","))
    );
    assert!(!text.contains("checkout-demo"));
}

#[test]
fn established_report_for_missing_valid_and_invalid_checkouts() {
    let checkout = Checkout::empty();
    assert_report(checkout.run(), 1, "fail", None, None, "unmeasured");
    checkout.populate();
    assert_report(
        checkout.run(),
        0,
        "pass",
        Some("pass"),
        Some("pass"),
        "unmeasured",
    );
    checkout.write("third_party/lkmloader/.git", b"");
    assert_report(
        checkout.run(),
        0,
        "pass",
        Some("pass"),
        Some("pass"),
        "pass",
    );
    checkout.write("module/module.prop", "id=wrong\nversion=v1.2.3-2\n");
    assert_report(
        checkout.run(),
        1,
        "pass",
        Some("fail"),
        Some("fail"),
        "pass",
    );
}

#[test]
fn invalid_metadata_never_leaks_values_or_produces_partial_json() {
    let checkout = Checkout::empty();
    checkout.populate();
    for bytes in [
        b"id=PRIVATE\nversion=\xff".to_vec(),
        vec![b'x'; 1024 * 1024 + 1],
    ] {
        checkout.write("module/module.prop", bytes);
        let output = checkout.run();
        assert_eq!(output.status.code(), Some(2));
        assert!(output.stdout.is_empty());
        let error = String::from_utf8(output.stderr).unwrap();
        assert!(error.starts_with("kagami-source-health: "));
        assert!(!error.contains("PRIVATE") && !error.contains("module.prop"));
    }
}

#[test]
fn mixed_line_endings_and_duplicate_keys_keep_identity_and_version_independent() {
    let checkout = Checkout::empty();
    checkout.populate();
    let declared = [
        ("a", Some("a")),
        ("b_v2", Some("b_v2")),
        ("üç", Some("üç")),
        (" a", Some("a")),
        ("", None),
    ];
    let versions = [
        ("v0.0.0", true),
        ("v2.10.91", true),
        ("2.10.91", false),
        ("v2.10.91-rc", false),
        ("", false),
        ("v٢.١٠.٩١", false), // Existing Rust CLI intentionally requires ASCII.
    ];
    for (yaml, parsed) in declared {
        checkout.write(
            "module.yaml",
            format!("id:#ignore\r\nid:\r\n\t{yaml} # comment\r\n"),
        );
        for property in ["a", "b_v2", "üç", "other", "", " a"] {
            let id_ok = parsed == Some(property);
            for (version, version_ok) in versions {
                checkout.write(
                    "module/module.prop",
                    format!(
                        "id=discard\r\nversion=v9.9.9\rid={property}\u{2028}version={version}\r"
                    ),
                );
                let status = |ok| Some(if ok { "pass" } else { "fail" });
                assert_report(
                    checkout.run(),
                    i32::from(!(id_ok && version_ok)),
                    "pass",
                    status(id_ok),
                    status(version_ok),
                    "unmeasured",
                );
            }
        }
    }
}

#[test]
fn empty_optional_checkout_and_exact_metadata_limit_are_supported() {
    let checkout = Checkout::empty();
    checkout.populate();
    fs::create_dir_all(checkout.0.join("third_party/lkmloader")).unwrap();
    let mut metadata = b"id=checkout-demo\nversion=v1.2.3\n".to_vec();
    metadata.resize(1024 * 1024, b'x');
    checkout.write("module/module.prop", &metadata);
    assert_report(
        checkout.run(),
        0,
        "pass",
        Some("pass"),
        Some("pass"),
        "unmeasured",
    );

    metadata.push(b'x');
    checkout.write("module/module.prop", &metadata);
    let result = checkout.run();
    assert_eq!(result.status.code(), Some(2));
    assert!(result.stdout.is_empty());
    assert_eq!(
        result.stderr,
        b"kagami-source-health: source metadata exceeds 1 MiB\n"
    );
}
