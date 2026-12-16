// SPDX-License-Identifier: MIT
#![forbid(unsafe_code)]

use kagami_mountinfo_audit::summarize;
use std::{env, io, process::ExitCode};

fn main() -> ExitCode {
    match env::args_os().nth(1) {
        Some(flag) if flag == "--help" => {
            println!("Usage: kagami-mountinfo-audit < mountinfo.txt\nCounts ordinary filesystem types in a captured snapshot. No device changes.");
            return ExitCode::SUCCESS;
        }
        Some(_) => {
            eprintln!("Use standard input for a captured mountinfo snapshot.");
            return ExitCode::from(2);
        }
        None => {}
    }
    match summarize(io::stdin().lock()) {
        Ok(s) => {
            let complete = s.malformed == 0;
            println!(
                "{{\"complete\":{},\"mounts\":{},\"overlay\":{},\"tmpfs\":{},\"other\":{},\"malformed\":{}}}",
                complete, s.mounts, s.overlay, s.tmpfs, s.other, s.malformed
            );
            if complete {
                ExitCode::SUCCESS
            } else {
                ExitCode::from(2)
            }
        }
        Err(error) => {
            eprintln!("Could not audit the snapshot: {error}");
            ExitCode::from(2)
        }
    }
}
