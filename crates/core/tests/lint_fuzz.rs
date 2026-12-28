//! Random programs against the static checks: they never panic, always end, and what they claim is
//! compared with real runs of the machine. An instruction reported as unreachable must never
//! execute, and a `ret` reported with a stack height must have exactly that height.

mod machine_util;

use machine_util::*;
use stapelwerk_core::asm::{MnemonicFilter, assemble};
use stapelwerk_core::diag::{Arg, Diagnostic, key_args};
use stapelwerk_core::isa::{AluOp, Cond, Instr, Mem, Reg, decode};
use stapelwerk_core::lint::lint;
use stapelwerk_core::machine::{Machine, MachineConfig, Status};
use stapelwerk_core::program::{LineEntry, Program};
use stapelwerk_core::rng::SplitMix64;
use std::collections::BTreeSet;
use std::time::{Duration, Instant};

/// Gives every word a line (its index + 1), so findings can be traced back to words.
fn with_lines(mut p: Program) -> Program {
    p.linemap = (0..p.words.len() as u32)
        .map(|i| LineEntry {
            addr: 0x100 + 4 * i,
            file: 0,
            line: i + 1,
        })
        .collect();
    p.size = p.words.len() as u32;
    p
}

fn arg<'a>(d: &'a Diagnostic, name: &str) -> &'a Arg {
    let found = d.args.iter().find(|(n, _)| *n == name);
    &found.unwrap_or_else(|| panic!("{d:?}")).1
}

/// What the warnings claim, by line.
struct Claims {
    unreachable: BTreeSet<u32>,
    /// (line, function, height)
    heights: Vec<(u32, String, i64)>,
}

fn claims(program: &Program) -> Claims {
    let mut c = Claims {
        unreachable: BTreeSet::new(),
        heights: Vec::new(),
    };
    for d in lint(program, &[]).unwrap() {
        assert!(key_args(d.key).is_some());
        match d.key {
            "lint.unreachable" => {
                let &Arg::Int(last) = arg(&d, "last_line") else {
                    panic!("{d:?}")
                };
                c.unreachable.extend(d.line..=last as u32);
            }
            "lint.stack_at_ret" => match (arg(&d, "function"), arg(&d, "height")) {
                (Arg::Str(f), Arg::Int(h)) => c.heights.push((d.line, f.clone(), *h)),
                _ => panic!("{d:?}"),
            },
            _ => {}
        }
    }
    c
}

struct Frame {
    entry: u32,
    sp: u32,
}

/// Runs `program` and compares every step with the claims. Returns how many reported heights were
/// seen. The comparison ends where the machine leaves the ground the checks stand on: a `ret` that
/// does not go back to its caller, or a store that hits a saved word.
fn compare(program: &Program, claims: &Claims, seed: u32) -> u32 {
    let words = &program.words;
    let call_targets: BTreeSet<u32> = (0u32..)
        .zip(words)
        .filter_map(|(i, &w)| match decode(w) {
            Ok(Instr::Call { off }) => Some((0x100 + 4 * i).wrapping_add_signed(4 * off)),
            _ => None,
        })
        .collect();
    let mut m = Machine::new(
        program,
        MachineConfig {
            budget: 3000,
            seed,
            ..config()
        },
    );
    m.tapes.in_ints = vec![1, 0, -5, 7];
    let mut frames: Vec<Frame> = Vec::new();
    let mut pushed: BTreeSet<u32> = BTreeSet::new();
    let mut seen = 0;
    loop {
        let (pc, sp, regs) = (m.state.pc, m.state.regs[Reg::Sp.index()], m.state.regs);
        let line = (pc - 0x100) / 4 + 1;
        let instr = words.get(line as usize - 1).and_then(|&w| decode(w).ok());
        let Some(instr) = instr else { return seen };
        assert!(
            !claims.unreachable.contains(&line),
            "line {line} runs: {words:08X?}"
        );
        let taken = matches!(instr, Instr::Jump { cond, .. } if cond.holds(m.state.flags));
        if let Some(f) = frames.last()
            && (taken || instr == Instr::Ret)
        {
            for (_, function, height) in claims.heights.iter().filter(|c| c.0 == line) {
                if *function == format!("0x{:04X}", f.entry) {
                    let real = f.sp.wrapping_sub(sp) as i32 as i64;
                    assert_eq!(real, *height, "line {line}: {words:08X?}");
                    seen += 1;
                }
            }
        }
        if let Instr::St { m: at, .. } | Instr::Stb { m: at, .. } = instr {
            let a = at.effective_address(&regs) & !3;
            let through_sp = matches!(at, Mem::Based { base: Reg::Sp, .. });
            if pushed.contains(&a) && !through_sp {
                return seen;
            }
        }
        if m.step() != Status::Paused {
            return seen;
        }
        let (next, new_sp) = (m.state.pc, m.state.regs[Reg::Sp.index()]);
        match instr {
            // Arguments may be changed; saved registers and return addresses may not.
            Instr::Push { rs } if rs.is_callee_saved() => {
                pushed.insert(new_sp);
            }
            Instr::Push { .. } => {
                pushed.remove(&new_sp);
            }
            Instr::Call { .. } | Instr::CallReg { .. } => {
                pushed.insert(new_sp);
                frames.push(Frame {
                    entry: next,
                    sp: new_sp,
                });
            }
            Instr::Ret => match frames.pop() {
                Some(f) if f.sp == sp => {}
                _ => return seen,
            },
            // Another function takes over.
            _ if call_targets.contains(&next) => {
                if let Some(f) = frames.last_mut()
                    && f.entry != next
                {
                    *f = Frame {
                        entry: next,
                        sp: new_sp,
                    };
                }
            }
            _ => {}
        }
    }
}

