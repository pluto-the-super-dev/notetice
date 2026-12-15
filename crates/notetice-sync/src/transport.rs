//! The transport abstraction: how a device exchanges sync files with the others.
//!
//! The trait is synchronous (ADR 0003). The engine runs on a background thread, so a transport
//! that talks to the network can block inside its own implementation.

use std::collections::HashMap;

use uuid::Uuid;

use crate::Result;
use crate::format::{FileKind, Record};

/// One file written by another device, already validated.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IncomingBatch {
    /// Device that wrote the file.
    pub source_device: Uuid,
    /// The file's sequence number; becomes the new cursor for that device once applied.
    pub seq: u64,
    /// Update or snapshot.
    pub kind: FileKind,
    /// The records, in file order.
    pub records: Vec<Record>,
}

/// A file that could not be read this cycle. Reading that device stopped at it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Issue {
    /// Device whose folder has the problem.
    pub device: Uuid,
    /// Sequence number of the offending file, when known.
    pub seq: Option<u64>,
    /// Human-readable reason.
    pub error: String,
}

/// Result of [`SyncTransport::pull`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Pull {
    /// New files, grouped by device and ordered by `seq` within each device.
    pub batches: Vec<IncomingBatch>,
    /// Devices whose reading stopped early. Most clear up on their own once the file finishes
    /// syncing, so the engine retries them next cycle.
    pub issues: Vec<Issue>,
}

/// Moves sync files between this device and the others.
pub trait SyncTransport: Send + Sync {
    /// Writes the next update file of this device. `seq` comes from the engine's
    /// `sync_out_state`, so it never repeats even if the folder was emptied.
    ///
    /// # Errors
    /// [`crate::Error::SeqTaken`] if this device already has a file with this or a higher `seq`
    /// (the engine then continues from the highest one plus one), [`crate::Error::FolderUnavailable`], or an I/O error.
    fn push(&self, workspace: Uuid, seq: u64, records: &[Record]) -> Result<()>;

    /// Reads files of the other devices newer than `cursors` (device to last applied `seq`; a
    /// missing device starts from zero).
    ///
    /// A file that fails validation stops reading that device for this call (its `seq` is never
    /// skipped) and is reported in [`Pull::issues`].
    ///
    /// # Errors
    /// [`crate::Error::FolderUnavailable`] or an I/O error on the workspace folder itself.
    fn pull(&self, workspace: Uuid, cursors: &HashMap<Uuid, u64>) -> Result<Pull>;

    /// Writes a snapshot of the full state at `seq`, then deletes this device's older files.
    /// Never touches another device's files.
    ///
    /// # Errors
    /// As [`SyncTransport::push`].
    fn compact(&self, workspace: Uuid, seq: u64, snapshot: &[Record]) -> Result<()>;
}
