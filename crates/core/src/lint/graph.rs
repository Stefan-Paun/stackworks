//! Basic blocks over the assembled words of player and library.

use crate::consts::TEXT_START;
use crate::diag::FILE_PLAYER;
use crate::isa::{Instr, decode};
use crate::program::{Program, SymbolKind};
use std::collections::BTreeSet;

/// Where a jump, a call or the next instruction leads.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Place {
    /// An instruction of the player or the library.
    Code(usize),
    /// The words behind the code: the zero word after the player's code or the end of the text.
    End,
    /// The test trap (`__trap`), a `halt`.
    Trap,
    /// Not in the code region, or not a valid instruction: the machine stops with a fault.
    Fault,
}

/// The words of a program with their blocks. Instructions are named by their word index.
pub struct Graph {
    instrs: Vec<Option<Instr>>,
    files: Vec<Option<u8>>,
    /// `true` where a basic block starts.
    leader: Vec<bool>,
    /// Addresses of all code labels, and of those that have a global one.
    labels: BTreeSet<u32>,
    global_labels: BTreeSet<u32>,
    trap: Option<usize>,
    /// `true` if the player's `.text` contains `nop` words from `.align`.
    player_padding: bool,
}

impl Graph {
    pub fn new(program: &Program) -> Graph {
        let n = program.words.len();
        let mut files = vec![None; n];
        for e in &program.linemap {
            if let Some(slot) = index(e.addr).and_then(|i| files.get_mut(i)) {
                *slot = Some(e.file);
            }
        }
        let instrs: Vec<Option<Instr>> = program
            .words
            .iter()
            .zip(&files)
            .map(|(&w, file)| file.and_then(|_| decode(w).ok()))
            .collect();
        let code_labels = |global_only: bool| -> BTreeSet<u32> {
            program
                .symbols
                .iter()
                .filter(|s| s.kind == SymbolKind::Code && !(global_only && s.is_local()))
                .filter_map(|s| u32::try_from(s.value).ok())
                .collect()
        };
        let labels = code_labels(false);
        let mut leader = vec![false; n];
        let mut mark = |i: i64| {
            if let Some(slot) = usize::try_from(i).ok().and_then(|i| leader.get_mut(i)) {
                *slot = true;
            }
        };
        mark(0);
        for &addr in &labels {
            mark(index(addr).map_or(-1, |i| i as i64));
        }
        for (i, instr) in instrs.iter().enumerate() {
            let next = i as i64 + 1;
            match instr {
                Some(Instr::Jump { off, .. } | Instr::Call { off }) => {
                    mark(i as i64 + *off as i64);
                    mark(next);
                }
                Some(Instr::Ret | Instr::Halt | Instr::JumpReg { .. } | Instr::CallReg { .. })
                | None => mark(next),
                Some(_) => {}
            }
        }
        // Padding has a line-map entry but does not count towards the size.
        let player_words = program.player_lines().count();
        Graph {
            instrs,
            files,
            leader,
            labels,
            global_labels: code_labels(true),
            trap: index(program.trap_addr).filter(|&t| t < n),
            player_padding: player_words > program.size as usize,
        }
    }

    /// Number of words.
    pub fn len(&self) -> usize {
        self.instrs.len()
    }

    /// The instruction at `i`; `None` for words that are not code of the player or the library.
    pub fn instr(&self, i: usize) -> Option<&Instr> {
        self.instrs.get(i)?.as_ref()
    }

    pub fn file(&self, i: usize) -> Option<u8> {
        self.files.get(i).copied().flatten()
    }

    pub fn is_leader(&self, i: usize) -> bool {
        self.leader.get(i).copied().unwrap_or(false)
    }

    pub fn addr(&self, i: usize) -> u32 {
        TEXT_START + 4 * i as u32
    }

    /// Word index of an address inside the text.
    pub fn index_of(&self, addr: u32) -> Option<usize> {
        index(addr).filter(|&i| i < self.len())
    }

    /// `true` if a code label has this address.
    pub fn is_label(&self, addr: u32) -> bool {
        self.labels.contains(&addr)
    }

    /// `true` if `i` has a local label (`.name`) that belongs to the global label at `function`.
    pub fn is_own_label(&self, function: usize, i: usize) -> bool {
        let (f, a) = (self.addr(function), self.addr(i));
        f < a && self.is_label(a) && self.global_labels.range(..=a).next_back() == Some(&f)
    }

    /// Target of a jump or call at `i` with a distance of `off` words.
    pub fn target(&self, i: usize, off: i32) -> Place {
        match usize::try_from(i as i64 + off as i64) {
            Ok(t) if t < self.len() => self.place(t),
            _ => Place::Fault,
        }
    }

    /// The instruction executed after `i` if `i` does not jump.
    pub fn after(&self, i: usize) -> Place {
        match self.place(i + 1) {
            Place::Trap => Place::End,
            p => p,
        }
    }

    fn place(&self, i: usize) -> Place {
        if self.instr(i).is_some() {
            Place::Code(i)
        } else if self.trap == Some(i) {
            Place::Trap
        } else if self.file(i).is_some() {
            Place::Fault
        } else {
            Place::End
        }
    }

    /// `true` for a `nop` that may come from `.align`. The line map does not tell them apart in
    /// the library, so there every `nop` counts.
    pub fn maybe_padding(&self, i: usize) -> bool {
        self.instr(i) == Some(&Instr::Nop)
            && (self.file(i) != Some(FILE_PLAYER) || self.player_padding)
    }

    /// The instruction to name when the code runs on after `i`: the last one before padding.
    pub fn before_padding(&self, i: usize) -> usize {
        let mut k = i;
        while self.maybe_padding(k) {
            match k.checked_sub(1).map(|p| (p, self.instr(p))) {
                Some((_, None | Some(Instr::Ret | Instr::Halt | Instr::JumpReg { .. }))) | None => {
                    return i;
                }
                Some((_, Some(Instr::Jump { cond, .. }))) if *cond == crate::isa::Cond::Always => {
                    return i;
                }
                Some((p, Some(_))) => k = p,
            }
        }
        k
    }
}

fn index(addr: u32) -> Option<usize> {
    let off = addr.checked_sub(TEXT_START)?;
    (off % 4 == 0).then_some(off as usize / 4)
}
