// SPDX-License-Identifier: MIT
#![forbid(unsafe_code)]

use kagami_hosts_normalize::{normalize, normalize_sorted};
use std::{env, io, io::BufWriter, process::ExitCode};

fn main() -> ExitCode {
    let mut args = env::args_os().skip(1);
    let sorted = match (args.next(), args.next()) {
        (None, None) => false,
        (Some(flag), None) if flag == "--sorted" => true,
        _ => {
            eprintln!("Usage: kagami-hosts-normalize [--sorted] < snapshot.txt");
            return ExitCode::from(2);
        }
    };
    let input = io::stdin().lock();
    let output = BufWriter::new(io::stdout().lock());
    let result = if sorted {
        normalize_sorted(input, output)
    } else {
        normalize(input, output)
    };
    match result {
        Ok(0) => ExitCode::from(42),
        Ok(_) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Hosts normalization failed: {error}");
            ExitCode::from(2)
        }
    }
}
