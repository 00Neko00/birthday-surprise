// The order rules. The same file runs on the server (worker.js) and, in practice mode, inside the browser (client.js).
// st: storage. env: {setup}, the setup code. rq: {method, path, body (text), secret, admin (the signed-in account), ip}. Returns [status, body, extra].
export const STATUS = ['new', 'trial', 'change', 'pay', 'check', 'done'];
// Every order has a card type. TAKING lists the types customers can order now; the others are known to the admin page but closed.
export const KINDS = ['birthday', 'wedding'], TAKING = ['birthday'];
export const LIMIT = { part: 950000, parts: 12, orders: 6, uploads: 90, logins: 8, wrong: 20, admins: 5 };
const hex = n => [...crypto.getRandomValues(new Uint8Array(n))].map(x => x.toString(16).padStart(2, '0')).join('');
export const sha = async t => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map(x => x.toString(16).padStart(2, '0')).join('');
const same = (a, b) => { if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0 };
const txt = (v, n) => String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, n);
const no = (s, e) => [s, { error: e }];
const DAY = 864e5;
export const DEFAULTS = { shop: 'Birthday surprise', price: '', pay: '', qr: '', contact: '', trialDays: 3 };

const forCustomer = (o, s) => ({
  id: o.id, no: o.no, kind: o.kind || 'birthday', status: o.status, name: o.name, theme: o.theme, parts: o.parts, ver: o.ver, price: o.price || s.price, reply: o.reply, change: o.change, created: o.created, trialUntil: o.trialUntil,
  shop: s.shop, contact: s.contact, ...(['pay', 'check'].includes(o.status) ? { pay: s.pay, qr: s.qr } : {}), ...(o.status === 'done' ? { view: o.view } : {})
});

