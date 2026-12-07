#!/usr/bin/env node
/**
 * Prepares the heavy engine assets for the dev server and writes the
 * versioned assets manifest:
 *
 *   apps/web/public/assets/
 *     sf_dev.js, sf_dev.wasm          Stockfish dev (from @lichess-org/stockfish-web, pinned)
 *     nn-<hash>.nnue                  Stockfish NNUE network (pinned by SHA-256)
 *     ort-wasm-simd-threaded.jsep.wasm  onnxruntime-web runtime (WASM + WebGPU)
 *     maia3_23m_fp16.onnx             Maia-3 23M, weights in fp16, compute in fp32 (default)
 *     maia3_23m.onnx                  Maia-3 23M fp32 (fallback, only fetched if fp16 fails)
 *     assets-manifest.json
 *
 * Downloads are cached in .cache/assets so re-running is cheap. The fp16
 * conversion runs Python through `uv` (onnx + onnxconverter-common).
 *
 * Usage: pnpm assets [--force]
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cacheDir = path.join(root, '.cache/assets');
const outDir = path.join(root, 'apps/web/public/assets');
const force = process.argv.includes('--force');

// Pinned upstream artifacts. Changing any of these is a deliberate version bump.
const NNUE = {
  name: 'nn-bddd9d57eb87.nnue',
  url: 'https://tests.stockfishchess.org/api/nn/nn-bddd9d57eb87.nnue',
  sha256: 'bddd9d57eb87bf09a6c4e1a3b3f1cc18855c83ee45fdbe18018ac3763b56b38e',
};
const MAIA_HF_REVISION = '2a8295492e802fdea829cc9d30d8ad42fc3c7f72';
const MAIA = {
  name: 'maia3_23m.onnx',
  url: `https://huggingface.co/cemoss17/maia3-onnx/resolve/${MAIA_HF_REVISION}/maia3_23m.onnx`,
  sha256: '6d3431354b6ff7487da940dc60e166dc29bb3d16b5b5a6302f8f62862d27080f',
};

// Packages are resolved through the engines-web package, which depends on them.
const pkgDir = (name) => fs.realpathSync(path.join(root, 'packages/engines-web/node_modules', name));
const pkgVersion = (name) => JSON.parse(fs.readFileSync(path.join(pkgDir(name), 'package.json'), 'utf8')).version;

function sha256File(file) {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(1 << 20);
  let n;
  while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  fs.closeSync(fd);
  return hash.digest('hex');
}

async function download(url, dest, expectedSha) {
  if (!force && fs.existsSync(dest) && (!expectedSha || sha256File(dest) === expectedSha)) {
    console.log(`  cached   ${path.basename(dest)}`);
    return;
  }
  console.log(`  download ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const tmp = `${dest}.part`;
  const out = fs.createWriteStream(tmp);
  const total = Number(res.headers.get('content-length') ?? 0);
  let received = 0;
  let lastPct = -1;
  for await (const chunk of res.body) {
    out.write(chunk);
    received += chunk.length;
    const pct = total ? Math.floor((received / total) * 100) : -1;
    if (pct !== lastPct && pct % 10 === 0) {
      process.stdout.write(`    ${pct}%\r`);
      lastPct = pct;
    }
  }
  await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
  const actual = sha256File(tmp);
  if (expectedSha && actual !== expectedSha) {
    fs.rmSync(tmp);
    throw new Error(`${url}: SHA-256 mismatch (got ${actual}, expected ${expectedSha})`);
  }
  fs.renameSync(tmp, dest);
}

function convertToFp16(src, dest) {
  const script = path.join(root, 'tools/assets/to_fp16.py');
  const newer = (a, b) => fs.statSync(a).mtimeMs > fs.statSync(b).mtimeMs;
  if (!force && fs.existsSync(dest) && newer(dest, src) && newer(dest, script)) {
    console.log(`  cached   ${path.basename(dest)}`);
    return;
  }
  console.log(`  convert  ${path.basename(src)} → ${path.basename(dest)} (fp16 weights, via uv)`);
  const r = spawnSync(
    'uv',
    ['run', '--quiet', '--with', 'onnx==1.23.2', '--with', 'numpy==2.3.5', 'python', '-I', script, src, dest],
    { stdio: 'inherit' },
  );
  if (r.error) throw new Error(`could not run uv (${r.error.message}); install it from https://docs.astral.sh/uv/`);
  if (r.status !== 0) throw new Error('fp16 conversion failed');
}

function copy(src, dest) {
  if (!force && fs.existsSync(dest)) {
    const [a, b] = [fs.statSync(src), fs.statSync(dest)];
    if (a.size === b.size && b.mtimeMs >= a.mtimeMs) return;
  }
  fs.copyFileSync(src, dest);
  console.log(`  copy     ${path.basename(dest)}`);
}

async function main() {
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  console.log('Stockfish');
  const sfDir = pkgDir('@lichess-org/stockfish-web');
  const sfVersion = `stockfish-web@${pkgVersion('@lichess-org/stockfish-web')}`;
  copy(path.join(sfDir, 'sf_dev.js'), path.join(outDir, 'sf_dev.js'));
  copy(path.join(sfDir, 'sf_dev.wasm'), path.join(outDir, 'sf_dev.wasm'));
  await download(NNUE.url, path.join(cacheDir, NNUE.name), NNUE.sha256);
  copy(path.join(cacheDir, NNUE.name), path.join(outDir, NNUE.name));

  console.log('onnxruntime-web');
  const ortVersion = `onnxruntime-web@${pkgVersion('onnxruntime-web')}`;
  copy(path.join(pkgDir('onnxruntime-web'), 'dist/ort-wasm-simd-threaded.jsep.wasm'), path.join(outDir, 'ort-wasm-simd-threaded.jsep.wasm'));

  console.log('Maia-3 23M');
  const maiaSrc = path.join(cacheDir, MAIA.name);
  await download(MAIA.url, maiaSrc, MAIA.sha256);
  const fp16Cache = path.join(cacheDir, 'maia3_23m_fp16.onnx');
  convertToFp16(maiaSrc, fp16Cache);
  copy(fp16Cache, path.join(outDir, 'maia3_23m_fp16.onnx'));
  copy(maiaSrc, path.join(outDir, 'maia3_23m.onnx'));

  console.log('Manifest');
  const files = [
    { id: 'sf-js', file: 'sf_dev.js', version: sfVersion },
    { id: 'sf-wasm', file: 'sf_dev.wasm', version: sfVersion },
    { id: 'sf-nnue', file: NNUE.name, version: NNUE.name },
    { id: 'ort-wasm', file: 'ort-wasm-simd-threaded.jsep.wasm', version: ortVersion },
    { id: 'maia-fp16', file: 'maia3_23m_fp16.onnx', version: `maia3-23m-fp16w@${MAIA_HF_REVISION.slice(0, 8)}` },
    { id: 'maia-fp32', file: 'maia3_23m.onnx', version: `maia3-23m@${MAIA_HF_REVISION.slice(0, 8)}`, optional: true },
  ].map(({ file, ...rest }) => {
    const full = path.join(outDir, file);
    return { ...rest, url: `/assets/${file}`, bytes: fs.statSync(full).size, sha256: sha256File(full) };
  });
  const version = createHash('sha256')
    .update(files.map((f) => `${f.id}:${f.sha256}`).join('\n'))
    .digest('hex')
    .slice(0, 12);
  const manifest = { version, generatedAt: new Date().toISOString(), files };
  fs.writeFileSync(path.join(outDir, 'assets-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const required = files.filter((f) => !f.optional).reduce((a, f) => a + f.bytes, 0);
  console.log(`  version ${version}, ${(required / 1e6).toFixed(1)} MB required`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
