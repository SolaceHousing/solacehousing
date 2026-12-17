const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot, MIN, DAY } = require('./helpers');

const h = boot();
const { store, notify } = h;
const T0 = new Date();
const at = (ms) => new Date(T0.getTime() + ms);
const BASE = 'https://solace.example.org';
const OFFICE = 'office@example.org';

const person = (over = {}) => ({ who: 'self', name: 'Sam Taylor', email: 'sam@example.org', phone: '', areas: [], types: [], benefits: ['Housing Benefit'], eligible: true, consent: true, source: 'test', ...over });
const signUp = (over, opts) => { const r = store.save(person(over), opts); assert.equal(r.ok, true, JSON.stringify(r.errors)); return r.alert; };
const to = (addr) => h.outbox.filter((m) => m.to === addr);
// Runs the timer once before the grace period (so rooms are noticed) and once after it
const tickAfterGrace = async (opts = {}) => { await notify.tick({ now: T0, base: BASE, emailReady: true, ...opts }); return notify.tick({ now: at(11 * MIN), base: BASE, emailReady: true, ...opts }); };

beforeEach(() => h.reset());
after(() => h.close());

test('tick emails a matching sign up once', async () => {
  const a = signUp({ areas: [] });
  h.addRoom({ ref: 'SH-201', area: 'Handsworth' });
  const r = await tickAfterGrace();
  assert.equal(r.emailed, 1);
  const mails = to('sam@example.org');
  assert.equal(mails.length, 1);
  assert.match(mails[0].subject, /Handsworth/);
  assert.ok(mails[0].html.includes(`${BASE}/apply?room=SH-201&amp;a=${a.token}`), 'links to the questions page');
  assert.ok(mails[0].html.includes(`${BASE}/alerts/stop/${a.token}`), 'has a stop link');
  assert.ok(mails[0].html.includes(`${BASE}/rooms/sh-201`), 'links to the room');
  assert.match(mails[0].html, /Housing Benefit/);
  await notify.tick({ now: at(20 * MIN), base: BASE, emailReady: true });
  assert.equal(to('sam@example.org').length, 1, 'no second email for the same vacancy');
});

test('people are only emailed about rooms that match', async () => {
  h.Settings.set('alert_areas', 'Lozells');
  signUp({ areas: ['Lozells'] });
  h.addRoom({ area: 'Handsworth' });
  await tickAfterGrace();
  assert.equal(to('sam@example.org').length, 0);
});

test('two rooms go in one email', async () => {
  signUp();
  h.addRoom({ ref: 'SH-201', area: 'Handsworth' }); h.addRoom({ ref: 'SH-202', area: 'Lozells' });
  await tickAfterGrace();
  const mails = to('sam@example.org');
  assert.equal(mails.length, 1);
  assert.match(mails[0].subject, /2 rooms/);
  assert.match(mails[0].html, /SH-201/); assert.match(mails[0].html, /SH-202/);
});

test('nothing is sent inside the grace period', async () => {
  signUp(); h.addRoom();
  await notify.tick({ now: T0, base: BASE, emailReady: true });
  await notify.tick({ now: at(9 * MIN), base: BASE, emailReady: true });
  assert.equal(h.outbox.length, 0);
});

test('a room marked available by mistake and corrected within 10 minutes tells nobody', async () => {
  signUp(); const room = h.addRoom();
  await notify.tick({ now: T0, base: BASE, emailReady: true });
  h.Items.patch(room.id, { status: 'Let / allocated' });
  await notify.tick({ now: at(11 * MIN), base: BASE, emailReady: true });
  assert.equal(h.outbox.length, 0);
});

test('nothing is sent without a website address', async () => {
  const a = signUp(); h.addRoom();
  await tickAfterGrace({ base: '' });
  assert.equal(h.outbox.length, 0);
  assert.equal(store.pending(a, store.openRooms()).length, 1);
});

test('email not set up leaves people on the contact list', async () => {
  const a = signUp(); h.addRoom();
  const r = await tickAfterGrace({ emailReady: false });
  assert.equal(r.emailed, 0);
  assert.equal(to('sam@example.org').length, 0);
  assert.equal(store.pending(a, store.openRooms()).length, 1);
  assert.deepEqual(store.contactQueue({ now: at(12 * MIN), emailReady: false }).map((x) => x.alert.id), [a.id]);
});

test('a failed send is marked and not retried', async () => {
  const a = signUp(); h.addRoom();
  h.mailResult = { ok: false, reason: 'mailbox unavailable' };
  const r = await tickAfterGrace();
  assert.equal(r.failed, 1);
  const sentSoFar = to('sam@example.org').length;
  await notify.tick({ now: at(20 * MIN), base: BASE, emailReady: true });
  assert.equal(to('sam@example.org').length, sentSoFar, 'not retried');
  const q = store.contactQueue({ now: at(21 * MIN), emailReady: true });
  assert.deepEqual(q.map((x) => x.alert.id), [a.id]);
  assert.equal(q[0].failed, true);
});

