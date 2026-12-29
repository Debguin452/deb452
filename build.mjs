// Custom build step: minify the static assets, stamp a version, and precompute
// brotli + gzip copies of everything so the edge serves the smallest bytes
// possible. No framework, no bundler magic — just esbuild + Node's built-in zlib.
import { build } from 'esbuild';
import { brotliCompressSync, gzipSync, constants } from 'node:zlib';
import { mkdirSync, copyFileSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';

const DIST = 'dist';
const VERSION = process.env.GITHUB_RUN_NUMBER || String(Date.now());

function ensureDir(p) { mkdirSync(p, { recursive: true }); }

function copyTree(src, dest, skip = []) {
  for (const entry of readdirSync(src)) {
    if (skip.includes(entry)) continue;
    const s = join(src, entry);
    const d = join(dest, entry);
    if (statSync(s).isDirectory()) {
      ensureDir(d);
      copyTree(s, d, skip);
    } else {
      ensureDir(dirname(d));
      copyFileSync(s, d);
    }
  }
}

function precompress(file) {
  const buf = readFileSync(file);
  writeFileSync(`${file}.br`, brotliCompressSync(buf, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
  }));
  writeFileSync(`${file}.gz`, gzipSync(buf, { level: 9 }));
}

async function main() {
  ensureDir(DIST);

  // 1. minify JS + CSS
  await build({ entryPoints: ['app.js'], outdir: DIST, bundle: true, splitting: true, minify: true, format: 'esm', target: 'es2022' });
  await build({ entryPoints: ['style.css'], outfile: `${DIST}/style.css`, minify: true });

  // 2. copy everything else as-is (functions run on the edge, not through esbuild)
  copyTree('.', DIST, ['node_modules', DIST, '.git', '.github', 'app.js', 'style.css', 'js', 'test', 'schema.sql', 'migrations', 'README.md', 'build.mjs', 'package.json', 'package-lock.json', 'wrangler.toml', 'functions']);

  const swPath = `${DIST}/sw.js`;
  writeFileSync(swPath, readFileSync(swPath, 'utf8').replace('__BUILD__', VERSION));

  // 3. stamp the build version into the HTML so friends can see what's live
  const indexPath = `${DIST}/index.html`;
  const html = readFileSync(indexPath, 'utf8').replace('</body>', `<!-- build ${VERSION} --></body>`);
  writeFileSync(indexPath, html);
  writeFileSync(`${DIST}/version.json`, JSON.stringify({ version: VERSION, builtAt: new Date().toISOString() }, null, 2));

  // 4. precompress static assets for the fastest possible first paint
  for (const name of ['app.js', 'style.css', 'index.html', 'manifest.json', 'sw.js']) {
    precompress(`${DIST}/${name}`);
  }

  console.log(`built dist/ — version ${VERSION}`);
}

main();
