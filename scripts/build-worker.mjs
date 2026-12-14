// Menggabungkan src/worker.js + index.html menjadi satu modul Worker: dist/worker.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const src = readFileSync(join(root, 'src', 'worker.js'), 'utf8');
if (!src.includes('__HTML__')) throw new Error('Penanda __HTML__ tidak ditemukan di src/worker.js');

const out = '// File ini dibuat otomatis oleh scripts/build-worker.mjs — edit src/worker.js & index.html.\n' +
  src.replace('__HTML__', () => JSON.stringify(html));

mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist', 'worker.mjs'), out);
console.log('dist/worker.mjs dibuat (' + out.length + ' byte)');
