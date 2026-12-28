//! What is known about registers, stack and flags at one point of a function.

use crate::consts::{DATA_START, TEXT_START};
use crate::cpu::alu;
use crate::isa::{AluOp, Cond, FlagEffect, Instr, Mem, Reg};
use std::collections::BTreeMap;

/// A value as far as it can be proven.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Value {
    /// What register `reg` held on entry, plus `off`. For `sp`, offset 0 is the address of the
    /// return address, so a negative offset means bytes on the stack.
    Entry {
        reg: Reg,
        off: i32,
    },
    Const(u32),
    /// The return address of the function.
    Return,
    /// Not known, and possibly the address of an instruction: loaded from memory outside the
    /// stack, or computed from something that could be one.
    Address,
    Unknown,
}

impl Value {
    fn plus(self, d: i32) -> Value {
        match self {
            Value::Entry { reg, off } => Value::Entry {
                reg,
                off: off.wrapping_add(d),
            },
            Value::Const(c) => Value::Const(c.wrapping_add_signed(d)),
            Value::Address => Value::Address,
            _ => Value::Unknown,
        }
    }

    /// `true` if the value may be meant as the address of an instruction.
    pub fn may_be_code(self) -> bool {
        let in_text = |c: u32| (TEXT_START..DATA_START).contains(&c) && c.is_multiple_of(4);
        match self {
            Value::Address => true,
            Value::Const(c) => in_text(c),
            // An index added to a label.
            Value::Entry { reg, off } => reg != Reg::Sp && in_text(off as u32),
            _ => false,
        }
    }

    /// What is left of two values that differ or were combined.
    fn blur(self, other: Value) -> Value {
        if self.may_be_code() || other.may_be_code() {
            Value::Address
        } else {
            Value::Unknown
        }
    }

    fn join(self, other: Value) -> Value {
        if self == other {
            self
        } else {
            self.blur(other)
        }
    }
}

/// Set of possible flag words: bit f is set if the flags may be f.
type FlagSet = u16;

/// Every flag word an instruction can produce: Z and N never hold together.
const ANY_FLAGS: FlagSet = 0x7777;

/// Bit set of registers (bit = [`Reg::index`]).
pub type RegSet = u16;

