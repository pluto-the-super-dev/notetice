//! `FolderTransport` against a real temp folder, with two devices sharing it.
#![allow(clippy::unwrap_used)]

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

use notetice_core::DocKind;
use notetice_sync::Error;
use notetice_sync::folder::{DeviceInfo, FolderTransport};
use notetice_sync::format::{FileKind, Record, file_name};
use notetice_sync::transport::{IncomingBatch, SyncTransport};
use tempfile::TempDir;
use uuid::Uuid;

struct Pair {
    dir: TempDir,
    ws: Uuid,
    a: FolderTransport,
    b: FolderTransport,
    a_id: Uuid,
    b_id: Uuid,
}

fn info(name: &str) -> DeviceInfo {
    DeviceInfo {
        name: name.to_owned(),
        platform: "test".to_owned(),
        app_version: "0.0.0".to_owned(),
    }
}

fn pair() -> Pair {
    let dir = TempDir::new().unwrap();
    let (ws, a_id, b_id) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let a = FolderTransport::new(dir.path(), a_id);
    let b = FolderTransport::new(dir.path(), b_id);
    a.init_workspace(ws, 1, &info("A")).unwrap();
    b.init_workspace(ws, 2, &info("B")).unwrap();
    Pair {
        dir,
        ws,
        a,
        b,
        a_id,
        b_id,
    }
}

fn rec(n: u8) -> Vec<Record> {
    vec![Record {
        doc_id: Uuid::from_u128(u128::from(n)),
        doc_kind: DocKind::Note,
        payload: vec![n],
    }]
}

fn devices_dir(p: &Pair) -> PathBuf {
    p.dir
        .path()
        .join("notetice")
        .join(p.ws.to_string())
        .join("devices")
}

fn dev_dir(p: &Pair, id: Uuid) -> PathBuf {
    devices_dir(p).join(id.to_string())
}

fn seqs(batches: &[IncomingBatch]) -> Vec<u64> {
    batches.iter().map(|b| b.seq).collect()
}

fn tree(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    fs::read_dir(dir)
        .unwrap()
        .map(|e| {
            let e = e.unwrap();
            (
                e.file_name().to_string_lossy().into_owned(),
                fs::read(e.path()).unwrap(),
            )
        })
        .collect()
}

#[test]
fn a_pushes_and_b_pulls_only_what_is_past_its_cursor() {
    let p = pair();
    p.a.push(p.ws, 1, &rec(1)).unwrap();
    p.a.push(p.ws, 2, &rec(2)).unwrap();

    let all = p.b.pull(p.ws, &HashMap::new()).unwrap();
    assert_eq!(seqs(&all.batches), [1, 2]);
    assert_eq!(all.batches[0].source_device, p.a_id);
    assert_eq!(all.batches[1].records, rec(2));
    assert!(all.issues.is_empty());

    let newer = p.b.pull(p.ws, &HashMap::from([(p.a_id, 1)])).unwrap();
    assert_eq!(seqs(&newer.batches), [2]);
    let none = p.b.pull(p.ws, &HashMap::from([(p.a_id, 2)])).unwrap();
    assert!(none.batches.is_empty());
}

#[test]
fn a_device_does_not_pull_its_own_files() {
    let p = pair();
    p.a.push(p.ws, 1, &rec(1)).unwrap();
    assert!(p.a.pull(p.ws, &HashMap::new()).unwrap().batches.is_empty());
}

#[test]
fn a_device_never_writes_into_another_devices_folder() {
    let p = pair();
    p.a.push(p.ws, 1, &rec(1)).unwrap();
    let before = tree(&dev_dir(&p, p.a_id));

    p.b.push(p.ws, 1, &rec(2)).unwrap();
    p.b.pull(p.ws, &HashMap::new()).unwrap();
    p.b.compact(p.ws, 5, &rec(3)).unwrap();
    p.b.init_workspace(p.ws, 9, &info("B renamed")).unwrap();

    assert_eq!(tree(&dev_dir(&p, p.a_id)), before);
}

#[test]
fn compaction_leaves_a_gap_and_readers_cope() {
    let p = pair();
    for seq in 1..=3u8 {
        p.a.push(p.ws, u64::from(seq), &rec(seq)).unwrap();
    }
    p.a.compact(p.ws, 4, &rec(99)).unwrap();
    let names: Vec<_> = tree(&dev_dir(&p, p.a_id)).into_keys().collect();
    assert_eq!(names, ["device.json", "snap-000000000004.ntc"]);

    // B stopped at 2; seq 3 is gone, the snapshot covers it.
    let got = p.b.pull(p.ws, &HashMap::from([(p.a_id, 2)])).unwrap();
    assert_eq!(seqs(&got.batches), [4]);
    assert_eq!(got.batches[0].kind, FileKind::Snapshot);

    p.a.push(p.ws, 5, &rec(5)).unwrap();
    let got = p.b.pull(p.ws, &HashMap::from([(p.a_id, 4)])).unwrap();
    assert_eq!(seqs(&got.batches), [5]);
}

