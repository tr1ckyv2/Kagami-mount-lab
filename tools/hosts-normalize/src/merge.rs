// SPDX-License-Identifier: MIT
use crate::{invalid, valid_domain, MAX_OUTPUT_BYTES, PREFIX};
use std::cmp::Reverse;
use std::collections::{binary_heap::PeekMut, BinaryHeap};
use std::io::{self, BufRead, Read, Write};

pub const MAX_MERGE_SOURCES: usize = 32;
const MAX_MERGE_INPUT_BYTES: usize = 128 * 1024 * 1024;
const MAX_ROW: usize = PREFIX.len() + 253 + 1;

fn read_row(input: &mut impl BufRead, row: &mut Vec<u8>, total: &mut usize) -> io::Result<bool> {
    row.clear();
    let len = input.take((MAX_ROW + 1) as u64).read_until(b'\n', row)?;
    if len == 0 {
        return Ok(false);
    }
    *total += len;
    if *total > MAX_MERGE_INPUT_BYTES || len > MAX_ROW {
        return Err(invalid("sorted snapshot exceeds the merge input limit"));
    }

    Ok(true)
}

/// Merge already sorted, canonical Hosts snapshots using one row per input.
/// On any error, discard the output; a partial stream may have been written.
/// Does not publish to a cache, open files, or run external commands.
pub fn merge_sorted<R: BufRead>(sources: Vec<R>, mut output: impl Write) -> io::Result<usize> {
    let count = visit_sorted(sources, |row| output.write_all(row))?;
    output.flush()?;
    Ok(count)
}

/// Visit each distinct, canonical row in C sort order, including its newline.
pub(crate) fn visit_sorted<R: BufRead>(
    mut sources: Vec<R>,
    mut output: impl FnMut(&[u8]) -> io::Result<()>,
) -> io::Result<usize> {
    if sources.is_empty() || sources.len() > MAX_MERGE_SOURCES {
        return Err(invalid("invalid number of sorted snapshot inputs"));
    }
    // Larger heaps retain the established pop/push path: only small
    // batches showed repeatable gains in the merge benchmark.
    let replace_root = sources.len() <= 4;
    let mut pending = BinaryHeap::with_capacity(sources.len());
    let mut total = 0;
    for (id, input) in sources.iter_mut().enumerate() {
        let mut row = Vec::with_capacity(MAX_ROW);
        if read_row(input, &mut row, &mut total)? {
            pending.push(Reverse((row, id)));
        }
    }

    let mut next = Vec::with_capacity(MAX_ROW);
    let mut last = Vec::with_capacity(MAX_ROW);
    let mut written = 0;
    let mut unique_rows = 0;
    loop {
        let Some(mut head) = pending.peek_mut() else {
            break;
        };
        let Reverse((row, id)) = &*head;
        let advanced = read_row(&mut sources[*id], &mut next, &mut total)?;
        if advanced && &next < row {
            return Err(invalid("source rows are not sorted"));
        }
        if &last != row {
            let domain = row
                .strip_prefix(PREFIX)
                .and_then(|rest| rest.strip_suffix(b"\n"))
                .ok_or_else(|| invalid("noncanonical sorted Hosts row"))?;
            if domain.iter().any(u8::is_ascii_uppercase) || !valid_domain(domain) {
                return Err(invalid("noncanonical sorted Hosts domain"));
            }
            written += row.len();
            if written > MAX_OUTPUT_BYTES {
                return Err(invalid("merged Hosts snapshot exceeds output limit"));
            }
            output(row)?;
            unique_rows += 1;
            last.clear();
            last.extend_from_slice(row);
        }
        if advanced && replace_root {
            // Advancing a source only increases its priority key. Replace
            // the root and restore the heap once instead of popping and pushing.
            let Reverse((row, _)) = &mut *head;
            std::mem::swap(row, &mut next);
        } else {
            let Reverse((mut row, id)) = PeekMut::pop(head);
            if advanced {
                std::mem::swap(&mut row, &mut next);
                pending.push(Reverse((row, id)));
            }
        }
    }
    Ok(unique_rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn merge_is_order_independent_and_collapses_duplicate_runs() {
        let a: &[u8] = b"0.0.0.0 a.test\n0.0.0.0 a.test\n0.0.0.0 x.test\n";
        let b: &[u8] = b"0.0.0.0 a.test\n0.0.0.0 a.test.long\n0.0.0.0 x.test\n";
        for inputs in [[a, b, b""], [b"", b, a]] {
            let mut result = Vec::new();
            let sources = inputs.into_iter().map(Cursor::new).collect();
            assert_eq!(merge_sorted(sources, &mut result).unwrap(), 3);
            assert_eq!(
                result,
                b"0.0.0.0 a.test\n0.0.0.0 a.test.long\n0.0.0.0 x.test\n"
            );
        }
    }

    #[test]
    fn empty_inputs_are_valid_but_the_source_count_is_bounded() {
        assert_eq!(merge_sorted(vec![Cursor::new(b"")], io::sink()).unwrap(), 0);
        assert!(merge_sorted::<Cursor<&[u8]>>(vec![], io::sink()).is_err());
        assert!(merge_sorted(vec![Cursor::new(b""); MAX_MERGE_SOURCES + 1], io::sink()).is_err());
    }

    #[test]
    fn rejects_unsorted_truncated_or_nonnormalized_rows() {
        for data in [
            &b"0.0.0.0 z.test\n0.0.0.0 a.test\n"[..],
            b"0.0.0.0 a.test",
            b"0.0.0.0 A.test\n",
            b"127.0.0.1 a.test\n",
            b"0.0.0.0 a.test b.test\n",
            b"\n",
        ] {
            assert!(merge_sorted(vec![Cursor::new(data)], io::sink()).is_err());
        }
        assert!(merge_sorted(vec![Cursor::new(vec![b'a'; MAX_ROW + 1])], io::sink()).is_err());
    }
    #[test]
    fn source_exhaustion_retains_the_last_row_for_deduplication() {
        let data: [&[u8]; 4] = [
            b"0.0.0.0 a.test\n",
            b"0.0.0.0 a.test\n0.0.0.0 a.test\n0.0.0.0 z.test\n",
            b"0.0.0.0 b.test\n0.0.0.0 z.test\n",
            b"0.0.0.0 z.test\n",
        ];
        let mut out = Vec::new();
        let count = merge_sorted(data.map(Cursor::new).to_vec(), &mut out).unwrap();
        assert_eq!(count, 3);
        assert_eq!(out, b"0.0.0.0 a.test\n0.0.0.0 b.test\n0.0.0.0 z.test\n");
    }

    #[test]
    fn validates_the_next_row_before_emitting_the_current_row() {
        let input: &[u8] = b"0.0.0.0 a.test\n0.0.0.0 c.test\n0.0.0.0 b.test\n";
        let mut partial = Vec::new();
        let error = merge_sorted(vec![Cursor::new(input)], &mut partial).unwrap_err();
        assert_eq!(error.to_string(), "source rows are not sorted");
        assert_eq!(partial, b"0.0.0.0 a.test\n");
    }
}
