#![forbid(unsafe_code)]

use kagami_module_props::{parse, MAX_BYTES};
use std::io::{self, Read, Write};
use std::process::ExitCode;

fn inspect(input: impl Read, mut out: impl Write) -> io::Result<()> {
    let mut bytes = Vec::new();
    input.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes)?;
    let p = parse(&bytes)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "module.prop exceeds 1 MiB"))?;
    for field in [p.name, Some(p.version), Some(p.author), Some(p.description)] {
        if let Some(value) = field {
            writeln!(out, "{}", value.len())?;
            out.write_all(value)?;
        } else {
            out.write_all(b"-\n")?;
        }
    }
    out.flush()
}

fn main() -> ExitCode {
    if std::env::args_os().nth(1).is_some() {
        eprintln!("usage: kagami-module-props < module.prop");
        return ExitCode::from(2);
    }
    match inspect(io::stdin().lock(), io::stdout().lock()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn framing_distinguishes_missing_name_and_raw_bytes() {
        let mut out = Vec::new();
        inspect(&b"name=\nversion=\0\xff\n"[..], &mut out).unwrap();
        assert_eq!(out, b"0\n2\n\0\xff0\n0\n");
        out.clear();
        inspect(&b""[..], &mut out).unwrap();
        assert_eq!(out, b"-\n0\n0\n0\n");
    }

    #[test]
    fn overflow_has_no_partial_report() {
        let mut out = Vec::new();
        assert!(inspect(io::repeat(b'x'), &mut out).is_err());
        assert!(out.is_empty());
    }
}
