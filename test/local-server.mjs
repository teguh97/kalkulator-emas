// Server uji lokal: menjalankan dist/worker.mjs di Node dengan tiruan D1 (node:sqlite).
// Pakai: node scripts/build-worker.mjs && node test/local-server.mjs [port]
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(':memory:');
db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

class Stmt {
  constructor(sql, args = []) { this.sql = sql; this.args = args; }
  bind(...args) { return new Stmt(this.sql, args); }
  async first() { return db.prepare(this.sql).get(...this.args) ?? null; }
  async all() { return { success: true, results: db.prepare(this.sql).all(...this.args) }; }
  async run() {
    const r = db.prepare(this.sql).run(...this.args);
    return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}
const env = {
  DB: {
    prepare: sql => new Stmt(sql),
    batch: async stmts => { const out = []; for (const s of stmts) out.push(await s.run()); return out; }
  }
};

const worker = (await import(new URL('../dist/worker.mjs', import.meta.url))).default;
const port = Number(process.argv[2] || 8787);

createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const request = new Request('http://localhost:' + port + req.url, {
    method: req.method, headers: req.headers,
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : body
  });
  const t0 = process.hrtime.bigint();
  const response = await worker.fetch(request, env);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  if (req.url.startsWith('/api/')) console.log(req.method, req.url, response.status, ms.toFixed(2) + 'ms');
  const headers = {};
  response.headers.forEach((v, k) => { headers[k] = v; });
  // cookie Secure tidak tersimpan di http://localhost pada sebagian klien; buang flag Secure khusus uji lokal
  if (headers['set-cookie']) headers['set-cookie'] = headers['set-cookie'].replace('; Secure', '');
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(port, () => console.log('Server uji: http://localhost:' + port));
