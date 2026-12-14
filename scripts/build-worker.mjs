// Membungkus index.html menjadi satu modul Cloudflare Worker (dist/worker.mjs).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');

const worker = `// File ini dibuat otomatis oleh scripts/build-worker.mjs — jangan diedit langsung.
const HTML = ${JSON.stringify(html)};

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-cache',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY'
};

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return new Response(request.method === 'HEAD' ? null : HTML, { headers: HEADERS });
    }
    if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 });
    return Response.redirect(url.origin + '/', 302);
  }
};
`;

mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist', 'worker.mjs'), worker);
console.log('dist/worker.mjs dibuat (' + worker.length + ' byte)');
