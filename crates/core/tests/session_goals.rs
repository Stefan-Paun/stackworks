//! Session run goals (`Session::run_to`): step over, step out, run to an address.

use stapelwerk_core::consts::{OUT_KIND_INT, STACK_TOP};
use stapelwerk_core::isa::Reg;
use stapelwerk_core::machine::Status;
use stapelwerk_core::session::{
    GoalMode, REG_PC, RUN_PENDING, RunResult, Session, SessionConfig, SessionError, TestSetup,
};

// sum(n) = n + sum(n − 1) keeps n on the stack across its recursive call, so `sp` inside the
// function differs from `sp` at its entry; `twice` is called through a register.
const PROG: &str = "\
main:   mov r0, 3
call1:  call sum
back1:  mov r4, r0
        mov r2, twice
call2:  call r2
back2:  sys WRITE_INT
        halt
sum:    cmp r0, 0
        jz done
        push r0
        sub r0, 1
inner:  call sum
after:  pop r1
        add r0, r1
done:   ret
twice:  add r0, r0
        ret
";

const BIG: u64 = u64::MAX;

fn session_with(src: &str, cfg: SessionConfig) -> Session {
    let mut s = Session::new(cfg);
    if let Err(d) = s.assemble(src) {
        panic!("assembly failed: {d:#?}");
    }
    s
}

fn session() -> Session {
    session_with(PROG, SessionConfig::default())
}

fn addr(s: &Session, name: &str) -> u32 {
    s.program()
        .and_then(|p| p.symbol(name))
        .unwrap_or_else(|| panic!("no symbol {name}"))
        .value as u32
}

fn ints(s: &Session) -> Vec<i32> {
    let (k, v) = s.output();
    k.iter()
        .zip(v)
        .filter(|(k, _)| **k == OUT_KIND_INT)
        .map(|(_, v)| *v)
        .collect()
}

fn go(s: &mut Session, mode: GoalMode, arg: u32) -> RunResult {
    s.run_to(mode, arg, BIG).expect("valid arguments")
}

/// Runs a goal to its end and expects it to be reached (PAUSED, not pending).
fn reach(s: &mut Session, mode: GoalMode, arg: u32) {
    let r = go(s, mode, arg);
    assert_eq!(
        r,
        RunResult {
            status: Status::Paused,
            pending: false
        }
    );
    assert!(!s.goal_pending());
}

fn to(s: &mut Session, label: &str) {
    let a = addr(s, label);
    reach(s, GoalMode::Address, a);
    assert_eq!(s.state().pc, a);
}

/// The same goal in slices of `slice` cycles; returns the final result and the number of slices.
fn sliced(s: &mut Session, mode: GoalMode, arg: u32, slice: u64) -> (RunResult, u32) {
    let mut n = 0;
    loop {
        // Only the first slice names the goal; the others continue it.
        let (m, a) = if n == 0 {
            (mode, arg)
        } else {
            (GoalMode::Continue, 0)
        };
        let r = s.run_to(m, a, slice).expect("valid arguments");
        n += 1;
        assert!(n < 100_000, "goal never ends");
        if !r.pending {
            return (r, n);
        }
        assert_eq!(r.status, Status::Paused);
        assert_eq!(r.code(), RUN_PENDING);
        assert!(s.goal_pending());
    }
}

#[test]
fn over_on_a_normal_instruction_is_one_step() {
    let mut s = session();
    reach(&mut s, GoalMode::Over, 0);
    assert_eq!(s.steps(), 1);
    assert_eq!(s.state().pc, addr(&s, "call1"));

    // Like `step`, the single step ignores a breakpoint on the next instruction…
    let mut s = session();
    let call1 = addr(&s, "call1");
    assert!(s.set_breakpoint(call1, true));
    reach(&mut s, GoalMode::Over, 0);
    assert_eq!(s.steps(), 1);
    // …and matches `step(1)` exactly.
    let mut t = session();
    t.step(1);
    assert_eq!(s.digest(), t.digest());
}

#[test]
fn over_call_label_runs_the_whole_call() {
    let mut s = session();
    to(&mut s, "call1");
    reach(&mut s, GoalMode::Over, 0);
    assert_eq!(s.state().pc, addr(&s, "back1"));
    assert_eq!(s.state().reg(Reg::R0), 6);
    assert_eq!(s.state().reg(Reg::Sp), STACK_TOP);
    assert!(s.steps() > 20);
}