#[test]
fn a_snapshot_replaces_older_files_that_are_still_there() {
    let p = pair();
    p.a.push(p.ws, 1, &rec(1)).unwrap();
    p.a.push(p.ws, 2, &rec(2)).unwrap();
    // The snapshot has landed but the owner has not deleted its old files yet.
    let a_dir = dev_dir(&p, p.a_id);
    let before = tree(&a_dir);
    p.a.compact(p.ws, 3, &rec(9)).unwrap();
    for (name, bytes) in before {
        fs::write(a_dir.join(name), bytes).unwrap();
    }
    p.a.push(p.ws, 4, &rec(4)).unwrap();

    let got = p.b.pull(p.ws, &HashMap::new()).unwrap();
    assert_eq!(seqs(&got.batches), [3, 4]);
}

#[test]
fn files_that_are_not_ours_are_ignored() {
    let p = pair();
    p.a.push(p.ws, 1, &rec(1)).unwrap();
    let a_dir = dev_dir(&p, p.a_id);
    let good = fs::read(a_dir.join(file_name(FileKind::Update, 1))).unwrap();
    for name in [
        "upd-000000000002.ntc.tmp",
        "upd-000000000002 (conflicted copy).ntc",
        ".upd-000000000002.ntc.icloud",
        "notes.txt",
    ] {
        fs::write(a_dir.join(name), &good[..10]).unwrap();
    }
    fs::create_dir(devices_dir(&p).join("not-a-uuid")).unwrap();

    let got = p.b.pull(p.ws, &HashMap::new()).unwrap();
    assert_eq!(seqs(&got.batches), [1]);
    assert!(got.issues.is_empty());
}

#[test]
fn a_half_synced_file_stops_that_device_and_is_retried_later() {
    let p = pair();
    for seq in 1..=3u8 {
        p.a.push(p.ws, u64::from(seq), &rec(seq)).unwrap();
    }
    let second = dev_dir(&p, p.a_id).join(file_name(FileKind::Update, 2));
    let full = fs::read(&second).unwrap();
    fs::write(&second, &full[..full.len() - 5]).unwrap();

    let got = p.b.pull(p.ws, &HashMap::new()).unwrap();
    assert_eq!(
        seqs(&got.batches),
        [1],
        "seq 3 must not jump past the broken 2"
    );
    assert_eq!(got.issues.len(), 1);
    assert_eq!((got.issues[0].device, got.issues[0].seq), (p.a_id, Some(2)));

    fs::write(&second, &full).unwrap(); // the cloud finished syncing it
    let got = p.b.pull(p.ws, &HashMap::from([(p.a_id, 1)])).unwrap();
    assert_eq!(seqs(&got.batches), [2, 3]);
    assert!(got.issues.is_empty());
}

#[test]
fn an_unreadable_snapshot_blocks_later_updates() {
    let p = pair();
    p.a.push(p.ws, 1, &rec(1)).unwrap();
    p.a.compact(p.ws, 2, &rec(2)).unwrap();
    p.a.push(p.ws, 3, &rec(3)).unwrap();
    let snap = dev_dir(&p, p.a_id).join(file_name(FileKind::Snapshot, 2));
    let full = fs::read(&snap).unwrap();
    fs::write(&snap, &full[..20]).unwrap();

    let got = p.b.pull(p.ws, &HashMap::new()).unwrap();
    assert!(
        got.batches.is_empty(),
        "update 3 is meaningless without snapshot 2"
    );
    assert_eq!(got.issues[0].seq, Some(2));
}

#[test]
fn a_file_in_the_wrong_place_or_with_the_wrong_header_is_rejected() {
    let p = pair();
    p.a.push(p.ws, 1, &rec(1)).unwrap();
    let a_file = dev_dir(&p, p.a_id).join(file_name(FileKind::Update, 1));
    // Copied into B's folder: its header says it was written by A.
    fs::copy(
        &a_file,
        dev_dir(&p, p.b_id).join(file_name(FileKind::Update, 1)),
    )
    .unwrap();
    // Renamed in a third device's folder: the header says seq 1, the name says 7.
    let c_id = Uuid::now_v7();
    let c_dir = dev_dir(&p, c_id);
    fs::create_dir(&c_dir).unwrap();
    fs::copy(&a_file, c_dir.join(file_name(FileKind::Update, 7))).unwrap();

    let got = p.a.pull(p.ws, &HashMap::new()).unwrap();
    let devices: Vec<_> = got.issues.iter().map(|i| i.device).collect();
    assert!(devices.contains(&p.b_id) && devices.contains(&c_id));
    assert!(got.batches.is_empty());
}