export async function handle(rq, st, env = {}) {
  const now = env.now || Date.now(), P = rq.path.split('/').filter(Boolean), M = rq.method;
  const json = () => { try { const v = JSON.parse(rq.body || '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} } };
  const settings = async () => ({ ...DEFAULTS, ...(await st.getSet() || {}) });
  const save = async (o, was) => { const prev = was ?? o.updated; o.updated = Math.max(now, prev + 1); return await st.putOrder(o, prev) };
  const busy = no(409, 'This order just changed. Reload and try again.');

  if (P[0] === 'shop' && M === 'GET') { const s = await settings(); return [200, { shop: s.shop, price: s.price, contact: s.contact, trialDays: s.trialDays }] }

  // the finished card, for the person whose birthday it is
  if (P[0] === 'card' && M === 'GET') {
    const o = await st.getOrder(txt(P[1], 40)); if (!o || o.status !== 'done' || !same(o.view, rq.secret)) return no(404, 'This card can’t be opened.');
    if (P[2] === undefined) return [200, { parts: o.parts, theme: o.theme }];
    const b = await st.getPart(`${o.id}/card/${o.ver}/${+P[2]}`); return b == null ? no(404, 'Missing') : [200, b, { text: true }];
  }

  // a customer's order
  if (P[0] === 'orders') {
    if (P.length === 1 && M === 'POST') {
      if (await st.hit('o:' + rq.ip, 36e5, now) > LIMIT.orders) return no(429, 'Too many orders from here. Try again in an hour.');
      const b = json(), secret = hex(16), o = { id: hex(6), kind: b.kind === undefined ? 'birthday' : TAKING.includes(b.kind) ? b.kind : '', no: 0, key: secret, view: hex(16), status: 'draft', name: txt(b.name, 40), theme: txt(b.theme, 20), cust: txt(b.cust, 60), contact: txt(b.contact, 80), note: txt(b.note, 400), when: txt(b.when, 10), price: '', reply: '', change: '', parts: 0, ver: 0, trialUntil: 0, created: now, updated: 0 };
      if (!o.kind) return no(400, 'This kind of card can’t be ordered here yet.');
      if (!o.name || !o.cust || !o.contact || !o.theme) return no(400, 'Fill in their name, your name and how we can reach you.');
      await st.dropDrafts(now - DAY); await save(o, 0); return [200, { id: o.id, secret }];
    }
    const o = await st.getOrder(txt(P[1], 40)); if (!o || !same(o.key, rq.secret || '')) return no(404, 'We can’t find this order. Check the link.');
    const s = await settings(), A = P[2];
    if (!A && M === 'GET') return [200, forCustomer(o, s)];
    if (A === 'card' && M === 'PUT') { // first upload only; after that the shop makes the changes
      if (await st.hit('p:' + rq.ip, 36e5, now) > LIMIT.uploads) return no(429, 'Too many uploads from here. Try again in an hour.'); const n = +P[3]; if (o.status !== 'draft') return no(409, 'This order was already sent.'); if (!(Number.isInteger(n) && n >= 0 && n < LIMIT.parts) || (rq.body || '').length > LIMIT.part) return no(413, 'This card is too big. Use fewer photos or a shorter song.');
      await st.putPart(`${o.id}/card/0/${n}`, rq.body || ''); return [200, {}];
    }
    if (A === 'send' && M === 'POST') {
      if (o.status !== 'draft') return [200, forCustomer(o, s)]; const n = +json().parts; if (!(n > 0 && n <= LIMIT.parts)) return no(400, 'The card is empty.');
      for (let i = 0; i < n; i++) if (!await st.hasPart(`${o.id}/card/0/${i}`)) return no(400, 'The card didn’t arrive in full. Try again.');
      o.parts = n; o.status = 'new'; o.price = s.price; o.no = await st.nextNo(); return await save(o) ? [200, forCustomer(o, s)] : busy;
    }
    if (A === 'card' && M === 'GET') { // the trial, once the shop has approved it
      if (!['trial', 'change', 'pay', 'check', 'done'].includes(o.status)) return no(403, 'The trial isn’t ready yet.');
      if (o.status !== 'done' && o.trialUntil && now > o.trialUntil && !['pay', 'check'].includes(o.status)) return no(410, 'The trial time is over. You can still continue to payment.');
      const b = await st.getPart(`${o.id}/card/${o.ver}/${+P[3]}`); return b == null ? no(404, 'Missing') : [200, b, { text: true }];
    }
    if (A === 'change' && M === 'POST') { if (!['trial', 'change'].includes(o.status)) return no(409, 'You can ask for changes during the trial.'); const t = txt(json().text, 600); if (!t) return no(400, 'Write what you want changed.'); o.change = t; o.status = 'change'; return await save(o) ? [200, forCustomer(o, s)] : busy }
    if (A === 'proceed' && M === 'POST') { if (!['trial', 'change', 'pay'].includes(o.status)) return no(409, 'This order isn’t ready for payment.'); o.status = 'pay'; o.reply = ''; return await save(o) ? [200, forCustomer(o, s)] : busy }
    if (A === 'receipt' && M === 'PUT') {
      if (await st.hit('p:' + rq.ip, 36e5, now) > LIMIT.uploads) return no(429, 'Too many uploads from here. Try again in an hour.'); if (!['pay', 'check'].includes(o.status)) return no(409, 'This order isn’t waiting for payment.'); const r = rq.body || ''; if (r && !/^data:(image\/(jpeg|png|webp)|application\/pdf);base64,[A-Za-z0-9+/=]+$/.test(r)) return no(400, 'Use a picture of the receipt.'); if (r.length > LIMIT.part) return no(413, 'That picture is too big.');
      if (!r) return no(400, 'Add a picture of the receipt.'); await st.putPart(`${o.id}/receipt`, r); o.status = 'check'; o.reply = ''; return await save(o) ? [200, forCustomer(o, s)] : busy;
    }
    return no(404, 'Not found');
  }

  // Admin accounts. The browser turns a password into a slow hash (PBKDF2) and sends only that; the database keeps a salted hash of it.
  const proof = v => /^[0-9a-f]{64}$/.test(v) ? v : '', uname = v => { const u = txt(v, 80).toLowerCase(); return /^[a-z0-9._@+-]{3,80}$/.test(u) ? u : '' };
  const made = async (user, pf, old) => { const salt = hex(16); return { id: old?.id || hex(6), user, salt, hash: await sha(salt + pf), v: hex(8) } };
  const fits = async (a, pf) => { const h = await sha((a?.salt || 'none') + pf); return !!a && !!pf && same(h, a.hash) };
  const LOCK = [429, { error: 'Too many wrong tries for this username. Wait an hour, or use the setup code.' }];
  if ((P[0] === 'login' || P[0] === 'setup') && M === 'POST') {
    if (env.open) return [200, { ok: true }, {}];
    if (!env.setup) return no(503, 'This site has no setup code yet. The owner adds it in Cloudflare: open birthday-surprise, Settings, Variables and Secrets, add a Secret named SETUP_CODE, then press Deploy.');
    if (env.setup.length < 12) return no(503, 'The setup code saved in Cloudflare is too short. Change SETUP_CODE there to at least 12 characters, then press Deploy.');
    if (await st.hit('l:' + rq.ip, 9e5, now) > LIMIT.logins) return no(429, 'Too many tries. Wait 15 minutes.');
    const b = json(), user = uname(b.user), pf = proof(b.proof), all = await st.getAdmins() || [];
    if (P[0] === 'setup') { // first account, or a forgotten password
      if (!same(await sha('s' + String(b.code ?? '')), await sha('s' + env.setup))) return no(401, 'That setup code isn’t right.');
      if (!user || !pf) return no(400, 'Use a username of at least 3 letters or numbers, or an email address.');
      const old = all.find(a => a.user === user); if (!old && all.length >= LIMIT.admins) return no(409, 'There are already enough admins. Remove one first.');
      const me = await made(user, pf, old); await st.putAdmins([...all.filter(a => a !== old), me]); await st.clear('u:' + user); return [200, { ok: true }, { login: me }];
    }
    if (user && await st.seen('u:' + user, 36e5, now) >= LIMIT.wrong) return LOCK;
    const me = all.find(a => a.user === user);
    if (!await fits(me, pf)) { if (me) await st.hit('u:' + user, 36e5, now); return no(401, 'That username or password isn’t right.') }
    return [200, { ok: true }, { login: me }];
  }

  if (P[0] === 'admin') {
    if (!rq.admin) return no(401, 'Sign in first.');
    if (P[1] === 'logout' && M === 'POST') return [200, {}, { logout: true }];
    if (P[1] === 'accounts') {
      if (env.open) return [200, { me: '', users: [] }];
      const all = await st.getAdmins() || [], me = all.find(a => a.id === rq.admin.id), out = (l, x) => [200, { me: me.user, users: l.map(a => a.user) }, x];
      if (!me) return no(401, 'Sign in first.'); if (M === 'GET') return out(all);
      if (await st.seen('u:' + me.user, 36e5, now) >= LIMIT.wrong) return LOCK;
      const b = json(), user = uname(b.user), pf = proof(b.proof); // every change needs your own password again
      if (!await fits(me, proof(b.mine))) { await st.hit('u:' + me.user, 36e5, now); return no(403, 'Your own password isn’t right.') }
      if (M === 'PUT') { if (!pf) return no(400, 'Write the new password.'); const n = await made(me.user, pf, me), l = all.map(a => a === me ? n : a); await st.putAdmins(l); return out(l, { login: n }) }
      if (M === 'POST') { if (!user || !pf) return no(400, 'Use a username of at least 3 letters or numbers, or an email address.'); if (all.some(a => a.user === user)) return no(409, 'That username is already an admin.'); if (all.length >= LIMIT.admins) return no(409, 'There are already enough admins. Remove one first.'); const l = [...all, await made(user, pf)]; await st.putAdmins(l); return out(l) }
      if (M === 'DELETE') { if (user === me.user) return no(409, 'You can’t remove yourself.'); const l = all.filter(a => a.user !== user); await st.putAdmins(l); return out(l) }
    }
    if (P[1] === 'settings') {
      if (M === 'GET') return [200, await settings()];
      if (M === 'PUT') { const b = json(), s = { shop: txt(b.shop, 40) || DEFAULTS.shop, price: txt(b.price, 20), pay: txt(b.pay, 400), contact: txt(b.contact, 80), trialDays: Math.min(60, Math.max(1, Math.round(+b.trialDays) || 3)), qr: /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.qr || '') && b.qr.length < 700000 ? b.qr : '' }; await st.putSet(s); return [200, s] }
    }
    if (P[1] === 'orders') {
      if (P.length === 2 && M === 'GET') return [200, (await st.listOrders()).filter(o => o.status !== 'draft')];
      const o = await st.getOrder(txt(P[2], 40)); if (!o || o.status === 'draft') return no(404, 'This order is gone.'); const A = P[3], pub = () => { return o };
      if (!A && M === 'GET') return [200, pub()];
      if (!A && M === 'DELETE') { await st.delOrder(o.id); return [200, {}] }
      if (A === 'card' && M === 'GET') { const b = await st.getPart(`${o.id}/card/${o.ver}/${+P[4]}`); return b == null ? no(404, 'Missing') : [200, b, { text: true }] }
      if (A === 'receipt' && M === 'GET') { const b = await st.getPart(`${o.id}/receipt`); return b == null ? no(404, 'No receipt') : [200, b, { text: true }] }
      if (A === 'card' && M === 'PUT') { const n = +P[4]; if (!(Number.isInteger(n) && n >= 0 && n < LIMIT.parts) || (rq.body || '').length > LIMIT.part) return no(413, 'This card is too big. Use fewer photos.'); await st.putPart(`${o.id}/card/${o.ver + 1}/${n}`, rq.body || ''); return [200, {}] }
      if (A === 'save' && M === 'POST') { // the edited card replaces the old one in one step
        const b = json(), n = +b.parts; if (!(n > 0 && n <= LIMIT.parts)) return no(400, 'The card is empty.'); for (let i = 0; i < n; i++) if (!await st.hasPart(`${o.id}/card/${o.ver + 1}/${i}`)) return no(400, 'The card didn’t save in full. Try again.');
        const old = o.ver; o.ver++; o.parts = n; o.name = txt(b.name, 40) || o.name; o.theme = txt(b.theme, 20) || o.theme; if (!await save(o)) return busy; await st.delParts(`${o.id}/card/${old}/`); return [200, pub()];
      }
      if (A === 'move' && M === 'POST') {
        const b = json(), to = b.to, OK = { trial: ['new', 'change', 'trial', 'pay'], done: ['trial', 'change', 'pay', 'check'], pay: ['check'] }[to];
        if (!OK || !OK.includes(o.status)) return no(409, 'That step isn’t possible right now.'); const s = await settings();
        if (b.price !== undefined) o.price = txt(b.price, 20); if (to === 'trial') { o.trialUntil = now + s.trialDays * DAY; o.change = '' } o.reply = txt(b.reply, 400); o.status = to; return await save(o) ? [200, pub()] : busy;
      }
    }
  }
  return no(404, 'Not found');
}
