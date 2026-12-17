// SPDX-License-Identifier: MIT
use std::{
    io::Write,
    process::{Command, Output, Stdio},
};

fn run(command: &mut Command, input: &[u8]) -> Output {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    child.wait_with_output().unwrap()
}

#[test]
fn support_fields_match_the_c_locale_exporter() {
    let cases = [
        (
            "Module",
            "version|versionCode|mount_stage_result|mount_phase",
            "mount_stage_result",
        ),
        (
            "Recovery",
            "boot_attempts|max_attempts|mounting_disabled",
            "mounting_disabled",
        ),
        ("Storage", "size|used|avail|percent|mode", "percent"),
    ];
    let values = [
        "truejunk",
        "false,",
        "nullx",
        "043.5",
        "-4",
        "\"ok-._+\"",
        "\"\"",
        "\"bad value\"",
        "\"bad/key\"",
        "\"🦀\"",
        "\"abcdefghijklmnopqrstuvwxyz012345\"",
        "\"abcdefghijklmnopqrstuvwxyz0123456\"",
        "[1]",
        "false\n",
    ];
    let helper = env!("CARGO_BIN_EXE_kagami-log-summary");
    for (title, keys, first) in cases {
        for between in ["", "\t \r", "\x0b\x0c", "\n"] {
            for value in values {
                let text = format!("noise \"private\":123, \"{first}\"{between}:{between}{value} \"{first}\":123\n");
                for (mode, arg, pattern) in [
                    ("--diagnostic-fields-v1", title, format!("({keys})")),
                    ("--diagnostic-value-v1", first, first.to_owned()),
                ] {
                    let legacy = run(Command::new("grep").env("LC_ALL", "C").args([
                        "-oE", &format!("\"{pattern}\"[[:space:]]*:[[:space:]]*(true|false|null|[0-9]+|\"[a-zA-Z0-9_.+-]{{1,32}}\")"),
                    ]), text.as_bytes());
                    let mut want = legacy.stdout;
                    if mode == "--diagnostic-value-v1" && !want.is_empty() {
                        let raw = want.split(|&b| b == b'\n').next().unwrap();
                        let after = raw.iter().position(|&b| b == b':').unwrap() + 1;
                        let mut value: Vec<_> = raw[after..]
                            .iter()
                            .copied()
                            .skip_while(|&b| b.is_ascii_whitespace() || b == 0x0b)
                            .filter(|&b| b != b'"')
                            .collect();
                        value.push(b'\n');
                        want = value;
                    }
                    let actual = run(Command::new(helper).args([mode, arg]), text.as_bytes());
                    assert!(actual.status.success(), "{mode} {arg} {text:?}");
                    assert_eq!(actual.stdout, want, "{mode} {arg} {text:?}");
                    assert!(!actual.stdout.windows(7).any(|word| word == b"private"));
                }
            }
        }
    }
}
