//! The `.ntc` sync file format, version 1. The public spec is `docs/sync-format.md`.
//!
//! All integers are little-endian. A file is a 40-byte header, `record_count` records, and a
//! 32-byte footer holding `blake3(header ‖ records)`.

use notetice_core::DocKind;
use uuid::Uuid;

use crate::{Error, Result};

/// First four bytes of every `.ntc` file.
pub const MAGIC: [u8; 4] = *b"NTCE";
/// The format version this build reads and writes.
pub const VERSION: u16 = 1;
/// Size of the header in bytes.
pub const HEADER_LEN: usize = 40;
/// Size of the footer (blake3 digest) in bytes.
pub const FOOTER_LEN: usize = 32;
/// Size of a record before its payload: `doc_id` (16) + `doc_kind` (1) + `payload_len` (4).
pub const RECORD_HEAD_LEN: usize = 21;

/// Whether a file holds incremental updates or the full state of every document.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileKind {
    /// `upd-<seq>.ntc`: updates since the previous file.
    Update,
    /// `snap-<seq>.ntc`: the full state of all documents, replacing older files.
    Snapshot,
}

impl FileKind {
    fn prefix(self) -> &'static str {
        match self {
            Self::Update => "upd",
            Self::Snapshot => "snap",
        }
    }
}

/// One document's update (or full state, in a snapshot).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Record {
    /// Document the payload belongs to.
    pub doc_id: Uuid,
    /// Meta or note document.
    pub doc_kind: DocKind,
    /// yrs update, encoding v1.
    pub payload: Vec<u8>,
}

/// A decoded `.ntc` file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtcFile {
    /// Device that wrote the file.
    pub device_id: Uuid,
    /// Sequence number; equals the number in the file name.
    pub seq: u64,
    /// Update or snapshot.
    pub kind: FileKind,
    /// The records, in file order.
    pub records: Vec<Record>,
}