#[test]
fn over_call_register() {
    let mut s = session();
    to(&mut s, "call2");
    let before = s.steps();
    reach(&mut s, GoalMode::Over, 0);
    assert_eq!(s.state().pc, addr(&s, "back2"));
    assert_eq!(s.state().reg(Reg::R0), 12);
    // call, add, ret
    assert_eq!(s.steps(), before + 3);
}

#[test]
fn over_in_a_recursive_function_stops_in_the_same_activation() {
    let mut s = session();
    to(&mut s, "inner");
    let sp = s.state().reg(Reg::Sp);
    assert_eq!(sp, STACK_TOP - 8);
    assert_eq!(s.state().reg(Reg::R0), 2);
    reach(&mut s, GoalMode::Over, 0);
    // `after` is reached twice in deeper activations before this one gets there.
    assert_eq!(s.state().pc, addr(&s, "after"));
    assert_eq!(s.state().reg(Reg::Sp), sp);
    assert_eq!(s.state().reg(Reg::R0), 3);
}

#[test]
fn out_from_a_nested_call() {
    let mut s = session();
    to(&mut s, "inner");
    to(&mut s, "inner");
    // Second activation (n = 2), about to call sum(1).
    assert_eq!(s.state().reg(Reg::Sp), STACK_TOP - 16);
    reach(&mut s, GoalMode::Out, 0);
    assert_eq!(s.state().pc, addr(&s, "after"));
    assert_eq!(s.state().reg(Reg::Sp), STACK_TOP - 8);
    assert_eq!(s.state().reg(Reg::R0), 3);

    reach(&mut s, GoalMode::Out, 0);
    assert_eq!(s.state().pc, addr(&s, "back1"));
    assert_eq!(s.state().reg(Reg::R0), 6);
    assert_eq!(s.state().reg(Reg::Sp), STACK_TOP);
}

#[test]
fn out_in_the_main_program_runs_to_the_end() {
    let mut s = session();
    s.step(1);
    let r = go(&mut s, GoalMode::Out, 0);
    assert_eq!(r.status, Status::Halted);
    assert!(!r.pending);
    assert_eq!(r.code(), Status::Halted.code());
    assert_eq!(ints(&s), vec![12]);

    let mut t = session();
    t.run(BIG);
    assert_eq!(s.digest(), t.digest());
    // Nothing more to do once the run is over.
    assert_eq!(go(&mut s, GoalMode::Over, 0).status, Status::Halted);
    assert_eq!(go(&mut s, GoalMode::Out, 0).status, Status::Halted);
    assert_eq!(s.digest(), t.digest());
}

#[test]
fn breakpoint_inside_the_called_function_stops_over() {
    let mut s = session();
    let twice = addr(&s, "twice");
    assert!(s.set_breakpoint(twice, true));
    to(&mut s, "call2");
    let r = go(&mut s, GoalMode::Over, 0);
    assert_eq!(r.status, Status::Breakpoint);
    assert!(!r.pending);
    assert!(!s.goal_pending());
    assert_eq!(s.state().pc, twice);
    assert_eq!(s.view().status, Status::Breakpoint.code());

    // The goal is gone: the next "over" is a single step, "out" then leaves `twice`.
    reach(&mut s, GoalMode::Over, 0);
    assert_eq!(s.state().pc, twice + 4);
    reach(&mut s, GoalMode::Out, 0);
    assert_eq!(s.state().pc, addr(&s, "back2"));
}

#[test]
fn breakpoint_stops_out_and_address() {
    let mut s = session();
    let after = addr(&s, "after");
    let back2 = addr(&s, "back2");
    assert!(s.set_breakpoint(after, true));
    to(&mut s, "inner");
    assert_eq!(go(&mut s, GoalMode::Out, 0).status, Status::Breakpoint);
    assert_eq!(s.state().pc, after);
    assert_eq!(
        go(&mut s, GoalMode::Address, back2).status,
        Status::Breakpoint
    );
    assert_eq!(s.state().pc, after);
    s.clear_breakpoints();
    reach(&mut s, GoalMode::Address, back2);
    assert_eq!(s.state().pc, back2);
}

