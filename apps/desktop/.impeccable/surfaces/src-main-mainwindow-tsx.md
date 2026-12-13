---
version: 1
slug: "src-main-mainwindow-tsx"
primary_target: "src/main/MainWindow.tsx"
related_targets: []
---

# Main window — surface brief

Scope: main window (`src/main/`), visitor mode: Operate. Task: write and find notes; sidebar (search, Pinned, Inbox, folder/note tree, Trash), tabs, editor (title + BlockNote). Frequent, all-day use; keyboard-first; light/dark follows the OS; WCAG AA.

## Direction contract

FORM: Letterpress proof — seed:f9cdadb56c0a5167 (assigned).

THESIS: A note is ink pressed onto stock: the editor is a clean proof sheet, the shell is the ink. Refuses the grey-on-grey sidebar-plus-white-page default.

OWN-WORLD: Deep blue-black ink sidebar shell; off-white proof stock for list and editor (dark mode: ink stock, paper-white type); one amber ink accent for selection and focus (changed from indigo at the user's request, 2026-11-19); proof red only for Trash/destructive. One sturdy grotesk (system UI stack) on a 4px grid, tabular numerals for dates.

STORY: The visitor sees where notes live (the sidebar tree), keeps several notes open side by side in tabs, and always knows whether their words are safely on disk.

FIRST VIEWPORT: Ink sidebar left (titlebar controls: sidebar / Inbox / New note; workspace name, search, Pinned, Inbox, the folder and note tree, Trash), editor right under a strip of tabs, with large title input and BlockNote content. (Changed from three columns on 2026-11-21 at the user's request: the note list column was removed.)

SIGNATURE: Registration mark beside the note title: a crop-mark ⊕ drawn dashed while an update is pending, inked solid once persisted, struck through on error. Raise from emission-line rail: state carried in line form (dash/solid/strike), not hue. Raise from Crouwel grid: every spacing on one 4px grid.

RISK: Ink shell may feel heavy in light mode; keep it to the sidebar only.
