# note-tice! — Dokumen Desain & Panduan Build

> **Status:** Draft v0.4 · **Nama:** note-tice! — *take note.*
> Aplikasi pencatatan ringan ala Notion, local-first, open-source, dibangun dengan Rust + Tauri, dengan jendela cepat *always-on-top* dan sinkronisasi lewat folder lokal.

---

## 1. Ringkasan

note-tice! adalah aplikasi catatan desktop yang:

- **Local-first** — semua data tersimpan di perangkat (SQLite), aplikasi bekerja penuh tanpa internet.
- **Ringan** — Tauri (WebView bawaan OS), bukan Electron.
- **Punya jendela cepat** — jendela kecil *always-on-top* yang dipanggil dengan pintasan keyboard global, untuk melihat catatan yang di-pin sekaligus menulis catatan cepat.
- **Sinkron tanpa server** — sinkronisasi lewat folder yang sudah dimiliki pengguna (iCloud Drive, Dropbox, Google Drive for desktop, OneDrive, Syncthing). Biaya operasional pengembang: nol.
- **Kolaboratif secara aman** — isi catatan dan metadata memakai CRDT (Yjs/yrs), sehingga edit offline di banyak perangkat atau oleh banyak anggota tim tergabung otomatis tanpa konflik.
- **Open-source**, dengan ruang untuk layanan sinkronisasi berbayar di masa depan (model *open-core*).

### 1.1 Tujuan v1

1. Editor catatan berbasis blok (heading, paragraf, checklist, list, kode, kutipan).
2. Pohon folder dan catatan, pin, komentar dengan Inbox, pencarian teks penuh.
3. Jendela cepat + pintasan global (tampilan pin + input catatan cepat).
4. Sinkronisasi folder antar perangkat milik sendiri dan antar anggota tim yang berbagi folder.
5. Target platform pertama: **macOS**. Kode tetap lintas platform agar versi Windows mudah menyusul.

### 1.2 Bukan tujuan v1

- Kolaborasi real-time (kursor orang lain, kehadiran online).
- Server / akun / login.
- Enkripsi file sinkron (dirancang agar bisa ditambahkan di v2 tanpa migrasi).
- Widget WidgetKit macOS, aplikasi mobile.
- Database/tabel ala Notion (property, view). Bisa dipertimbangkan setelah v1.

---

## 2. Prinsip Desain

1. **Data pengguna milik pengguna.** Format terbuka dan terdokumentasi; pengguna selalu bisa mengekspor dan berpindah.
2. **Siap sinkron sejak hari pertama.** UUIDv7 untuk semua ID, soft delete, semua perubahan lewat CRDT.
3. **Setiap perangkat hanya menulis ke foldernya sendiri.** Tidak pernah ada dua perangkat yang menulis file yang sama → tidak ada "conflicted copy".
4. **Transport sinkronisasi dapat diganti.** Folder hari ini; LAN, Google Drive API, PocketBase, atau layanan berbayar nanti, lewat satu trait `SyncTransport`.
5. **Kode inti tidak bergantung pada UI.** Logika data dan sinkronisasi ada di crate Rust terpisah yang bisa diuji tanpa Tauri.

---

## 3. Tech Stack

| Lapisan | Pilihan | Catatan |
|---|---|---|
| Shell aplikasi | **Tauri v2** | Lintas platform, WebView bawaan OS |
| Frontend | **React + TypeScript + Vite** | |
| Editor blok | **BlockNote** (berbasis TipTap/ProseMirror) + `@blocknote/mantine` | Dukungan Yjs bawaan; versi dikunci persis |
| CRDT (frontend) | **Yjs** | |
| CRDT (backend) | **yrs** | Port Rust dari Yjs, format biner kompatibel |
| Database lokal | **SQLite** via `rusqlite` (feature `bundled`) | + FTS5 untuk pencarian |
| Migrasi DB | runner `user_version` sendiri (`notetice-core/src/db.rs`) | `rusqlite_migration` 2.7 masih mengunci `rusqlite` 0.41, bentrok dengan `rusqlite` terbaru |
| ID | `uuid` dengan feature `v7` | Terurut waktu |
| Pantau folder | `notify` (+ `notify-debouncer-full`) | |
| Checksum | `blake3` | |
| Async | `tokio` | |
| Serialisasi | `serde`, `serde_json` | |
| Error | `thiserror` (library), `anyhow` (aplikasi) | |
| Log | `tracing`, `tracing-subscriber` | |
| Pintasan global | `tauri-plugin-global-shortcut` | |
| Dialog pilih folder | `tauri-plugin-dialog` | |
| Satu instans | `tauri-plugin-single-instance` | |
| Auto-update (fase rilis) | `tauri-plugin-updater` | |
| **Nanti (v2+)** | `chacha20poly1305`, `argon2`, `ed25519-dalek`, `mdns-sd`, `keyring` | Enkripsi, tanda tangan, LAN, kredensial |

> Gunakan versi stabil terbaru setiap crate/paket saat memulai proyek, lalu kunci lewat `Cargo.lock` dan lockfile frontend.

---

## 4. Arsitektur

```
┌─────────────────────────── note-tice!.app ───────────────────────────┐
│                                                                    │
│  ┌─────────────────┐   ┌──────────────────┐                        │
│  │ Jendela utama   │   │ Jendela cepat    │   (WebView, React)     │
│  │ editor + daftar │   │ pin + quick note │                        │
│  └────────┬────────┘   └────────┬─────────┘                        │
│           │  Tauri commands / events (update Yjs biner)             │
│  ┌────────▼─────────────────────▼───────────────────────────────┐  │
│  │ src-tauri (lapisan aplikasi: commands, window, shortcut, tray)│  │
│  └────────┬───────────────────────────────┬─────────────────────┘  │
│  ┌────────▼────────┐             ┌────────▼────────┐               │
│  │ notetice-core    │◀───────────▶│ notetice-sync    │               │
│  │ model, SQLite,  │             │ SyncEngine,     │               │
│  │ dokumen yrs     │             │ FolderTransport │               │
│  └────────┬────────┘             └────────┬────────┘               │
└───────────┼───────────────────────────────┼────────────────────────┘
            ▼                               ▼
   ~/Library/Application           <Folder sinkron pilihan pengguna>
   Support/Notetice/notetice.db      (iCloud/Dropbox/GDrive/Syncthing)
```

### 4.1 Struktur repositori

