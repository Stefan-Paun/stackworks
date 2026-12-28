//! Static checks (`stapelwerk_core::lint`): for every check programs that must be reported, with
//! the exact line and arguments, and similar programs that must not.

use stapelwerk_core::asm::{MnemonicFilter, assemble};
use stapelwerk_core::diag::{Arg, Diagnostic, FILE_LIBRARY, FILE_PLAYER, key_args};
use stapelwerk_core::lint::lint;

/// `key line arg=value …` for each warning, `lib:` before lines of the library.
fn check(player: &str, library: Option<&str>, entries: &[&str]) -> Vec<String> {
    let program = assemble(player, library, &MnemonicFilter::All)
        .unwrap_or_else(|d| panic!("{:?}\n{player}", d[0]));
    let found = lint(&program, entries).unwrap();
    found.iter().map(describe).collect()
}

fn describe(d: &Diagnostic) -> String {
    let known = key_args(d.key).expect("documented key");
    assert!((d.col, d.len) == (1, 0), "{d:?}");
    let mut s = d.key.trim_start_matches("lint.").to_string();
    s += match d.file {
        FILE_PLAYER => " ",
        FILE_LIBRARY => " lib:",
        _ => panic!("{d:?}"),
    };
    s += &d.line.to_string();
    for (name, value) in &d.args {
        assert!(
            known.iter().any(|k| k.trim_end_matches('?') == *name),
            "{d:?}"
        );
        s += &match value {
            Arg::Int(v) => format!(" {name}={v}"),
            Arg::Str(v) => format!(" {name}={v}"),
        };
    }
    s
}

#[track_caller]
fn expect(player: &str, expected: &[&str]) {
    assert_eq!(check(player, None, &[]), expected, "{player}");
}

/// A main program that calls `f`, whose body starts in line 3.
fn f(body: &str) -> String {
    format!("call f\nhalt\nf: {body}")
}

// --- lint.stack_at_ret -------------------------------------------------------------------------

#[test]
fn stack_height_at_ret() {
    // push/pop, add/sub on sp, a stack frame.
    expect(&f("push r0\nret"), &["stack_at_ret 4 function=f height=4"]);
    expect(&f("push r0\npop r1\nret"), &[]);
    expect(
        &f("sub sp, 8\nadd sp, 4\nret"),
        &["stack_at_ret 5 function=f height=4"],
    );
    expect(&f("sub sp, 8\nadd sp, 8\nret"), &[]);
    expect(
        &f("mov r1, 12\nsub sp, r1\nret"),
        &["stack_at_ret 5 function=f height=12"],
    );
    expect(
        &f("push fp\nmov fp, sp\nsub sp, 8\npop fp\nret"),
        &["stack_at_ret 7 function=f height=8"],
    );
    expect(
        &f("push fp\nmov fp, sp\nsub sp, 8\nmov sp, fp\npop fp\nret"),
        &[],
    );
    // Too much taken from the stack.
    expect(
        &f("add sp, 8\nret"),
        &["stack_at_ret 4 function=f height=-8"],
    );
}

#[test]
fn two_exits() {
    let program = |second: &str| {
        f(&format!(
            "push r4\nmov r4, r0\ncmp r0, 0\njz .zero\npop r4\nret\n.zero: mov r0, 1\n{second}ret"
        ))
    };
    expect(&program(""), &["stack_at_ret 10 function=f height=4"]);
    expect(&program("pop r4\n"), &[]);
}

#[test]
fn loops_with_a_balanced_stack() {
    expect(
        &f("mov r1, 3\n.loop: push r1\ncall g\npop r1\nsub r1, 1\njnz .loop\nret\ng: ret"),
        &[],
    );
    // Balanced over the loop, not after it.
    expect(
        &f("mov r1, 3\n.loop: push r1\npop r2\nsub r1, 1\njnz .loop\npush r1\nret"),
        &["stack_at_ret 9 function=f height=4"],
    );
}

#[test]
fn unknown_heights_are_not_reported() {
    // A different height on every round, and two heights at one ret.
    expect(&f("push r0\nsub r0, 1\njnz f\nret"), &[]);
    expect(&f("cmp r0, 0\njz .end\npush r0\n.end: ret"), &[]);
    // The size of the frame is not known, but the epilogue restores it.
    expect(
        &f("push fp\nmov fp, sp\nsub sp, r0\nmov sp, fp\npop fp\nret"),
        &[],
    );
    expect(&f("sub sp, r0\nret"), &[]);
}

