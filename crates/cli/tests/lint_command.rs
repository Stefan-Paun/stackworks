//! `stapelwerk lint` through the real binary: output, exit codes and refused input.

use std::path::{Path, PathBuf};
use std::process::Command;

/// Runs `lint` with `args` in a folder of its own that contains `files`.
fn lint(test: &str, files: &[(&str, &str)], args: &[&str]) -> (i32, String, String) {
    let dir: PathBuf = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("lint-{test}"));
    std::fs::create_dir_all(&dir).unwrap();
    for (name, content) in files {
        std::fs::write(dir.join(name), content).unwrap();
    }
    let out = Command::new(env!("CARGO_BIN_EXE_stapelwerk"))
        .current_dir(&dir)
        .arg("lint")
        .args(args)
        .output()
        .expect("run stapelwerk lint");
    (
        out.status.code().unwrap(),
        String::from_utf8(out.stdout).unwrap(),
        String::from_utf8(out.stderr).unwrap(),
    )
}

const LEVEL: &str = include_str!("../../../levels/6-2-falscher-fibonacci.lvl");

#[test]
fn clean_program() {
    let (code, out, err) = lint("clean", &[("a.s", "call f\nhalt\nf: ret\n")], &["a.s"]);
    assert_eq!(
        (code, out.as_str(), err.as_str()),
        (0, "ok: no warnings\n", "")
    );
}

#[test]
fn every_warning_has_a_text() {
    let src = "main: call f\n call g\n jmp end\n\nf: push r0\n mov r5, 1\n ret\n\
               g: mov r0, 1\nh: call h\nend: call h\n";
    let (code, out, err) = lint("texts", &[("a.s", src)], &["a.s"]);
    assert_eq!((code, out.as_str()), (1, ""));
    assert_eq!(
        err,
        "a.s:6:1: 'f' overwrites r5 here without saving it on the stack first [lint.callee_saved]\n\
         a.s:7:1: a path leaves 'f' here with a stack height of 4 bytes instead of 0 (push and pop do not match) [lint.stack_at_ret]\n\
         a.s:8:1: the code runs on past its end here: ret, jmp or halt is missing (next comes 'h') [lint.falls_through]\n\
         stapelwerk: 3 warning(s) in 'a.s'\n"
    );
    let (code, _, err) = lint("dead", &[("a.s", "halt\nmov r0, 1\nhalt\n")], &["a.s"]);
    assert_eq!(code, 1);
    assert!(
        err.starts_with(
            "a.s:2:1: no path reaches the code from here to line 3 [lint.unreachable]\n"
        ),
        "{err}"
    );
    let (code, _, err) = lint("end", &[("a.s", "nop\n")], &["a.s"]);
    assert_eq!(code, 1);
    assert!(
        err.contains("a.s:1:1: ") && err.contains("(next comes the end of the program)"),
        "{err}"
    );
}

#[test]
fn library_lines() {
    let files = [("a.s", "call f\nhalt\n"), ("lib.s", "\nf: push r0\nret\n")];
    let (code, _, err) = lint("library", &files, &["a.s", "--library", "lib.s"]);
    assert_eq!(code, 1);
    assert!(err.starts_with("lib.s:3:1: a path leaves 'f'"), "{err}");
    assert!(err.contains("[lint.stack_at_ret] [library]\n"), "{err}");
}

#[test]
fn level_calls_the_function() {
    // Nobody calls `fib` in the program itself; the tests of the level do.
    let bad = "fib: push r0\n ret\n";
    let args = ["a.s", "--level", "l.lvl"];
    assert_eq!(lint("alone", &[("a.s", bad)], &["a.s"]).0, 0);
    let (code, _, err) = lint("level", &[("a.s", bad), ("l.lvl", LEVEL)], &args);
    assert_eq!(code, 1);
    assert!(err.starts_with("a.s:2:1: a path leaves 'fib'"), "{err}");
    // Without that function the program cannot be checked: never a silent "ok".
    let files = [("a.s", "halt\n.data\nfib: .word 1\n"), ("l.lvl", LEVEL)];
    let (code, out, err) = lint("missing", &files, &args);
    assert_eq!((code, out.as_str()), (1, ""));
    assert!(err.contains("the level calls 'fib'"), "{err}");
}

#[test]
fn setzwerk_is_refused() {
    for name in ["a.sz", "A.SZ"] {
        let (code, out, err) = lint("setz", &[(name, "fn main() { }\n")], &[name]);
        assert_eq!((code, out.as_str()), (2, ""));
        assert!(
            err.contains("compile it first: stapelwerk compile"),
            "{err}"
        );
    }
}

#[test]
fn programs_that_cannot_be_checked() {
    let files = [
        ("a.s", "frob r1\n"),
        ("ok.s", "halt\n"),
        ("bad.lvl", "[nonsense]\n"),
    ];
    let run = |args: &[&str]| lint("broken", &files, args);
    let (code, out, err) = run(&["a.s"]);
    assert_eq!((code, out.as_str()), (1, ""));
    assert!(
        err.contains("a.s:1:1: ") && err.contains("[asm.unknown_mnemonic]"),
        "{err}"
    );
    for args in [
        &["none.s"][..],
        &["ok.s", "--library", "none.s"],
        &["ok.s", "--level", "none.lvl"],
    ] {
        let (code, out, err) = run(args);
        assert_eq!((code, out.as_str()), (1, ""), "{args:?}");
        assert!(err.contains("cannot read"), "{args:?}: {err}");
    }
    let (code, _, err) = run(&["ok.s", "--level", "bad.lvl"]);
    assert_eq!(code, 1);
    assert!(err.contains("bad.lvl:1:"), "{err}");
    // Usage errors.
    assert_eq!(run(&[]).0, 2);
    assert_eq!(run(&["ok.s", "a.s"]).0, 2);
    assert_eq!(run(&["ok.s", "--level", "l", "--library", "l"]).0, 2);
}