```
notetice/
├── Cargo.toml                 # Cargo workspace (+ Cargo.lock)
├── rust-toolchain.toml        # toolchain stable + rustfmt/clippy
├── clippy.toml
├── package.json               # pnpm workspace root (skrip tauri/lint/typecheck/test)
├── pnpm-workspace.yaml
├── biome.json                 # lint + format frontend
├── .github/workflows/ci.yml
├── crates/
│   ├── notetice-core/          # model data, SQLite, migrasi, dokumen yrs
│   │   └── src/
│   │       ├── db.rs
│   │       ├── migrations/
│   │       ├── docs.rs        # load/apply/encode dokumen CRDT
│   │       ├── meta.rs        # dokumen meta workspace
│   │       ├── index.rs       # notes_index + FTS dari dokumen meta
│   │       └── ids.rs
│   └── notetice-sync/          # mesin sinkronisasi
│       └── src/
│           ├── engine.rs      # SyncEngine: outbox → transport → apply
│           ├── transport.rs   # trait SyncTransport
│           ├── folder/        # FolderTransport
│           │   ├── layout.rs  # path & penamaan file
│           │   ├── format.rs  # encode/decode file biner
│           │   ├── writer.rs
│           │   ├── reader.rs
│           │   └── compact.rs
│           └── status.rs
├── apps/
│   └── desktop/
│       ├── package.json       # @notetice/desktop
│       ├── src-tauri/         # Rust (crate notetice-desktop): commands, window, shortcut, tray
│       └── src/               # React: main window + quick window
│           ├── main/
│           ├── quick/
│           └── lib/ipc.ts
├── docs/
│   ├── sync-format.md         # spesifikasi format file (publik)
│   └── adr/                   # Architecture Decision Records
├── LICENSE-MIT
├── LICENSE-APACHE
├── README.md
└── CONTRIBUTING.md
```

---

## 5. Model Data

### 5.1 Dua jenis dokumen CRDT

| Dokumen | Jumlah | Isi | Pemilik di runtime |
|---|---|---|---|
| **Meta workspace** | 1 per workspace | daftar catatan, judul, folder, pin, anggota, tombstone hapus | Rust (`notetice-core`) |
| **Isi catatan** | 1 per catatan | blok editor (struktur BlockNote) | Frontend (Yjs) dicerminkan ke Rust (yrs) |

Struktur dokumen meta (Yjs):

```
Y.Doc (id = workspace_id)
├── Y.Map "workspace" → { name }
├── Y.Map "notes"     → note_id → Y.Map {
│                          title, folder_id, pinned, in_inbox, order,
│                          created_by, created_at, updated_at, deleted_at }
├── Y.Map "folders"   → folder_id → Y.Map { name, parent_id, order, created_at, deleted_at }
└── Y.Map "members"   → user_id → Y.Map { name, updated_at }
```

**Identitas & anggota (Fase 1.6).** Setiap instalasi punya `user_id` (UUIDv7, dibuat sekali, disimpan di `settings`) dan nama tampilan yang ditanyakan saat aplikasi pertama dibuka. Nama itu ditulis ke `members` di setiap workspace supaya kolaborator melihat siapa penulis catatan/komentar. Catatan menyimpan `created_by`; catatan dari sebelum ada identitas tidak punya kunci ini dan dianggap milik pengguna lokal (semuanya dibuat di instalasi satu pengguna). Saat Fase 3, perangkat kedua milik orang yang sama harus memilih identitas yang sudah ada ketika bergabung ke workspace, bukan membuat yang baru.

`in_inbox` sudah tidak dipakai UI sejak Fase 1.6 (Inbox kini berisi komentar, lihat di bawah). Kuncinya tetap ada di dokumen karena data tersinkron tidak dihapus permanen; nilainya diabaikan.

**Komentar (Fase 1.6).** Thread komentar disimpan **di dalam dokumen isi catatan itu sendiri**, di `Y.Map "threads"`, dengan layout `YjsThreadStore` milik BlockNote (lihat `crates/notetice-core/src/comments.rs`), sehingga ikut tersinkron bersama catatannya tanpa format file baru:

```
Y.Map "threads" → thread_id → Y.Map { id, createdAt, updatedAt, resolved, resolvedBy,
                                      resolvedUpdatedAt, metadata, deletedAt?,
                                      comments: Y.Array<Y.Map { id, userId, createdAt,
                                        updatedAt, deletedAt?, body, reactionsByUser, metadata }> }
```

Komentar inline ditandai *mark* di teks; komentar halaman punya `metadata: { kind: "page" }` dan tanpa mark. Frontend menulis lewat `NoteThreadStore` sendiri (bukan `YjsThreadStore` bawaan) agar ID-nya UUIDv7 dan **hapus selalu soft delete** (`deletedAt`, body dikosongkan; thread yang dihapus tetap ada, ditandai `deletedAt` dan `resolved`). Reaksi dinonaktifkan karena menghapus reaksi berarti menghapus entri map. Layout ini milik BlockNote; perubahan versi BlockNote harus dicek dengan fixture `tests/fixtures/blocknote-comments.bin` (`apps/desktop/scripts/make-comments-fixture.mjs`).

**Tampilan komentar (Fase 1.7).** Komentar inline tampil sebagai kartu di margin kanan, sejajar dengan teks yang dikomentari (kartu yang bertabrakan didorong ke bawah), bukan popover BlockNote. Lembar catatan menyisakan kolom itu dan menyempit mengikuti jendela, jadi tidak ada scroll horizontal. Tombol komentar di toolbar (bukan tombol terpisah) menyembunyikan/menampilkan kolom bila ada komentar inline (disimpan di `localStorage`, hanya UI). Klik teks berkomentar, atau menaruh kursor di baris (blok) yang memuatnya, mengaktifkan kartunya; komentar halaman tetap di bawah judul.

**Inbox** berisi komentar orang lain (bukan pengguna lokal) yang menyangkut pengguna, seperti Notion: komentar di thread yang pernah ia tulis, dan thread baru di catatan yang ia buat. Komentar yang dihapus dan catatan di Sampah tidak ditampilkan. Status dibaca disimpan **lokal saja** (`inbox_reads`, tidak tersinkron antar perangkat milik sendiri — batasan yang diketahui). Membalas sebuah thread menandai komentar sebelumnya di thread itu sebagai sudah dibaca. Sebelum Fase 3 belum ada komentar dari orang lain, jadi Inbox kosong dalam pemakaian nyata.

`order` adalah kunci *fractional index* (string digit base-62, dibandingkan sebagai string) untuk urutan manual di antara saudara (catatan dalam satu folder, atau folder dalam satu induk). Memindahkan item hanya menulis `order` item itu sendiri, sehingga pemindahan serentak dari dua perangkat tetap bergabung bersih; kunci yang kebetulan sama diurutkan berdasarkan ID. Kunci ini opsional: entri tanpa `order` (data lama) diurutkan setelah yang punya kunci — catatan menurut `created_at`, folder menurut nama — dan baru diberi kunci saat saudaranya dipindah. Penambahan kunci ini tidak mengubah format file `.ntc` (isinya tetap update Yjs), jadi versi format tidak naik.

