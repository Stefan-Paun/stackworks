//! `stapelwerk isa-js` must reproduce `web/js/isa-data.js` byte for byte
//! (regenerate with `cargo run -q -p stapelwerk-cli -- isa-js > web/js/isa-data.js`).

use std::process::Command;

#[test]
fn isa_js_matches_the_web_data() {
    let out = Command::new(env!("CARGO_BIN_EXE_stapelwerk"))
        .arg("isa-js")
        .output()
        .expect("run stapelwerk");
    assert!(out.status.success());
    let expected = include_str!("../../../web/js/isa-data.js");
    assert!(
        out.stdout == expected.as_bytes(),
        "web/js/isa-data.js is stale; regenerate it with `stapelwerk isa-js`"
    );
}

#[test]
fn isa_js_takes_no_arguments() {
    let out = Command::new(env!("CARGO_BIN_EXE_stapelwerk"))
        .args(["isa-js", "extra"])
        .output()
        .expect("run stapelwerk");
    assert_eq!(out.status.code(), Some(2));
    assert!(out.stdout.is_empty());
}
