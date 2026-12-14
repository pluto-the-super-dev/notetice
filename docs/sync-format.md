# note-tice! sync format, version 1

This document specifies the files note-tice! writes to a shared folder so that devices can sync
without a server. It is a public contract: other tools may read and write this format. Any change
to it bumps the format version and updates this document.

Reference implementation: `crates/notetice-sync/src/format.rs`.

## Principles

- **Each device writes only inside its own `devices/<device_id>/` folder.** Other devices only
  read it. A device never modifies or deletes another device's files.
- File contents are CRDT updates ([yrs](https://docs.rs/yrs) / Yjs, update encoding v1). Updates
  are idempotent and commutative, so duplicates and out-of-order arrival are harmless.
- Files are never modified after they are written. They are replaced by compaction (a newer
  snapshot) and then deleted by their own device.

## Folder layout

```
<sync folder>/notetice/
└── <workspace_id>/
    ├── workspace.json                  # written once by the creator, never changed
    └── devices/
        └── <device_id>/
            ├── device.json             # written only by that device
            ├── snap-000000000042.ntc
            ├── upd-000000000043.ntc
            └── upd-000000000044.ntc
```

IDs are UUIDs in their canonical lowercase hyphenated text form.

`workspace.json`:

```json
{
  "format": "notetice-workspace",
  "format_version": 1,
  "workspace_id": "0192f3c4-...",
  "created_at": 1763450000000,
  "created_by_device": "0192f3c1-..."
}
```

`device.json`:

```json
{ "device_id": "0192f3c1-...", "name": "MacBook Andi", "platform": "macos", "app_version": "0.1.0" }
```

## File names

A file in a device folder is ours only if its whole name matches

```
^(upd|snap)-\d{12}\.ntc$
```

`upd-` files hold updates, `snap-` files hold the full state of every document. The number is the
file's `seq`, zero-padded to 12 digits, and must equal the `seq` in the header.

Readers **ignore** every other name: `*.tmp`, "conflicted copy" duplicates, cloud placeholders such
as `.icloud`, and unknown files.

## `.ntc` file layout

All integers are little-endian.

### Header (40 bytes)

| Offset | Size | Field          | Notes                                                    |
|-------:|-----:|----------------|----------------------------------------------------------|
| 0      | 4    | `magic`        | `b"NTCE"`                                                |
| 4      | 2    | `version`      | `1`                                                      |
| 6      | 2    | `flags`        | bit 0 = encrypted, bit 1 = compressed. Version 1: `0`    |
| 8      | 16   | `device_id`    | UUID bytes of the writing device                         |
| 24     | 8    | `seq`          | file sequence number (same as in the file name)          |
| 32     | 4    | `record_count` | number of records                                        |
| 36     | 1    | `kind`         | `0` = update, `1` = snapshot                             |
| 37     | 3    | `reserved`     | `0`; writers set zero, readers ignore                    |

### Record (`record_count` times)

| Size          | Field         | Notes                                   |
|--------------:|---------------|-----------------------------------------|
| 16            | `doc_id`      | UUID bytes of the document              |
| 1             | `doc_kind`    | `0` = workspace meta, `1` = note        |
| 4             | `payload_len` | length of the payload                   |
| `payload_len` | `payload`     | yrs update, encoding v1                 |

### Footer (32 bytes)

`blake3(header ‖ records)`: the digest of every byte before the footer.

## Reading rules

A reader validates in this order and stops at the first failure:

1. Length is at least header + footer, else **truncated**.
2. `magic` matches, else **not a note-tice! file**.
3. `version` equals a version it supports. A higher version is skipped and the user is told to
   update the app. Check this *before* the checksum, because a newer version may lay out the footer
   differently.
4. `flags` are all supported; version 1 readers accept only `0`.
5. The footer matches the checksum, else **checksum mismatch**.
6. Records parse exactly: each record fits inside the file, and no bytes remain after the last one.
   Do not allocate from `record_count` or `payload_len` before checking them against the file
   length.

A file that fails steps 1, 2, 4, 5 or 6 is usually one that has not finished syncing. A reader
**retries it on a later cycle and does not skip past its `seq`** for that device.

A gap in `seq` is normal: after a device compacts, its older files are gone and the snapshot holds
everything. Readers process the files that exist with `seq` greater than their cursor for that
device.

## Writing rules

1. Write `<name>.tmp` in the device folder, `fsync`, then rename to the final name. A reader must
   never see a half-written file under a final name.
2. `seq` increases for every file a device writes. A snapshot's `seq` is greater than all earlier
   files of that device.
3. A snapshot contains the full state of every document as the device knows it
   (`encode_state_as_update_v1`). Only after it is written may the device delete its own `upd-*`
   and `snap-*` files with a smaller `seq`.

## Versioning

`version` is the format version. Additive changes that old readers can safely ignore may reuse the
reserved bytes; anything else bumps `version`. Readers must refuse versions they do not know.