#[test]
fn files_are_never_overwritten() {
    let p = pair();
    p.a.push(p.ws, 1, &rec(1)).unwrap();
    assert!(matches!(
        p.a.push(p.ws, 1, &rec(2)),
        Err(Error::SeqTaken(1))
    ));
    // `upd-` and `snap-` share one number space per device.
    assert!(matches!(
        p.a.compact(p.ws, 1, &rec(2)),
        Err(Error::SeqTaken(1))
    ));
    // A lower seq than an existing file would never be read by a device whose cursor passed it.
    p.a.push(p.ws, 5, &rec(5)).unwrap();
    assert!(matches!(
        p.a.push(p.ws, 3, &rec(3)),
        Err(Error::SeqTaken(3))
    ));
    let got = p.b.pull(p.ws, &HashMap::new()).unwrap();
    assert_eq!(got.batches[0].records, rec(1));
}

#[test]
fn a_missing_folder_is_unavailable_and_is_not_created() {
    let dir = TempDir::new().unwrap();
    let gone = dir.path().join("unmounted-drive");
    let (ws, id) = (Uuid::now_v7(), Uuid::now_v7());
    let t = FolderTransport::new(&gone, id);

    assert!(matches!(
        t.push(ws, 1, &rec(1)),
        Err(Error::FolderUnavailable(_))
    ));
    assert!(matches!(
        t.pull(ws, &HashMap::new()),
        Err(Error::FolderUnavailable(_))
    ));
    assert!(matches!(
        t.compact(ws, 2, &rec(1)),
        Err(Error::FolderUnavailable(_))
    ));
    assert!(matches!(
        t.init_workspace(ws, 1, &info("x")),
        Err(Error::FolderUnavailable(_))
    ));
    assert!(
        !gone.exists(),
        "must not create the folder on the local disk"
    );
}

#[test]
fn the_folder_vanishing_between_cycles_is_unavailable_then_recovers() {
    let p = pair();
    p.a.push(p.ws, 1, &rec(1)).unwrap();
    let hidden = p.dir.path().join("hidden");
    fs::rename(p.dir.path().join("notetice"), &hidden).unwrap();
    assert!(matches!(
        p.a.push(p.ws, 2, &rec(2)),
        Err(Error::FolderUnavailable(_))
    ));
    assert!(matches!(
        p.b.pull(p.ws, &HashMap::new()),
        Err(Error::FolderUnavailable(_))
    ));

    fs::rename(&hidden, p.dir.path().join("notetice")).unwrap();
    p.a.push(p.ws, 2, &rec(2)).unwrap();
    assert_eq!(
        seqs(&p.b.pull(p.ws, &HashMap::new()).unwrap().batches),
        [1, 2]
    );
}

#[test]
fn init_writes_workspace_json_once_and_checks_it() {
    let p = pair();
    let ws_json = devices_dir(&p).parent().unwrap().join("workspace.json");
    let first = fs::read(&ws_json).unwrap();
    p.b.init_workspace(p.ws, 12345, &info("B")).unwrap();
    assert_eq!(fs::read(&ws_json).unwrap(), first, "never rewritten");

    let v: serde_json::Value = serde_json::from_slice(&first).unwrap();
    assert_eq!(v["format"], "notetice-workspace");
    assert_eq!(v["format_version"], 1);
    assert_eq!(v["workspace_id"], p.ws.to_string());
    assert_eq!(v["created_by_device"], p.a_id.to_string());

    let device: serde_json::Value =
        serde_json::from_slice(&fs::read(dev_dir(&p, p.b_id).join("device.json")).unwrap())
            .unwrap();
    assert_eq!(device["device_id"], p.b_id.to_string());
    assert_eq!(device["name"], "B");

    // A workspace.json that names another workspace is refused.
    let swapped = String::from_utf8(first)
        .unwrap()
        .replace(&p.ws.to_string(), &Uuid::now_v7().to_string());
    fs::write(&ws_json, swapped).unwrap();
    assert!(matches!(
        p.b.init_workspace(p.ws, 1, &info("B")),
        Err(Error::InvalidFolder(_))
    ));
}
