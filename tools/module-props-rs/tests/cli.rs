#![forbid(unsafe_code)]

use std::{
    io::Write,
    process::{Command, Output, Stdio},
    thread,
};

const BIN: &str = env!("CARGO_BIN_EXE_kagami-module-props");
const LIMIT: usize = 1024 * 1024;

fn run(input: Vec<u8>) -> Output {
    let mut child = Command::new(BIN)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    // Drain stdout while feeding stdin, including fixtures larger than a pipe.
    let writer = thread::spawn(move || stdin.write_all(&input));
    let result = child.wait_with_output().unwrap();
    writer.join().unwrap().unwrap();
    result
}

fn assert_report(input: Vec<u8>, expected: &[u8]) {
    let result = run(input);
    assert!(result.status.success(), "{:?}", result.stderr);
    assert!(result.stderr.is_empty());
    assert!(
        result.stdout == expected,
        "unexpected report ({} bytes, expected {})",
        result.stdout.len(),
        expected.len()
    );
}

#[test]
fn reads_module_metadata_without_including_unrelated_fields() {
    // An independent layout representative of an installed module.prop.
    assert_report(
        b"id=kml\nmetamodule=true\nname=Fixture\nversion=v2\nversionCode=5\nauthor=A & B\ndescription=Example\nupdateJson=unused"
            .to_vec(),
        b"7\nFixture2\nv25\nA & B7\nExample",
    );
}

#[test]
fn raw_byte_and_key_matching_contract() {
    assert_report(Vec::new(), b"-\n0\n0\n0\n");
    assert_report(
        b"NAME=ignored\n name=ignored\nname=stale\nname=\nversion=\xff\0\r\nauthor= x = y\r\ndescription=$(false)"
            .to_vec(),
        b"0\n3\n\xff\0\r7\n x = y\r8\n$(false)",
    );
}

#[test]
fn generated_field_subsets_and_order_preserve_byte_framing() {
    let keys: [&[u8]; 4] = [b"name", b"version", b"author", b"description"];
    for rotation in 0..4 {
        for mask in 0u8..16 {
            let values = [
                vec![],
                vec![mask | 0x80, b'=', 0xff],
                vec![b'\r'],
                b"  text ".to_vec(),
            ];
            let mut input = b"#name=ignore\nname\nversion =ignore\n".to_vec();
            for offset in 0..4 {
                let i = (rotation + offset) % 4;
                if mask & (1 << i) == 0 {
                    continue;
                }
                input.extend_from_slice(keys[i]);
                input.extend_from_slice(b"=stale\n");
                input.extend_from_slice(keys[i]);
                input.push(b'=');
                input.extend_from_slice(&values[i]);
                input.push(b'\n');
            }
            input.pop();
            let mut expected = Vec::new();
            for (i, value) in values.iter().enumerate() {
                if mask & (1 << i) != 0 {
                    writeln!(&mut expected, "{}", value.len()).unwrap();
                    expected.extend_from_slice(value);
                } else if i == 0 {
                    expected.extend_from_slice(b"-\n");
                } else {
                    expected.extend_from_slice(b"0\n");
                }
            }
            assert_report(input, &expected);
        }
    }
}

#[test]
fn size_limit_is_inclusive_and_oversize_has_no_report() {
    let mut input = b"description=".to_vec();
    let len = LIMIT - input.len();
    input.resize(LIMIT, b'x');
    let mut expected = format!("-\n0\n0\n{len}\n").into_bytes();
    expected.resize(expected.len() + len, b'x');
    assert_report(input.clone(), &expected);
    input.push(b'x');
    let result = run(input);
    assert_eq!(result.status.code(), Some(2));
    assert!(result.stdout.is_empty());
    assert_eq!(result.stderr, b"module.prop exceeds 1 MiB\n");
}

#[test]
fn rejects_unexpected_arguments_without_a_report() {
    let result = Command::new(BIN).arg("fixture").output().unwrap();
    assert_eq!(result.status.code(), Some(2));
    assert!(result.stdout.is_empty());
    assert_eq!(result.stderr, b"usage: kagami-module-props < module.prop\n");
}
