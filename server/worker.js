// The server: keeps orders in the D1 database and checks who may see what. The pages themselves are plain files.
import { cleanUp, handle, sendAlert, sha } from '../lib/core.js';
let ready;
const setup = db => ready ||= db.batch([
  'CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, status TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, doc TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS orders_created ON orders (status, created)',
  'CREATE TABLE IF NOT EXISTS parts (k TEXT PRIMARY KEY, body TEXT NOT NULL) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS hits (k TEXT NOT NULL, t INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS hits_k ON hits (k, t)'].map(q => db.prepare(q))).catch(e => { ready = null; throw e });
const like = p => [p, p + '\uffff'];
export const d1 = db => { const q = (s, ...a) => db.prepare(s).bind(...a); return {
  getOrder: async id => { const r = await q('SELECT doc FROM orders WHERE id=?', id).first(); return r && JSON.parse(r.doc) },
  // only saves when nobody else changed the order in between
  putOrder: async (o, was) => was ? (await q('UPDATE orders SET status=?,updated=?,doc=? WHERE id=? AND updated=?', o.status, o.updated, JSON.stringify(o), o.id, was).run()).meta.changes === 1 : (await q('INSERT INTO orders (id,status,created,updated,doc) VALUES (?,?,?,?,?)', o.id, o.status, o.created, o.updated, JSON.stringify(o)).run()).success,
  listOrders: async () => (await q("SELECT doc FROM orders WHERE status<>'draft' ORDER BY created DESC LIMIT 1000").all()).results.map(r => JSON.parse(r.doc)),
  delOrder: async id => { await db.batch([q('DELETE FROM parts WHERE k>=? AND k<?', ...like(id + '/')), q('DELETE FROM orders WHERE id=?', id)]) },
  dropDrafts: async t => { const r = (await q("SELECT id FROM orders WHERE status='draft' AND created<? LIMIT 20", t).all()).results; for (const { id } of r) await db.batch([q('DELETE FROM parts WHERE k>=? AND k<?', ...like(id + '/')), q("DELETE FROM orders WHERE id=? AND status='draft'", id)]) },
  getPart: async k => (await q('SELECT body FROM parts WHERE k=?', k).first())?.body ?? null,
  hasPart: async k => !!await q('SELECT 1 AS x FROM parts WHERE k=?', k).first(),
  putPart: (k, v) => q('INSERT INTO parts (k,body) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET body=excluded.body', k, v).run(),
  delParts: p => q('DELETE FROM parts WHERE k>=? AND k<?', ...like(p)).run(),
  delPart: k => q('DELETE FROM parts WHERE k=?', k).run(),
  // orders the daily clean-up should look at; it checks each one again before it deletes anything
  due: async t => (await q("SELECT id FROM orders WHERE (status IN ('new','trial','change','pay') AND updated<?) OR (status='done' AND json_extract(doc,'$.receiptGone') IS NULL AND COALESCE(json_extract(doc,'$.doneAt'),updated)<?) OR (status='expired' AND json_extract(doc,'$.wiped') IS NULL) ORDER BY RANDOM() LIMIT 30", t, t).all()).results,
  dropHits: t => q('DELETE FROM hits WHERE t<?', t).run(),
  getSet: async () => { const r = await q("SELECT v FROM kv WHERE k='settings'").first(); return r && JSON.parse(r.v) },
  putSet: s => q("INSERT INTO kv (k,v) VALUES ('settings',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", JSON.stringify(s)).run(),
  getAdmins: async () => { const r = await q("SELECT v FROM kv WHERE k='admins'").first(); return r && JSON.parse(r.v) },
  putAdmins: l => q("INSERT INTO kv (k,v) VALUES ('admins',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", JSON.stringify(l)).run(),
  getTg: async () => { const r = await q("SELECT v FROM kv WHERE k='telegram'").first(); return r && JSON.parse(r.v) },
  putTg: t => q("INSERT INTO kv (k,v) VALUES ('telegram',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", JSON.stringify(t)).run(),
  seen: async (k, ms, now) => (await q('SELECT COUNT(*) AS n FROM hits WHERE k=? AND t>=?', k, now - ms).first()).n,
  clear: k => q('DELETE FROM hits WHERE k=?', k).run(),
  nextNo: async () => +(await q("INSERT INTO kv (k,v) VALUES ('no','1001') ON CONFLICT(k) DO UPDATE SET v=CAST(v AS INTEGER)+1 RETURNING v").first()).v,
  hit: async (k, ms, now) => { const r = await db.batch([q('DELETE FROM hits WHERE k=? AND t<?', k, now - ms), q('INSERT INTO hits (k,t) VALUES (?,?)', k, now), q('SELECT COUNT(*) AS n FROM hits WHERE k=?', k)]); return r[2].results[0].n }
} };
const HOURS = 12;
// The session cookie names the account and is signed. A new password changes the account's v, which signs out every older session.
async function sign(t, env) { const k = await crypto.subtle.importKey('raw', new TextEncoder().encode('session:' + env.SETUP_CODE), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); return [...new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(t)))].map(x => x.toString(16).padStart(2, '0')).join('') }
async function signedIn(req, env, st) {
  const m = (req.headers.get('cookie') || '').match(/(?:^|;\s*)adm=(\d{13})\.([0-9a-f]{12})\.([0-9a-f]{64})(?:;|$)/); if (!m || !env.SETUP_CODE || +m[1] < Date.now()) return null;
  const a = (await st.getAdmins() || []).find(x => x.id === m[2]); if (!a) return null;
  const g = await sign(`${m[1]}.${a.id}.${a.v}`, env); let d = 0; for (let i = 0; i < 64; i++) d |= g.charCodeAt(i) ^ m[3].charCodeAt(i); return d === 0 ? a : null;
}
// The token is part of the address Telegram wants, so errors here are never logged or passed on as they are.
const telegram = env => { const k = (env.TELEGRAM_TOKEN || '').trim(); return !k ? undefined : !/^\d+:[\w-]+$/.test(k) ? async () => ({ ok: false, error_code: 401 }) : async (m, b = {}) => { try { const r = await fetch(`${env.TELEGRAM_API || 'https://api.telegram.org'}/bot${k}/${m}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b), signal: AbortSignal.timeout(6000) }), j = await r.json(); return { ok: j.ok === true, error_code: j.error_code, result: j.result } } catch { return { ok: false, error_code: 0 } } } };
const SAFE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };

export default {
// once a day, see triggers in wrangler.jsonc
async scheduled(ev, env) { await setup(env.DB); const d = await cleanUp(d1(env.DB), Date.now()); console.log(`Clean-up: ${d.receipts} receipts deleted, ${d.closed} old orders closed`) },
async fetch(req, env, ctx) {
  const url = new URL(req.url); if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
  const out = (s, b, h = {}) => new Response(h.text ? b : JSON.stringify(b), { status: s, headers: { ...SAFE, 'content-type': h.text ? 'text/plain; charset=utf-8' : 'application/json', ...h.headers } });
  try {
    const path = url.pathname.slice(5), write = req.method !== 'GET';
    // only our own pages may send changes
    if (write && (req.headers.get('x-app') !== '1' || (req.headers.get('origin') && req.headers.get('origin') !== url.origin))) return out(403, { error: 'Not allowed' });
    if (+(req.headers.get('content-length') || 0) > 1100000) return out(413, { error: 'Too big' });
    await setup(env.DB);
    const ip = (await sha('ip' + (req.headers.get('cf-connecting-ip') || '') + (env.SETUP_CODE || ''))).slice(0, 20);
    const tg = telegram(env), st = d1(env.DB), [s, b, x = {}] = await handle({ method: req.method, path, body: write ? await req.text() : '', secret: req.headers.get('x-key') || '', admin: path.startsWith('admin') && await signedIn(req, env, st), ip }, st, { setup: env.SETUP_CODE, tg });
    if (x.alert) ctx.waitUntil(sendAlert(x.alert, st, tg, url.origin + '/admin/').catch(() => console.error('An alert didn’t send')));
    const headers = {}, ck = (v, age) => `adm=${v}; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`;
    if (x.login) { const t = String(Date.now() + HOURS * 36e5); headers['set-cookie'] = ck(`${t}.${x.login.id}.${await sign(`${t}.${x.login.id}.${x.login.v}`, env)}`, HOURS * 3600) } if (x.logout) headers['set-cookie'] = ck('', 0);
    return out(s, b, { text: x.text, headers });
  } catch (e) { console.error(e); return out(500, { error: 'Something went wrong. Try again in a moment.' }) }
} };
