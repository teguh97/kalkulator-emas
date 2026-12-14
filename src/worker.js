// Worker kalkulator emas: menyajikan index.html + API login/register/sinkron data (D1).
// Dibuat ringan untuk batas CPU 10ms (Workers Free): password di-stretch di browser
// (PBKDF2), server cukup SHA-256 sekali dengan salt per user.

const HTML = __HTML__;

const SESSION_DAYS = 60;
const MAX_FAILED = 10;
const LOCK_MINUTES = 15;
const MAX_DATA_BYTES = 1024 * 1024;
const USERNAME_RE = /^[a-z0-9_.-]{3,32}$/;
const AUTHKEY_RE = /^[0-9a-f]{64}$/;

const HTML_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-cache',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY'
};

const enc = new TextEncoder();

function hex(buf) {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0');
  return s;
}
async function sha256Hex(str) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(str)));
}
function randomHex(bytes) {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)));
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, extra)
  });
}
const err = (status, message) => json({ error: message }, status);

function getCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > -1 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}
function sessionCookie(token, maxAge) {
  return 'sid=' + token + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + maxAge;
}

async function readJson(request) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_DATA_BYTES) throw new HttpError(413, 'Data terlalu besar');
  const text = await request.text();
  if (text.length > MAX_DATA_BYTES) throw new HttpError(413, 'Data terlalu besar');
  try { return JSON.parse(text); } catch { throw new HttpError(400, 'JSON tidak valid'); }
}
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function createSession(env, userId) {
  const token = randomHex(32);
  const now = Date.now();
  const expires = now + SESSION_DAYS * 86400000;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND expires_at < ?').bind(userId, now),
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256Hex(token), userId, expires, now)
  ]);
  return sessionCookie(token, SESSION_DAYS * 86400);
}

async function currentUser(request, env) {
  const token = getCookie(request, 'sid');
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    'SELECT u.id, u.username, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?'
  ).bind(tokenHash).first();
  if (!row || row.expires_at < Date.now()) return null;
  return { id: row.id, username: row.username, tokenHash };
}

function validCredentials(body) {
  const username = String(body && body.username || '').trim().toLowerCase();
  const authKey = String(body && body.authKey || '');
  if (!USERNAME_RE.test(username)) throw new HttpError(400, 'Username 3–32 karakter: huruf, angka, titik, garis bawah atau strip.');
  if (!AUTHKEY_RE.test(authKey)) throw new HttpError(400, 'Data login tidak valid.');
  return { username, authKey };
}

async function handleRegister(request, env) {
  const { username, authKey } = validCredentials(await readJson(request));
  const exists = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
  if (exists) return err(409, 'Username sudah dipakai.');
  const salt = randomHex(16);
  const now = Date.now();
  let res;
  try {
    res = await env.DB.prepare('INSERT INTO users (username, pass_hash, pass_salt, created_at) VALUES (?, ?, ?, ?)')
      .bind(username, await sha256Hex(salt + authKey), salt, now).run();
  } catch (e) {
    if (String(e).includes('UNIQUE')) return err(409, 'Username sudah dipakai.');
    throw e;
  }
  const userId = res.meta.last_row_id;
  await env.DB.prepare('INSERT INTO user_data (user_id, data, version, updated_at) VALUES (?, ?, 0, ?)')
    .bind(userId, '{}', now).run();
  const cookie = await createSession(env, userId);
  return json({ username }, 201, { 'set-cookie': cookie });
}

