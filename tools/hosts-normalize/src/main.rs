// SPDX-License-Identifier: MIT
#![forbid(unsafe_code)]

use kagami_hosts_normalize::normalize;
use std::{env, io, io::BufWriter, process::ExitCode};

fn main() -> ExitCode {
    if env::args_os().nth(1).is_some() {
        eprintln!("Usage: kagami-hosts-normalize < snapshot.txt");
        return ExitCode::from(2);
    }
    match normalize(io::stdin().lock(), BufWriter::new(io::stdout().lock())) {
        Ok(0) => ExitCode::from(42),
        Ok(_) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Hosts normalization failed: {error}");
            ExitCode::from(2)
        }
    }
}