Folder boleh bertingkat lewat `parent_id`. Pembaca menghitung induk *efektif*: induk yang hilang atau terhapus dianggap akar, dan siklus (mungkin terjadi bila dua perangkat memindahkan folder ke dalam satu sama lain secara serentak) diputus secara deterministik pada folder dengan ID terkecil di siklus itu, sehingga semua perangkat melihat pohon yang sama. Memindahkan folder ke dirinya sendiri atau ke subfoldernya ditolak saat menulis.

Isi catatan disimpan di `Y.XmlFragment` bernama `"document-store"` (BlockNote diikat ke fragment ini). Timestamp ditulis sebagai integer (aman untuk JS); pembaca juga menerima float.

Menghapus catatan = mengisi `deleted_at` (tombstone), bukan menghapus entri. Ini memastikan penghapusan tersebar ke semua perangkat.

**Hapus permanen (Fase 1.7).** Dari Sampah, catatan bisa dihapus permanen (satu per satu atau "Empty trash"). Entri di dokumen meta **tetap ada** dan hanya mendapat `purged_at` (di samping `deleted_at`), sehingga penghapusan tetap tersebar. Yang benar-benar dibuang secara lokal: dokumen isi catatan, `notes_index`, `notes_fts`, `comments_index`, dan status dibaca Inbox. Catatan yang sudah di-purge tidak muncul lagi saat indeks dibangun ulang dan tidak bisa dipulihkan. File lampiran tidak dihapus (bisa dipakai bersama catatan lain); pembersihan lampiran yatim ditunda. Di Fase 3, perangkat yang menerima dokumen isi untuk catatan ber-`purged_at` harus mengabaikannya.

### 5.2 Skema SQLite