#[test]
fn recursion_does_not_hide_its_own_mistake() {
    // The forgotten pop is behind the recursive call.
    expect(
        &f("push r4\ncmp r0, 0\njz .end\nsub r0, 1\ncall f\nadd r0, 1\nret\n.end: pop r4\nret"),
        &["stack_at_ret 9 function=f height=4"],
    );
    // The same with a frame, so the height depends on fp after the call.
    expect(
        &f(
            "push fp\nmov fp, sp\ncmp r0, 0\njz .end\nsub r0, 1\ncall f\nmov sp, fp\nret\n.end: pop fp\nret",
        ),
        &["stack_at_ret 10 function=f height=4"],
    );
}

#[test]
fn callees_that_take_their_arguments_make_the_height_unknown() {
    // g removes its argument itself. That breaks the convention, but f is then right not to pop.
    expect(
        &f("push r0\ncall g\nret\ng: pop r1\npop r2\npush r1\nret"),
        &["stack_at_ret 9 function=g height=-4"],
    );
}

#[test]
fn conditions_that_cover_all_cases() {
    // Behind jlt/jge nothing follows, so there is no unbalanced path and no missing ret.
    expect(
        &f("push r0\ncmp r0, 0\njlt .a\njge .a\n.a: pop r0\nret"),
        &[],
    );
    expect(&f("cmp r0, 0\njz .a\njnz .b\n.a: ret\n.b: ret"), &[]);
    expect(
        &f(".a: cmp r0, 0\njlt .a\njz .b\njgt .a\npush r0\n.b: ret"),
        &["unreachable 7 last_line=7"],
    );
    // After a new comparison all cases are open again.
    expect(
        &f("cmp r0, 0\njz .a\ncmp r1, 0\njnz .a\npush r0\nret\n.a: ret"),
        &["stack_at_ret 8 function=f height=4"],
    );
}

#[test]
fn main_program_has_no_convention() {
    expect("push r0\nmov r4, 1\nmov fp, sp\nhalt", &[]);
    expect("push r0\nmov r4, 1\nret", &[]);
}

#[test]
fn start_of_the_program_may_be_a_function() {
    let fib = "fib: push r0\ncmp r0, 2\njlt .end\ncall fib\n.end: ret";
    // Called by itself …
    expect(fib, &["stack_at_ret 5 function=fib height=4"]);
    // … or only by the tests of a level.
    let g = "g: push r0\nret";
    expect(g, &[]);
    assert_eq!(
        check(g, None, &["g"]),
        ["stack_at_ret 2 function=g height=4"]
    );
    // Not a code label: ignored.
    assert_eq!(check(g, None, &["h", "", "__trap"]), [""; 0]);
}

// --- jumps from function to function -----------------------------------------------------------

#[test]
fn tail_jump() {
    expect("call f\ncall g\nhalt\nf: mov r0, 1\njmp g\ng: ret", &[]);
    expect(
        "call f\ncall g\nhalt\nf: push r0\njmp g\ng: ret",
        &["stack_at_ret 5 function=f height=4"],
    );
    // g never returns, so the height does not matter.
    expect(
        "call f\ncall g\nhalt\nf: push r0\njmp g\ng: halt",
        &["unreachable 2 last_line=3"],
    );
    // A shared epilogue is not a function; the path goes on there.
    expect(
        "call f\ncall g\nhalt\nf: push r4\njmp end\ng: push r4\nend: pop r4\nret",
        &[],
    );
}

#[test]
fn computed_jumps_silence_the_function() {
    let bad = "push r0\nmov r4, 1\n";
    for jump in ["call r1\nret", "jmp r1", "push r2\nmov r1, g\npush r1\nret"] {
        expect(
            &format!("call f\nhalt\nadd r0, 1\nf: {bad}{jump}\ng: ret"),
            &[],
        );
    }
    // Only this one: g is still checked.
    expect(
        &f("mov r1, g\ncall r1\ncall g\nret\ng: push r0\nret"),
        &["stack_at_ret 8 function=g height=4"],
    );
}

/// `push` of an address and `ret` is a jump. Addresses come from tables or are computed.
#[test]
fn ret_as_a_jump_is_not_a_mistake() {
    let table = "\n.data\ntable: .word one, one";
    for target in [
        "shl r1, r0, 2\nld r1, [r1 + table]\npush r1\nret",
        "ld r1, [table]\nsub sp, 4\nst r1, [sp]\nret",
        "ld r1, [table]\npush r1\njmp g",
        "shl r1, r0, 3\nadd r1, one\npush r1\nret",
        "mov r2, one\nadd r1, r0, r2\npush r1\nret",
        "ld r1, [table]\njz .go\nmov r1, 5\n.go: push r1\nret",
    ] {
        let src = format!("call f\ncall g\nhalt\nf: {target}\none: ret\ng: ret{table}");
        expect(&src, &[]);
    }
    // The address of the caller is overwritten, here by a single byte.
    expect(&f("mov r4, 1\nstb r0, [sp]\nret"), &[]);
}

