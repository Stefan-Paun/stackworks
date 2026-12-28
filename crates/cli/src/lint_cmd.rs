//! `lint`: static checks of a program before it runs (`stapelwerk_core::lint`, `docs/LEVELS.md`).

use crate::args::Parsed;
use crate::levels_cmds::section_first_line;
use crate::program_cmds::{LibraryName, print_diag_lines, print_diags, read_text};
use stapelwerk_core::asm::{MnemonicFilter, assemble};
use stapelwerk_core::level::parse;
use stapelwerk_core::lint::{TooComplex, lint};
use stapelwerk_core::program::SymbolKind;
use std::collections::BTreeSet;
use std::io::Write;
use std::path::Path;

/// Exit code 0: no warnings; 1: warnings, or the program could not be checked (not readable, does
/// not assemble, lacks a function the level calls, is too complex); 2: usage error.
pub fn cmd_lint(p: &Parsed, out: &mut dyn Write, err: &mut dyn Write) -> u8 {
    let path = &p.positional[0];
    let is_setz = |s: &str| {
        let ext = Path::new(s).extension();
        ext.is_some_and(|e| e.eq_ignore_ascii_case("sz"))
    };
    for file in [Some(path.as_str()), p.value("--library")]
        .into_iter()
        .flatten()
    {
        if is_setz(file) {
            let _ = writeln!(
                err,
                "stapelwerk: lint checks assembly, but '{file}' is a Setzwerk program; compile it first: stapelwerk compile {file} -o out.s"
            );
            return 2;
        }
    }
    if p.flag("--level") && p.flag("--library") {
        let _ = writeln!(
            err,
            "stapelwerk: --library cannot be combined with --level (the level brings its own library)"
        );
        return 2;
    }
    // The library with its name and first line, the mnemonic filter, and the functions that are
    // called from outside.
    let mut library: Option<(String, String, u32)> = None;
    let mut filter = MnemonicFilter::All;
    let mut calls = BTreeSet::new();
    if let Some(level_path) = p.value("--level") {
        let Some(src) = read_text(level_path, err) else {
            return 1;
        };
        let level = match parse(&src) {
            Ok(l) => l,
            Err(diags) => {
                print_diags(level_path, None, &diags, err);
                return 1;
            }
        };
        library = level.section("library").map(|text| {
            let first_line = section_first_line(&src, "library").unwrap_or(1);
            (text.to_string(), level_path.to_string(), first_line)
        });
        calls.extend(level.tests.iter().filter_map(|t| t.call.clone()));
        filter = level.filter;
    } else if let Some(lib_path) = p.value("--library") {
        let Some(text) = read_text(lib_path, err) else {
            return 1;
        };
        library = Some((text, lib_path.to_string(), 1));
    }
    let Some(src) = read_text(path, err) else {
        return 1;
    };
    let lib_name = library.as_ref().map(|(_, name, first_line)| LibraryName {
        name,
        first_line: *first_line,
    });
    let lib_text = library.as_ref().map(|(text, _, _)| text.as_str());
    let program = match assemble(&src, lib_text, &filter) {
        Ok(prog) => prog,
        Err(diags) => {
            print_diags(path, lib_name.as_ref(), &diags, err);
            return 1;
        }
    };
    let mut complete = true;
    for name in &calls {
        if program.symbol(name).map(|s| s.kind) != Some(SymbolKind::Code) {
            let _ = writeln!(
                err,
                "stapelwerk: the level calls '{name}', but '{path}' has no such code label"
            );
            complete = false;
        }
    }
    let entries: Vec<&str> = calls.iter().map(String::as_str).collect();
    let warnings = match lint(&program, &entries) {
        Ok(w) => w,
        Err(TooComplex) => {
            let _ = writeln!(
                err,
                "stapelwerk: '{path}' was not checked: too many paths and stack words to follow"
            );
            return 1;
        }
    };
    print_diag_lines(path, lib_name.as_ref(), &warnings, err);
    if !warnings.is_empty() {
        let _ = writeln!(err, "stapelwerk: {} warning(s) in '{path}'", warnings.len());
    } else if complete {
        let _ = writeln!(out, "ok: no warnings");
    }
    u8::from(!(complete && warnings.is_empty()))
}
