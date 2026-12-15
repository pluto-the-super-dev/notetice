//! [`FolderTransport`]: sync through a shared folder (Dropbox, Drive, iCloud, Syncthing, ...).
//!
//! Layout (DESIGN 7.2): `<base>/notetice/<workspace_id>/devices/<device_id>/`. A device writes
//! only inside its own `devices/<device_id>/` folder and never touches another's.

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::format::{self, FileKind, NtcFile, Record};
use crate::transport::{IncomingBatch, Issue, Pull, SyncTransport};
use crate::{Error, Result};

/// Name of the folder inside the user's sync folder that holds every workspace.
const ROOT_DIR: &str = "notetice";
const WORKSPACE_FILE: &str = "workspace.json";
const DEVICE_FILE: &str = "device.json";

/// What this device tells the others about itself (`device.json`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceInfo {
    /// Display name, e.g. "MacBook Andi".
    pub name: String,
    /// `macos`, `windows`, ...
    pub platform: String,
    /// App version that last wrote the file.
    pub app_version: String,
}

#[derive(Serialize, Deserialize)]
struct DeviceFile {
    device_id: Uuid,
    #[serde(flatten)]
    info: DeviceInfo,
}

#[derive(Serialize, Deserialize)]
struct WorkspaceFile {
    format: String,
    format_version: u32,
    workspace_id: Uuid,
    created_at: i64,
    created_by_device: Uuid,
}

/// Sync through a folder shared by the devices of a workspace.
#[derive(Debug, Clone)]
pub struct FolderTransport {
    base: PathBuf,
    device_id: Uuid,
}

impl FolderTransport {
    /// `base` is the folder the user picked; the transport works in `<base>/notetice/`.
    #[must_use]
    pub fn new(base: impl Into<PathBuf>, device_id: Uuid) -> Self {
        Self {
            base: base.into(),
            device_id,
        }
    }

    fn workspace_dir(&self, workspace: Uuid) -> PathBuf {
        self.base.join(ROOT_DIR).join(workspace.to_string())
    }

    fn devices_dir(&self, workspace: Uuid) -> PathBuf {
        self.workspace_dir(workspace).join("devices")
    }

    fn own_dir(&self, workspace: Uuid) -> PathBuf {
        self.devices_dir(workspace).join(self.device_id.to_string())
    }

    /// Fails unless this device's folder exists. Never creates folders: if the drive is not
    /// mounted, creating them would write into the mount point on the local disk.
    fn require_own_dir(&self, workspace: Uuid) -> Result<PathBuf> {
        let dir = self.own_dir(workspace);
        if dir.is_dir() {
            Ok(dir)
        } else {
            Err(Error::FolderUnavailable(dir.display().to_string()))
        }
    }

    /// Creates this device's folder and files for `workspace`, and `workspace.json` if it is not
    /// there yet. Safe to call again; it refreshes `device.json` only.
    ///
    /// # Errors
    /// [`Error::FolderUnavailable`] if the base folder is missing, [`Error::InvalidFolder`] if
    /// an existing `workspace.json` belongs to another workspace, or an I/O error.
    pub fn init_workspace(
        &self,
        workspace: Uuid,
        created_at: i64,
        info: &DeviceInfo,
    ) -> Result<()> {
        if !self.base.is_dir() {
            return Err(Error::FolderUnavailable(self.base.display().to_string()));
        }
        let own = self.own_dir(workspace);
        fs::create_dir_all(&own)?;

        let ws_file = self.workspace_dir(workspace).join(WORKSPACE_FILE);
        if ws_file.exists() {
            let existing: WorkspaceFile = serde_json::from_slice(&fs::read(&ws_file)?)?;
            if existing.workspace_id != workspace {
                return Err(Error::InvalidFolder(format!(
                    "{WORKSPACE_FILE} is for workspace {}",
                    existing.workspace_id
                )));
            }
        } else {
            let file = WorkspaceFile {
                format: "notetice-workspace".to_owned(),
                format_version: 1,
                workspace_id: workspace,
                created_at,
                created_by_device: self.device_id,
            };
            atomic_write(&ws_file, &serde_json::to_vec_pretty(&file)?)?;
        }

        let device = DeviceFile {
            device_id: self.device_id,
            info: info.clone(),
        };
        atomic_write(&own.join(DEVICE_FILE), &serde_json::to_vec_pretty(&device)?)?;
        Ok(())
    }

    fn write_new(
        &self,
        workspace: Uuid,
        kind: FileKind,
        seq: u64,
        records: &[Record],
    ) -> Result<()> {
        let own = self.require_own_dir(workspace)?;
        // `seq` must exceed every file this device already wrote, of either kind. A lower one
        // would be skipped by readers whose cursor has passed it, and a file is never replaced
        // because another device may already have read it. Only this device writes here
        // (single-instance), so check-then-rename cannot race.
        if list_files(&own)?
            .iter()
            .any(|(_, existing, _)| *existing >= seq)
        {
            return Err(Error::SeqTaken(seq));
        }
        let path = own.join(format::file_name(kind, seq));
        let bytes = format::encode(&NtcFile {
            device_id: self.device_id,
            seq,
            kind,
            records: records.to_vec(),
        })?;
        atomic_write(&path, &bytes)
    }
}

