// SPDX-License-Identifier: Apache-2.0
use std::fs::{self, DirBuilder};
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::process::{Command, Output};
use std::time::{SystemTime, UNIX_EPOCH};

const BIN: &str = env!("CARGO_BIN_EXE_kagami-rro-preflight");
const LIMIT: usize = 1024 * 1024;
const MANIFEST: &str = r#"<manifest xmlns:a="http://schemas.android.com/apk/res/android" package="dev.example.overlay"><overlay a:targetPackage="dev.example.target" a:targetName="Colors" a:resourcesMap="@xml/test"/><application a:hasCode="false"/></manifest>"#;

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("kagami-rro-{}-{nonce}", std::process::id()));
        DirBuilder::new().mode(0o700).create(&path).unwrap();
        Self(path)
    }

    fn run(
        &self,
        manifest: impl AsRef<[u8]>,
        observation: Option<&[u8]>,
        include_names: bool,
    ) -> Output {
        let path = self.0.join("PRIVATE_MANIFEST.xml");
        fs::write(&path, manifest).unwrap();
        let mut child = Command::new(BIN);
        child.env("PATH", "").arg(path);
        if let Some(data) = observation {
            let path = self.0.join("PRIVATE_OBSERVATIONS");
            fs::write(&path, data).unwrap();
            child
                .arg("--observed")
                .arg(path)
                .args(["--expect", "enabled"]);
        }
        if include_names {
            child.arg("--include-packages");
        }
        child.output().unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn snapshot(result: Output, declaration: &str, observed: &str, comparison: &str) -> String {
    assert_eq!(
        result.status.code(),
        Some(i32::from(declaration == "invalid"))
    );
    assert!(result.stderr.is_empty());
    let json = String::from_utf8(result.stdout).unwrap();
    for field in [
        r#""schema_version": 1"#.into(),
        r#""kind": "kagami-rro-preflight""#.into(),
        format!(r#""declaration": "{declaration}""#),
        format!(r#""observed": "{observed}""#),
        format!(r#""comparison": "{comparison}""#),
    ] {
        assert!(json.contains(&field), "{field} absent from {json}");
    }
    assert!(!json.contains("PRIVATE"));
    json
}

#[test]
fn namespaces_and_opt_in_identifiers_match_the_existing_contract() {
    let f = Fixture::new();
    for manifest in [
        MANIFEST.into(),
        MANIFEST
            .replace("xmlns:a=", "xmlns:android=")
            .replace(" a:", " android:"),
        format!("\u{feff}{MANIFEST}"),
    ] {
        let result = snapshot(
            f.run(manifest, None, false),
            "declared_rro",
            "unmeasured",
            "unmeasured",
        );
        assert!(!result.contains("dev.example"));
        assert!(result.contains(r#""target_name_declared": true"#));
        assert!(result.contains(r#""resources_map_declared": true"#));
    }
    let names = snapshot(
        f.run(MANIFEST, None, true),
        "declared_rro",
        "unmeasured",
        "unmeasured",
    );
    assert!(names.contains(r#""package": "dev.example.overlay""#));
    assert!(names.contains(r#""target_package": "dev.example.target""#));

    for invalid in [
        MANIFEST.replace("http://schemas.android.com/apk/res/android", "urn:wrong"),
        MANIFEST.replace("package=", "xmlns=\"urn:wrong\" package="),
        MANIFEST.replace("<application ", "<application xmlns=\"urn:wrong\" "),
    ] {
        snapshot(
            f.run(invalid, None, true),
            "invalid",
            "unmeasured",
            "unmeasured",
        );
    }
    snapshot(
        f.run(
            MANIFEST.replace("<overlay ", "<overlay xmlns=\"urn:ignored\" "),
            None,
            false,
        ),
        "not_rro",
        "unmeasured",
        "unmeasured",
    );
}

#[test]
fn malformed_xml_binary_input_and_limits_are_rejected() {
    let f = Fixture::new();
    for invalid in [
        b"<manifest>\xff</manifest>".to_vec(),
        // An Android binary XML chunk header is not decoded XML.
        vec![0x03, 0x00, 0x08, 0x00, 0x08, 0x00, 0x00, 0x00],
        format!("<!DOCTYPE manifest>{MANIFEST}").into_bytes(),
        MANIFEST
            .replace("<application", "<overlay/><application")
            .into_bytes(),
        MANIFEST.replace("</manifest>", "</broken>").into_bytes(),
        format!("<manifest>{}</manifest>", "<x/>".repeat(100_001)).into_bytes(),
    ] {
        let result = snapshot(
            f.run(invalid, None, true),
            "invalid",
            "unmeasured",
            "unmeasured",
        );
        assert!(!result.contains("dev.example"));
    }
    let mut at_limit = MANIFEST.as_bytes().to_vec();
    at_limit.resize(LIMIT, b' ');
    snapshot(
        f.run(&at_limit, None, false),
        "declared_rro",
        "unmeasured",
        "unmeasured",
    );
    at_limit.push(b' ');
    snapshot(
        f.run(at_limit, None, false),
        "invalid",
        "unmeasured",
        "unmeasured",
    );
}

#[test]
fn saved_observation_is_not_a_live_check_and_remains_redacted() {
    let f = Fixture::new();
    for (raw, observed, comparison) in [
        (
            "dev.example.target\n[X] dev.example.overlay\n",
            "enabled",
            "matches",
        ),
        (
            "dev.example.target\n[ ] dev.example.overlay\n",
            "disabled",
            "differs",
        ),
        (
            "dev.example.target\n--- dev.example.overlay\n",
            "unavailable",
            "differs",
        ),
        (
            "dev.other.target\n[X] dev.example.overlay\n",
            "different_target",
            "differs",
        ),
        (
            "dev.example.target\n[X] dev.other.overlay\n",
            "not_listed",
            "unmeasured",
        ),
        (
            "dev.example.target\n[X] dev.example.overlay\n[ ] dev.example.overlay\n",
            "unmeasured",
            "unmeasured",
        ),
    ] {
        let report = snapshot(
            f.run(MANIFEST, Some(raw.as_bytes()), false),
            "declared_rro",
            observed,
            comparison,
        );
        assert!(!report.contains("dev.example") && !report.contains("dev.other"));
    }
    let oversize = vec![b' '; LIMIT + 1];
    snapshot(
        f.run(MANIFEST, Some(&oversize), false),
        "declared_rro",
        "unmeasured",
        "unmeasured",
    );
}

#[test]
fn invalid_usage_is_separate_from_invalid_manifest() {
    let result = Command::new(BIN)
        .env("PATH", "")
        .args(["--expect", "enabled"])
        .output()
        .unwrap();
    assert_eq!(result.status.code(), Some(2));
    assert!(result.stdout.is_empty());
    assert!(String::from_utf8(result.stderr)
        .unwrap()
        .starts_with("Usage: "));
}
