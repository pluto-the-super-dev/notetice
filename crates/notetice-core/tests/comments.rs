//! Comments and the Inbox: who sees which comment, read state, soft deletes, and trash.
#![allow(clippy::unwrap_used)]

use notetice_core::{CommentRef, InboxItem, Store};
use uuid::Uuid;
use yrs::types::ToJson;
use yrs::updates::decoder::Decode;
use yrs::{Any, Array, ArrayPrelim, Doc, Map, MapPrelim, MapRef, Out, ReadTxn, Transact, Update};

const BOB: &str = "01a1f9b0-0000-7000-8000-00000000000b";
const CAROL: &str = "01a1f9b0-0000-7000-8000-00000000000c";

/// A Yjs client editing the stored note, like the editor does: loads the state, changes the
/// `threads` map, and returns the update.
fn edit_threads(state: &[u8], f: impl FnOnce(&mut yrs::TransactionMut, &MapRef)) -> Vec<u8> {
    let doc = Doc::new();
    let threads = doc.get_or_insert_map("threads");
    let mut txn = doc.transact_mut();
    txn.apply_update(Update::decode_v1(state).unwrap()).unwrap();
    let before = txn.state_vector();
    f(&mut txn, &threads);
    drop(txn);
    doc.transact().encode_state_as_update_v1(&before)
}

fn body(text: &str) -> Any {
    Any::from_json(&format!(
        r#"[{{"type":"paragraph","content":[{{"type":"text","text":"{text}","styles":{{}}}}],"children":[]}}]"#
    ))
    .unwrap()
}

fn comment(id: &str, user: &str, at: i64, text: &str) -> MapPrelim {
    MapPrelim::from([
        ("id", Any::from(id)),
        ("userId", Any::from(user)),
        ("createdAt", Any::from(at as f64)),
        ("updatedAt", Any::from(at as f64)),
        ("body", body(text)),
        ("metadata", Any::Null),
    ])
}

