// SPDX-License-Identifier: MIT
use kagami_hosts_normalize::legacy::LegacyRows;
use std::io::{self, Cursor, Read};

#[test]
fn sort_respects_c_locale_and_file_boundaries() {
    let inputs: [&[u8]; 5] = [
        b"a.test\na.test.long\n\xFF\na\r\n\nold",
        b"old\na.test\na\na\0\n0.0.0.0 b.test",
        b"",
        b"\n",
        b"0.0.0.0 b.test\n",
    ];
    let sorted = LegacyRows::read(inputs.map(Cursor::new)).unwrap().unwrap();
    assert_eq!(
        sorted.sorted(),
        [
            &b""[..],
            b"0.0.0.0 b.test",
            b"a",
            b"a\0",
            b"a\r",
            b"a.test",
            b"a.test.long",
            b"old",
            b"\xFF"
        ]
    );
}

#[test]
fn over_budget_declines_before_creating_a_result() {
    let bytes = io::repeat(b'x').take(16 * 1024 * 1024 + 1);
    assert!(LegacyRows::read([bytes]).unwrap().is_none());
    let rows = io::repeat(b'\n').take(400_001);
    assert!(LegacyRows::read([rows]).unwrap().is_none());
}
