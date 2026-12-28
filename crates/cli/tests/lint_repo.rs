//! `lint` over the correct programs of this repository: a warning about one of them is a false
//! alarm, or a real flaw that belongs into [`KNOWN`] with a reason.

use stapelwerk_core::asm::{MnemonicFilter, assemble};
use stapelwerk_core::diag::Diagnostic;
use stapelwerk_core::level::{Language, Level, parse};
use stapelwerk_core::lint::lint;
use stapelwerk_core::program::Program;
use stapelwerk_core::runner::{assemble_level, assemble_reference};
use std::path::{Path, PathBuf};
use std::process::Command;

/// Real flaws that stay: (file name, key, line, reason). None so far.
const KNOWN: &[(&str, &str, u32, &str)] = &[];

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// (file stem, content) of every file in `dir` with extension `ext`, sorted.
fn files(dir: &str, ext: &str) -> Vec<(String, String)> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(repo().join(dir))
        .expect("directory exists")
        .map(|e| e.expect("directory entry").path())
        .filter(|p| p.extension().is_some_and(|x| x == ext))
        .collect();
    files.sort();
    files
        .iter()
        .map(|p| {
            let name = p.file_stem().unwrap().to_string_lossy().into_owned();
            (name, std::fs::read_to_string(p).unwrap())
        })
        .collect()
}

fn level(id: &str) -> Level {
    let path = repo().join("levels").join(format!("{id}.lvl"));
    parse(&std::fs::read_to_string(path).unwrap()).expect("level parses")
}

fn lint_in_level(level: &Level, program: &Program) -> Vec<Diagnostic> {
    let calls: Vec<&str> = level
        .tests
        .iter()
        .filter_map(|t| t.call.as_deref())
        .collect();
    lint(program, &calls).unwrap()
}

fn report(problems: &mut Vec<String>, name: &str, warnings: &[Diagnostic]) {
    for w in warnings {
        let known = |k: &&(&str, &str, u32, &str)| (k.0, k.1, k.2) == (name, w.key, w.line);
        if !KNOWN.iter().any(|k| known(&k)) {
            problems.push(format!("{name}: {w:?}"));
        }
    }
}

#[test]
fn level_references_have_no_warnings() {
    let mut problems = Vec::new();
    let mut checked = 0;
    for (id, src) in files("levels", "lvl") {
        let level = parse(&src).expect("level parses");
        if level.language != Language::Asm {
            continue;
        }
        let program = assemble_reference(&level)
            .expect("level has a reference")
            .expect("reference assembles");
        report(&mut problems, &id, &lint_in_level(&level, &program));
        checked += 1;
    }
    assert!(checked >= 30, "only {checked} references");
    assert!(problems.is_empty(), "{}", problems.join("\n"));
}

#[test]
fn second_solutions_have_no_warnings() {
    let mut problems = Vec::new();
    let solutions = files("tests/solutions", "s");
    assert!(solutions.len() >= 28, "only {}", solutions.len());
    for (id, src) in &solutions {
        let level = level(id);
        let program = assemble_level(&level, src).expect("solution assembles");
        report(&mut problems, id, &lint_in_level(&level, &program));
    }
    assert!(problems.is_empty(), "{}", problems.join("\n"));
}

/// The compiler emits dead jumps on purpose (for example after a `return` inside `if … else`), so
/// `lint.unreachable` does not count for its output.
fn compiled(src: &str, name: &str) -> Vec<Diagnostic> {
    let asm = stapelwerk_setz::compile(src, name).expect("program compiles");
    let program = assemble(&asm, None, &MnemonicFilter::All).expect("output assembles");
    let mut warnings = lint(&program, &[]).unwrap();
    warnings.retain(|w| w.key != "lint.unreachable");
    warnings
}

#[test]
fn compiled_programs_have_no_warnings() {
    let mut problems = Vec::new();
    let programs = files("crates/setz/programs", "sz");
    assert!(programs.len() >= 25, "only {}", programs.len());
    for (name, src) in &programs {
        report(&mut problems, name, &compiled(src, name));
    }
    assert!(problems.is_empty(), "{}", problems.join("\n"));
}

/// The generator of the compiler's differential test, with recursion and stack arguments.
#[test]
fn compiled_random_programs_have_no_warnings() {
    let mut problems = Vec::new();
    for seed in 0..500 {
        let source = stapelwerk_setz::random::program(seed).source;
        let name = format!("random program {seed}");
        report(&mut problems, &name, &compiled(&source, "random.sz"));
    }
    assert!(problems.is_empty(), "{}", problems.join("\n"));
}

/// The compiled programs with one `pop fp` left out: each time the function loses its balance, and
/// the checks have to notice.
#[test]
fn a_removed_pop_is_noticed() {
    let (mut removed, mut noticed) = (0, 0);
    for (name, src) in files("crates/setz/programs", "sz") {
        let asm = stapelwerk_setz::compile(&src, &name).unwrap();
        let lines: Vec<&str> = asm.lines().collect();
        for (i, _) in lines
            .iter()
            .enumerate()
            .filter(|(_, l)| l.trim() == "pop fp")
        {
            let mut broken = lines.clone();
            broken[i] = "";
            let program = assemble(&broken.join("\n"), None, &MnemonicFilter::All).unwrap();
            removed += 1;
            let hit = |w: &Diagnostic| w.key == "lint.stack_at_ret" && w.line as usize > i;
            noticed += u32::from(lint(&program, &[]).unwrap().iter().any(hit));
        }
    }
    assert!(removed >= 30, "{removed}");
    assert_eq!(noticed, removed);
}

#[test]
fn start_code_of_level_5_3_is_reported() {
    let level = level("5-3-der-vergessene-pop");
    let start = level.section("start").expect("start code");
    // The path that forgets `pop r4` ends in the first `ret`.
    let ret = 1 + start.lines().position(|l| l.trim() == "ret").unwrap();
    let file = Path::new(env!("CARGO_TARGET_TMPDIR")).join("lint-5-3.s");
    std::fs::write(&file, start).unwrap();
    let out = Command::new(env!("CARGO_BIN_EXE_stapelwerk"))
        .arg("lint")
        .arg(&file)
        .arg("--level")
        .arg(repo().join("levels/5-3-der-vergessene-pop.lvl"))
        .output()
        .expect("run stapelwerk lint");
    assert_eq!(out.status.code(), Some(1));
    let err = String::from_utf8_lossy(&out.stderr);
    let mut lines = err.lines();
    let first = lines.next().unwrap();
    assert!(
        first.contains(&format!(
            "lint-5-3.s:{ret}:1: a path leaves 'max3' here with a stack height of 4 bytes"
        )),
        "{err}"
    );
    assert!(first.ends_with("[lint.stack_at_ret]"), "{err}");
    assert!(lines.next().unwrap().contains("1 warning(s)"), "{err}");
    assert_eq!(lines.next(), None);
}