impl SyncTransport for FolderTransport {
    fn push(&self, workspace: Uuid, seq: u64, records: &[Record]) -> Result<()> {
        self.write_new(workspace, FileKind::Update, seq, records)
    }

    fn pull(&self, workspace: Uuid, cursors: &HashMap<Uuid, u64>) -> Result<Pull> {
        let devices = self.devices_dir(workspace);
        if !devices.is_dir() {
            return Err(Error::FolderUnavailable(devices.display().to_string()));
        }
        let mut dirs: Vec<(Uuid, PathBuf)> = Vec::new();
        for entry in fs::read_dir(&devices)? {
            let entry = entry?;
            let Some(id) = entry
                .file_name()
                .to_str()
                .and_then(|n| Uuid::parse_str(n).ok())
            else {
                continue;
            };
            if id != self.device_id && entry.path().is_dir() {
                dirs.push((id, entry.path()));
            }
        }
        dirs.sort();

        let mut pull = Pull::default();
        for (device, dir) in dirs {
            let cursor = cursors.get(&device).copied().unwrap_or(0);
            if let Err(e) = read_device(device, &dir, cursor, &mut pull.batches) {
                pull.issues.push(e);
            }
        }
        Ok(pull)
    }

    fn compact(&self, workspace: Uuid, seq: u64, snapshot: &[Record]) -> Result<()> {
        self.write_new(workspace, FileKind::Snapshot, seq, snapshot)?;
        // The snapshot is on disk, so older files are redundant. Only our own are removed.
        for (_, old, path) in list_files(&self.own_dir(workspace))? {
            if old < seq {
                match fs::remove_file(path) {
                    Ok(()) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e.into()),
                }
            }
        }
        Ok(())
    }
}

/// Appends the batches of one device newer than `cursor`. On a bad file it returns an [`Issue`]
/// and the batches read so far stay in `out`: reading stops there, so no `seq` is ever skipped.
fn read_device(
    device: Uuid,
    dir: &Path,
    cursor: u64,
    out: &mut Vec<IncomingBatch>,
) -> std::result::Result<(), Issue> {
    let issue = |seq: Option<u64>, e: &dyn std::fmt::Display| Issue {
        device,
        seq,
        error: e.to_string(),
    };
    let files: Vec<_> = list_files(dir)
        .map_err(|e| issue(None, &e))?
        .into_iter()
        .filter(|(_, seq, _)| *seq > cursor)
        .collect();

    // A snapshot holds everything older, so start from the newest one. If it is unreadable we
    // must stop: applying later updates before it would lose what only the snapshot contains.
    let mut floor = cursor;
    if let Some((_, seq, path)) = files.iter().rfind(|(k, _, _)| *k == FileKind::Snapshot) {
        out.push(load(device, path, FileKind::Snapshot, *seq).map_err(|e| issue(Some(*seq), &e))?);
        floor = *seq;
    }
    for (kind, seq, path) in &files {
        if *kind == FileKind::Update && *seq > floor {
            out.push(load(device, path, *kind, *seq).map_err(|e| issue(Some(*seq), &e))?);
        }
    }
    Ok(())
}

fn load(device: Uuid, path: &Path, kind: FileKind, seq: u64) -> Result<IncomingBatch> {
    let file = format::decode(&fs::read(path)?)?;
    if file.device_id != device {
        return Err(Error::Malformed("file is in another device's folder"));
    }
    if file.seq != seq || file.kind != kind {
        return Err(Error::Malformed("file name does not match its header"));
    }
    Ok(IncomingBatch {
        source_device: device,
        seq,
        kind,
        records: file.records,
    })
}

/// Our own `upd-`/`snap-` files in `dir`, ordered by `seq`. Other names are ignored.
fn list_files(dir: &Path) -> Result<Vec<(FileKind, u64, PathBuf)>> {
    let mut files = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if let Some((kind, seq)) = entry.file_name().to_str().and_then(format::parse_file_name) {
            files.push((kind, seq, entry.path()));
        }
    }
    files.sort_by_key(|(_, seq, _)| *seq);
    Ok(files)
}

/// Writes `<path>.tmp`, fsyncs it, then renames it over `path`, so a reader never sees a
/// half-written file under the final name.
fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut tmp_name = path.as_os_str().to_owned();
    tmp_name.push(".tmp");
    let tmp = PathBuf::from(tmp_name);
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    fs::rename(&tmp, path)?;
    Ok(())
}