#[test]
fn random_words() {
    let mut rng = SplitMix64::new(0x0011_4701);
    for i in 0..20_000 {
        let p = with_lines(random_program(&mut rng));
        compare(&p, &claims(&p), i);
        // Without a line map there is nothing to report.
        assert!(lint(&random_program(&mut rng), &[]).unwrap().is_empty());
    }
}

/// Main program and a few functions made of the instructions the checks reason about.
fn random_functions(rng: &mut SplitMix64) -> Program {
    let functions = 1 + rng.below(4) as usize;
    let lengths: Vec<usize> = (0..=functions)
        .map(|_| 3 + rng.below(12) as usize)
        .collect();
    let starts: Vec<usize> = (0..=functions).map(|f| lengths[..f].iter().sum()).collect();
    let mut code = Vec::new();
    for (f, &len) in lengths.iter().enumerate() {
        let framed = f > 0 && len >= 6 && rng.chance(1, 2);
        for k in 0..len {
            let here = code.len();
            let last = k + 1 == len;
            code.push(match k {
                _ if last && f == 0 => HALT,
                _ if last && rng.chance(9, 10) => Instr::Ret,
                0 if framed => Instr::Push { rs: Reg::Fp },
                1 if framed => mov(Reg::Fp, Reg::Sp),
                _ if framed && k + 3 == len => mov(Reg::Sp, Reg::Fp),
                _ if framed && k + 2 == len => Instr::Pop { rd: Reg::Fp },
                _ => statement(rng, here, (starts[f], len), &starts),
            });
        }
    }
    with_lines(program(&code, &[]))
}

