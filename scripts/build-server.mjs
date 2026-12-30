import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const outDir = path.join(root, 'dist-server');
const outFile = path.join(outDir, 'server.mjs');

fs.mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, 'server', 'index.ts')],
  outfile: outFile,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: false,
  minify: false,
  external: ['bufferutil', 'utf-8-validate'],
  banner: {
    js: "import { createRequire as __m500CreateRequire } from 'node:module'; const require = __m500CreateRequire(import.meta.url);",
  },
});

// Copy bundled sample uploads if present
const srcUploads = path.join(root, 'server', 'uploads');
const dstUploads = path.join(outDir, 'uploads');
if (fs.existsSync(srcUploads)) {
  fs.mkdirSync(dstUploads, { recursive: true });
  for (const name of fs.readdirSync(srcUploads)) {
    fs.copyFileSync(path.join(srcUploads, name), path.join(dstUploads, name));
  }
}

const stat = fs.statSync(outFile);
console.log(`[build-server] Built ${path.relative(root, outFile)} (${(stat.size / 1024).toFixed(1)} KB)`);