#[test]
fn tiny_slices_give_the_same_digest_as_one_large_slice() {
    let probe = session();
    let cases = [
        ("call1", GoalMode::Over, 0),
        ("inner", GoalMode::Over, 0),
        ("inner", GoalMode::Out, 0),
        ("main", GoalMode::Out, 0),
        ("main", GoalMode::Address, addr(&probe, "back2")),
        ("inner", GoalMode::Address, addr(&probe, "inner")),
        ("main", GoalMode::Continue, 0),
    ];
    for (start, mode, arg) in cases {
        let mut whole = session();
        if start != "main" {
            to(&mut whole, start);
        }
        let from = whole.steps();
        let r_whole = go(&mut whole, mode, arg);

        for slice in [0, 1, 3, 7] {
            let mut s = session();
            s.goto(from);
            let (r, n) = sliced(&mut s, mode, arg, slice);
            assert_eq!(r, r_whole, "{start} {mode:?} slice {slice}");
            assert_eq!(s.digest(), whole.digest(), "{start} {mode:?} slice {slice}");
            assert_eq!(s.line_counts(), whole.line_counts());
            if slice <= 1 && whole.steps() > from + 1 {
                assert!(n > 1, "{start} {mode:?} slice {slice} was not split");
            }
        }
    }
}

#[test]
fn slices_do_not_skip_breakpoints() {
    let mut whole = session();
    let twice = addr(&whole, "twice");
    whole.set_breakpoint(twice, true);
    let r_whole = go(&mut whole, GoalMode::Out, 0);
    assert_eq!(r_whole.status, Status::Breakpoint);

    let mut s = session();
    s.set_breakpoint(twice, true);
    let (r, _) = sliced(&mut s, GoalMode::Out, 0, 1);
    assert_eq!(r, r_whole);
    assert_eq!(s.digest(), whole.digest());
}

#[test]
fn goto_back_to_the_start_reproduces_the_old_digest() {
    let mut s = session();
    let back2 = addr(&s, "back2");
    to(&mut s, "inner");
    let start = s.steps();
    let digest = s.digest();
    for (mode, arg) in [
        (GoalMode::Over, 0),
        (GoalMode::Out, 0),
        (GoalMode::Address, back2),
        (GoalMode::Continue, 0),
    ] {
        go(&mut s, mode, arg);
        assert!(s.steps() > start, "{mode:?}");
        let end = (s.steps(), s.digest());
        s.goto(start);
        assert_eq!(s.digest(), digest, "{mode:?}");
        // …and forward again lands in the same state.
        s.goto(end.0);
        assert_eq!(s.digest(), end.1, "{mode:?}");
        s.back(end.0 - start);
        assert_eq!(s.digest(), digest, "{mode:?}");
    }
}

#[test]
fn a_pending_goal_is_dropped_by_everything_that_moves_the_state() {
    type Action = fn(&mut Session);
    let actions: [(&str, Action); 8] = [
        ("reset", |s| {
            s.reset(None);
        }),
        ("assemble", |s| {
            s.assemble(PROG).expect("assembles");
        }),
        ("goto", |s| {
            s.goto(1);
        }),
        ("back", |s| {
            s.back(1);
        }),
        ("set_reg", |s| {
            s.set_reg(5, 1).expect("paused");
        }),
        ("step", |s| {
            s.step(1);
        }),
        ("run", |s| {
            s.run(1);
        }),
        ("breakpoint", |s| {
            let a = s.state().pc + 4;
            s.set_breakpoint(a, true);
            let r = s.run_to(GoalMode::Continue, 0, BIG).expect("valid");
            assert_eq!(r.status, Status::Breakpoint);
        }),
    ];
    for (name, act) in actions {
        let mut s = session();
        to(&mut s, "call1");
        let r = s.run_to(GoalMode::Over, 0, 1).expect("valid");
        assert!(r.pending, "{name}");
        assert_eq!(s.state().pc, addr(&s, "sum"), "{name}");
        act(&mut s);
        assert!(!s.goal_pending(), "{name}");
        // A new "over" starts from scratch: not on a call, so it is a single step again.
        if s.state().pc != addr(&s, "call1") {
            let before = s.steps();
            reach(&mut s, GoalMode::Over, 0);
            assert_eq!(s.steps(), before + 1, "{name}");
        }
    }
}

#[test]
fn a_register_edit_at_the_same_step_does_not_resume_the_old_goal() {
    let mut s = session();
    to(&mut s, "call1");
    assert!(s.run_to(GoalMode::Over, 0, 1).expect("valid").pending);
    // Jump back onto the call by hand: "over" must count this call anew.
    let call1 = addr(&s, "call1");
    s.set_reg(REG_PC, call1).expect("paused");
    s.set_reg(9, STACK_TOP).expect("paused");
    reach(&mut s, GoalMode::Over, 0);
    assert_eq!(s.state().pc, addr(&s, "back1"));
    assert_eq!(s.state().reg(Reg::Sp), STACK_TOP);
}

