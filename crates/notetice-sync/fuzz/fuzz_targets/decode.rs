#![no_main]

use libfuzzer_sys::fuzz_target;
use notetice_sync::format::{decode, encode};

// Arbitrary bytes must never panic, and anything that decodes must re-encode to a file that
// decodes to the same value.
fuzz_target!(|data: &[u8]| {
    if let Ok(file) = decode(data) {
        let again = encode(&file).expect("a decoded file fits the format");
        assert_eq!(decode(&again).expect("re-encoded file decodes"), file);
    }
});