test('rooms open at sign up are shown straight away and not emailed later', async () => {
  const room = h.addRoom({ ref: 'SH-201' });
  const a = signUp();
  const shown = await notify.welcome(a, { now: T0, base: BASE });
  assert.deepEqual(shown.map((r) => r.id), [room.id]);
  h.outbox.length = 0;
  await tickAfterGrace();
  assert.equal(to('sam@example.org').length, 0);
});

test('welcome sends a confirmation and an office note', async () => {
  const a = signUp({ areas: [] });
  await notify.welcome(a, { now: T0, base: BASE });
  const mine = to('sam@example.org');
  assert.equal(mine.length, 1);
  assert.ok(mine[0].html.includes(`${BASE}/apply?a=${a.token}`));
  assert.ok(mine[0].html.includes(`${BASE}/alerts/stop/${a.token}`));
  const office = to(OFFICE);
  assert.equal(office.length, 1);
  assert.match(office[0].subject, /Sam Taylor/);
  assert.ok(office[0].html.includes(`${BASE}/admin/alerts`));
});

test('no office note when the setting is off, and no confirmation without an email', async () => {
  h.Settings.set('alert_staff_email', '');
  const a = signUp({ email: '', phone: '07700 900123' });
  await notify.welcome(a, { now: T0, base: BASE });
  assert.equal(h.outbox.length, 0);
});

test('phone only sign ups produce an office summary, not an email to them', async () => {
  signUp({ email: '', phone: '07700 900123' });
  h.addRoom({ ref: 'SH-201' });
  await tickAfterGrace();
  assert.equal(h.outbox.length, 1);
  assert.equal(h.outbox[0].to, OFFICE);
  assert.match(h.outbox[0].subject, /SH-201/);
  assert.match(h.outbox[0].html, /1 person needs a WhatsApp or a call/);
  await notify.tick({ now: at(20 * MIN), base: BASE, emailReady: true });
  assert.equal(h.outbox.length, 1, 'only one summary per vacancy');
});

test('the office summary counts people who were emailed', async () => {
  signUp(); signUp({ email: 'other@example.org' });
  h.addRoom({ ref: 'SH-201' });
  await tickAfterGrace();
  const office = to(OFFICE);
  assert.equal(office.length, 1);
  assert.match(office[0].html, /2 people were emailed/);
});

test('no office summary when nobody matches the room', async () => {
  h.addRoom();
  await tickAfterGrace();
  assert.equal(h.outbox.length, 0);
});

test('a reminder goes once, 14 days before the end', async () => {
  const a = signUp({}, { now: T0 });
  const end = new Date(a.expires_at).getTime();
  await notify.tick({ now: new Date(end - 20 * DAY), base: BASE, emailReady: true });
  assert.equal(to('sam@example.org').length, 0);
  const r = await notify.tick({ now: new Date(end - 13 * DAY), base: BASE, emailReady: true });
  assert.equal(r.reminded, 1);
  const mails = to('sam@example.org');
  assert.equal(mails.length, 1);
  assert.ok(mails[0].html.includes(`${BASE}/alerts/keep/${a.token}`));
  await notify.tick({ now: new Date(end - 12 * DAY), base: BASE, emailReady: true });
  assert.equal(to('sam@example.org').length, 1);
});

test('expired sign ups are deleted', async () => {
  const a = signUp({}, { now: T0 });
  const r = await notify.tick({ now: new Date(new Date(a.expires_at).getTime() + DAY), base: BASE, emailReady: true });
  assert.equal(r.expired, 1);
  assert.equal(store.list().length, 0);
});

test('names and room details are escaped in emails', async () => {
  const a = signUp({ name: '<script>alert(1)</script>' });
  h.addRoom({ title: '<img src=x onerror=alert(2)>', area: 'Hands<b>worth' });
  await notify.welcome(a, { now: T0, base: BASE });
  store.markSent(a.id, store.openRooms()[0].id, 'seen'); // welcome already marked it; clear so the alert goes out
  h.db.prepare('DELETE FROM alert_sent').run();
  await tickAfterGrace();
  assert.ok(h.outbox.length >= 3);
  for (const m of h.outbox) {
    assert.doesNotMatch(m.html, /<script>alert/); assert.doesNotMatch(m.html, /<img src=x/); assert.doesNotMatch(m.html, /Hands<b>worth/);
    assert.doesNotMatch(m.subject, /[\r\n]/);
  }
  assert.ok(h.outbox.some((m) => m.html.includes('&lt;script&gt;')));
});
