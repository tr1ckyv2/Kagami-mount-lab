// SPDX-License-Identifier: MIT
#![forbid(unsafe_code)]

use std::{
    io::Write,
    process::{Command, Stdio},
};

const SCRIPT: &str = include_str!("../../../module/diagnostics.sh");
const VALID: &str = "KDIAG1|connected|loaded|compatible|current|none|true|20|020|true|false|unknown|android14-6.1|m|2026-12-17T04:00:00.123Z|unknown|000120|002|0|004|unknown";

fn run(command: &mut Command, input: &[u8]) -> Vec<u8> {
    let mut child = command
        .env("LC_ALL", "C")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success(), "{out:?}");
    assert!(out.stderr.is_empty());
    out.stdout
}

fn native(input: &[u8]) -> Vec<u8> {
    run(
        Command::new(env!("CARGO_BIN_EXE_kagami-log-summary")).arg("--webui-snapshot-v1"),
        input,
    )
}

#[test]
fn same_report_as_legacy_awk_for_enum_numeric_and_record_boundaries() {
    let legacy = SCRIPT
        .split_once("awk -F'|' '\n    function tri")
        .unwrap()
        .1
        .split_once("\n  '\n")
        .unwrap()
        .0;
    let program = format!("    function tri{legacy}");
    let mut cases = vec![
        format!("{VALID}\n"),
        format!("{VALID}\n\n"),
        format!("{VALID}|unexpected\n"),
    ];
    for index in 0..21 {
        for value in [
            "",
            "unknown",
            "PRIVATE",
            "65535",
            "65536",
            "000000",
            "0000000",
            "9999",
            "10000",
            "999999",
            "1000000",
            "-1",
            "true",
            "false",
            "android000000-1.2",
            "android000000000-6.1",
            "2026-99-99T99:99:99.123Z",
            "2026-12-17T00:00:00Z",
        ] {
            let mut fields: Vec<_> = VALID.split('|').collect();
            fields[index] = value;
            cases.push(format!("{}\n", fields.join("|")));
        }
    }
    for input in cases {
        let expected = run(
            Command::new("awk").args(["-F|", &program]),
            input.as_bytes(),
        );
        assert_eq!(native(input.as_bytes()), expected, "{input:?}");
    }
}

#[test]
fn incomplete_or_oversized_records_never_publish_partial_data() {
    let output = native(format!("{VALID}\n").as_bytes());
    let text = std::str::from_utf8(&output).unwrap();
    assert!(text.starts_with("\n[Kernel Compatibility: WebUI snapshot]\nConnection=connected\n"));
    assert!(text.contains("Kernel API=020\n"));
    assert!(text.ends_with("Configuration read errors=unknown\n"));
    for input in [
        b"PRIVATE /data/local/tmp\n".to_vec(),
        format!("{VALID}\nPRIVATE\n").into_bytes(),
        [VALID.as_bytes(), b"\xff\n"].concat(),
        vec![b'X'; 514],
    ] {
        assert!(native(&input).is_empty());
    }
}
