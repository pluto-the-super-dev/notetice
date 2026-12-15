# 3. Sync transport: a synchronous trait, with the engine owning sequence numbers

- Status: accepted
- Date: 2026-12-14

## Context

`docs/DESIGN.md` §7.4 sketched `SyncTransport` as an `async_trait` and left open how to use it as
`dyn SyncTransport`, since native `async fn` in traits is not dyn-compatible. Meanwhile
`notetice-core::Store` is synchronous (`rusqlite`, `&mut self`), and the first transport,
`FolderTransport`, only does blocking file I/O. The design also had `push` choose the file's
`seq`, which sits awkwardly with `sync_out_state.next_seq` being the engine's record of it.

Options for async: `async_trait` (a dependency and an async runtime in the sync crate),
`trait-variant` or generics (no `dyn`, so the engine becomes generic over every transport), or a
plain synchronous trait.

## Decision

- `SyncTransport` is a **synchronous** trait (`push`, `pull`, `compact`), object safe, `Send + Sync`.
  The engine runs on a background thread, so blocking in a transport does not block the UI.
- A future transport that needs the network (Google Drive API, PocketBase, a paid service) owns a
  small runtime and calls `block_on` inside its implementation. The rest of the app never sees async.
- The **engine owns `seq`**: it reads `sync_out_state.next_seq` and passes it to `push` and
  `compact`. A transport never invents one, so numbers never repeat even if the folder is emptied.
- A device's `seq` must exceed every file it already wrote, of either kind. Violations fail with
  `SeqTaken`; files are never overwritten, because another device may have already read them,
  and a lower number would be skipped by readers whose cursor has moved past it.
- `pull` returns the files it could read plus the `Issue`s that stopped a device, instead of
  failing as a whole, so one half-synced file does not block every other device.

## Consequences

- No new dependency and no runtime in `notetice-sync`; trivial to test with a temp folder.
- The signature differs from the §7.4 sketch (`seq` parameters, `Pull` result, `&[Record]`); §7.4
  is updated to match.
- If most transports turn out to be async, this can be revisited with `trait-variant`; the engine
  only depends on the three methods.
