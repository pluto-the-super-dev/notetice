//! Fractional index keys for manual ordering of folders and notes.
//!
//! A key is a non-empty string of base-62 digits (`0-9A-Za-z`, in ASCII order) read as the
//! fraction `0.d1d2d3…`, so plain string comparison orders keys. Keys never end in `0`, which
//! guarantees there is always room for a key between any two distinct keys. Inserting between
//! neighbours only writes the moved item's key, so concurrent moves on two devices merge cleanly;
//! equal keys (two devices inserting at the same spot) are tie-broken by ID when sorting.

const DIGITS: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE: usize = DIGITS.len();

fn digit_value(c: u8) -> Option<usize> {
    DIGITS.iter().position(|&d| d == c)
}

/// Whether `key` is a well-formed order key (keys written by other clients may not be).
#[must_use]
pub fn is_valid(key: &str) -> bool {
    !key.is_empty() && !key.ends_with('0') && key.bytes().all(|c| digit_value(c).is_some())
}

/// Digits strictly between `a` and `b` (`b = None` means 1.0). Requires `a < b`.
fn midpoint(a: &[u8], b: Option<&[u8]>) -> Vec<u8> {
    if let Some(b) = b {
        // Skip the common prefix (`a` is padded with zeros).
        let n = b
            .iter()
            .enumerate()
            .take_while(|&(i, &c)| a.get(i).copied().unwrap_or(b'0') == c)
            .count();
        if n > 0 {
            let mut out = b[..n].to_vec();
            out.extend(midpoint(a.get(n..).unwrap_or(&[]), Some(&b[n..])));
            return out;
        }
    }
    let da = a.first().and_then(|&c| digit_value(c)).unwrap_or(0);
    let db = b
        .and_then(|b| b.first())
        .and_then(|&c| digit_value(c))
        .unwrap_or(BASE);
    if db.saturating_sub(da) > 1 {
        return vec![DIGITS[(da + db) / 2]];
    }
    match b {
        // `b` has more digits: its first digit alone is already between `a` and `b`.
        Some(b) if b.len() > 1 => vec![b[0]],
        _ => {
            let mut out = vec![DIGITS[da]];
            out.extend(midpoint(a.get(1..).unwrap_or(&[]), None));
            out
        }
    }
}

/// Returns a key strictly between `a` and `b`. `None` means "no neighbour on that side".
///
/// Invalid keys are ignored; if `a >= b` the result is placed after `a`.
#[must_use]
pub fn key_between(a: Option<&str>, b: Option<&str>) -> String {
    let a = a.filter(|k| is_valid(k));
    let b = b
        .filter(|k| is_valid(k))
        .filter(|b| a.is_none_or(|a| a < *b));
    let digits = midpoint(a.unwrap_or("").as_bytes(), b.map(str::as_bytes));
    // Only ASCII digits are ever produced.
    String::from_utf8(digits).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_key_is_the_middle() {
        assert_eq!(key_between(None, None), "V");
    }

    #[test]
    fn keys_sort_between_neighbours() {
        let cases = [
            (None, Some("V")),
            (Some("V"), None),
            (Some("V"), Some("W")),
            (Some("a"), Some("a1")),
            (Some("zz"), None),
            (None, Some("01")),
            (Some("A"), Some("B")),
            (Some("Az"), Some("B")),
        ];
        for (a, b) in cases {
            let k = key_between(a, b);
            assert!(is_valid(&k), "{k:?} invalid for {a:?}..{b:?}");
            if let Some(a) = a {
                assert!(a < k.as_str(), "{a} < {k}");
            }
            if let Some(b) = b {
                assert!(k.as_str() < b, "{k} < {b}");
            }
        }
    }

    #[test]
    fn repeated_inserts_at_the_same_spot_stay_ordered() {
        // Always insert right after "V": keys shrink towards "V" but never collide.
        let mut upper: Option<String> = None;
        for _ in 0..200 {
            let k = key_between(Some("V"), upper.as_deref());
            assert!("V" < k.as_str());
            if let Some(u) = &upper {
                assert!(k < *u);
            }
            upper = Some(k);
        }
        // Always insert at the front.
        let mut first = key_between(None, None);
        for _ in 0..200 {
            let k = key_between(None, Some(&first));
            assert!(k < first && is_valid(&k));
            first = k;
        }
    }

    #[test]
    fn bad_neighbours_are_tolerated() {
        assert!(key_between(Some("b"), Some("a")).as_str() > "b");
        assert!(key_between(Some("!!"), None) == "V");
        assert!(key_between(Some("V0"), None) == "V");
    }
}
