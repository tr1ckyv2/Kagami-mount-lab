// SPDX-License-Identifier: MIT

use crate::printable::is_printable;
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt::Write,
    path::Path,
};

const MAX_DETAILS: usize = 200;
const MAX_DETAIL_BYTES: usize = 800_000;
const MAX_MODULES_PER_DETAIL: usize = 32;
const MAX_TARGET_LENGTH: usize = 768;

#[derive(Default)]
struct Owners {
    modules: BTreeSet<String>,
    truncated: bool,
}

impl Owners {
    fn add(&mut self, name: &str) {
        if self.modules.len() < MAX_MODULES_PER_DETAIL {
            self.modules.insert(name.to_owned());
        } else if !self.modules.contains(name) {
            self.truncated = true;
            if let Some(last) = self.modules.iter().next_back().cloned() {
                if name < last.as_str() {
                    self.modules.remove(&last);
                    self.modules.insert(name.to_owned());
                }
            }
        }
    }
}

#[derive(Default)]
pub struct Details {
    targets: BTreeMap<String, Owners>,
    truncated: bool,
}

impl Details {
    pub fn record(&mut self, target: &Path, first: &str, other: &str) {
        let Some(target) = target.to_str() else {
            self.truncated = true;
            return;
        };
        // Leading '/' counts towards the legacy target length.
        if target.chars().count() >= MAX_TARGET_LENGTH || !target.chars().all(is_printable) {
            self.truncated = true;
            return;
        }
        if let Some(owners) = self.targets.get_mut(target) {
            owners.add(other);
            return;
        }
        if self.targets.len() == MAX_DETAILS {
            self.truncated = true;
            if let Some(last) = self.targets.keys().next_back().cloned() {
                if target >= last.as_str() {
                    return;
                }
                self.targets.remove(&last);
            }
        }
        let mut owners = Owners::default();
        owners.add(first);
        owners.add(other);
        self.targets.insert(target.to_owned(), owners);
    }

    pub fn render(self) -> (String, bool) {
        let mut json = String::from("[");
        let mut truncated = self.truncated;
        let mut bytes = 0;
        for (target, owners) in self.targets {
            truncated |= owners.truncated;
            let mut detail = String::from("{\n  \"target\": ");
            json_ascii(&mut detail, &format!("/{target}"));
            detail.push_str(",\n  \"modules\": [\n");
            for (i, name) in owners.modules.iter().enumerate() {
                if i != 0 {
                    detail.push_str(",\n");
                }
                detail.push_str("    ");
                json_ascii(&mut detail, name);
            }
            detail.push_str("\n  ]\n}");
            // Count exactly the legacy pretty-printed size, plus its margin.
            bytes += detail.len() + 256;
            if bytes > MAX_DETAIL_BYTES {
                truncated = true;
                break;
            }
            if json.len() > 1 {
                json.push(',');
            }
            json.push_str(&detail);
        }
        json.push(']');
        (json, truncated)
    }
}

fn json_ascii(out: &mut String, value: &str) {
    out.push('"');
    // Paths containing controls are filtered before serialization. Escaping
    // non-ASCII as UTF-16 keeps the same budget as Python's ensure_ascii=True.
    for unit in value.encode_utf16() {
        match unit {
            0x22 | 0x5c => {
                out.push('\\');
                out.push(unit as u8 as char);
            }
            0x20..=0x7e => out.push(unit as u8 as char),
            _ => write!(out, "\\u{unit:04x}").expect("writing to a String cannot fail"),
        }
    }
    out.push('"');
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_paths_and_owner_names_without_raw_control_or_unicode() {
        let mut escaped = String::new();
        json_ascii(&mut escaped, "私 🐈 \\\"");
        assert_eq!(escaped, r#""\u79c1 \ud83d\udc08 \\\"""#);
    }
}
