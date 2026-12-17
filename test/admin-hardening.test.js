// The staff area's own safety: downloads, removed logins, and form posts the site cannot place.
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./helpers');

const h = boot();
const { UPLOAD_DIR } = require('../src/db');
const page = async (url) => h.request('GET', url, { cookie: await h.login() });
const post = async (url, form = {}, extra = {}) => h.request('POST', url, { cookie: await h.login(), form, ...extra });
const cookieOf = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const now = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

beforeEach(() => {
  h.reset();
  for (const t of ['subscribers', 'registrations']) h.db.prepare(`DELETE FROM ${t}`).run();
  h.db.prepare("DELETE FROM users WHERE email = 'leaver@example.org'").run();
  h.db.prepare("DELETE FROM items WHERE collection = 'events' AND slug = 'coffee-morning-test'").run();
});
after(() => h.close());

test('start up applies every Update 10 change', () => {
  assert.deepEqual(h.bootLog.filter((l) => /Update 10 skipped/.test(l)), []);
  assert.ok(h.bootLog.some((l) => /Update 10 applied/.test(l)));
});

// ---------- Downloads ----------
test('a newsletter sign up that starts like a spreadsheet formula is downloaded as plain text', async () => {
  const add = h.db.prepare('INSERT INTO subscribers (email, name, created_at) VALUES (?,?,?)');
  add.run('eve@example.org', '=HYPERLINK("http://evil.example","Click")', now());
  add.run('sam@example.org', 'Sam Taylor', now());
  const res = await page('/admin/subscribers.csv');
  assert.equal(res.status, 200);
  assert.ok(res.text.includes(`"'=HYPERLINK(""http://evil.example"",""Click"")"`), res.text);
  assert.ok(!/(^|,)"[=+\-@]/m.test(res.text), 'no cell starts with = + - or @');
  assert.ok(res.text.includes('"sam@example.org","Sam Taylor"'), 'ordinary cells are unchanged');
});

test('event bookings that start with = + - or @ are downloaded as plain text', async () => {
  const ev = h.Items.create('events', { title: 'Coffee morning' }, { slug: 'coffee-morning-test', published: true });
  h.db.prepare('INSERT INTO registrations (event_id, name, email, phone, notes, status, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(ev.id, '@SUM(1+1)', 'a@example.org', '+44 7700 900123', '-2+3', 'confirmed', now());
  const res = await page(`/admin/events/${ev.id}/registrations.csv`);
  assert.equal(res.status, 200);
  for (const cell of [`"'@SUM(1+1)"`, `"'+44 7700 900123"`, `"'-2+3"`, '"a@example.org"']) assert.ok(res.text.includes(cell), `${cell} in ${res.text}`);
  assert.ok(!/(^|,)"[=+\-@]/m.test(res.text), 'no cell starts with = + - or @');
});

// ---------- Removed logins ----------
// Adds a second member of staff and logs in as them
const newStaff = async () => {
  await post('/admin/users', { name: 'Leaver', email: 'leaver@example.org', password: 'correct horse 2' });
  const id = h.db.prepare('SELECT id FROM users WHERE email = ?').get('leaver@example.org').id;
  const login = await h.request('POST', '/admin/login', { form: { email: 'leaver@example.org', password: 'correct horse 2' } });
  return { id, cookie: cookieOf(login) };
};
const remove = (leaver) => post(`/admin/users/${leaver.id}/delete`);

test('a member of staff whose login has been removed is logged out of the staff area straight away', async () => {
  const leaver = await newStaff();
  assert.equal((await h.request('GET', '/admin/users', { cookie: leaver.cookie })).status, 200, 'works while they have a login');
  await remove(leaver);
  const res = await h.request('GET', '/admin/users', { cookie: leaver.cookie });
  assert.equal(res.status, 302);
  assert.match(res.location, /^\/admin\/login/);
  const add = await h.request('POST', '/admin/alerts', { cookie: leaver.cookie, form: { name: 'Sneaked In', phone: '07700 900999' } });
  assert.equal(add.status, 302);
  assert.match(add.location, /^\/admin\/login/);
  assert.equal(h.store.list().length, 0);
  assert.equal((await page('/admin/users')).status, 200, 'staff who still have a login are not affected');
});

test('a removed member of staff can no longer open private uploads or pages that are not published', async () => {
  const leaver = await newStaff();
  const room = h.addRoom({ ref: 'SH-900' }, { published: false });
  const file = path.join(UPLOAD_DIR, 'private', 'hardening-test.txt');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'referral papers');
  try {
    const get = (url) => h.request('GET', url, { cookie: leaver.cookie });
    assert.equal((await get('/uploads/private/hardening-test.txt')).status, 200, 'staff can open private uploads');
    assert.equal((await get(`/rooms/${room.slug}`)).status, 200, 'staff can preview an unpublished room');
    await remove(leaver);
    assert.equal((await get('/uploads/private/hardening-test.txt')).status, 404);
    assert.equal((await get(`/rooms/${room.slug}`)).status, 404);
  } finally { fs.rmSync(file, { force: true }); }
});

test('a removed member of staff is no longer believed about the website address', async () => {
  const leaver = await newStaff();
  await remove(leaver);
  h.db.prepare("DELETE FROM settings WHERE key = 'alerts_seen_url'").run();
  await h.request('GET', '/admin', { cookie: leaver.cookie });
  assert.ok(!h.Settings.get('alerts_seen_url'));
  await page('/admin');
  assert.equal(h.Settings.get('alerts_seen_url'), h.baseUrl(), 'a current member of staff still is');
});

// ---------- Form posts the site cannot place ----------
test('a form post whose Origin cannot be read is refused cleanly, not with an error page', async () => {
  for (const origin of ['null', 'not a web address']) {
    const res = await post('/admin/alerts', { name: 'Nobody', phone: '07700 900999' }, { headers: { origin } });
    assert.equal(res.status, 403, origin);
    assert.equal(res.text, 'Forbidden', origin);
  }
  assert.equal(h.store.list().length, 0);
});

test('form posts from another website are still refused, and from this website still accepted', async () => {
  const form = { name: 'Real Person', phone: '07700 900999' };
  const other = await post('/admin/alerts', form, { headers: { origin: 'https://evil.example' } });
  assert.equal(other.status, 403);
  assert.equal(h.store.list().length, 0);
  const same = await post('/admin/alerts', form, { headers: { origin: h.baseUrl() } });
  assert.equal(same.status, 302);
  assert.equal(same.location, '/admin/alerts');
  assert.equal(h.store.list().length, 1);
});