/// Serializes a file.
///
/// # Errors
/// Fails if a payload or the record count does not fit in 32 bits.
pub fn encode(file: &NtcFile) -> Result<Vec<u8>> {
    let count = u32::try_from(file.records.len()).map_err(|_| Error::TooLarge)?;
    let body: usize = file
        .records
        .iter()
        .map(|r| RECORD_HEAD_LEN + r.payload.len())
        .sum();
    let mut out = Vec::with_capacity(HEADER_LEN + body + FOOTER_LEN);
    out.extend_from_slice(&MAGIC);
    out.extend_from_slice(&VERSION.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // flags: no encryption, no compression in v1
    out.extend_from_slice(file.device_id.as_bytes());
    out.extend_from_slice(&file.seq.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.push(match file.kind {
        FileKind::Update => 0,
        FileKind::Snapshot => 1,
    });
    out.extend_from_slice(&[0; 3]); // reserved
    for r in &file.records {
        let len = u32::try_from(r.payload.len()).map_err(|_| Error::TooLarge)?;
        out.extend_from_slice(r.doc_id.as_bytes());
        out.push(u8::try_from(r.doc_kind.as_i64()).map_err(|_| Error::TooLarge)?);
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&r.payload);
    }
    let digest = blake3::hash(&out);
    out.extend_from_slice(digest.as_bytes());
    Ok(out)
}

/// Parses and validates a file.
///
/// Checks, in order: length, magic, version, flags, checksum, then the record structure. A file
/// that fails is usually one that has not finished syncing; callers retry later.
///
/// # Errors
/// [`Error::Truncated`], [`Error::BadMagic`], [`Error::UnsupportedVersion`],
/// [`Error::UnsupportedFlags`], [`Error::Checksum`] or [`Error::Malformed`].
pub fn decode(bytes: &[u8]) -> Result<NtcFile> {
    if bytes.len() < HEADER_LEN + FOOTER_LEN {
        return Err(Error::Truncated);
    }
    if bytes[0..4] != MAGIC {
        return Err(Error::BadMagic);
    }
    let version = u16::from_le_bytes([bytes[4], bytes[5]]);
    if version != VERSION {
        return Err(Error::UnsupportedVersion(version));
    }
    let flags = u16::from_le_bytes([bytes[6], bytes[7]]);
    if flags != 0 {
        return Err(Error::UnsupportedFlags(flags));
    }
    let (signed, footer) = bytes.split_at(bytes.len() - FOOTER_LEN);
    if blake3::hash(signed).as_bytes() != footer {
        return Err(Error::Checksum);
    }

    let device_id = uuid_at(bytes, 8)?;
    let seq = u64::from_le_bytes(array_at(bytes, 24)?);
    let count = u32::from_le_bytes(array_at(bytes, 32)?);
    let kind = match bytes[36] {
        0 => FileKind::Update,
        1 => FileKind::Snapshot,
        _ => return Err(Error::Malformed("unknown file kind")),
    };

    let mut rest = &signed[HEADER_LEN..];
    // Never trust `count` for allocation: cap it by what the bytes could possibly hold.
    let mut records = Vec::with_capacity((count as usize).min(rest.len() / RECORD_HEAD_LEN));
    for _ in 0..count {
        if rest.len() < RECORD_HEAD_LEN {
            return Err(Error::Malformed("record header cut off"));
        }
        let doc_id = uuid_at(rest, 0)?;
        let doc_kind = DocKind::from_i64(i64::from(rest[16]))
            .map_err(|_| Error::Malformed("unknown document kind"))?;
        let len = u32::from_le_bytes(array_at(rest, 17)?) as usize;
        let end = RECORD_HEAD_LEN
            .checked_add(len)
            .filter(|end| *end <= rest.len())
            .ok_or(Error::Malformed("record payload cut off"))?;
        records.push(Record {
            doc_id,
            doc_kind,
            payload: rest[RECORD_HEAD_LEN..end].to_vec(),
        });
        rest = &rest[end..];
    }
    if !rest.is_empty() {
        return Err(Error::Malformed("bytes after the last record"));
    }
    Ok(NtcFile {
        device_id,
        seq,
        kind,
        records,
    })
}

/// The file name for a sequence number, e.g. `upd-000000000043.ntc`.
///
/// shortcut: a seq above 999_999_999_999 yields a 13-digit name that `parse_file_name` rejects;
/// at one file per second that takes 31,000 years, so there is no guard.
#[must_use]
pub fn file_name(kind: FileKind, seq: u64) -> String {
    format!("{}-{seq:012}.ntc", kind.prefix())
}

/// Parses `upd-<12 digits>.ntc` or `snap-<12 digits>.ntc`; anything else is not ours.
///
/// That rejects `.tmp` files, "conflicted copy" duplicates, and cloud placeholders such as
/// `.icloud`, so readers skip them without special cases.
#[must_use]
pub fn parse_file_name(name: &str) -> Option<(FileKind, u64)> {
    let stem = name.strip_suffix(".ntc")?;
    let (kind, digits) = if let Some(d) = stem.strip_prefix("upd-") {
        (FileKind::Update, d)
    } else {
        (FileKind::Snapshot, stem.strip_prefix("snap-")?)
    };
    if digits.len() != 12 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((kind, digits.parse().ok()?))
}

fn array_at<const N: usize>(bytes: &[u8], at: usize) -> Result<[u8; N]> {
    bytes
        .get(at..at + N)
        .and_then(|s| s.try_into().ok())
        .ok_or(Error::Truncated)
}

fn uuid_at(bytes: &[u8], at: usize) -> Result<Uuid> {
    Ok(Uuid::from_bytes(array_at(bytes, at)?))
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    fn sample() -> NtcFile {
        NtcFile {
            device_id: Uuid::now_v7(),
            seq: 43,
            kind: FileKind::Update,
            records: vec![
                Record {
                    doc_id: Uuid::now_v7(),
                    doc_kind: DocKind::Meta,
                    payload: vec![1, 2, 3],
                },
                Record {
                    doc_id: Uuid::now_v7(),
                    doc_kind: DocKind::Note,
                    payload: vec![],
                },
            ],
        }
    }

    fn arb_file() -> impl Strategy<Value = NtcFile> {
        let record = (
            any::<u128>(),
            any::<bool>(),
            proptest::collection::vec(any::<u8>(), 0..64),
        )
            .prop_map(|(id, meta, payload)| Record {
                doc_id: Uuid::from_u128(id),
                doc_kind: if meta { DocKind::Meta } else { DocKind::Note },
                payload,
            });
        (
            any::<u128>(),
            any::<u64>(),
            any::<bool>(),
            proptest::collection::vec(record, 0..8),
        )
            .prop_map(|(device, seq, snap, records)| NtcFile {
                device_id: Uuid::from_u128(device),
                seq,
                kind: if snap {
                    FileKind::Snapshot
                } else {
                    FileKind::Update
                },
                records,
            })
    }

    proptest! {
        #[test]
        fn roundtrips(file in arb_file()) {
            prop_assert_eq!(decode(&encode(&file).unwrap()).unwrap(), file);
        }

        #[test]
        fn decode_never_panics(bytes in proptest::collection::vec(any::<u8>(), 0..256)) {
            let _ = decode(&bytes);
        }
    }

    #[test]
    fn header_is_40_bytes_and_layout_matches_the_spec() {
        let file = NtcFile {
            records: vec![],
            ..sample()
        };
        let bytes = encode(&file).unwrap();
        assert_eq!(bytes.len(), HEADER_LEN + FOOTER_LEN);
        assert_eq!(&bytes[0..4], b"NTCE");
        assert_eq!(&bytes[4..6], &1u16.to_le_bytes());
        assert_eq!(&bytes[8..24], file.device_id.as_bytes());
        assert_eq!(&bytes[24..32], &43u64.to_le_bytes());
        assert_eq!(bytes[36], 0);
    }

    #[test]
    fn every_truncation_is_rejected() {
        let bytes = encode(&sample()).unwrap();
        for len in 0..bytes.len() {
            assert!(decode(&bytes[..len]).is_err(), "prefix of {len} bytes");
        }
    }

    #[test]
    fn any_flipped_byte_is_rejected() {
        let bytes = encode(&sample()).unwrap();
        for i in 0..bytes.len() {
            let mut bad = bytes.clone();
            bad[i] ^= 0x01;
            assert!(decode(&bad).is_err(), "flip at {i}");
        }
    }

    #[test]
    fn bad_magic_checksum_and_version_report_their_own_error() {
        let bytes = encode(&sample()).unwrap();

        let mut bad = bytes.clone();
        bad[0] = b'X';
        assert!(matches!(decode(&bad), Err(Error::BadMagic)));

        let mut bad = bytes.clone();
        bad[HEADER_LEN] ^= 1;
        assert!(matches!(decode(&bad), Err(Error::Checksum)));

        // A newer version is reported as such even though its checksum may not match ours.
        let mut bad = bytes.clone();
        bad[4] = 2;
        assert!(matches!(decode(&bad), Err(Error::UnsupportedVersion(2))));

        let mut bad = bytes;
        bad[6] = 1; // encrypted
        assert!(matches!(decode(&bad), Err(Error::UnsupportedFlags(1))));
    }

    #[test]
    fn a_huge_record_count_does_not_allocate_or_panic() {
        let mut bytes = encode(&NtcFile {
            records: vec![],
            ..sample()
        })
        .unwrap();
        bytes[32..36].copy_from_slice(&u32::MAX.to_le_bytes());
        // Re-seal so only the structure check can catch it.
        let n = bytes.len() - FOOTER_LEN;
        let digest = blake3::hash(&bytes[..n]);
        bytes[n..].copy_from_slice(digest.as_bytes());
        assert!(matches!(decode(&bytes), Err(Error::Malformed(_))));
    }

    #[test]
    fn file_names() {
        assert_eq!(file_name(FileKind::Update, 43), "upd-000000000043.ntc");
        assert_eq!(file_name(FileKind::Snapshot, 7), "snap-000000000007.ntc");
        assert_eq!(
            parse_file_name("upd-000000000043.ntc"),
            Some((FileKind::Update, 43))
        );
        assert_eq!(
            parse_file_name("snap-000000000042.ntc"),
            Some((FileKind::Snapshot, 42))
        );
        for not_ours in [
            "upd-000000000043.ntc.tmp",
            "upd-000000000043 (conflicted copy).ntc",
            "upd-000000000043 2.ntc",
            ".upd-000000000043.ntc.icloud",
            "upd-43.ntc",
            "upd-0000000000430.ntc",
            "upd-00000000004a.ntc",
            "upd-+00000000043.ntc",
            "device.json",
            "",
        ] {
            assert_eq!(parse_file_name(not_ours), None, "{not_ours}");
        }
    }
}