#[test]
fn address_executes_at_least_one_instruction() {
    let src = "\
main:   mov r1, 0
loop:   add r1, 1
        cmp r1, 5
        jnz loop
        halt
";
    let mut s = session_with(src, SessionConfig::default());
    let lp = addr(&s, "loop");
    reach(&mut s, GoalMode::Address, lp);
    assert_eq!(s.state().reg(Reg::R1), 0);
    for i in 1..5 {
        reach(&mut s, GoalMode::Address, lp);
        assert_eq!(s.state().pc, lp);
        assert_eq!(s.state().reg(Reg::R1), i);
    }
    // The address is not reached again: the run ends.
    assert_eq!(go(&mut s, GoalMode::Address, lp).status, Status::Halted);
}

#[test]
fn bad_arguments() {
    let mut s = Session::sandbox();
    assert_eq!(
        s.run_to(GoalMode::Over, 0, BIG).map(|r| r.status),
        Ok(Status::NotAssembled)
    );
    let mut s = session();
    let trap = s.program().map(|p| p.trap_addr).unwrap_or(0);
    for bad in [0, 0x102, trap, 0x4000, u32::MAX] {
        assert_eq!(
            s.run_to(GoalMode::Address, bad, BIG),
            Err(SessionError::BadArg)
        );
    }
    assert_eq!(s.steps(), 0);
    assert_eq!(GoalMode::from_code(3), Some(GoalMode::Address));
    assert_eq!(GoalMode::from_code(4), None);
    for c in 0..4 {
        assert_eq!(GoalMode::from_code(c).map(|m| m as u32), Some(c));
    }
}

#[test]
fn function_test_out_ends_at_the_trap() {
    let setup = || TestSetup {
        regs: vec![(Reg::R0, 2)],
        call: Some("sum".into()),
        ..TestSetup::default()
    };
    let mut s = session();
    assert_eq!(s.reset(Some(setup())), Status::Paused);
    let r = go(&mut s, GoalMode::Out, 0);
    assert_eq!(r.status, Status::Halted);
    assert!(!r.pending);
    assert_eq!(s.state().reg(Reg::R0), 3);

    let mut t = session();
    t.reset(Some(setup()));
    t.run(BIG);
    assert_eq!(s.digest(), t.digest());
}

#[test]
fn budget_fault_and_input_end_a_goal() {
    // Budget.
    let cfg = SessionConfig {
        budget: 20,
        ..SessionConfig::default()
    };
    let mut s = session_with(PROG, cfg);
    to(&mut s, "call1");
    let r = go(&mut s, GoalMode::Over, 0);
    assert_eq!(r.status, Status::BudgetExceeded);
    assert!(!r.pending && !s.goal_pending());

    // Fault inside the called function.
    let src = "\
main:   call f
        halt
f:      mov r1, 0
        ld r0, [r1]
        ret
";
    let mut s = session_with(src, SessionConfig::default());
    let r = go(&mut s, GoalMode::Over, 0);
    assert_eq!(r.status, Status::Fault);
    assert!(!r.pending && !s.goal_pending());
    assert_eq!(s.steps(), 2);

    // Waiting for input ends the goal; afterwards "out" finishes the function.
    let src = "\
main:   call f
back:   halt
f:      sys READ_INT
        ret
";
    let mut s = session_with(src, SessionConfig::default());
    let r = go(&mut s, GoalMode::Over, 0);
    assert_eq!(r.status, Status::WaitingInput);
    assert!(!r.pending && !s.goal_pending());
    s.push_int(7);
    reach(&mut s, GoalMode::Out, 0);
    assert_eq!(s.state().pc, addr(&s, "back"));
    assert_eq!(s.state().reg(Reg::R0), 7);
}

#[test]
fn a_faulting_call_is_not_counted() {
    // `call r2` with a bad target faults before it executes.
    let src = "\
main:   mov r2, 2
        call r2
        halt
";
    let mut s = session_with(src, SessionConfig::default());
    s.step(1);
    let r = go(&mut s, GoalMode::Over, 0);
    assert_eq!(r.status, Status::Fault);
    assert_eq!(s.steps(), 1);
}

