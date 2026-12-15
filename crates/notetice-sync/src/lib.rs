//! Sync engine for note-tice!: outbox, cursors, and pluggable transports.
//!
//! This crate must not depend on Tauri so it can be tested on its own.

pub mod folder;
pub mod format;
pub mod transport;

/// Errors produced by `notetice-sync`.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// The file is shorter than its header, footer, or records say; usually still syncing.
    #[error("sync file is truncated")]
    Truncated,
    /// The file does not start with the `NTCE` magic.
    #[error("not a note-tice! sync file")]
    BadMagic,
    /// The file was written by a newer version of the format.
    #[error("sync file format version {0} is newer than this app supports; update the app")]
    UnsupportedVersion(u16),
    /// The file uses flags this build cannot handle (encryption or compression).
    #[error("sync file uses unsupported flags {0:#06x}")]
    UnsupportedFlags(u16),
    /// The footer does not match the contents; usually still syncing.
    #[error("sync file checksum mismatch")]
    Checksum,
    /// The checksum is valid but the contents are not a well-formed file.
    #[error("malformed sync file: {0}")]
    Malformed(&'static str),
    /// A payload or the record count does not fit the format's 32-bit fields.
    #[error("too much data for one sync file")]
    TooLarge,
    /// The sync folder or this device's folder in it is missing (drive unplugged, folder moved).
    #[error("sync folder is not available: {0}")]
    FolderUnavailable(String),
    /// This device already wrote a file with this or a higher sequence number; the number must
    /// grow and files are never overwritten.
    #[error("sync file {0} is not newer than this device's existing files")]
    SeqTaken(u64),
    /// `workspace.json` or `device.json` is missing, unreadable, or for another workspace.
    #[error("invalid sync folder: {0}")]
    InvalidFolder(String),
    /// Reading or writing the sync folder failed.
    #[error(transparent)]
    Io(#[from] std::io::Error),
    /// A JSON file in the sync folder could not be (de)serialized.
    #[error(transparent)]
    Json(#[from] serde_json::Error),
}

/// Convenience result type for `notetice-sync`.
pub type Result<T> = std::result::Result<T, Error>;

/// Version of the core crate this sync engine was built against.
pub const CORE_VERSION: &str = notetice_core::VERSION;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_against_core() {
        assert_eq!(CORE_VERSION, env!("CARGO_PKG_VERSION"));
    }
}
