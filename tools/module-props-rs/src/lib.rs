#![forbid(unsafe_code)]

pub const MAX_BYTES: usize = 1024 * 1024;

#[derive(Debug, Default, Eq, PartialEq)]
pub struct Properties<'a> {
    pub name: Option<&'a [u8]>,
    pub version: &'a [u8],
    pub author: &'a [u8],
    pub description: &'a [u8],
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Oversized;

/// Parse the four display fields used by the native scanner. The values
/// borrow the input, including any trailing carriage return or non-UTF-8 bytes.
pub fn parse(bytes: &[u8]) -> Result<Properties<'_>, Oversized> {
    if bytes.len() > MAX_BYTES {
        return Err(Oversized);
    }
    let mut result = Properties::default();
    for line in bytes.split(|&b| b == b'\n') {
        let Some(i) = line.iter().position(|&b| b == b'=') else {
            continue;
        };
        let value = &line[i + 1..];
        match &line[..i] {
            b"name" => result.name = Some(value),
            b"version" => result.version = value,
            b"author" => result.author = value,
            b"description" => result.description = value,
            _ => {}
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_keys_last_wins_and_unterminated_line() {
        let props = parse(b"name=old\nname=\n name=ignored\nversion=a=b\nauthor=abc").unwrap();
        assert_eq!(props.name, Some(&b""[..]));
        assert_eq!(props.version, b"a=b");
        assert_eq!(props.author, b"abc");
        assert_eq!(props.description, b"");
        assert_eq!(parse(b"NAME=x\nname\n").unwrap().name, None);
    }

    #[test]
    fn bytes_are_not_trimmed_decoded_or_executed() {
        let props = parse(b"#name=x\nname=\xff\x00\r\nversion=$(false)\n").unwrap();
        assert_eq!(props.name, Some(&b"\xff\x00\r"[..]));
        assert_eq!(props.version, b"$(false)");
    }

    #[test]
    fn inclusive_native_limit() {
        let mut bytes = vec![b'x'; MAX_BYTES];
        assert_eq!(parse(&bytes).unwrap(), Properties::default());
        bytes.push(b'x');
        assert_eq!(parse(&bytes), Err(Oversized));
    }
}