fn statement(
    rng: &mut SplitMix64,
    here: usize,
    (start, len): (usize, usize),
    functions: &[usize],
) -> Instr {
    let reg = |rng: &mut SplitMix64| Reg::ALL[rng.below(8) as usize];
    let to = |target: usize| target as i32 - here as i32;
    match rng.below(20) {
        0..=3 => Instr::Push { rs: reg(rng) },
        4..=6 => Instr::Pop { rd: reg(rng) },
        7 => alui(AluOp::Sub, Reg::Sp, Reg::Sp, 4),
        8 => alui(AluOp::Add, Reg::Sp, Reg::Sp, 4),
        9 => movi(reg(rng), rng.range_i64(-9, 9) as i16),
        10 => mov(reg(rng), reg(rng)),
        11 => alui(AluOp::Sub, reg(rng), Reg::R0, 1),
        12 => Instr::AluI {
            op: AluOp::Cmp,
            rd: Reg::R0,
            rs1: reg(rng),
            imm: rng.range_i64(-1, 1) as i32,
        },
        13 | 14 => Instr::Jump {
            cond: Cond::ALL[rng.below(15) as usize],
            off: to(start + rng.below(len as u64) as usize),
        },
        15..=17 => Instr::Call {
            off: to(functions[1 + rng.below(functions.len() as u64 - 1) as usize]),
        },
        18 => Instr::St {
            rs: reg(rng),
            m: based(Reg::Sp, 4 * rng.below(3) as i16),
        },
        _ => match rng.below(11) {
            0 => Instr::Jump {
                cond: Cond::Always,
                off: to(functions[1 + rng.below(functions.len() as u64 - 1) as usize]),
            },
            1 => Instr::Ret,
            // Addresses of instructions, and jumps to them.
            2 | 3 => movi(reg(rng), 0x100 + 4 * rng.below(here as u64 + 8) as i16),
            4 => Instr::JumpReg { rs: reg(rng) },
            5 => Instr::CallReg { rs: reg(rng) },
            // Pointers into the stack, and access through them.
            6 | 7 => mov(reg(rng), Reg::Sp),
            8 => Instr::St {
                rs: reg(rng),
                m: based(reg(rng), 4 * rng.below(3) as i16),
            },
            9 => Instr::Ld {
                rd: reg(rng),
                m: based(Reg::Sp, 4 * rng.below(3) as i16),
            },
            _ => Instr::Sys { n: 8 },
        },
    }
}

#[test]
fn random_functions_behave_as_claimed() {
    let mut rng = SplitMix64::new(0x0011_4702);
    let (mut heights, mut unreachable) = (0, 0);
    for i in 0..40_000 {
        let p = random_functions(&mut rng);
        let c = claims(&p);
        unreachable += c.unreachable.len();
        heights += compare(&p, &c, i);
    }
    // The comparison is not empty.
    assert!(heights > 1000, "{heights}");
    assert!(unreachable > 1000, "{unreachable}");
}

/// Large programs built to be slow: the work is limited, and most are still checked completely.
#[test]
fn large_programs_end_in_reasonable_time() {
    let many = |n: usize, f: &dyn Fn(usize) -> String| (0..n).map(f).collect::<String>();
    // `functions` share a tail in which every one of the `n` branches spoils one of `n` words.
    let spoiled = |functions: usize, n: usize| {
        many(functions, &|i| format!("call f{i}\n"))
            + "halt\n"
            + &many(functions, &|i| format!("f{i}: jmp t\n"))
            + "t:\n"
            + &many(n, &|_| "push r4\n".into())
            + "head:\n"
            + &many(n, &|i| format!("cmp r0, {i}\njz a{i}\n"))
            + "jmp out\n"
            + &many(n, &|i| format!("a{i}: st r1, [sp + {}]\njmp head\n", 4 * i))
            + &format!("out: add sp, {}\nret\n", 4 * n)
    };
    let programs = [
        // A chain of calls: results travel backwards.
        (
            "call f0\nhalt\n".to_string()
                + &many(1900, &|i| format!("f{i}: call f{}\nret\n", i + 1))
                + "f1900: ret\n",
            true,
        ),
        // Every function shares one long tail of small blocks.
        (
            many(300, &|i| format!("call f{i}\n"))
                + "halt\n"
                + &many(300, &|i| format!("f{i}: jmp t0\n"))
                + &many(1000, &|i| {
                    format!("t{i}: push r0\njz t{}\n", (i * 7) % 1000)
                })
                + "ret\n",
            true,
        ),
        // A deep stack with many joins.
        (
            "call f\nhalt\nf:\n".to_string()
                + &many(1000, &|_| "push r4\n".into())
                + &many(1900, &|i| format!("j{i}: jz j{}\n", 1899 - i))
                + "ret\n",
            true,
        ),
        (spoiled(1, 60), true),
        (spoiled(400, 500), false),
    ];
    // Independent programs, so they may run side by side.
    std::thread::scope(|s| {
        for (i, (src, complete)) in programs.iter().enumerate() {
            s.spawn(move || {
                let p = assemble(src, None, &MnemonicFilter::All)
                    .unwrap_or_else(|d| panic!("{:?}", d[0]));
                let start = Instant::now();
                let result = lint(&p, &[]);
                let time = start.elapsed();
                println!("program {i}: {time:?}");
                assert_eq!(result.is_ok(), *complete, "program {i}");
                assert!(time < Duration::from_secs(120), "program {i}: {time:?}");
            });
        }
    });
}