Lokasi: `<direktori data OS>/Notetice/` via crate `dirs` (`~/Library/Application Support/Notetice/` di macOS, `%APPDATA%\Notetice\` di Windows), sengaja **bukan** `app_data_dir()` Tauri agar tidak ikut berubah bila bundle identifier diganti. Isinya `notetice.db` dan `backups/`. Variabel lingkungan `NOTETICE_DATA_DIR` menimpa lokasi ini; di build dev, cek single-instance dimatikan agar dua instans dengan data dir berbeda bisa berjalan berdampingan untuk menguji sinkronisasi folder di satu mesin.

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- Pengaturan & identitas perangkat (key 'device_id' dibuat saat pertama dijalankan)
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE workspaces (
  id          TEXT PRIMARY KEY,          -- UUIDv7
  name        TEXT NOT NULL,
  sync_path   TEXT,                      -- NULL = tidak disinkron
  created_at  INTEGER NOT NULL,          -- unix ms
  updated_at  INTEGER NOT NULL
);

-- Semua dokumen CRDT (meta & isi catatan)
CREATE TABLE docs (
  id            TEXT PRIMARY KEY,        -- untuk meta: = workspace_id
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id),
  kind          INTEGER NOT NULL,        -- 0 = meta, 1 = note
  state         BLOB NOT NULL,           -- state yrs ter-encode (v1)
  updated_at    INTEGER NOT NULL
);

-- Indeks turunan dari dokumen meta. Bisa dibangun ulang kapan saja.
CREATE TABLE notes_index (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL,
  title         TEXT NOT NULL DEFAULT '',
  folder_id     TEXT,
  pinned        INTEGER NOT NULL DEFAULT 0,
  in_inbox      INTEGER NOT NULL DEFAULT 0,   -- tidak dipakai UI sejak Fase 1.6
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  deleted_at    INTEGER
);
CREATE INDEX idx_notes_ws      ON notes_index(workspace_id, deleted_at, updated_at DESC);
CREATE INDEX idx_notes_pinned  ON notes_index(workspace_id, pinned) WHERE deleted_at IS NULL;

-- Pencarian teks penuh (diisi dari teks polos isi catatan)
CREATE VIRTUAL TABLE notes_fts USING fts5(
  note_id UNINDEXED, title, body, tokenize = 'unicode61 remove_diacritics 2'
);

-- Outbox: update lokal yang belum ditulis ke transport (lokal saja, tidak disinkron)
CREATE TABLE outbox (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id  TEXT NOT NULL,
  doc_id        TEXT NOT NULL,
  doc_kind      INTEGER NOT NULL,
  payload       BLOB NOT NULL,           -- update yrs v1
  created_at    INTEGER NOT NULL
);

-- Nomor urut file berikutnya yang akan ditulis perangkat ini per workspace
CREATE TABLE sync_out_state (
  workspace_id  TEXT PRIMARY KEY,
  next_seq      INTEGER NOT NULL DEFAULT 1,
  last_compact  INTEGER
);

-- Sampai mana perangkat ini sudah membaca file dari perangkat lain
CREATE TABLE sync_cursor (
  workspace_id    TEXT NOT NULL,
  source_device   TEXT NOT NULL,
  last_seq        INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, source_device)
);

-- Komentar dari dokumen catatan (cache turunan, dibangun ulang bersama indeks lain).
-- ID komentar bisa terulang di catatan hasil duplikat, jadi kuncinya (note_id, comment_id).
CREATE TABLE comments_index (
  note_id       TEXT NOT NULL,
  comment_id    TEXT NOT NULL,
  thread_id     TEXT NOT NULL,
  workspace_id  TEXT NOT NULL,
  author_id     TEXT,
  kind          TEXT NOT NULL,           -- 'inline' | 'page'
  position      INTEGER NOT NULL,        -- 0 = memulai thread
  created_at    INTEGER NOT NULL,
  deleted_at    INTEGER,
  resolved      INTEGER NOT NULL DEFAULT 0,
  excerpt       TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (note_id, comment_id)
);

-- Item Inbox yang sudah dibaca (lokal saja, tidak tersinkron, bukan cache)
CREATE TABLE inbox_reads (
  note_id     TEXT NOT NULL,
  comment_id  TEXT NOT NULL,
  read_at     INTEGER NOT NULL,
  PRIMARY KEY (note_id, comment_id)
);

-- Perangkat yang dikenal di workspace (dari device.json)
CREATE TABLE devices (
  workspace_id  TEXT NOT NULL,
  device_id     TEXT NOT NULL,
  name          TEXT NOT NULL,
  platform      TEXT NOT NULL,
  last_seen_at  INTEGER,
  PRIMARY KEY (workspace_id, device_id)
);
```

> **Persistensi (keputusan Fase 1):** debounce dilakukan di frontend (~300 ms, update digabung dengan `Y.mergeUpdates`, flush saat ganti catatan dan sebelum jendela ditutup). Rust menerapkan setiap batch dan menulis state utuh **langsung** dalam satu transaksi SQLite (WAL, `synchronous=FULL`) — tidak ada debounce di sisi Rust, jadi tidak ada jendela kehilangan data setelah batch diterima. Untuk dokumen besar, nanti bisa diganti log update per dokumen yang digabung berkala.
>
> **Outbox** hanya diisi bila workspace punya `sync_path`. Di Fase 1 semua workspace lokal, jadi outbox kosong; saat sinkron pertama diaktifkan (Fase 3) perangkat menulis snapshot penuh.
>
> **`updated_at` catatan** di dokumen meta dinaikkan oleh edit isi paling sering sekali per menit, karena setiap tulisan ke dokumen meta ikut tersinkron dan tersimpan di riwayatnya.
>
> **Backup harian:** saat aplikasi dibuka, bila backup terbaru lebih tua dari 24 jam, `VACUUM INTO backups/notetice-<unix_ms>.db` (tulis `.tmp` lalu rename), simpan 7 terbaru.
>
> **Client ID yrs** di Rust dibuat acak per sesi aplikasi (tidak pernah dipakai ulang), sehingga state dokumen yang dipulihkan dari backup/salinan DB tidak bisa bentrok dengan edit lama.

### 5.3 Alur data editor

1. Saat catatan dibuka, frontend memanggil `load_doc(doc_id)` → menerima state biner → `Y.applyUpdate(ydoc, state)` → BlockNote terikat ke `ydoc`.
2. Setiap perubahan lokal (`ydoc.on('update')`, origin bukan remote) dikirim ke Rust lewat `apply_local_update(doc_id, update)`.
3. Rust menerapkan update ke dokumen yrs, menyimpan state, memperbarui FTS (teks polos diambil dari semua node `XmlText` di fragment, satu baris per blok), dan memasukkan update ke `outbox` (bila tersinkron) — semuanya dalam satu transaksi.
4. Update dari perangkat lain diterapkan Rust lalu dikirim ke frontend lewat event `doc-remote-update`; frontend menerapkannya dengan origin `"remote"` supaya tidak dikirim balik.

> **IPC biner (diterapkan):** `load_doc` mengembalikan `tauri::ipc::Response` (byte mentah → `ArrayBuffer`), `apply_local_update` menerima body biner mentah (`tauri::ipc::Request`) dengan `doc_id` di header `notetice-doc-id`. Tidak ada array JSON.

> **Catatan cepat** dibuat di frontend jendela cepat (yang juga punya Yjs + skema BlockNote), bukan di Rust. Membangun struktur Yjs yang kompatibel dengan BlockNote dari Rust rawan salah format.

---

## 6. Jendela Cepat (Quick Window)

### 6.1 Perilaku

- Dipanggil/disembunyikan dengan pintasan global. Default: `Option+Shift+N` (macOS) / `Alt+Shift+N` (Windows). Bisa diubah di pengaturan.
- Selalu di atas jendela lain, tanpa title bar (strip tab di atas menjadi area seret), tidak muncul sebagai entri tambahan di Dock/taskbar. Jendela tidak transparan, sehingga `macOSPrivateApi` tidak dibutuhkan. *(Diubah Fase 2.)*
- **Bagian atas:** catatan yang di-pin sebagai tab (urut menurut waktu dibuat); catatan terpilih tampil di editor BlockNote ramping (tanpa judul, komentar, menu samping, dan menu `/`), sehingga checklist bisa dicentang langsung dan teks bisa disunting. Pin terakhir yang dipilih diingat (`quick.pin`).
- **Bagian bawah:** kolom input catatan cepat dengan **halaman tujuan** yang dipilih langsung (pencarian halaman; default: halaman terakhir yang dipakai). `Enter` menambahkan teks di akhir halaman itu, satu blok paragraf per baris (teks polos, tanpa Markdown; bila halaman diakhiri paragraf kosong, baris pertama mengisinya), `Shift+Enter` baris baru. Tidak ada tempat singgah: catatan langsung masuk ke halaman yang dimaksud, jadi tidak perlu dipilah lagi. *(Diubah 2026-11-21; sebelumnya disimpan ke Inbox.)*
- `Esc` menutup daftar halaman bila terbuka, selain itu menyembunyikan jendela. Opsi pengaturan: sembunyikan saat kehilangan fokus (`quick.hide_on_blur`).
- Posisi dan ukuran terakhir diingat (`tauri-plugin-window-state`, hanya jendela cepat; visibilitas tidak dipulihkan, jadi selalu mulai tersembunyi).
- Pintasan (`quick.shortcut`, default `Alt+Shift+N`) dan opsi sembunyikan-saat-blur diubah di panel **Settings** pada sidebar. Pintasan direkam dari tombol yang ditekan; tanpa tombol pengubah ditolak, dan pintasan yang tidak valid atau sudah dipakai aplikasi lain menampilkan galat sambil mempertahankan pintasan lama.
- Ikon tray/menu bar: buka jendela utama, tampilkan jendela cepat, keluar. Menutup jendela utama hanya menyembunyikannya agar pintasan tetap berfungsi; keluar lewat tray atau ⌘Q. Klik ikon Dock atau meluncurkan aplikasi lagi menampilkan jendela utama (single-instance hanya di build rilis, agar dua instance dengan `NOTETICE_DATA_DIR` berbeda bisa jalan berdampingan saat dev).

### 6.2 Konfigurasi Tauri (`tauri.conf.json`, potongan)

```json
{
  "app": {
    "macOSPrivateApi": true,
    "windows": [
      { "label": "main", "url": "/", "width": 1100, "height": 750 },
      {
        "label": "quick",
        "url": "/",
        "width": 420,
        "height": 480,
        "decorations": false,
        "alwaysOnTop": true,
        "skipTaskbar": true,
        "visible": false,
        "visibleOnAllWorkspaces": true,
        "resizable": true,
        "center": true
      }
    ]
  }
}
```

> Satu bundel frontend melayani kedua jendela; `src/main.tsx` memilih `QuickWindow` bila label jendela adalah `quick`, sehingga `url` tetap `/`.
>
> Versi awal dokumen ini memakai jendela transparan (`macOSPrivateApi`). Itu dibatalkan di Fase 2: tidak dibutuhkan dan tidak diizinkan di Mac App Store.

### 6.3 Pintasan global (Rust)

```rust
use tauri::Manager;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

fn toggle_quick(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("quick") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
        } else {
            let _ = win.show();
            let _ = win.set_focus();
        }
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _sc, ev| {
                    if ev.state() == ShortcutState::Pressed {
                        toggle_quick(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            let sc = Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::KeyN);
            app.global_shortcut().register(sc)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("gagal menjalankan note-tice!");
}
```

> Snippet ilustratif. Kode sebenarnya mengikuti konvensi proyek: `run()` mengembalikan `anyhow::Result` (tanpa `expect`), pesan dalam bahasa Inggris.

> Agar tampil di atas aplikasi fullscreen macOS, jendela `quick` diubah saat startup menjadi `NSPanel` non-activating (`tauri-nspanel`, hanya macOS): level `MainMenu`, collection behavior `CanJoinAllSpaces | FullScreenAuxiliary`. Tanpa itu macOS memunculkannya di desktop biasa terakhir, bukan di Space fullscreen. Tampil/sembunyi lewat `show_and_make_key()` / `hide()` di main thread. Platform lain tetap memakai jendela biasa.

---

## 7. Sinkronisasi Folder

### 7.1 Konsep

- Pengguna memilih folder sinkron per workspace (mis. di dalam Dropbox atau Google Drive).
- **Setiap perangkat hanya menulis ke `devices/<device_id>/` miliknya.** Perangkat lain hanya membaca.
- Isi file = kumpulan update CRDT. Karena update CRDT idempoten dan komutatif, urutan kedatangan dan duplikasi tidak masalah.
- Berbagi dengan tim = membagikan folder lewat layanan penyimpanan (mis. share folder Google Drive dengan akses Editor). Akses Viewer otomatis menjadi read-only karena anggota tidak bisa membuat folder perangkatnya.

### 7.2 Tata letak folder

```
<FolderSinkron>/notetice/
└── <workspace_id>/
    ├── workspace.json                  # ditulis sekali oleh pembuat, tidak pernah diubah
    └── devices/
        ├── <device_id_A>/
        │   ├── device.json             # hanya ditulis oleh A
        │   ├── snap-000000000042.ntc
        │   ├── upd-000000000043.ntc
        │   └── upd-000000000044.ntc
        └── <device_id_B>/
            ├── device.json
            └── upd-000000000007.ntc
```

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

Nama workspace **tidak** disimpan di sini (karena file ini tidak boleh diubah); nama ada di dokumen meta CRDT.

`device.json`:

```json
{ "device_id": "0192f3c1-...", "name": "MacBook Andi", "platform": "macos", "app_version": "0.1.0" }
```

### 7.3 Format file `.ntc` (versi 1)

Semua integer little-endian.

**Header (40 byte)**

| Offset | Ukuran | Field | Keterangan |
|---|---|---|---|
| 0 | 4 | `magic` | `b"NTCE"` |
| 4 | 2 | `version` | `1` |
| 6 | 2 | `flags` | bit0 = terenkripsi, bit1 = terkompresi. v1: `0` |
| 8 | 16 | `device_id` | UUID biner perangkat penulis |
| 24 | 8 | `seq` | nomor urut file (sama dengan nama file) |
| 32 | 4 | `record_count` | jumlah record |
| 36 | 1 | `kind` | 0 = update, 1 = snapshot |
| 37 | 3 | `reserved` | `0` |

**Record × `record_count`**

| Ukuran | Field | Keterangan |
|---|---|---|
| 16 | `doc_id` | UUID biner dokumen |
| 1 | `doc_kind` | 0 = meta, 1 = note |
| 4 | `payload_len` | panjang payload |
| `payload_len` | `payload` | update yrs (encoding v1) |

**Footer (32 byte):** `blake3(header ‖ records)`.

Aturan pembaca:
- Abaikan file yang namanya tidak cocok pola `^(upd|snap)-\d{12}\.ntc$` (termasuk `.tmp`, "conflicted copy", placeholder `.icloud`).
- Tolak (dan coba lagi nanti) file dengan magic salah, panjang tidak cocok, atau checksum salah — biasanya karena file belum selesai tersinkron.
- File dengan `version` lebih tinggi dari yang didukung: lewati dan tampilkan pesan "perbarui aplikasi".

Spesifikasi ini juga dipublikasikan di `docs/sync-format.md` agar pihak lain bisa membuat alat yang kompatibel.

### 7.4 Trait transport

```rust
use async_trait::async_trait;
use std::collections::HashMap;
use uuid::Uuid;

pub struct UpdateRecord {
    pub doc_id: Uuid,
    pub doc_kind: DocKind,
    pub payload: Vec<u8>,
}

pub struct IncomingBatch {
    pub source_device: Uuid,
    pub seq: u64,
    pub records: Vec<UpdateRecord>,
}

#[async_trait]
pub trait SyncTransport: Send + Sync {
    /// Tulis satu batch update milik perangkat ini. Mengembalikan seq file.
    async fn push(&self, workspace: Uuid, records: Vec<UpdateRecord>) -> anyhow::Result<u64>;

    /// Ambil batch dari perangkat lain yang lebih baru dari cursor masing-masing.
    async fn pull(
        &self,
        workspace: Uuid,
        cursors: &HashMap<Uuid, u64>,
    ) -> anyhow::Result<Vec<IncomingBatch>>;

    /// Ringkas update lama perangkat ini menjadi snapshot.
    async fn compact(&self, workspace: Uuid, snapshot: Vec<UpdateRecord>) -> anyhow::Result<()>;
}
```

> **Pertanyaan terbuka (Fase 3):** async fn di trait sudah stabil di Rust, tetapi trait ini dipakai sebagai `dyn SyncTransport`, yang belum didukung oleh async fn bawaan. Putuskan antara `async_trait`, `trait-variant`, atau generic, lalu catat sebagai ADR.

`FolderTransport` adalah implementasi pertama. Transport lain (LAN, Google Drive API, PocketBase, layanan berbayar) mengimplementasikan trait yang sama.

### 7.5 Alur tulis

1. Perubahan lokal masuk `outbox`.
2. **Debounce**: flush saat tidak ada perubahan selama 2 detik, atau paling lambat tiap 10 detik saat terus mengetik, atau saat catatan ditutup / aplikasi keluar.
3. Gabungkan update per dokumen (`yrs::merge_updates_v1`) supaya satu file tidak berisi ratusan potongan kecil.
4. Tulis ke `upd-<seq>.ntc.tmp` → `fsync` → rename ke `upd-<seq>.ntc` → `next_seq += 1` → hapus baris outbox terkait. Semua dalam urutan ini supaya crash di tengah tidak menghilangkan data.

### 7.6 Alur baca

1. Pemicu: event dari `notify` (debounce 1 detik) **dan** pemindaian berkala tiap 30 detik (event folder cloud tidak selalu andal), serta saat aplikasi dibuka / kembali dari sleep.
2. Untuk setiap `devices/<id>/` selain milik sendiri: daftar file dengan `seq > sync_cursor.last_seq`, urutkan naik.
3. Validasi file (7.3). File yang gagal validasi menghentikan pembacaan perangkat itu untuk siklus ini (jangan melompati seq).
4. Terapkan setiap record ke dokumen yrs terkait → simpan → perbarui `notes_index`/FTS → kirim event ke frontend.
5. Perbarui `sync_cursor` setelah seluruh file berhasil diterapkan (dalam satu transaksi SQLite).
6. Baca `device.json` baru untuk memperbarui tabel `devices`.

**Gap seq** (mis. cursor 30, file tersedia 42 ke atas) adalah normal setelah compaction perangkat lain: snapshot berisi semuanya. Pembaca cukup memproses file yang ada dengan seq lebih besar dari cursor.

### 7.7 Compaction

- Pemicu: perangkat punya lebih dari 200 file update sendiri, atau sudah lebih dari 24 jam sejak compaction terakhir dan ada update baru.
- Tulis `snap-<seq>.ntc` berisi **state lengkap** semua dokumen workspace sebagaimana diketahui perangkat ini (`encode_state_as_update_v1`), dengan `seq` lebih besar dari semua file sebelumnya.
- Setelah snapshot berhasil ditulis, hapus file `upd-*` dan `snap-*` **milik sendiri** yang seq-nya lebih kecil. Tidak pernah menyentuh folder perangkat lain.

### 7.8 Bergabung ke workspace / perangkat baru

1. Pengguna memilih "Gabung workspace" → pilih folder `notetice/<workspace_id>/`.
2. Aplikasi memvalidasi `workspace.json`, membuat baris `workspaces`, membuat `devices/<device_id>/device.json`.
3. Baca semua snapshot + update dari semua perangkat (cursor kosong) → bangun dokumen dan indeks lokal.

### 7.9 Kasus khusus yang harus ditangani

| Kasus | Penanganan |
|---|---|
| File online-only (iCloud *Optimize Storage*, GDrive mode *stream*, Dropbox/OneDrive online-only) | Deteksi file placeholder/tidak terbaca; tampilkan peringatan + instruksi "jadikan folder selalu tersedia offline" |
| Folder sinkron hilang / drive dilepas | Status sinkron "tidak tersedia"; aplikasi tetap jalan lokal, outbox menumpuk dan dikirim saat folder kembali |
| Dua instans aplikasi pada satu perangkat | `tauri-plugin-single-instance`: instans kedua hanya memfokuskan jendela instans pertama |
| Folder perangkat lain dihapus orang | Tidak merusak data lokal (data sudah tergabung); tampilkan perangkat sebagai "hilang" |
| Jam perangkat salah | Tidak berpengaruh pada penggabungan (CRDT tidak bergantung waktu); `updated_at` hanya untuk tampilan |
| Folder dibagikan di Google Drive "Shared with me" | Panduan onboarding: *Add shortcut to Drive* atau gunakan Shared Drive agar folder muncul di disk lokal |
| Sandbox Mac App Store (nanti) | Simpan *security-scoped bookmark* untuk folder sinkron |

### 7.10 Status sinkron di UI

Ikon kecil di sidebar dan jendela cepat: *Tersinkron*, *Menyinkron…*, *Menunggu folder*, *Ada masalah (klik untuk detail)*. Halaman pengaturan menampilkan daftar perangkat dan kapan terakhir terlihat.

### 7.11 Lampiran (bagian 3.7)

Bagian 7.1–7.10 hanya menyinkronkan dokumen CRDT. Lampiran (gambar, file) belum tercakup: metadatanya (`id`, `hash`, `name`, `mime`, `size`) kini hanya ada di tabel SQLite `attachments`, dan filenya di `<data dir>/attachments/<hh>/<hash>`. Perangkat lain tidak akan tahu nama maupun tipe file itu.

Rencana (dikerjakan terakhir, setelah sinkron dokumen stabil):

- Metadata lampiran pindah ke map `attachments` di dokumen meta; tabel `attachments` menjadi cache turunan yang ikut dibangun ulang oleh `index::rebuild`.
- Blob ditulis ke `devices/<device_id>/attachments/<hash>` (atomik, tidak pernah diubah). Perangkat lain menyalin blob yang belum dimilikinya dan memverifikasi hash blake3.
- Lampiran yang belum tiba tampil sebagai "belum tersedia".
- Compaction tidak menghapus blob yang masih direferensikan.

---

## 8. API Tauri (Commands & Events)

**Commands**

| Command | Fungsi |
|---|---|
| `list_workspaces()` | Daftar workspace |
| `create_workspace(name)` | Membuat workspace + dokumen meta |
| `set_sync_folder(workspace_id, path)` | Mengaktifkan sinkronisasi folder |
| `join_workspace(path)` | Bergabung ke workspace dari folder |
| `list_notes(workspace_id, filter)` | filter: `{kind: all\|inbox\|pinned\|trash}` atau `{kind: folder, folderId}` |
| `get_note(note_id)` | Metadata satu catatan |
| `create_note(workspace_id, folder_id?, in_inbox?)` | Mengembalikan metadata catatan baru (ID-nya = ID dokumen isi) |
| `load_doc(doc_id)` | State biner dokumen |
| `apply_local_update(doc_id, update)` | Menerapkan update dari editor. Body biner; header `notetice-doc-id` dan `notetice-origin` (ID instance editor pengirim). Setelah berhasil, update disiarkan lewat event `doc-remote-update` |
| `update_note_meta(note_id, patch)` | Judul, pin, folder (`inInbox` masih diterima tapi tidak dipakai UI) |
| `move_note(note_id, folder_id?, position)` | Pindah ke folder dan/atau ubah urutan; `position`: `{kind: first\|last}` atau `{kind: after, id}` |
| `duplicate_note(note_id, folder_id?)` | Salin judul + isi ke catatan baru (ID baru, judul "… (copy)") |
| `delete_note(note_id)` / `restore_note(note_id)` | Soft delete |
| `purge_notes(workspace_id, note_ids)` / `empty_trash(workspace_id)` | Hapus permanen catatan di Sampah (tombstone tetap, isi dibuang); ditolak bila catatan belum di Sampah |
| `list_folders(workspace_id)` / `create_folder(workspace_id, name, parent_id?)` / `rename_folder(...)` / `delete_folder(...)` | Folder bertingkat (hapus = tombstone; catatan dan subfoldernya naik ke induk folder itu, tidak ikut terhapus) |
| `move_folder(workspace_id, folder_id, parent_id?, position)` | Pindah ke induk lain dan/atau ubah urutan; ditolak bila tujuannya folder itu sendiri atau subfoldernya |
| `get_profile()` / `set_profile(name)` | Pengguna lokal (`userId`, `name`); `set_profile` juga mencatat nama di `members` setiap workspace |
| `list_members(workspace_id)` | Anggota workspace (untuk nama penulis komentar); `isOwner` menandai pembuat workspace (`created_by` di map `workspace`; bila kosong dianggap pengguna lokal). Role yang membatasi akses ditunda ke Fase 3 |
| `list_workspaces()` / `create_workspace(name)` | UI: nama workspace di sidebar membuka daftar + "New workspace…"; workspace terakhir disimpan di setting `ui.workspace`, tab di `ui.tabs.<workspace_id>` |
| `list_inbox(workspace_id)` / `mark_inbox_read(items)` | Inbox komentar; `items`: `[{noteId, commentId}]` |
| `search(workspace_id, query, limit?)` | FTS5; input bebas diubah jadi query prefix aman, judul berbobot lebih tinggi, snippet dari isi |
| `write_export_files(dir, files)` | Menulis hasil ekspor Markdown (path disanitasi, tulis atomik); konversi Markdown dilakukan di frontend dengan BlockNote |
| `app_info()` | Versi, data dir, device_id |
| `sync_now(workspace_id)` | Paksa siklus sinkron |
| `sync_status(workspace_id)` | Status + daftar perangkat |
| `get_settings()` / `set_setting(key, value)` | Kunci `quick.shortcut`, `quick.hide_on_blur`, `quick.target` (halaman tujuan terakhir), `quick.pin` (pin terakhir). Mengubah `quick.shortcut` mendaftarkan ulang pintasan global; bila tidak valid, tanpa tombol pengubah, atau sudah dipakai aplikasi lain, perintah gagal dan pintasan lama tetap aktif |

**Events (Rust → frontend)**

| Event | Payload |
|---|---|
| `doc-remote-update` | `{ docId, update, origin }`. Dikirim ke semua jendela; `NoteSync` mengabaikan event yang `origin`-nya instance-nya sendiri. Dipakai antar jendela (utama ↔ cepat) dan, mulai Fase 3, dari perangkat lain |
| `notes-changed` | `{ workspace_id }` |
| `sync-status` | `{ workspace_id, state, detail? }` |
| `menu` | ID item menu aplikasi: `new-note`, `new-tab`, `close-tab` (⌘N / ⌘T / ⌘W; ⌘W menutup tab, bukan jendela) |

---

## 9. Roadmap

### Fase 0 — Fondasi
- [ ] Amankan nama: organisasi GitHub, domain, crates.io/npm
- [x] Cargo workspace + aplikasi Tauri v2 + React/Vite
- [x] CI (GitHub Actions): `cargo fmt --check`, `cargo clippy -D warnings`, `cargo test`, lint & typecheck frontend, build macOS
- [x] Pilih lisensi, `CONTRIBUTING.md`, keputusan CLA (lihat bagian 12) — MIT OR Apache-2.0 + DCO, lihat `docs/adr/0002`

### Fase 1 — Aplikasi lokal
- [x] Migrasi SQLite + `device_id`
- [x] Dokumen meta & isi catatan (yrs ↔ Yjs)
- [x] Editor BlockNote, daftar catatan, folder, pin, Inbox, sampah
- [x] Pencarian FTS5
- [x] Ekspor ke Markdown (per catatan & seluruh workspace)

Catatan Fase 1: UI menampilkan satu workspace ("Personal", dibuat otomatis); folder bertingkat ditambahkan di Fase 1.5. Sampah awalnya hanya bisa dipulihkan; hapus permanen ditambahkan di Fase 1.7 (tombstone tetap tersinkron). Arah visual jendela utama ("Letterpress proof") dicatat di `apps/desktop/.impeccable/surfaces/` dan `apps/desktop/PRODUCT.md`.

**Selesai bila:** bisa dipakai sehari-hari di satu perangkat tanpa kehilangan data setelah restart/crash.

### Fase 1.5 — Navigasi ala Notion
- [x] Urutan manual (`order`, fractional index) untuk folder dan catatan; folder bertingkat dengan pemutus siklus
- [x] `move_folder`, `move_note`, `duplicate_note`; hapus folder menaikkan isinya ke induk
- [x] Sidebar berbentuk pohon (expand/collapse, drag untuk mengurutkan/memindah, potong/salin/tempel), bagian Pinned & Inbox, panel Sampah, hasil pencarian di sidebar
- [x] Kolom daftar catatan dihapus; tab di atas editor (beberapa catatan dari folder mana pun, dipulihkan setelah restart)
- [x] Tombol titlebar (sidebar, Inbox, catatan baru) yang menempel di pojok kiri atas saat layar penuh; menu aplikasi dengan ⌘W = tutup tab

### Fase 1.6 — Komentar & Inbox
- [x] Identitas pengguna lokal (`user_id`, nama saat pertama buka), `members` dan `created_by` di dokumen meta
- [x] Komentar inline (pada teks) dan komentar halaman, disimpan di dokumen catatan; hapus = soft delete; ID UUIDv7
- [x] `comments_index` + Inbox (komentar orang lain yang menyangkut pengguna) + status dibaca lokal
- [x] Inbox lama (`in_inbox`) dihapus dari UI

### Fase 1.7 — Menutup celah Fase 1
- [x] Hapus permanen dari Sampah (per catatan dan "Empty trash"), tombstone tetap
- [x] Halaman Profile (nama, user ID, anggota workspace, label Owner); role ditunda ke Fase 3
- [x] Buat workspace baru dan pindah workspace; workspace terakhir dan tab diingat per workspace
- [x] Komentar inline sebagai kartu di margin (tampil/sembunyi, sorot saat kursor di barisnya)

### Fase 2 — Jendela cepat
- [x] Jendela `quick` + pintasan global yang bisa diubah
- [x] Tampilan pin + checklist interaktif + input catatan cepat langsung ke halaman yang dipilih
- [x] Ikon tray/menu bar, single-instance

**Selesai bila:** dari aplikasi apa pun, pintasan → (pilih halaman) → ketik → Enter → teks tersimpan di halaman itu dalam < 1 detik.

### Fase 3 — Sinkronisasi folder

Dipecah menjadi 7 bagian kecil; tiap bagian punya branch dan PR sendiri.

- [ ] 3.1 Format `.ntc`: encoder/decoder, tes properti, spesifikasi publik `docs/sync-format.md`
  - [x] encoder + parser + tes (`notetice-sync::format`)
  - [x] spesifikasi `docs/sync-format.md`
  - [ ] target fuzz sudah ada di `crates/notetice-sync/fuzz`, tetapi belum pernah dijalankan (perlu `cargo-fuzz` + nightly)
- [ ] 3.2 ADR trait transport (sinkron) + `FolderTransport`: tulis atomik, baca, compaction
- [ ] 3.3 API sinkron di `notetice-core`: outbox, terapkan update dari perangkat lain, kursor, snapshot awal
- [ ] 3.4 `SyncEngine::sync_once` + tes konvergensi multi-perangkat (proptest)
- [ ] 3.5 Integrasi Tauri: thread latar, watcher + polling, command sync, gabung workspace
- [ ] 3.6 UI: ikon status, panel Sync di Settings, daftar perangkat; panduan berbagi folder (Google Drive, Dropbox, iCloud, Syncthing)
- [ ] 3.7 Sinkron lampiran (lihat 7.11)

**Selesai bila:** dua perangkat + satu anggota tim mengedit catatan yang sama saat offline, lalu online, dan semua berakhir dengan isi identik.

### Fase 4 — Rilis macOS
- [ ] Code signing + notarisasi (Apple Developer Program)
- [ ] Auto-update (`tauri-plugin-updater`) via GitHub Releases
- [ ] Situs/README, dokumentasi format data

### Fase 5+ — Lanjutan
- [ ] Versi Windows (uji WebView2, pintasan, jalur folder)
- [ ] Enkripsi file sinkron (Argon2 + XChaCha20-Poly1305, flag bit0)
- [ ] Tanda tangan update per perangkat (Ed25519)
- [ ] Sinkronisasi LAN peer-to-peer (mDNS)
- [ ] Transport Google Drive API (`drive.file` + opsi kredensial sendiri)
- [ ] Server self-host (PocketBase) / layanan berbayar dengan kolaborasi real-time
- [ ] Widget macOS (WidgetKit, Swift) membaca data via App Group

---

## 10. Strategi Pengujian

- **Unit test** `notetice-core`: migrasi, apply update, rebuild indeks dari dokumen meta.
- **Tes konvergensi** `notetice-sync`: simulasikan 2–4 "perangkat" dengan database terpisah dan satu folder sementara (`tempfile`). Lakukan operasi acak (buat, edit, hapus, pindah folder) di setiap perangkat, jalankan sinkron dalam urutan acak, lalu pastikan semua state identik. Gunakan `proptest` untuk menghasilkan skenario.
- **Tes ketahanan**: file setengah tertulis, checksum salah, file `.tmp`, file asing, gap seq, folder hilang di tengah sinkron, crash di antara tulis dan rename.
- **Fuzz** parser `.ntc` dengan `cargo-fuzz`.
- **Uji manual matriks layanan**: iCloud Drive, Dropbox, Google Drive for desktop (mode stream & mirror), OneDrive, Syncthing — termasuk skenario berbagi folder antar akun.

---

## 11. Risiko & Mitigasi

| Risiko | Mitigasi |
|---|---|
| Struktur Yjs BlockNote berubah antar versi | Kunci versi BlockNote; uji migrasi sebelum upgrade; simpan versi skema editor di dokumen meta |
| Folder cloud lambat/tidak andal | CRDT + cursor membuat keterlambatan aman; UI status yang jujur |
| Jumlah file membengkak | Debounce + merge update + compaction |
| Anggota tim menghapus folder perangkat lain | Data lokal tetap utuh; v2: tanda tangan Ed25519 untuk deteksi |
| Kehilangan data karena bug sinkron | Backup otomatis harian database lokal (simpan 7 terakhir); ekspor Markdown |
| Kebijakan `macOSPrivateApi` | Distribusi di luar App Store untuk v1 |

---

## 12. Lisensi & Model Komersial

- **Open-core:** aplikasi, format data, dan sinkronisasi folder sepenuhnya open-source. Produk berbayar di masa depan berupa layanan terkelola (sinkron instan, kolaborasi real-time, manajemen tim, backup), bukan fitur aplikasi yang dikunci.
- **Pilihan lisensi:**
  - *MIT/Apache-2.0* — paling bebas; pihak lain boleh membuat layanan pesaing dari kode ini.
  - *AGPL-3.0* — pihak yang menjalankan versi modifikasi sebagai layanan wajib membuka kodenya.
  - Banyak proyek: klien MIT/Apache, server AGPL atau tertutup.
- **CLA/DCO:** jika ingin tetap bisa melisensikan ulang (mis. dual licensing), pasang CLA sejak kontribusi eksternal pertama.
- **Keputusan (2026-11-19):** aplikasi, crate, dan format sinkron berlisensi **MIT OR Apache-2.0**; kontribusi memakai **DCO** (`git commit -s`), tanpa CLA. Detail di `docs/adr/0002-license-and-contributions.md`.
- **Janji ke pengguna:** format data terbuka dan terdokumentasi; pengguna selalu bisa kembali ke sinkronisasi folder gratis.

---

## 13. Nama & Identitas

**note-tice!** (dibaca *"notis"*, plesetan dari *notice*), tagline: *take note.*

- **note** — catatan; **notice** — "perhatikan": catatan yang minta diperhatikan, ditegaskan oleh tanda seru di nama dan logo.
- Logo: huruf "N" geometris dengan tanda seru (titiknya berbentuk belah ketupat), krem kertas `#F3F1E5` di atas kotak sudut-bulat hitam `#1E1E1E`. Sumber: `assets/brand/notetice-logo.png`.
- Karena `!` dan `-` tidak bisa dipakai di semua identifier, slug teknisnya **`notetice`**.
- Rebrand dari nama lama *Ichnote* (2026-11-20), sebelum ada rilis publik; data lokal lama tidak dimigrasi.

Penamaan teknis:

| Hal | Nilai |
|---|---|
| Crate | `notetice-core`, `notetice-sync` |
| Folder sinkron | `<FolderSinkron>/notetice/` |
| Folder data lokal | `<direktori data OS>/Notetice/` |
| Variabel lingkungan | `NOTETICE_DATA_DIR` |
| Skema URI lampiran | `ntc://` |
| Ekstensi file sinkron | `.ntc` |
| Magic bytes | `NTCE` |
| Bundle identifier | `app.notetice.desktop` |

Sebelum rilis publik, amankan organisasi GitHub, nama crate/npm, dan domain (`notetice.app` / `.dev` / `.com`), serta periksa PDKI dan WIPO Global Brand Database.
