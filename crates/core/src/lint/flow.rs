//! Follows every function through the graph and collects what it does and what is wrong with it.
//!
//! Functions are the targets of direct calls on reachable paths plus the given entries. What a
//! caller may assume about a function is its [`Summary`]. Summaries start optimistic and only get
//! worse; a function is looked at again whenever a function it depends on got worse, so in the end
//! every result was computed with final summaries (recursion included).

use super::graph::{Graph, Place};
use super::state::{RegSet, State, Value};
use crate::isa::{Cond, Instr, Reg};
use std::collections::{BTreeMap, BTreeSet};

/// A finding at word index `at`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Finding {
    pub at: usize,
    pub kind: Kind,
}

/// What was found; functions are named by the word index of their entry.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kind {
    /// The function is left with `height` bytes on the stack (negative: it took too many).
    StackAtRet { function: usize, height: i32 },
    /// The function destroys a callee-saved register it did not save.
    CalleeSaved { function: usize, reg: Reg },
    /// No path reaches the instructions from here to `last`.
    Unreachable { last: usize },
    /// The code runs on into the function `next` or past the end of the program.
    FallsThrough { next: Option<usize> },
}

/// What callers may assume about a function.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Summary {
    /// Some path may return.
    returns: bool,
    /// Some path provably returns. Without this nothing behind a call is reported.
    certain: bool,
    /// Every return to the caller leaves `sp` as it was.
    keeps_sp: bool,
    /// Every path that ends in a `ret` provably returns with height 0.
    balanced: bool,
    /// Registers that provably have their old value after every return.
    keeps: RegSet,
}

impl Summary {
    const BEST: Summary = Summary {
        returns: false,
        certain: false,
        keeps_sp: true,
        balanced: true,
        keeps: RegSet::MAX,
    };
    /// Nothing is known.
    const WORST: Summary = Summary {
        returns: true,
        certain: false,
        keeps_sp: false,
        balanced: false,
        keeps: 0,
    };
    /// The effect of a plain `ret`, seen as a jump into a function that returns at once.
    const RET: Summary = Summary {
        returns: true,
        certain: true,
        ..Summary::BEST
    };

    fn merge(self, o: Summary) -> Summary {
        Summary {
            returns: self.returns || o.returns,
            certain: self.certain || o.certain,
            keeps_sp: self.keeps_sp && o.keeps_sp,
            balanced: self.balanced && o.balanced,
            keeps: self.keeps & o.keeps,
        }
    }

    /// Registers whose value survives a call.
    fn kept_by_call(self) -> RegSet {
        let sp = 1 << Reg::Sp.index();
        if self.keeps_sp {
            self.keeps | sp
        } else {
            self.keeps & !sp
        }
    }
}

/// Result of following one function (or the main program).
#[derive(Clone, Debug)]
struct Outcome {
    summary: Summary,
    findings: BTreeSet<Finding>,
    /// Functions called or jumped to.
    uses: BTreeSet<usize>,
    /// Starts of the blocks that were reached.
    blocks: BTreeSet<usize>,
    /// Contains a jump to a computed address: say nothing about this function.
    computed: bool,
    /// May continue at a place the graph does not show.
    jumps_anywhere: bool,
}

/// Limit for the work of one analysis (instructions and stack words looked at). Ordinary programs
/// of full size need far less; it stops programs built to be slow within a few seconds.
const MAX_WORK: usize = 20_000_000;

/// The analysis of a whole program.
pub struct Analysis<'a> {
    graph: &'a Graph,
    work: usize,
    functions: BTreeMap<usize, Summary>,
    /// By entry; contains 0 for the main program if no function starts there.
    outcomes: BTreeMap<usize, Outcome>,
}

