//! Static checks of an assembled program: the typical mistakes with functions, found before running.
//!
//! [`lint`] works on the control-flow graph of the assembled words ([`graph`]) and follows every
//! function from its entry to its exits with abstract values ([`state`], [`flow`]). It reports
//! `lint.*` diagnostics (`docs/ERRORS.md`). They are warnings: they never change what assembles.
//!
//! **Certainty first.** Whatever cannot be proven is unknown, and unknown means silence:
//!
//! - every conditional jump may go both ways, unless the flags already tested on this path exclude it;
//! - a way that known register values rule out is followed, but nothing is reported there;
//! - where two paths meet with different values (for example stack heights), the value is unknown;
//! - a function that contains `jmp rs`, `call rs` or a `ret` to a computed address gets no
//!   `lint.stack_at_ret`, `lint.callee_saved` or `lint.falls_through`;
//! - `lint.unreachable` is off for the whole program as long as it contains such a jump or a `ret`
//!   that does not provably take its return address, because these may lead anywhere;
//! - behind a call of a function that may never return, nothing is reported;
//! - two assumptions remain: a store through an unknown address does not hit a saved register or a
//!   return address on the stack, and a pushed argument or function result is not the address of an
//!   instruction that a later `ret` is meant to jump to (a word loaded from memory may be one).

mod flow;
mod graph;
mod state;

use crate::diag::{Diagnostic, FILE_PLAYER};
use crate::program::{Program, SymbolKind};
use flow::{Analysis, Finding, Kind};
use graph::Graph;
use std::collections::BTreeSet;

/// The program was not checked because following all its paths takes too long.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TooComplex;

/// Checks `program` and returns the warnings in address order (player first, then library).
///
/// `entries` are labels that are called from outside, like the `call` label of a level's tests;
/// names that are not code labels are ignored. Lines come from the line map, which has no columns:
/// `col` is always 1 and `len` 0.
///
/// The work is limited: a program built to be slow ends in [`TooComplex`], never in "no warnings".
pub fn lint(program: &Program, entries: &[&str]) -> Result<Vec<Diagnostic>, TooComplex> {
    let graph = Graph::new(program);
    let entries: BTreeSet<usize> = entries
        .iter()
        .filter_map(|name| program.symbol(name))
        .filter(|s| s.kind == SymbolKind::Code)
        .filter_map(|s| u32::try_from(s.value).ok())
        .filter_map(|addr| graph.index_of(addr))
        .collect();
    let analysis = Analysis::run(&graph, &entries).ok_or(TooComplex)?;
    let mut findings = analysis.findings();
    if !analysis.jumps_anywhere() {
        findings.extend(unreachable(&graph, &analysis.reached()));
    }
    Ok(findings
        .into_iter()
        .filter_map(|f| to_diagnostic(program, &graph, &f))
        .collect())
}

/// One finding per connected run of player instructions that no path reaches. Unused library
/// functions are normal, so the library is left out.
fn unreachable(graph: &Graph, reached: &[bool]) -> Vec<Finding> {
    let dead =
        |i: usize| graph.instr(i).is_some() && graph.file(i) == Some(FILE_PLAYER) && !reached[i];
    let mut out = Vec::new();
    let mut i = 0;
    while i < graph.len() {
        if !dead(i) {
            i += 1;
            continue;
        }
        let start = i;
        while i < graph.len() && dead(i) {
            i += 1;
        }
        // Padding of `.align` is not the player's code.
        let first = (start..i).find(|&k| !graph.maybe_padding(k));
        let last = (start..i).rev().find(|&k| !graph.maybe_padding(k));
        if let (Some(first), Some(last)) = (first, last) {
            out.push(Finding {
                at: first,
                kind: Kind::Unreachable { last },
            });
        }
    }
    out
}

fn to_diagnostic(program: &Program, graph: &Graph, f: &Finding) -> Option<Diagnostic> {
    let line = |i: usize| program.line_of(graph.addr(i));
    let at = line(f.at)?;
    let new = |key| Diagnostic::new(key, at.file, at.line, 1, 0);
    Some(match f.kind {
        Kind::StackAtRet { function, height } => new("lint.stack_at_ret")
            .arg("function", name_of(program, graph.addr(function)))
            .arg("height", height),
        Kind::CalleeSaved { function, reg } => new("lint.callee_saved")
            .arg("function", name_of(program, graph.addr(function)))
            .arg("reg", reg.name()),
        Kind::Unreachable { last } => {
            new("lint.unreachable").arg("last_line", line(last).map_or(at.line, |e| e.line))
        }
        Kind::FallsThrough { next: None } => new("lint.falls_through"),
        Kind::FallsThrough { next: Some(next) } => {
            new("lint.falls_through").arg("next", name_of(program, graph.addr(next)))
        }
    })
}

/// Label at `addr` (a global one if there is one), else the address itself.
fn name_of(program: &Program, addr: u32) -> String {
    let labels = || {
        program
            .symbols
            .iter()
            .filter(|s| s.kind == SymbolKind::Code && s.value == addr as i64)
    };
    labels()
        .find(|s| !s.is_local())
        .or_else(|| labels().next())
        .map_or_else(|| format!("0x{addr:04X}"), |s| s.name.clone())
}
