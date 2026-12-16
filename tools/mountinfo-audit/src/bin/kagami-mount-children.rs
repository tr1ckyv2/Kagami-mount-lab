// SPDX-License-Identifier: MIT
#![forbid(unsafe_code)]

use kagami_mountinfo_audit::children;
use std::io::{self, Write};
use std::os::unix::ffi::OsStrExt;
use std::process::ExitCode;

fn run() -> io::Result<()> {
    let mut args = std::env::args_os().skip(1);
    let root = args
        .next()
        .filter(|arg| !arg.is_empty() && args.next().is_none())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "expected one ROOT argument"))?;
    let result = children::collect(io::stdin().lock(), root.as_bytes())?;
    let mut out = io::stdout().lock();
    for path in result {
        writeln!(out, "{}", path.len())?;
        out.write_all(&path)?;
    }
    out.flush()
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("kagami-mount-children: {error}");
            ExitCode::from(2)
        }
    }
}