#[test]
fn nothing_is_certain_behind_a_call_that_may_never_return() {
    let die = "die: mov r1, quit\njmp r1\nquit: halt\n";
    expect(&format!("jmp main\n{die}main: call die"), &[]);
    expect(
        &format!("jmp main\n{die}f: ret\nmain: call f\ncall die\nx: call x"),
        &[],
    );
    // Neither in the caller of the caller …
    expect(
        &format!("jmp main\n{die}g: call die\nret\nmain: call g"),
        &[],
    );
    // … but on every path that avoids the call.
    expect(
        &format!("jmp main\n{die}g: jz .a\ncall die\nret\n.a: push r0\nret\nmain: call g\nhalt"),
        &["stack_at_ret 9 function=g height=4"],
    );
}

/// Known values prevent wrong warnings, but never cause one.
#[test]
fn known_values_only_silence() {
    expect("loop: mov r1, 1\ncmp r1, 1\njz loop", &[]);
    expect("loop: xor r0, r0, r0\njz loop", &[]);
    expect(&f("mov r1, 1\ncmp r1, 0\njnz .a\npush r0\n.a: ret"), &[]);
    expect(
        &f("mov r1, 1\ncmp r1, 0\njnz .a\npush r0\nret\n.a: ret"),
        &[],
    );
    // A first exercise with fixed values.
    expect(
        "mov r0, 5\nmov r1, 3\ncmp r0, r1\njgt big\nmov r0, r1\nbig: halt",
        &[],
    );
    // Two paths with different values meet: both ways are possible again.
    expect(
        &f(
            "jz .a\nmov r1, 1\ncmp r1, 1\njmp .b\n.a: mov r1, 0\ncmp r1, 1\n.b: jnz .c\nret\n\
            .c: push r0\nret",
        ),
        &["stack_at_ret 12 function=f height=4"],
    );
    // The way that is taken is still checked; so is a loop whose value changes.
    expect(
        &f("mov r1, 1\ncmp r1, 1\njz .a\nret\n.a: push r0\nret"),
        &["stack_at_ret 8 function=f height=4"],
    );
    expect("mov r1, 3\nloop: sub r1, 1\njnz loop", &["falls_through 3"]);
}

#[test]
fn uncertain_paths_stay_uncertain_where_they_meet_others() {
    // r4 is only overwritten on the way to die, or on a way that known values rule out.
    let die = "die: ld r1, [table]\njmp r1\nquit: halt\n.data\ntable: .word quit";
    expect(
        &format!("call f\nhalt\nf: cmp r0, 0\njz .ok\nmov r4, r0\ncall die\n.ok: ret\n{die}"),
        &[],
    );
    for way in [
        "jz .skip\nmov r4, 5\n.skip: ret",
        "jnz .do\njmp .skip\n.do: mov r4, 5\n.skip: ret",
    ] {
        expect(&f(&format!("mov r1, 0\ncmp r1, 0\n{way}")), &[]);
    }
    // The write on the certain path still counts, whichever path comes first.
    expect(
        &f("mov r1, 0\ncmp r1, 0\njz .a\nmov r4, 5\njmp .end\n.a: mov r4, 6\n.end: ret"),
        &["callee_saved 8 function=f reg=r4"],
    );
    // The only ret of f is on a way that known values rule out.
    for exit in ["ret", "jmp g"] {
        expect(
            &format!(
                "jmp main\nf: mov r1, 1\ncmp r1, 0\njz .a\nhalt\n.a: {exit}\ng: ret\n\
                 main: jnz x\ncall g\nhalt\nx: call f"
            ),
            &[],
        );
    }
}