fn start_thread(
    txn: &mut yrs::TransactionMut,
    threads: &MapRef,
    thread: &str,
    kind: Option<&str>,
    first: MapPrelim,
) {
    let metadata = kind.map_or(Any::Null, |k| {
        Any::from_json(&format!(r#"{{"kind":"{k}"}}"#)).unwrap()
    });
    let entry = MapPrelim::from([
        ("id", yrs::In::Any(Any::from(thread))),
        ("createdAt", yrs::In::Any(Any::from(1.0))),
        ("updatedAt", yrs::In::Any(Any::from(1.0))),
        ("resolved", yrs::In::Any(Any::Bool(false))),
        ("metadata", yrs::In::Any(metadata)),
        ("comments", yrs::In::Array(ArrayPrelim::default())),
    ]);
    let t = threads.insert(txn, thread, entry);
    let Some(Out::YArray(list)) = t.get(txn, "comments") else {
        panic!("no comments array")
    };
    list.push_back(txn, first);
}

fn reply(txn: &mut yrs::TransactionMut, threads: &MapRef, thread: &str, c: MapPrelim) {
    let Some(Out::YMap(t)) = threads.get(txn, thread) else {
        panic!("no thread {thread}")
    };
    let Some(Out::YArray(list)) = t.get(txn, "comments") else {
        panic!("no comments array")
    };
    list.push_back(txn, c);
}

fn excerpts(items: &[InboxItem]) -> Vec<(String, bool)> {
    let mut v: Vec<_> = items.iter().map(|i| (i.excerpt.clone(), i.read)).collect();
    v.sort();
    v
}

fn setup() -> (Store, Uuid, Uuid) {
    let mut store = Store::open_in_memory().unwrap();
    store.set_user_name("Me").unwrap();
    let ws = store.create_workspace("Personal").unwrap().id;
    let note = store.create_note(ws, None, false).unwrap().id;
    (store, ws, note)
}

fn apply(store: &mut Store, note: Uuid, f: impl FnOnce(&mut yrs::TransactionMut, &MapRef)) {
    let state = store.load_doc(note).unwrap();
    store
        .apply_local_update(note, &edit_threads(&state, f))
        .unwrap();
}

#[test]
fn others_starting_threads_on_my_note_reach_the_inbox() {
    let (mut store, ws, note) = setup();
    let me = store.user_id().to_string();
    apply(&mut store, note, |txn, t| {
        start_thread(txn, t, "t1", None, comment("c1", BOB, 10, "Bob asks"));
        // Bob talking to himself in his own thread: not for me.
        reply(txn, t, "t1", comment("c2", BOB, 11, "Bob again"));
        start_thread(
            txn,
            t,
            "t2",
            Some("page"),
            comment("c3", BOB, 12, "Bob on the page"),
        );
        // My own comments never show.
        start_thread(txn, t, "t3", None, comment("c4", &me, 13, "Mine"));
    });
    let items = store.inbox(ws).unwrap();
    assert_eq!(
        excerpts(&items),
        vec![
            ("Bob asks".to_owned(), false),
            ("Bob on the page".to_owned(), false)
        ]
    );
    let page = items
        .iter()
        .find(|i| i.excerpt == "Bob on the page")
        .unwrap();
    assert_eq!(page.kind, notetice_core::ThreadKind::Page);
    assert!(page.starts_thread);
    assert_eq!(page.note_id, note);
}

#[test]
fn replying_marks_earlier_comments_read_and_later_replies_arrive() {
    let (mut store, ws, note) = setup();
    let me = store.user_id().to_string();
    apply(&mut store, note, |txn, t| {
        start_thread(txn, t, "t1", None, comment("c1", CAROL, 10, "Carol starts"));
        reply(txn, t, "t1", comment("c2", BOB, 11, "Bob joins"));
    });
    // On my note, Carol starting a thread reaches me; Bob's reply in her thread does not.
    assert_eq!(
        excerpts(&store.inbox(ws).unwrap()),
        vec![("Carol starts".to_owned(), false)]
    );

    // I reply: what came before counts as seen.
    apply(&mut store, note, |txn, t| {
        reply(txn, t, "t1", comment("c3", &me, 20, "I answer"))
    });
    assert_eq!(
        excerpts(&store.inbox(ws).unwrap()),
        vec![
            ("Bob joins".to_owned(), true),
            ("Carol starts".to_owned(), true)
        ]
    );

    // Later replies in a thread I wrote in are new.
    apply(&mut store, note, |txn, t| {
        reply(txn, t, "t1", comment("c4", BOB, 30, "Bob replies"))
    });
    let items = store.inbox(ws).unwrap();
    assert_eq!(items[0].excerpt, "Bob replies");
    assert!(!items[0].read);
    assert!(!items[0].starts_thread);

    store
        .mark_inbox_read(&[CommentRef {
            note_id: note,
            comment_id: "c4".to_owned(),
        }])
        .unwrap();
    assert!(store.inbox(ws).unwrap().iter().all(|i| i.read));
}

#[test]
fn deleted_comments_and_trashed_notes_leave_the_inbox() {
    let (mut store, ws, note) = setup();
    apply(&mut store, note, |txn, t| {
        start_thread(txn, t, "t1", None, comment("c1", BOB, 10, "Keep"));
        start_thread(txn, t, "t2", None, comment("c2", BOB, 11, "Gone"));
    });
    // Soft delete, as the thread store does.
    apply(&mut store, note, |txn, t| {
        let Some(Out::YMap(thread)) = t.get(txn, "t2") else {
            panic!()
        };
        let Some(Out::YArray(list)) = thread.get(txn, "comments") else {
            panic!()
        };
        let Some(Out::YMap(c)) = list.get(txn, 0) else {
            panic!()
        };
        c.insert(txn, "deletedAt", Any::from(50.0));
        c.insert(txn, "body", Any::Undefined);
    });
    assert_eq!(
        excerpts(&store.inbox(ws).unwrap()),
        vec![("Keep".to_owned(), false)]
    );
    // The comment is still in the document (tombstone), only hidden.
    let doc_state = store.load_doc(note).unwrap();
    let doc = Doc::new();
    let threads = doc.get_or_insert_map("threads");
    doc.transact_mut()
        .apply_update(Update::decode_v1(&doc_state).unwrap())
        .unwrap();
    assert_eq!(threads.len(&doc.transact()), 2);
    let _ = threads.to_json(&doc.transact());

    store.delete_note(note).unwrap();
    assert!(store.inbox(ws).unwrap().is_empty());
    store.restore_note(note).unwrap();
    assert_eq!(store.inbox(ws).unwrap().len(), 1);
}

#[test]
fn duplicates_and_rebuilds_do_not_resurface_comments() {
    let (mut store, ws, note) = setup();
    apply(&mut store, note, |txn, t| {
        start_thread(txn, t, "t1", None, comment("c1", BOB, 10, "Hi"))
    });
    store
        .mark_inbox_read(&[CommentRef {
            note_id: note,
            comment_id: "c1".to_owned(),
        }])
        .unwrap();
    let copy = store.duplicate_note(note, None).unwrap();
    let items = store.inbox(ws).unwrap();
    assert_eq!(items.len(), 2, "the copy carries the thread");
    assert!(items.iter().all(|i| i.read), "copied comments are not news");
    assert!(items.iter().any(|i| i.note_id == copy.id));

    store.rebuild_index().unwrap();
    let after = store.inbox(ws).unwrap();
    assert_eq!(after.len(), 2);
    assert!(
        after.iter().all(|i| i.read),
        "read state survives an index rebuild"
    );
}
