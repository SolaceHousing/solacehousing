// Shared test harness: boots the site against a throwaway data folder and records outgoing email.
const fs = require('fs');
const os = require('os');
const path = require('path');

let ctx = null;

function boot() {
  if (ctx) return ctx;
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solace-test-'));
  const bootLog = [];
  const log = console.log, warn = console.warn;
  console.log = (...a) => bootLog.push(a.join(' '));
  console.warn = (...a) => bootLog.push(a.join(' '));
  let app;
  try { app = require('../server.js'); } finally { console.log = log; console.warn = warn; }
  const { db, Items, Settings } = require('../src/db');
  const mail = require('../src/mail');
  const U = require('../src/util');

  const outbox = [];
  const h = {
    app, db, Items, Settings, mail, outbox, bootLog, U,
    mailResult: { ok: true },
    get store() { return require('../vacancy-alerts/store'); },
    get applyLib() { return require('../vacancy-alerts/apply'); },
    get notify() { return require('../vacancy-alerts/notify'); },
  };
  mail.send = async (m) => { outbox.push(m); return h.mailResult; };

  let server = null, base = '', ipCount = 0, cookie = null, refCount = 200;
  const listen = () => new Promise((resolve) => {
    if (server) return resolve();
    server = app.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
  });

  // form: object whose values are strings or arrays of strings (for tick boxes)
  h.request = async (method, url, { form, cookie: ck, ip, headers: extra } = {}) => {
    await listen();
    const headers = { 'x-forwarded-for': ip || `10.0.${Math.floor(++ipCount / 250)}.${ipCount % 250}`, ...extra };
    if (ck) headers.cookie = ck;
    let body;
    if (form) {
      body = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) for (const x of [].concat(v)) body.append(k, x);
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = body.toString();
    }
    const res = await fetch(base + url, { method, headers, body, redirect: 'manual' });
    return { status: res.status, location: res.headers.get('location') || '', headers: res.headers, text: await res.text() };
  };

  h.login = async () => {
    if (cookie) return cookie;
    const hasUser = db.prepare('SELECT COUNT(*) n FROM users').get().n;
    const res = await h.request('POST', hasUser ? '/admin/login' : '/admin/setup', { form: { name: 'Test Staff', email: 'staff@example.org', password: 'correct horse' } });
    cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    return cookie;
  };

  h.addRoom = (data = {}, { published = true } = {}) => {
    const ref = data.ref || `SH-${++refCount}`;
    const room = Items.create('rooms', { title: `Room ${ref}`, ref, status: 'Available now', property: 'Test House', area: 'Handsworth', room_type: 'Double room', available_from: '', summary: 'A test room.', ...data }, { slug: ref.toLowerCase(), published });
    h.editedAt(room.id, new Date(Date.now() - HOUR)); // as if last saved an hour ago; tests of the wait after an edit set their own time
    return room;
  };
  // Sets when a room was last saved, in the form the site stores it (UTC, "YYYY-MM-DD HH:MM:SS")
  h.editedAt = (id, when) => db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run(new Date(when).toISOString().slice(0, 19).replace('T', ' '), id);

  // Clears everything a test may have created, so tests in one file do not affect each other
  h.reset = () => {
    for (const t of ['alert_sent', 'alert_rooms', 'alerts', 'clicks', 'submissions']) {
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)) db.prepare(`DELETE FROM ${t}`).run();
    }
    db.prepare("DELETE FROM items WHERE collection = 'rooms'").run();
    for (const k of ['alert_areas', 'alert_questions', 'site_url', 'alerts_seen_url', 'alerts_summarised', 'alerts_mail_error', 'smtp_host', 'smtp_user']) db.prepare('DELETE FROM settings WHERE key = ?').run(k);
    Settings.set('alert_months', '6'); Settings.set('alert_staff_email', '1'); Settings.set('alert_whatsapp', '447448406536');
    Settings.set('inbox', 'office@example.org');
    outbox.length = 0; h.mailResult = { ok: true };
  };

  h.close = () => new Promise((resolve) => (server ? server.close(resolve) : resolve()));
  h.baseUrl = () => base;
  ctx = h;
  return h;
}

const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;
module.exports = { boot, MIN, HOUR, DAY };