/// Numbers on the stack may change through a pointer or in a callee.
#[test]
fn numbers_on_the_stack_are_not_trusted() {
    // An array with a computed index, an output parameter, a stack argument that g changes.
    expect(
        &f(
            "push fp\nmov fp, sp\nsub sp, 8\nmov r1, 0\nst r1, [fp - 4]\nadd r2, r0, fp\nst r0, [r2 - 8]\n\
            ld r0, [fp - 4]\ncmp r0, 1\njz .one\nmov r0, 10\n.one: mov sp, fp\npop fp\nret",
        ),
        &[],
    );
    expect(
        "mov r1, 0\npush r1\nmov r0, sp\ncall read\npop r1\ncmp r1, 0\njnz ok\nfail: jmp fail\n\
         ok: halt\nread: mov r1, r0\nsys READ_INT\nst r0, [r1]\nret",
        &[],
    );
    expect(
        "mov r1, 5\npush r1\ncall g\npop r0\ncmp r0, 5\njz same\nsys WRITE_INT\nsame: halt\n\
         g: ld r1, [sp + 4]\nadd r1, r1\nst r1, [sp + 4]\nret",
        &[],
    );
    // Used as the size of a frame, such a number makes the height unknown.
    expect(
        &f("mov r1, 4\npush r1\ncall g\npop r1\nsub sp, r1\nret\ng: ret"),
        &[],
    );
}

// --- lint.callee_saved -------------------------------------------------------------------------

#[test]
fn callee_saved_registers() {
    expect(
        &f("mov r4, 1\nmov r4, 2\nadd r7, r0\nret"),
        &[
            "callee_saved 3 function=f reg=r4",
            "callee_saved 5 function=f reg=r7",
        ],
    );
    expect(
        &f("mov fp, sp\nsub sp, 4\nmov sp, fp\nret"),
        &["callee_saved 3 function=f reg=fp"],
    );
    expect(&f("push r4\nmov r4, 1\npop r4\nret"), &[]);
    // Saved by st into the own frame; r0 to r3 are free.
    expect(
        &f("sub sp, 4\nst r5, [sp]\nmov r5, 1\nmov r1, 2\nld r5, [sp]\nadd sp, 4\nret"),
        &[],
    );
    // Used again after it was restored.
    expect(
        &f("push r4\nmov r4, 1\npop r4\nli r4, 100000\nret"),
        &["callee_saved 6 function=f reg=r4"],
    );
    // Saved on one of two paths only: not provable.
    expect(
        &f("cmp r0, 0\njz .a\npush r4\npop r1\n.a: mov r4, 1\nret"),
        &[],
    );
}

#[test]
fn callee_saved_registers_that_get_their_value_back() {
    // Put aside in a free register, in .data, or changed and changed back.
    expect(&f("mov r1, r4\nmov r4, 1\nmov r4, r1\nret"), &[]);
    expect(
        &f("st r4, [SAVE]\nmov r4, 1\nld r4, [SAVE]\nret\n.data\nSAVE: .word 0"),
        &[],
    );
    expect(&f("add r4, 1\nsub r4, 1\nret"), &[]);
    // A callee that leaves r1 alone does not disturb this; one that writes it does.
    expect(
        &f("mov r1, r4\nmov r4, 1\ncall g\nmov r4, r1\nret\ng: mov r0, 1\nret"),
        &[],
    );
    expect(
        &f("mov r1, r4\nmov r4, 1\ncall g\nmov r4, r1\nret\ng: mov r1, 1\nret"),
        &["callee_saved 4 function=f reg=r4"],
    );
    // Only the write after the last restore counts.
    expect(
        &f("mov r1, r4\nmov r4, 1\nmov r4, r1\nmov r4, 2\nret"),
        &["callee_saved 6 function=f reg=r4"],
    );
    // The function never returns.
    expect("call f\nf: mov r4, 1\nhalt", &[]);
}

// --- lint.unreachable --------------------------------------------------------------------------

#[test]
fn unreachable_code() {
    // One report per run of dead instructions, whatever jumps they contain.
    expect(
        "jmp end\nmov r0, 1\ndead: sys WRITE_INT\njmp dead\nend: halt\nmov r1, 1",
        &["unreachable 2 last_line=4", "unreachable 6 last_line=6"],
    );
    expect("jz end\nmov r0, 1\nend: halt", &[]);
    // A function nobody calls, and one called only from there.
    expect(
        "halt\nf: call g\nret\ng: push r0\nret",
        &["unreachable 2 last_line=5"],
    );
    // f never returns.
    expect(
        "call f\nmov r0, 1\nhalt\nf: sys WRITE_INT\njmp f",
        &["unreachable 2 last_line=3"],
    );
}

#[test]
fn unused_library_functions_are_fine() {
    let lib = "used: ret\nunused: push r0\nret\n";
    assert_eq!(check("call used\nhalt", Some(lib), &[]), [""; 0]);
}