impl<'a> Analysis<'a> {
    /// `None` if the program needs more than [`MAX_WORK`].
    pub fn run(graph: &'a Graph, entries: &BTreeSet<usize>) -> Option<Analysis<'a>> {
        let mut a = Analysis {
            graph,
            work: 0,
            functions: BTreeMap::new(),
            outcomes: BTreeMap::new(),
        };
        let mut queue = BTreeSet::new();
        if graph.instr(0).is_some() {
            queue.insert(0);
        }
        for &e in entries.iter().filter(|&&e| graph.instr(e).is_some()) {
            a.functions.insert(e, Summary::BEST);
            queue.insert(e);
        }
        while let Some(entry) = queue.pop_first() {
            let (outcome, work) = a.follow(entry)?;
            a.work = work;
            for &f in &outcome.uses {
                if a.functions.contains_key(&f) {
                    continue;
                }
                a.functions.insert(f, Summary::BEST);
                queue.insert(f);
                // Whoever ran through this code before now stops at its entry.
                let through = a.outcomes.iter().filter(|(_, o)| o.blocks.contains(&f));
                queue.extend(through.map(|(&e, _)| e));
                if outcome.blocks.contains(&f) {
                    queue.insert(entry);
                }
            }
            if let Some(old) = a.functions.get(&entry).copied() {
                let new = old.merge(outcome.summary);
                if new != old {
                    a.functions.insert(entry, new);
                    let users = a.outcomes.iter().filter(|(_, o)| o.uses.contains(&entry));
                    queue.extend(users.map(|(&e, _)| e));
                    if outcome.uses.contains(&entry) {
                        queue.insert(entry);
                    }
                }
            }
            a.outcomes.insert(entry, outcome);
        }
        Some(a)
    }

    pub fn findings(&self) -> BTreeSet<Finding> {
        let all = self.outcomes.values();
        all.flat_map(|o| o.findings.iter().copied()).collect()
    }

    /// `true` if some reachable jump may lead to a place the graph does not show.
    pub fn jumps_anywhere(&self) -> bool {
        self.outcomes.values().any(|o| o.jumps_anywhere)
    }

    /// For every word: does some path execute it?
    pub fn reached(&self) -> Vec<bool> {
        let mut reached = vec![false; self.graph.len()];
        for &block in self.outcomes.values().flat_map(|o| &o.blocks) {
            let mut i = block;
            loop {
                if let Some(slot) = reached.get_mut(i) {
                    *slot = true;
                }
                if self.graph.instr(i).is_none_or(ends_block) || self.graph.is_leader(i + 1) {
                    break;
                }
                i += 1;
            }
        }
        reached
    }

    /// Follows all paths from `entry` until nothing new is learned, then collects the results.
    /// Also returns the work done so far; `None` if it is too much.
    fn follow(&self, entry: usize) -> Option<(Outcome, usize)> {
        let mut work = self.work;
        let called = self.functions.contains_key(&entry);
        let mut walk = Walk {
            analysis: self,
            entry,
            called,
            out: Outcome::new(),
        };
        let mut states = BTreeMap::from([(entry, State::entry(called))]);
        let mut queue = BTreeSet::from([entry]);
        while let Some(block) = queue.pop_first() {
            let Some(state) = states.get(&block).cloned() else {
                continue;
            };
            for (next, state) in walk.block(block, state) {
                work += (next.saturating_sub(block)).min(64) + 16 + state.depth();
                let changed = match states.get_mut(&next) {
                    Some(old) => old.join(&state),
                    None => {
                        states.insert(next, state);
                        true
                    }
                };
                if changed {
                    queue.insert(next);
                }
            }
            if work > MAX_WORK {
                return None;
            }
        }
        // Only the final states count: earlier ones knew too much.
        walk.out = Outcome::new();
        for (&block, state) in &states {
            walk.block(block, state.clone());
        }
        let mut out = walk.out;
        out.blocks = states.into_keys().collect();
        if out.computed {
            out.findings.clear();
            out.summary = Summary {
                certain: out.summary.certain,
                ..Summary::WORST
            };
        }
        Some((out, work))
    }
}

impl Outcome {
    fn new() -> Outcome {
        Outcome {
            summary: Summary::BEST,
            findings: BTreeSet::new(),
            uses: BTreeSet::new(),
            blocks: BTreeSet::new(),
            computed: false,
            jumps_anywhere: false,
        }
    }
}

fn ends_block(i: &Instr) -> bool {
    matches!(
        i,
        Instr::Halt
            | Instr::Ret
            | Instr::Jump { .. }
            | Instr::Call { .. }
            | Instr::JumpReg { .. }
            | Instr::CallReg { .. }
    )
}

/// One walk through a function.
struct Walk<'a> {
    analysis: &'a Analysis<'a>,
    entry: usize,
    /// `false` for the main program, which has no caller and no convention to keep.
    called: bool,
    out: Outcome,
}

type Edges = Vec<(usize, State)>;

