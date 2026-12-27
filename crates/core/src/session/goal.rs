//! Run goals: step over a call, step out of a function, run to an address
//! (`docs/ABI.md` "Run goals").
//!
//! All three are ordinary forward execution through `Session::advance`, so snapshots, edits, line
//! counters and time travel work exactly as for `run`. What they add is a reason to stop early:
//!
//! - **Over** and **Out** watch the *call depth*: every executed `call L` / `call rs` adds 1,
//!   every executed `ret` subtracts 1, and the run stops right after the `ret` that takes the
//!   depth below its start. `sp` is deliberately not compared: a function with temporaries on
//!   the stack, or a recursive one, reaches the same `sp` (or the same `pc`) long before it
//!   returns.
//! - **Address** stops before the instruction at a given address, after at least one step.
//!
//! Code is never writable, so which addresses hold a `call` or a `ret` is computed once per
//! program ([`CallMap`]). An instruction that faults does not complete and is not counted.

use crate::consts::TEXT_START;
use crate::isa::{Instr, Reg};
use crate::machine::Status;
use crate::program::Program;

/// Flag in the result code of `run_to`: the time slice is used up and the goal is still pending;
/// calling again with [`GoalMode::Continue`] continues it.
pub const RUN_PENDING: u32 = 0x100;

/// `mode` argument of `run_to`. The numeric values are the ABI codes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GoalMode {
    /// Continue the pending goal; without one a plain run, like `run`.
    Continue = 0,
    /// On a `call`: run until the called function has returned; otherwise a single step.
    Over = 1,
    /// Run until the current function has returned.
    Out = 2,
    /// Run until `pc` is the given instruction address.
    Address = 3,
}

impl GoalMode {
    /// Mode for an ABI code.
    pub const fn from_code(code: u32) -> Option<GoalMode> {
        Some(match code {
            0 => GoalMode::Continue,
            1 => GoalMode::Over,
            2 => GoalMode::Out,
            3 => GoalMode::Address,
            _ => return None,
        })
    }
}

/// Result of one `run_to` slice.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RunResult {
    pub status: Status,
    /// `true`: only the time slice ended (`status` is PAUSED), the goal is still pending.
    /// `false`: the goal was reached (PAUSED) or something else stopped the run.
    pub pending: bool,
}

impl RunResult {
    /// ABI result: the status code, plus [`RUN_PENDING`] while the goal is pending.
    pub const fn code(self) -> u32 {
        self.status.code() | if self.pending { RUN_PENDING } else { 0 }
    }
}

/// A goal that is being worked on across time slices.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Goal {
    /// The mode the goal was started with (`Continue` = plain run).
    pub mode: GoalMode,
    /// Target address for [`GoalMode::Address`], else 0.
    pub addr: u32,
    /// Call depth relative to the function that has to return; the goal is reached when a `ret`
    /// takes it below 0. Unused for `Continue` and `Address`.
    pub depth: i64,
}

impl Goal {
    /// `true` for the modes that watch the call depth.
    pub const fn watches_depth(&self) -> bool {
        matches!(self.mode, GoalMode::Over | GoalMode::Out)
    }
}

const KIND_CALL: u8 = 1;
const KIND_RET: u8 = 2;

/// Per instruction word from [`TEXT_START`]: is it a `call`, a `ret` or neither.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct CallMap {
    kinds: Vec<u8>,
}

impl CallMap {
    pub fn new(program: &Program) -> Self {
        // The opcodes come from the ISA table, the single source.
        let call = Instr::Call { off: 0 }.opcode();
        let call_reg = Instr::CallReg { rs: Reg::R0 }.opcode();
        let ret = Instr::Ret.opcode();
        let kinds = program
            .words
            .iter()
            .map(|w| match (w >> 24) as u8 {
                op if op == call || op == call_reg => KIND_CALL,
                op if op == ret => KIND_RET,
                _ => 0,
            })
            .collect();
        CallMap { kinds }
    }

    #[inline]
    fn kind(&self, pc: u32) -> u8 {
        let i = (pc.wrapping_sub(TEXT_START) / 4) as usize;
        self.kinds.get(i).copied().unwrap_or(0)
    }

    /// `true` if the word at `pc` is a `call L` or `call rs`.
    pub fn is_call(&self, pc: u32) -> bool {
        pc.is_multiple_of(4) && self.kind(pc) == KIND_CALL
    }
}

/// The depth bookkeeping of one chunk of execution (part of the session's run observer).
pub(super) struct DepthWatch<'a> {
    pub map: &'a CallMap,
    pub depth: &'a mut i64,
}

impl DepthWatch<'_> {
    /// Counts the completed instruction at `pc`; `true` if this was the `ret` the goal waits for.
    #[inline]
    pub fn executed(&mut self, pc: u32) -> bool {
        match self.map.kind(pc) {
            KIND_CALL => {
                *self.depth += 1;
                false
            }
            KIND_RET => {
                *self.depth -= 1;
                *self.depth < 0
            }
            _ => false,
        }
    }
}
