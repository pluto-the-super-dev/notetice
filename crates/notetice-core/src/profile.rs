//! The local user: a stable ID and the name other people see on their notes and comments.

use serde::Serialize;
use uuid::Uuid;

use crate::db::{Store, USER_NAME_KEY};
use crate::error::{Error, Result};
use crate::ids::now_ms;
use crate::meta::{self, Member};

/// Longest accepted display name, in characters.
const MAX_NAME_CHARS: usize = 80;

/// The person using this database.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    /// User ID (UUIDv7), created on first open.
    pub user_id: Uuid,
    /// Display name; `None` until the user has chosen one.
    pub name: Option<String>,
}

impl Store {
    /// The local user.
    ///
    /// # Errors
    /// Fails on a database error.
    pub fn profile(&self) -> Result<Profile> {
        Ok(Profile {
            user_id: self.user_id(),
            name: self
                .get_setting(USER_NAME_KEY)?
                .filter(|n| !n.trim().is_empty()),
        })
    }

    /// Sets the local user's name and records it as a member of every workspace.
    ///
    /// # Errors
    /// Fails with [`Error::InvalidInput`] for an empty or overly long name, or on a database
    /// error.
    pub fn set_user_name(&mut self, name: &str) -> Result<Profile> {
        let name = name.trim();
        if name.is_empty() {
            return Err(Error::InvalidInput("the name is empty".to_owned()));
        }
        if name.chars().count() > MAX_NAME_CHARS {
            return Err(Error::InvalidInput(format!(
                "the name is longer than {MAX_NAME_CHARS} characters"
            )));
        }
        let workspaces = self.list_workspaces()?;
        let client_id = self.client_id();
        let user_id = self.user_id();
        let now = now_ms();
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            rusqlite::params![USER_NAME_KEY, name],
        )?;
        for ws in workspaces {
            meta::mutate(&tx, client_id, ws.id, |txn, m| {
                meta::set_member(txn, m, user_id, name, now);
                Ok(((), vec![]))
            })?;
        }
        tx.commit()?;
        self.profile()
    }

    /// People who have written in a workspace, sorted by name.
    ///
    /// # Errors
    /// Fails if the workspace does not exist.
    pub fn list_members(&self, workspace_id: Uuid) -> Result<Vec<Member>> {
        let m = meta::load(&self.conn, self.client_id(), workspace_id)?;
        let owner = meta::owner(&m).unwrap_or_else(|| self.user_id());
        let mut members = meta::members(&m);
        for member in &mut members {
            member.is_owner = member.id == owner;
        }
        Ok(members)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn naming_records_membership_in_every_workspace() {
        let mut store = Store::open_in_memory().unwrap();
        let a = store.create_workspace("A").unwrap().id;
        assert_eq!(store.profile().unwrap().name, None);
        assert!(store.list_members(a).unwrap().is_empty());

        let profile = store.set_user_name("  Ari  ").unwrap();
        assert_eq!(profile.name.as_deref(), Some("Ari"));
        assert_eq!(profile.user_id, store.user_id());
        let members = store.list_members(a).unwrap();
        assert_eq!(
            members,
            vec![Member {
                id: store.user_id(),
                name: "Ari".to_owned(),
                is_owner: true,
            }]
        );

        // Workspaces created later get the member too.
        let b = store.create_workspace("B").unwrap().id;
        assert_eq!(store.list_members(b).unwrap().len(), 1);

        store.set_user_name("Ari S").unwrap();
        assert_eq!(store.list_members(a).unwrap()[0].name, "Ari S");
    }

    #[test]
    fn bad_names_are_refused() {
        let mut store = Store::open_in_memory().unwrap();
        assert!(matches!(
            store.set_user_name("   "),
            Err(Error::InvalidInput(_))
        ));
        let long = "x".repeat(MAX_NAME_CHARS + 1);
        assert!(matches!(
            store.set_user_name(&long),
            Err(Error::InvalidInput(_))
        ));
    }

    #[test]
    fn notes_record_their_author() {
        let mut store = Store::open_in_memory().unwrap();
        let ws = store.create_workspace("A").unwrap().id;
        let note = store.create_note(ws, None, false).unwrap();
        assert_eq!(note.created_by, Some(store.user_id()));
        let copy = store.duplicate_note(note.id, None).unwrap();
        assert_eq!(copy.created_by, Some(store.user_id()));
    }
}