#[test]
fn goals_cross_snapshot_boundaries() {
    // A long call: 3 instructions per round, far beyond one snapshot interval.
    let src = "\
main:   li r0, 40000
        call spin
back:   halt
spin:   sub r0, 1
        cmp r0, 0
        jnz spin
        ret
";
    let mut s = session_with(src, SessionConfig::default());
    let call = s.steps() + 2;
    s.goto(call);
    let before = s.digest();
    let (r, n) = sliced(&mut s, GoalMode::Over, 0, 5000);
    assert_eq!(r.status, Status::Paused);
    assert!(n > 10);
    assert_eq!(s.state().pc, addr(&s, "back"));
    assert_eq!(s.steps(), call + 1 + 3 * 40000 + 1);
    assert!(s.snapshot_count() > 2);
    let end = s.digest();
    s.goto(call);
    assert_eq!(s.digest(), before);
    reach(&mut s, GoalMode::Over, 0);
    assert_eq!(s.digest(), end);
}

#[test]
fn a_new_goal_replaces_the_pending_one_and_continue_resumes_it() {
    let mut s = session();
    to(&mut s, "call1");
    // Pending "over", two instructions into `sum`.
    assert!(s.run_to(GoalMode::Over, 0, 1).expect("valid").pending);
    assert!(s.run_to(GoalMode::Continue, 0, 1).expect("valid").pending);
    let inside = s.steps();
    // "Over" again is a new command: not on a call, so one step, and nothing stays pending.
    reach(&mut s, GoalMode::Over, 0);
    assert_eq!(s.steps(), inside + 1);
    // Without a pending goal, "continue" is a plain run.
    let r = go(&mut s, GoalMode::Continue, 0);
    assert_eq!(r.status, Status::Halted);

    // "Out" replaces a pending "over" and counts from the current function.
    let mut s = session();
    to(&mut s, "call1");
    assert!(s.run_to(GoalMode::Over, 0, 1).expect("valid").pending);
    reach(&mut s, GoalMode::Out, 0);
    assert_eq!(s.state().pc, addr(&s, "back1"));

    // The arguments of "continue" do not matter, not even a bad address.
    let mut s = session();
    let back2 = addr(&s, "back2");
    assert!(
        s.run_to(GoalMode::Address, back2, 1)
            .expect("valid")
            .pending
    );
    let r = s.run_to(GoalMode::Continue, 2, BIG).expect("valid");
    assert_eq!((r.status, r.pending), (Status::Paused, false));
    assert_eq!(s.state().pc, back2);
}

#[test]
fn address_goal_sees_the_pc_after_a_replayed_edit() {
    let src = "\
main:   mov r0, 1
        mov r1, 2
mid:    mov r2, 3
        halt
tgt:    mov r3, 4
        halt
";
    // At step 2 an edit moves pc from `mid` to `tgt`; it is replayed when running from step 0.
    let edited = || {
        let mut s = session_with(src, SessionConfig::default());
        s.step(2);
        let tgt = addr(&s, "tgt");
        s.set_reg(REG_PC, tgt).expect("paused");
        s.goto(0);
        s
    };
    // The edited pc is the goal: reached at step 2, like a breakpoint there.
    let mut s = edited();
    let tgt = addr(&s, "tgt");
    reach(&mut s, GoalMode::Address, tgt);
    assert_eq!((s.steps(), s.state().pc), (2, tgt));
    // The address the edit jumps away from is never reached.
    let mut s = edited();
    let mid = addr(&s, "mid");
    let r = go(&mut s, GoalMode::Address, mid);
    assert_eq!(r.status, Status::Halted);
    assert_eq!(s.state().reg(Reg::R2), 0);
    // Same in single-cycle slices.
    let mut s = edited();
    let (r, _) = sliced(&mut s, GoalMode::Address, tgt, 1);
    assert_eq!(
        (r.status, s.steps(), s.state().pc),
        (Status::Paused, 2, tgt)
    );
}

#[test]
fn a_refused_address_still_drops_the_pending_goal() {
    let mut s = session();
    to(&mut s, "call1");
    assert!(s.run_to(GoalMode::Over, 0, 1).expect("valid").pending);
    assert_eq!(
        s.run_to(GoalMode::Address, 2, BIG),
        Err(SessionError::BadArg)
    );
    assert!(!s.goal_pending());
}
