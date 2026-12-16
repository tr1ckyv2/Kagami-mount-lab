// SPDX-License-Identifier: MIT
use std::{
    io::Write,
    process::{Command, Stdio},
};

#[test]
fn emits_counts_but_not_input_paths() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_kagami-mountinfo-audit"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(b"1 0 0:5 / /private/example rw - overlay overlay rw\ninvalid\n")
        .unwrap();
    let result = child.wait_with_output().unwrap();
    assert_eq!(result.status.code(), Some(2));
    assert_eq!(
        result.stdout,
        b"{\"complete\":false,\"mounts\":1,\"overlay\":1,\"tmpfs\":0,\"other\":0,\"malformed\":1}\n"
    );
}
