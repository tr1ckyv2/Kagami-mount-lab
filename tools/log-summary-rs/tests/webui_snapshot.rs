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

fn legacy_part(marker: &str) -> &str {
    SCRIPT
        .split_once(marker)
        .unwrap()
        .1
        .split_once("}'\n")
        .unwrap()
        .0
}

#[test]
fn timing_matches_legacy_for_both_formats_and_multiple_rows() {
    let prefix = "awk '(NF == 5 || NF == 6)";
    let script = format!("(NF == 5 || NF == 6){}\n}}", legacy_part(prefix));
    for bytes in [
        b"10 72 1 2 84 3\n".as_slice(),
        b"  002 60 0002 4 98  \n",
        b"0 099 1 0 9 9\n",
        b"10 2 3 4 5\n0 2 3 4 5\n",
        b" 3\t3 4 5 6 7\n",
        b"1 2 3 4 5\r\n",
        b"1.0 2 3 4 5\n",
        b"x 2 3 4 5\n",
    ] {
        let rust = run(
            Command::new(env!("CARGO_BIN_EXE_kagami-log-summary")).arg("--webui-timing-v1"),
            bytes,
        );
        assert_eq!(
            rust,
            run(Command::new("awk").arg(&script), bytes),
            "{bytes:?}"
        );
    }
}

#[test]
fn events_match_legacy_allow_list_and_physical_record_limit() {
    let marker = "NR <= 100 && NF == 4";
    let script = format!("{marker}{}\n}}", legacy_part(marker));
    for raw in [
        "2026-12-17T04:00:00Z render ok 001|2026-12-17T04:00:01Z start open -".to_owned(),
        "  00.0Z\tstatus error 012 \n00.1Z hosts saved -|00.2Z invalid ok 1".to_owned(),
        "00.0Z render PRIVATE 8|00.1Z workspaces ok -|00.2Z hosts ok 2 extra".to_owned(),
        format!(
            "{}1Z render ok 1|2Z render ok 2|3Z render ok 3",
            "|".repeat(98)
        ),
        format!(
            "{}1Z render ok 1|2Z render ok 2",
            "invalid record|".repeat(100)
        ),
    ] {
        let input = format!("{raw}\n");
        let translated = input.replace('|', "\n");
        let rust = run(
            Command::new(env!("CARGO_BIN_EXE_kagami-log-summary")).arg("--webui-events-v1"),
            input.as_bytes(),
        );
        assert_eq!(
            rust,
            run(Command::new("awk").arg(&script), translated.as_bytes()),
            "{raw:?}"
        );
    }
    let oversized = format!("{}1Z hosts saved 9\n", "x".repeat(8192));
    let rust = run(
        Command::new(env!("CARGO_BIN_EXE_kagami-log-summary")).arg("--webui-events-v1"),
        oversized.as_bytes(),
    );
    assert!(rust.is_empty());
}

#[test]
fn seeded_timing_reports_match_legacy_and_ignore_corrupt_values() {
    let prefix = "awk '(NF == 5 || NF == 6)";
    let script = format!("(NF == 5 || NF == 6){}\n}}", legacy_part(prefix));
    let native = |input: &[u8]| {
        run(
            Command::new(env!("CARGO_BIN_EXE_kagami-log-summary")).arg("--webui-timing-v1"),
            input,
        )
    };
    let awk = |input: &[u8]| run(Command::new("awk").arg(&script), input);
    let draw = |state: &mut u64| {
        *state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (*state >> 16) % 10_000
    };
    for seed in 1..=64 {
        let mut state = seed;
        let mut row: Vec<String> = (0..5 + seed % 2)
            .map(|_| format!("{:04}", draw(&mut state)))
            .collect();
        // First field must be positive for the existing timing formatter.
        if row[0] == "0000" {
            row[0] = "0001".to_owned();
        }
        let input = format!("  {} \n", row.join(if seed % 3 == 0 { "   " } else { " " }));
        let expected = awk(input.as_bytes());
        assert!(!expected.is_empty());
        assert_eq!(native(input.as_bytes()), expected, "seed {seed}");

        let at = seed as usize % row.len();
        row[at].push_str("/private");
        let bad = format!("{}\n", row.join(" "));
        assert!(awk(bad.as_bytes()).is_empty());
        assert!(native(bad.as_bytes()).is_empty(), "invalid seed {seed}");
    }
}