async function handleLogin(request, env) {
  const { username, authKey } = validCredentials(await readJson(request));
  const user = await env.DB.prepare('SELECT id, username, pass_hash, pass_salt, failed, locked_until FROM users WHERE username = ?')
    .bind(username).first();
  const now = Date.now();
  if (user && user.locked_until > now) {
    const mins = Math.ceil((user.locked_until - now) / 60000);
    return err(429, 'Terlalu banyak percobaan gagal. Coba lagi dalam ' + mins + ' menit.');
  }
  const ok = user && safeEqual(await sha256Hex(user.pass_salt + authKey), user.pass_hash);
  if (!ok) {
    if (user) {
      const failed = user.failed + 1;
      const lock = failed >= MAX_FAILED ? now + LOCK_MINUTES * 60000 : 0;
      await env.DB.prepare('UPDATE users SET failed = ?, locked_until = ? WHERE id = ?')
        .bind(lock ? 0 : failed, lock, user.id).run();
    }
    return err(401, 'Username atau password salah.');
  }
  if (user.failed || user.locked_until) {
    await env.DB.prepare('UPDATE users SET failed = 0, locked_until = 0 WHERE id = ?').bind(user.id).run();
  }
  const cookie = await createSession(env, user.id);
  return json({ username: user.username }, 200, { 'set-cookie': cookie });
}

async function handleData(request, env, user) {
  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT data, version, updated_at FROM user_data WHERE user_id = ?').bind(user.id).first();
    return json({ data: row ? JSON.parse(row.data) : {}, version: row ? row.version : 0, updatedAt: row ? row.updated_at : 0 });
  }
  // PUT: simpan jika baseVersion cocok (optimistic locking)
  const body = await readJson(request);
  if (!body || typeof body.data !== 'object' || body.data === null || !Number.isInteger(body.baseVersion)) {
    return err(400, 'Format data tidak valid.');
  }
  const text = JSON.stringify(body.data);
  if (text.length > MAX_DATA_BYTES) return err(413, 'Data terlalu besar');
  const now = Date.now();
  const res = await env.DB.prepare('UPDATE user_data SET data = ?, version = version + 1, updated_at = ? WHERE user_id = ? AND version = ?')
    .bind(text, now, user.id, body.baseVersion).run();
  if (res.meta.changes === 1) return json({ version: body.baseVersion + 1, updatedAt: now });
  const row = await env.DB.prepare('SELECT data, version, updated_at FROM user_data WHERE user_id = ?').bind(user.id).first();
  if (!row) {
    await env.DB.prepare('INSERT INTO user_data (user_id, data, version, updated_at) VALUES (?, ?, 1, ?)').bind(user.id, text, now).run();
    return json({ version: 1, updatedAt: now });
  }
  return json({ error: 'Data di server lebih baru.', data: JSON.parse(row.data), version: row.version, updatedAt: row.updated_at }, 409);
}

async function handleApi(request, env, path) {
  const method = request.method;
  if (method !== 'GET') {
    // perlindungan CSRF ringan: wajib header khusus + JSON (+ cookie SameSite=Strict)
    if (request.headers.get('x-requested-with') !== 'kalkulator-emas') return err(403, 'Permintaan ditolak.');
    if (!(request.headers.get('content-type') || '').includes('application/json')) return err(415, 'Harus JSON.');
  }
  if (path === '/api/register' && method === 'POST') return handleRegister(request, env);
  if (path === '/api/login' && method === 'POST') return handleLogin(request, env);

  const user = await currentUser(request, env);
  if (path === '/api/logout' && method === 'POST') {
    if (user) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(user.tokenHash).run();
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) });
  }
  if (!user) return err(401, 'Belum masuk.');
  if (path === '/api/me' && method === 'GET') return json({ username: user.username });
  if (path === '/api/data' && (method === 'GET' || method === 'PUT')) return handleData(request, env, user);
  return err(404, 'Tidak ditemukan.');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, url.pathname);
      } catch (e) {
        if (e instanceof HttpError) return err(e.status, e.message);
        console.error(e);
        return err(500, 'Terjadi kesalahan server.');
      }
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return new Response(request.method === 'HEAD' ? null : HTML, { headers: HTML_HEADERS });
    }
    if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 });
    return Response.redirect(url.origin + '/', 302);
  }
};
