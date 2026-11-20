//! Core of note-tice!: data model, local SQLite storage, and CRDT documents.
//!
//! This crate must not depend on Tauri so it can be tested on its own.

pub mod attachments;
pub mod backup;
pub mod comments;
pub mod db;
pub mod docs;
pub mod error;
pub mod export;
pub mod ids;
mod index;
pub mod meta;
pub mod notes;
pub mod order;
pub mod profile;
pub mod search;

pub use attachments::Attachment;
pub use comments::{CommentRef, InboxItem, ThreadKind};
pub use db::Store;
pub use docs::DocKind;
pub use error::{Error, Result};
pub use meta::{Folder, Member, NoteMeta, NotePatch, Position, Workspace};
pub use notes::NoteFilter;
pub use profile::Profile;
pub use search::SearchHit;

/// Version of this crate, as declared in `Cargo.toml`.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_is_set() {
        assert!(!VERSION.is_empty());
    }
}