const fn bit(r: Reg) -> RegSet {
    1 << r.index()
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct State {
    regs: [Value; Reg::COUNT],
    /// Known stack words by offset from the entry `sp`; a missing word is unknown.
    slots: BTreeMap<i32, Value>,
    /// Callee-saved registers whose entry value may have been put on the stack.
    saved: RegSet,
    /// Callee-saved registers whose entry value may have been stored somewhere else.
    escaped: RegSet,
    /// First write (word index) that destroyed the unsaved entry value of a register.
    lost: [Option<usize>; Reg::COUNT],
    flags: FlagSet,
    /// The flag word calculated from known values, if any. It never excludes a path, it only
    /// makes the other way uncertain.
    expected: Option<u32>,
    /// The return address was loaded into a register, so the function may return in its own way.
    return_moved: bool,
    /// Some path provably gets here. `false` behind a call that may never return and behind a
    /// jump that known values decide the other way.
    certain: bool,
}

impl State {
    /// State at the entry of a function (`called`) or at the start of the main program.
    pub fn entry(called: bool) -> State {
        let mut slots = BTreeMap::new();
        if called {
            slots.insert(0, Value::Return);
        }
        State {
            regs: Reg::ALL.map(|reg| Value::Entry { reg, off: 0 }),
            slots,
            saved: 0,
            escaped: 0,
            lost: [None; Reg::COUNT],
            flags: ANY_FLAGS,
            expected: None,
            return_moved: false,
            certain: true,
        }
    }

    /// Merges the state of another path; `true` if something changed. Only ever loses knowledge,
    /// so repeated merging ends.
    pub fn join(&mut self, other: &State) -> bool {
        let before = self.clone();
        for (a, b) in self.regs.iter_mut().zip(&other.regs) {
            *a = a.join(*b);
        }
        for k in other.slots.keys() {
            self.slots.entry(*k).or_insert(Value::Unknown);
        }
        self.slots.retain(|k, v| {
            *v = v.join(other.slot(*k));
            *v != Value::Unknown
        });
        self.saved |= other.saved;
        self.escaped |= other.escaped;
        // What an uncertain path has overwritten does not count on a certain one.
        if other.certain && !self.certain {
            self.lost = other.lost;
        } else if other.certain == self.certain {
            for (a, b) in self.lost.iter_mut().zip(&other.lost) {
                *a = match (*a, *b) {
                    (Some(x), Some(y)) => Some(x.min(y)),
                    (x, y) => x.or(y),
                };
            }
        }
        self.flags |= other.flags;
        if self.expected != other.expected {
            self.expected = None;
        }
        self.return_moved |= other.return_moved;
        self.certain |= other.certain;
        *self != before
    }

    pub fn reg(&self, r: Reg) -> Value {
        self.regs[r.index()]
    }

    /// Offset of `sp` from its entry value.
    pub fn sp(&self) -> Option<i32> {
        stack_offset(self.reg(Reg::Sp))
    }

    pub fn slot(&self, off: i32) -> Value {
        self.slots.get(&off).copied().unwrap_or(Value::Unknown)
    }

    /// The value a load of the stack word at `off` gives. Numbers may have been changed through a
    /// pointer or by a callee, so they are not trusted.
    fn reload(&self, off: i32) -> Value {
        match self.slot(off) {
            v @ Value::Const(_) => v.blur(Value::Unknown),
            v => v,
        }
    }

    pub fn return_moved(&self) -> bool {
        self.return_moved
    }

    pub fn is_certain(&self) -> bool {
        self.certain
    }

    /// Number of known stack words, the part of a state that makes it expensive.
    pub fn depth(&self) -> usize {
        self.slots.len()
    }

    fn is_intact(&self, r: Reg) -> bool {
        self.reg(r) == Value::Entry { reg: r, off: 0 }
    }

    /// Registers that hold their entry value.
    pub fn intact(&self) -> RegSet {
        let ok = |r: &Reg| self.is_intact(*r);
        Reg::ALL.into_iter().filter(ok).map(bit).sum()
    }

    /// Registers that were overwritten unsaved and do not have their entry value back, with the
    /// place of the write.
    pub fn clobbered(&self) -> impl Iterator<Item = (Reg, usize)> + '_ {
        Reg::ALL
            .into_iter()
            .filter(|r| !self.is_intact(*r))
            .filter_map(|r| self.lost[r.index()].map(|at| (r, at)))
    }

    /// The state after a conditional jump that was taken or not; `None` if the flags exclude it.
    pub fn assume(mut self, cond: Cond, taken: bool) -> Option<State> {
        for f in 0..16 {
            if cond.holds(f) != taken {
                self.flags &= !(1 << f);
            }
        }
        if self.expected.is_some_and(|f| cond.holds(f) != taken) {
            self.certain = false;
        }
        (self.flags != 0).then_some(self)
    }

    /// Effect of a call that returned. `kept` are the registers the callee provably preserves;
    /// `sp` counts as one of them. `certain`: the callee provably can return.
    pub fn after_call(&mut self, kept: RegSet, certain: bool) {
        self.certain &= certain;
        for r in Reg::ALL {
            if kept & bit(r) == 0 {
                self.regs[r.index()] = Value::Unknown;
            }
        }
        // Below sp the callee has used the stack itself.
        match self.sp() {
            Some(sp) => self.slots.retain(|k, _| *k >= sp),
            None => self.slots.clear(),
        }
        self.flags = ANY_FLAGS;
        self.expected = None;
    }

    /// Effect of an instruction that is not a jump, call or `ret`, at word index `at`.
    pub fn step(&mut self, instr: &Instr, at: usize) {
        match *instr {
            Instr::Mov { rd, rs } => self.write(rd, self.reg(rs), at),
            Instr::MovI { rd, imm } => self.write(rd, Value::Const(imm as i32 as u32), at),
            Instr::MovHi { rd, imm } => {
                let v = match self.reg(rd) {
                    Value::Const(c) => Value::Const((imm as u32) << 16 | (c & 0xFFFF)),
                    _ => Value::Unknown,
                };
                self.write(rd, v, at);
            }
            Instr::Lea { rd, m } => self.write(rd, self.address(m), at),
            Instr::Alu { op, rd, rs1, rs2 } => {
                let same = rs1 == rs2 && matches!(op, AluOp::Sub | AluOp::Xor | AluOp::Cmp);
                let (a, b) = if same {
                    (Value::Const(0), Value::Const(0))
                } else {
                    (self.reg(rs1), self.reg(rs2))
                };
                return self.calculate(op, rd, a, b, at);
            }
            Instr::AluI { op, rd, rs1, imm } => {
                return self.calculate(op, rd, self.reg(rs1), Value::Const(imm as u32), at);
            }
            Instr::Neg { rd, .. }
            | Instr::Not { rd, .. }
            | Instr::Ldb { rd, .. }
            | Instr::Ldbs { rd, .. } => self.write(rd, Value::Unknown, at),
            Instr::Ld { rd, m } => {
                let v = stack_offset(self.address(m)).map_or(Value::Address, |k| self.reload(k));
                self.write(rd, v, at);
            }
            Instr::St { rs, m } => self.store(self.address(m), Some(self.reg(rs))),
            Instr::Stb { m, .. } => self.store(self.address(m), None),
            Instr::Push { rs } => {
                let (v, sp) = (self.reg(rs), self.reg(Reg::Sp).plus(-4));
                self.write(Reg::Sp, sp, at);
                self.store(sp, Some(v));
            }
            Instr::Pop { rd } => {
                let v = self.sp().map_or(Value::Unknown, |k| self.reload(k));
                self.write(Reg::Sp, self.reg(Reg::Sp).plus(4), at);
                self.write(rd, v, at);
            }
            Instr::Sys { .. } => self.write(Reg::R0, Value::Unknown, at),
            // `nop`; jumps are handled by the caller.
            _ => {}
        }
        if instr.flag_effect() != FlagEffect::None {
            self.flags = ANY_FLAGS;
            self.expected = None;
        }
    }

    /// An ALU instruction. With two known operands the result is known too.
    fn calculate(&mut self, op: AluOp, rd: Reg, a: Value, b: Value, at: usize) {
        self.flags = ANY_FLAGS;
        self.expected = None;
        let v = match (op, a, b) {
            (_, Value::Const(x), Value::Const(y)) => match alu(op, x, y) {
                Ok((r, f)) => {
                    self.expected = Some(f);
                    Value::Const(r)
                }
                Err(_) => Value::Unknown,
            },
            (AluOp::Add, a, Value::Const(c)) => a.plus(c as i32),
            (AluOp::Add, Value::Const(c), b) => b.plus(c as i32),
            (AluOp::Sub, a, Value::Const(c)) => a.plus((c as i32).wrapping_neg()),
            _ => Value::Unknown,
        };
        if op.writes_rd() {
            let v = if v == Value::Unknown { a.blur(b) } else { v };
            self.write(rd, v, at);
        }
    }

    fn address(&self, m: Mem) -> Value {
        match m {
            Mem::Based { base, off } => self.reg(base).plus(off as i32),
            Mem::Abs { addr } => Value::Const(addr as u32),
        }
    }

    fn write(&mut self, rd: Reg, v: Value, at: usize) {
        self.regs[rd.index()] = v;
        if v == Value::Return {
            self.return_moved = true;
        }
        if !rd.is_callee_saved() {
            return;
        }
        if self.is_intact(rd) {
            self.lost[rd.index()] = None;
            // Restored from the stack: unless a copy is still there, it is unsaved again.
            if let Some(sp) = self.sp()
                && !self.slots.range(sp..).any(|(_, v)| is_from(*v, rd))
            {
                self.saved &= !bit(rd);
            }
        } else if (self.saved | self.escaped) & bit(rd) == 0 {
            self.lost[rd.index()].get_or_insert(at);
        }
    }

    /// Stores a word, or a byte (`None`).
    fn store(&mut self, address: Value, v: Option<Value>) {
        let on_stack = stack_offset(address);
        if let Some(Value::Entry { reg, .. }) = v
            && reg.is_callee_saved()
        {
            match on_stack {
                Some(_) => self.saved |= bit(reg),
                None => self.escaped |= bit(reg),
            }
        }
        if let Some(k) = on_stack {
            for old in k.saturating_sub(3)..=k.saturating_add(3) {
                self.slots.remove(&old);
            }
            if let Some(v) = v.filter(|v| *v != Value::Unknown) {
                self.slots.insert(k, v);
            }
        }
    }
}

fn stack_offset(v: Value) -> Option<i32> {
    match v {
        Value::Entry { reg: Reg::Sp, off } => Some(off),
        _ => None,
    }
}

fn is_from(v: Value, r: Reg) -> bool {
    matches!(v, Value::Entry { reg, .. } if reg == r)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::isa::{FLAG_N, FLAG_Z};

    #[test]
    fn any_flags_excludes_exactly_zero_and_negative() {
        for f in 0..16u32 {
            let both = f & FLAG_Z != 0 && f & FLAG_N != 0;
            assert_eq!(ANY_FLAGS >> f & 1 == 0, both, "{f}");
        }
    }

    #[test]
    fn tested_flags_exclude_paths() {
        let s = State::entry(true).assume(Cond::Z, false).unwrap();
        assert!(s.clone().assume(Cond::Nz, false).is_none());
        assert!(s.clone().assume(Cond::Gt, false).is_some());
        // A new comparison forgets the old one.
        let mut s = s;
        s.step(
            &Instr::AluI {
                op: AluOp::Cmp,
                rd: Reg::R0,
                rs1: Reg::R1,
                imm: 0,
            },
            0,
        );
        assert!(s.assume(Cond::Nz, false).is_some());
    }
}