impl Walk<'_> {
    /// Runs one block from `state` and returns the blocks that can follow inside this function.
    fn block(&mut self, start: usize, mut state: State) -> Edges {
        let graph = self.analysis.graph;
        let mut edges = Edges::new();
        let mut i = start;
        loop {
            let Some(instr) = graph.instr(i) else {
                return edges;
            };
            match *instr {
                Instr::Halt => return edges,
                Instr::Ret => {
                    self.leave(i, &state, Summary::RET);
                    return edges;
                }
                Instr::JumpReg { .. } => {
                    self.computed_jump();
                    return edges;
                }
                Instr::Jump { cond, off } => {
                    if let Some(s) = state.clone().assume(cond, true) {
                        self.jump(i, graph.target(i, off), s, &mut edges);
                    }
                    if cond != Cond::Always
                        && let Some(s) = state.assume(cond, false)
                    {
                        self.run_on(i, s, &mut edges);
                    }
                    return edges;
                }
                Instr::Call { off } => {
                    let summary = self.call(i, graph.target(i, off), &state);
                    if summary.returns {
                        state.after_call(summary.kept_by_call(), summary.certain);
                        self.run_on(i, state, &mut edges);
                    }
                    return edges;
                }
                Instr::CallReg { .. } => {
                    self.computed_jump();
                    state.after_call(Summary::WORST.kept_by_call(), false);
                    self.run_on(i, state, &mut edges);
                    return edges;
                }
                _ => state.step(instr, i),
            }
            if graph.is_leader(i + 1) || graph.instr(i + 1).is_none() {
                self.run_on(i, state, &mut edges);
                return edges;
            }
            i += 1;
        }
    }

    fn computed_jump(&mut self) {
        self.out.computed = true;
        self.out.jumps_anywhere = true;
    }

    fn found(&mut self, at: usize, state: &State, kind: Kind) {
        if state.is_certain() {
            self.out.findings.insert(Finding { at, kind });
        }
    }

    /// `true` if `i` is the entry of another function.
    fn is_other_function(&self, i: usize) -> bool {
        i != self.entry && self.analysis.functions.contains_key(&i)
    }

    /// What is known about the function at `f`, which this one now depends on.
    fn use_function(&mut self, f: usize) -> Summary {
        self.out.uses.insert(f);
        let known = self.analysis.functions.get(&f);
        known.copied().unwrap_or(Summary::BEST)
    }

    fn call(&mut self, at: usize, target: Place, state: &State) -> Summary {
        match target {
            Place::Code(f) => self.use_function(f),
            Place::End => {
                self.found(at, state, Kind::FallsThrough { next: None });
                Summary::WORST
            }
            // Both stop the machine.
            Place::Trap | Place::Fault => Summary::BEST,
        }
    }

    fn jump(&mut self, at: usize, target: Place, state: State, edges: &mut Edges) {
        match target {
            Place::Code(f) if self.is_other_function(f) => {
                let summary = self.use_function(f);
                if summary.returns {
                    self.leave(at, &state, summary);
                }
            }
            Place::Code(next) => edges.push((next, state)),
            Place::End => self.past_the_end(at, &state),
            Place::Trap | Place::Fault => {}
        }
    }

    /// The missing `ret` or `halt` is the finding; do not call the code behind a call of this
    /// function unreachable as well.
    fn past_the_end(&mut self, at: usize, state: &State) {
        self.found(at, state, Kind::FallsThrough { next: None });
        self.out.summary.returns = true;
        self.out.summary.certain |= state.is_certain();
    }

    /// Execution continues with the instruction after `at` without a jump.
    fn run_on(&mut self, at: usize, state: State, edges: &mut Edges) {
        let graph = self.analysis.graph;
        match graph.after(at) {
            Place::Code(f) if self.is_other_function(f) => {
                let summary = self.use_function(f);
                // `.step` called by its own function: running into it is an ordinary loop entry.
                if self.called && graph.is_own_label(self.entry, f) {
                    if summary.returns {
                        self.leave(at, &state, summary);
                    }
                    return;
                }
                let next = Some(f);
                self.found(
                    graph.before_padding(at),
                    &state,
                    Kind::FallsThrough { next },
                );
                // The missing `ret` is the finding; do not blame its consequences as well.
                if summary.returns {
                    let findings = self.out.findings.clone();
                    self.leave(at, &state, summary);
                    self.out.findings = findings;
                }
            }
            Place::Code(next) => edges.push((next, state)),
            Place::End => self.past_the_end(graph.before_padding(at), &state),
            Place::Trap | Place::Fault => {}
        }
    }

    /// The function ends at `at`: by a `ret`, or by a jump into another function (`via`) that
    /// returns in its place.
    fn leave(&mut self, at: usize, state: &State, via: Summary) {
        let out = &mut self.out;
        out.summary.returns = true;
        let kept = state.intact() & via.keeps;
        // What this exit means for the caller, if it goes back there at all.
        let mut seen = Summary {
            keeps: kept,
            certain: via.certain && state.is_certain(),
            ..via
        };
        match state.sp() {
            Some(0) if state.slot(0) == Value::Return => {}
            Some(off) if !self.called => {
                // The main program has no return address; with nothing on its stack `ret` faults.
                out.jumps_anywhere |= off < 0;
            }
            // The return address was replaced: a computed jump.
            Some(0) => return self.computed_jump(),
            Some(off) => {
                let top = state.slot(off);
                // A number that only looks like an address is more likely a forgotten `pop`.
                let is_target = match top {
                    Value::Const(c) => self.analysis.graph.is_label(c),
                    v => v.may_be_code(),
                };
                if is_target {
                    return self.computed_jump();
                }
                // Whatever `ret` takes instead could be the address of any instruction.
                out.jumps_anywhere |= top != Value::Return;
                // `ret` takes something else for the return address and does not come back to the
                // caller, unless the function has moved the return address itself.
                if top != Value::Return && !state.return_moved() && via.balanced {
                    seen = Summary {
                        certain: seen.certain,
                        ..Summary::RET
                    };
                } else {
                    seen.keeps_sp = false;
                }
                seen.balanced = false;
                if via.balanced {
                    self.found(
                        at,
                        state,
                        Kind::StackAtRet {
                            function: self.entry,
                            height: off.wrapping_neg(),
                        },
                    );
                }
            }
            None => {
                out.jumps_anywhere = true;
                seen.certain = false;
                seen.keeps_sp = false;
                seen.balanced = false;
            }
        }
        self.out.summary = self.out.summary.merge(seen);
        if self.called {
            for (reg, write) in state.clobbered() {
                self.found(
                    write,
                    state,
                    Kind::CalleeSaved {
                        function: self.entry,
                        reg,
                    },
                );
            }
        }
    }
}
