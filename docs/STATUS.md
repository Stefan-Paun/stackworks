# Status

**Version 1.0.0 (2026-11-10): feature-complete.** The machine, the assembler, the debugger with time
travel, the level system, the command-line tool, the WebAssembly bridge, all 35 levels and the
interface are done and tested. Since 2026-11-17: the Setzwerk compiler, its
browser view and chapter 8 with five Setzwerk levels. What is still open is listed at the end.

## What exists

| Area | State |
|---|---|
| Workspace | `crates/core` (`stapelwerk-core`), `crates/wasm` (`stapelwerk-wasm`, cdylib), `crates/cli` (`stapelwerk-cli`, binary `stapelwerk`); Rust 1.99.1 pinned; zero third-party crates; `unsafe` only in `crates/wasm` |
| Machine | ISA as the single source in `isa.rs` (51 opcodes, 47 mnemonics), CPU, memory with segments, checked heap, 8 system calls, 23 precise faults ([ISA.md](ISA.md)) |
| Assembler | two passes, expressions, directives, local labels, `li`, short forms, library pre-pass, allow/forbid, diagnostics with UTF-16 columns and suggestions; canonical disassembler |
| Session | debugger (step, back, run in time slices, goto, breakpoints, `set_reg`, back to the last change, line counters, frames, heap list) with time travel through snapshots and replay |
| Levels | 35 levels in 9 chapters ([CURRICULUM.md](CURRICULUM.md)), 439 tests in total (326 hidden); parser, test runner, metrics, packer ([LEVELS.md](LEVELS.md)) |
| Setzwerk | `crates/setz`: a small C-like language compiled to commented assembly (DE/EN comments), error keys, AST interpreter for the differential test ([SETZWERK.md](SETZWERK.md)); in the browser as `setz_compile` with the view `#/setzwerk` (source left, generated assembly right, debugged on the normal workspace); chapter 8 with 5 levels (`language = setz`), 79 tests |
| CLI | `asm`, `dis`, `run` (also `--level`/`--test`/`--trace`), `check-levels --strict --mutate` (also Setzwerk levels), `pack-levels`, `compile`, `isa-table`, `fuzz-gen` |
| WebAssembly | ABI v1: 43 functions plus `memory` (`setz_compile` added), no imports ([ABI.md](ABI.md), [abi-exports.txt](abi-exports.txt)); `web/js/vm.js` is the only module that touches it |
| Interface | chapter plan, workspace (editor, debugger, registers, stack, screen, console, hex dump, heap map, tests, result), manual, sandbox with share links, about page with progress export/import; German and English; light and dark theme; offline through a service worker. The JavaScript stand-in `vm-mock.js` is only used with `?mock=1` |
| Tooling | `npm run build/start/test/test:browser/check` via `tools/*.mjs`; CI workflows `test` (Rust, site on Linux and macOS with Node 22 and 24, browser, fuzz/differential), `pages`, `codeql`; Dependabot for actions |
| Repository | README (EN/DE), CONTRIBUTING, SECURITY, CHANGELOG, CLAUDE.md, issue and pull request templates, MIT licence |
| Instruction list | manual topic `#/manual/befehlsliste` with a filter, and the next instruction with its meaning above the registers; facts generated from `isa.rs` (`stapelwerk isa-js` → `web/js/isa-data.js`), texts in `web/js/texts/isa-de.js` and `isa-en.js`, examples run by `test/wasm/isa-examples.test.mjs` |

## Verification (measured 2026-11-10; Setzwerk rows 2026-11-17)

| Check | Result |
|---|---|
| `cargo test --workspace` | 223 passed, 0 failed, 3 ignored (two benchmarks, the exhaustive 2³² test that CI runs in release mode) |
| `node --test test/unit test/wasm test/site` | 94 passed |
| `npm run test:browser` | 22 passed |
| `check-levels --strict --mutate levels/` | 35 levels good; 550 of 550 assembly deletions caught plus 27 of 27 Setzwerk statement deletions in chapter 8 (7 of them only because the program no longer compiles), 12 lines skipped with `; mutate:skip` |
| Second solutions (`tests/solutions/`) | 28 solutions written from the task text and hints only, without the reference; all pass their levels (`crates/cli/tests/alt_solutions.rs`). Not included: the tutorial 0.1 and the sample level 2.2 |
| `dist/wasm/stapelwerk.wasm` | 209 893 bytes (limit 300 KiB); with the Setzwerk compiler 266 756 bytes (260.5 KiB) |
| Setzwerk (2026-11-17) | `cargo test --workspace` 237 passed, 0 failed, 3 ignored; `check-levels --strict --mutate levels/` 35 levels good (chapter 8: 27 of 27 statement deletions caught, 7 of them by the compiler); Node tests 98 passed; browser tests 25 passed (3 new in `setzwerk.test.mjs`) |
| Differential native vs. WebAssembly | 50 programs locally (`npm run check`), 300 per CI run |
| Browser tests (`test/browser`) | headless Chrome over CDP: smoke, levels, keyboard-only play, debugger, five viewports, reduced motion, damaged storage, offline, sub-path, sandbox, XSS probes, share links |

## Development log

| Phase | Result |
|---|---|
| 0 | Workspace, `isa.rs` as the single source, frozen specification (ISA, ABI, LEVELS, ERRORS, CURRICULUM), CI |
| 1A | Machine: memory, CPU, heap, system calls; ALU vectors and a random ALU model |
| 1B | Assembler and disassembler; golden files, text round trip, no panic on corrupted input |
| 2A | Session with debugger and time travel; time-travel invariant over about 540 000 steps |
| 2B | Level parser, test runner, packer, CLI, sample level 2.2 |
| 3A | WebAssembly bridge, `vm.js`, differential test; test details in `level_info`, structured `fuzz-gen` |
| Levels | Chapters 0–3 (14 levels) and 4–7 (15 levels), complete manifest |
| CLI | `run --level/--test/--budget/--heap-check/--library`, address expressions in tests |
| Interface | "Reißbrett" design: chapter plan, workspace, debugger, sandbox, manual, about |
| Review | Debugger and runner share the test setup; BOM handling in the assembler |
| Release | Browser tests, offline mode, English page, repository documents |

Clarifications made along the way are part of the specification: see the *clarification* notes in
[ISA.md](ISA.md) and the "Clarifications" sections of [ABI.md](ABI.md).

## Open

- Publishing: GitHub Pages must be enabled (Settings → Pages → Source: GitHub Actions) before the
  first push to `main`, otherwise the `pages` workflow fails at `configure-pages`. Private
  vulnerability reporting must be switched on for [SECURITY.md](../SECURITY.md).
- Portfolio: the tile for stefanpaun.page is prepared on a separate branch of the portfolio
  repository and goes live after this repository is published.