#[test]
fn padding_is_not_unreachable_code() {
    expect("jmp f\n.align 64\nf: halt", &[]);
    expect(
        "jmp f\n.align 64\nmov r0, 1\n.align 64\nf: halt",
        &["unreachable 3 last_line=3"],
    );
    // Without .align a nop is an instruction like any other.
    expect("jmp f\nnop\nf: halt", &["unreachable 2 last_line=2"]);
}

#[test]
fn unreachable_needs_known_jump_targets() {
    for how in [
        "mov r1, x\njmp r1",
        "mov r1, x\npush r1\nret",
        "mov r1, x\npush r1\njmp f",
        "mov r4, x\ncall g",
        "mov r1, x\npush r1\ncall h",
    ] {
        let src = format!(
            "cmp r0, 0\njnz go\ncall f\ncall g\ncall h\nhalt\ngo: {how}\nhalt\nx: halt\n\
             f: ret\ng: push r4\nret\nh: add sp, 4\nret"
        );
        let found = check(&src, None, &[]);
        assert!(
            !found.iter().any(|w| w.starts_with("unreachable")),
            "{src}\n{found:?}"
        );
    }
}

// --- lint.falls_through ------------------------------------------------------------------------

#[test]
fn past_the_end() {
    expect("mov r0, 1\nsys WRITE_INT", &["falls_through 2"]);
    expect("mov r0, 1\nnop", &["falls_through 2"]);
    expect("loop: sub r0, 1\njnz loop", &["falls_through 2"]);
    expect("loop: jmp loop", &[]);
    expect("call f\nhalt\nf: mov r0, 1", &["falls_through 3"]);
    // A label behind the last instruction.
    expect("jz end\nhalt\nend:", &["falls_through 1"]);
    expect("mov r0, 1\n.align 32", &["falls_through 1"]);
    // The call never comes back, so nothing runs past the end.
    expect("jmp main\nf: halt\nmain: call f", &[]);
}

#[test]
fn into_the_next_function() {
    // The forgotten halt.
    expect("call f\nf: ret", &["falls_through 1 next=f"]);
    expect(
        "call f\nhalt\nf: call g\ng: ret",
        &["falls_through 3 next=g"],
    );
    // The stack is not blamed as well.
    expect(
        "call f\ncall g\nhalt\nf: push r0\ng: ret",
        &["falls_through 4 next=g"],
    );
    // A loop back to the own entry is not another function.
    expect(
        "call f\nhalt\nback: mov r0, 1\nf: cmp r0, 0\njz back\nret",
        &[],
    );
}

#[test]
fn own_local_labels_are_not_the_next_function() {
    let sum = |end: &str| {
        format!(
            "call sum\nhalt\nsum: mov r1, 0\n.step: cmp r0, 0\njz .end\nsub r0, 1\ncall .step\n.end: {end}ret"
        )
    };
    expect(&sum(""), &[]);
    expect(
        &sum("push r1\n"),
        &["stack_at_ret 9 function=sum.step height=4"],
    );
    // Without its ret, g runs into a part of f.
    expect(
        "call g\ncall f\nhalt\ng: mov r1, 0\nf: mov r1, 1\n.step: jz .end\ncall .step\n.end: ret",
        &["falls_through 4 next=f"],
    );
    expect(
        "call g\nhalt\ng: call f.step\nf: mov r1, 1\n.step: ret",
        &["falls_through 4 next=f.step"],
    );
    // The main program has nothing to return to.
    expect("main: call .f\n.f: ret", &["falls_through 1 next=main.f"]);
}

#[test]
fn library_is_checked_with_its_own_lines() {
    let lib = "; helpers\na: push r0\nret\nb: mov r0, 1\n";
    assert_eq!(
        check("call a\ncall b\nhalt", Some(lib), &[]),
        [
            "stack_at_ret lib:3 function=a height=4",
            "falls_through lib:4"
        ]
    );
    // The player's code does not run into the library.
    assert_eq!(check("call a", Some("a: ret"), &[]), ["falls_through 1"]);
}

// --- special programs --------------------------------------------------------------------------

#[test]
fn empty_programs() {
    expect("", &[]);
    expect("; nothing\n.data\nx: .word 1\n", &[]);
    assert_eq!(check("", Some("f: ret"), &["f"]), [""; 0]);
}

#[test]
fn addresses_outside_the_code() {
    expect("jmp 0x4000", &[]);
    expect("call 0x4000\nhalt", &["unreachable 2 last_line=2"]);
    // The trap word behind the zero word is a halt.
    expect("jz 0x010C\nhalt", &[]);
    expect(
        "call 0x0108\nhalt\npush r0\nret",
        &["stack_at_ret 4 function=0x0108 height=4"],
    );
}
