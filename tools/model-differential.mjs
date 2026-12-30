// Differential test core vs. model (docs/STATUS.md): the real machine (WebAssembly, through
// web/js/vm.js) against the second implementation in test/model/machine.mjs, which was written
// only from docs/ISA.md.
//
//   node tools/model-differential.mjs [DIR] [--seed S] [--count N]
//
// Without DIR it first runs `stapelwerk fuzz-gen --seed S --count N --out target/fuzz-model`
// (defaults: seed 1, N = 50). With DIR it uses the programs and digests.txt already in DIR. The
// settings are those of tools/differential.mjs: closed empty input, seed and budget of each
// program from digests.txt. Unlike there, both machines are compared after every single step; see
// test/model/lockstep.mjs for what is compared when. STAPELWERK_WASM selects the module.
//
// Exit code: 0 = agree, 1 = a difference (the first one is printed with program, step,
// instruction and both states), 2 = the test could not run.
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runBoth, startBoth } from '../test/model/lockstep.mjs';
import { ROOT, WASM_DIST, WASM_RAW, cargoHint, run } from './lib.mjs';

function parseArgs(argv) {
  const opts = { dir: null, seed: 1, count: 50 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--seed') opts.seed = Number(argv[++i]);
    else if (a === '--count') opts.count = Number(argv[++i]);
    else if (a.startsWith('-')) throw new Error(`unknown option ${a}`);
    else opts.dir = a;
  }
  if (!Number.isSafeInteger(opts.seed) || opts.seed < 0) throw new Error('--seed must be a non-negative integer');
  if (!Number.isSafeInteger(opts.count) || opts.count < 1) throw new Error('--count must be a positive integer');
  return opts;
}

function wasmPath() {
  if (process.env.STAPELWERK_WASM) return process.env.STAPELWERK_WASM;
  const found = [WASM_DIST, WASM_RAW].filter((p) => existsSync(p)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (found.length === 0) throw new Error('no stapelwerk.wasm found; run `npm run build` first');
  return found[0];
}

/** Only the first columns of digests.txt are needed: `file rand_seed budget …`. */
function parseEntries(text) {
  return text.split('\n').filter((l) => l.trim() && !l.startsWith('#')).map((line) => {
    const [file, seed, budget] = line.trim().split(/\s+/);
    if (!file || !/^\d+$/.test(seed ?? '') || !/^\d+$/.test(budget ?? '')) throw new Error(`digests.txt: cannot read the line "${line.slice(0, 80)}"`);
    return { file, seed: Number(seed), budget: Number(budget) };
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const dir = opts.dir ? path.resolve(opts.dir) : path.join(ROOT, 'target', 'fuzz-model');
  const digestsFile = path.join(dir, 'digests.txt');
  if (!opts.dir) {
    rmSync(digestsFile, { force: true }); // never compare the programs of an older run by mistake
    console.log(`model: fuzz-gen --seed ${opts.seed} --count ${opts.count}`);
    const code = run('cargo', ['run', '-q', '--release', '--locked', '-p', 'stapelwerk-cli', '--', 'fuzz-gen', '--seed', String(opts.seed), '--count', String(opts.count), '--out', dir]);
    if (code === 127) throw new Error(cargoHint());
    if (code !== 0) throw new Error(`fuzz-gen failed (exit code ${code})`);
  }
  if (!existsSync(digestsFile)) throw new Error(`${digestsFile} missing; run stapelwerk fuzz-gen first`);
  const entries = parseEntries(readFileSync(digestsFile, 'utf8'));
  if (entries.length === 0) throw new Error('digests.txt lists no programs');
  if (!opts.dir && entries.length !== opts.count) throw new Error(`digests.txt lists ${entries.length} program(s) instead of ${opts.count}`);

  const { loadVm } = await import(pathToFileURL(path.join(ROOT, 'web', 'js', 'vm.js')).href);
  const wasm = wasmPath();
  const vm = await loadVm(readFileSync(wasm));
  console.log(`model: ${entries.length} program(s) from ${path.relative(ROOT, dir) || '.'} against ${path.relative(ROOT, wasm)}`);

  const byStatus = new Map();
  let steps = 0;
  const t0 = performance.now();
  for (const { file, seed, budget } of entries) {
    let result;
    try {
      const pair = startBoth(vm, readFileSync(path.join(dir, file), 'utf8'), { seed, budget });
      result = runBoth(pair);
      pair.free();
    } catch (err) {
      // Also a panic of the core, which vm.js reports as "internal error".
      throw new Error(`${file}: ${err?.message ?? err}`, { cause: err });
    }
    if (result.problem) {
      console.error(`model: core and model differ in ${file}, ${result.problem}`);
      process.exit(1);
    }
    steps += result.steps;
    byStatus.set(result.status, (byStatus.get(result.status) ?? 0) + 1);
  }
  if (steps === 0) throw new Error('no program ran a single step, so nothing was compared');
  const statuses = [...byStatus].sort((a, b) => a[0] - b[0]).map(([s, n]) => `${n}× status ${s}`).join(', ');
  console.log(`model: ${steps} steps compared in ${(performance.now() - t0).toFixed(0)} ms (${statuses})`);
  console.log('model: core and model agree');
}

main().catch((err) => {
  console.error(`model: ${err?.message ?? err}`);
  process.exit(2);
});
