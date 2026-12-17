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

test('a failed send is tried twice more, then the person goes on the contact list', async () => {
  const a = signUp(); h.addRoom();
  h.mailResult = { ok: false, reason: 'mailbox unavailable' };
  const tick = (min) => notify.tick({ now: at(min * MIN), base: BASE, emailReady: true });
  const tries = () => to('sam@example.org').length;
  await tick(0);
  assert.equal((await tick(11)).failed, 1);
  assert.equal(tries(), 1);
  assert.deepEqual(store.contactQueue({ now: at(12 * MIN), emailReady: true }), [], 'not given up on yet');
  await tick(12); assert.equal(tries(), 1, 'not again straight away');
  await tick(22); assert.equal(tries(), 2, 'again ten minutes later');
  await tick(60); assert.equal(tries(), 2);
  await tick(83); assert.equal(tries(), 3, 'and once more an hour after that');
  await tick(300); assert.equal(tries(), 3, 'then no more');
  const q = store.contactQueue({ now: at(301 * MIN), emailReady: true });
  assert.deepEqual(q.map((x) => x.alert.id), [a.id]);
  assert.equal(q[0].failed, true);
});

test('alerts still go out once the mail server is working again', async () => {
  signUp(); h.addRoom();
  h.mailResult = { ok: false, reason: 'Invalid login: 535 wrong password' };
  await tickAfterGrace();
  assert.match(store.mailProblem().reason, /Invalid login/);
  h.mailResult = { ok: true };
  const r = await notify.tick({ now: at(22 * MIN), base: BASE, emailReady: true });
  assert.equal(r.emailed, 1);
  assert.equal(store.mailProblem(), null);
  assert.deepEqual(store.contactQueue({ now: at(23 * MIN), emailReady: true }), []);
  assert.equal(to(OFFICE).length, 1, 'one summary, once the email got through');
  assert.match(to(OFFICE)[0].html, /1 person was emailed/);
});

test('while the mail server is failing only one send is tried each minute', async () => {
  signUp(); signUp({ email: 'b@example.org' }); signUp({ email: 'c@example.org' }); h.addRoom();
  h.mailResult = { ok: false, reason: 'connect ECONNREFUSED' };
  await tickAfterGrace();
  assert.equal(h.outbox.filter((m) => m.to !== OFFICE).length, 1);
});

test('after a failed send the job leaves the mail server alone for a few minutes', async () => {
  signUp(); signUp({ email: 'b@example.org' }); h.addRoom();
  h.mailResult = { ok: false, reason: 'connect ECONNREFUSED' };
  const tick = (min) => notify.tick({ now: at(min * MIN), base: BASE, emailReady: true });
  const tries = () => h.outbox.filter((m) => m.to !== OFFICE).length;
  await tickAfterGrace();
  for (const min of [12, 13, 15]) await tick(min);
  assert.equal(tries(), 1, 'nothing more for five minutes');
  await tick(16); assert.equal(tries(), 2);
  for (const min of [17, 25, 30]) await tick(min);
  assert.equal(tries(), 2, 'a longer wait after the second failure in a row');
  await tick(31); assert.equal(tries(), 3);
});

test('when emails keep failing, everyone waiting to hear about a room goes on the contact list', async () => {
  const ids = [signUp(), signUp({ email: 'b@example.org' }), signUp({ email: 'c@example.org' })].map((a) => a.id).sort();
  h.addRoom();
  h.mailResult = { ok: false, reason: 'Invalid login: 535 wrong password' };
  await tickAfterGrace();
  assert.deepEqual(store.contactQueue({ now: at(12 * MIN), emailReady: true }), [], 'one failure is not the mail server being down');
  await notify.tick({ now: at(16 * MIN), base: BASE, emailReady: true });
  assert.deepEqual(store.contactQueue({ now: at(17 * MIN), emailReady: true }).map((x) => x.alert.id).sort(), ids);
  h.mailResult = { ok: true };
  const r = await notify.tick({ now: at(31 * MIN), base: BASE, emailReady: true });
  assert.equal(r.emailed, 3);
  assert.deepEqual(store.contactQueue({ now: at(32 * MIN), emailReady: true }), []);
});

test('the office summary waits until a failed email has been retried, then says who still needs a call', async () => {
  const a = signUp(); signUp({ email: 'b@example.org' }); h.addRoom({ ref: 'SH-777' });
  const record = h.mail.send;
  h.mail.send = async (m) => { h.outbox.push(m); return m.to === 'sam@example.org' ? { ok: false, reason: 'mailbox unavailable' } : { ok: true }; };
  try {
    for (const min of [0, 11, 16, 22, 30, 83]) await notify.tick({ now: at(min * MIN), base: BASE, emailReady: true });
    assert.equal(to('b@example.org').length, 1);
    assert.equal(to(OFFICE).length, 0, 'not while an email is still being retried');
    await notify.tick({ now: at(150 * MIN), base: BASE, emailReady: true });
    const office = to(OFFICE);
    assert.equal(office.length, 1);
    assert.match(office[0].html, /1 person was emailed/);
    assert.match(office[0].html, /Sam Taylor[\s\S]*their email failed/);
    assert.ok(a);
  } finally { h.mail.send = record; }
});

test('someone who signed up twice gets one email about a room', async () => {
  const first = signUp(); const second = signUp({ name: 'Sam T' });
  assert.notEqual(first.id, second.id);
  const room = h.addRoom();
  const r = await tickAfterGrace();
  assert.equal(to('sam@example.org').length, 1);
  assert.equal(r.emailed, 1);
  assert.equal(store.pending(second, [room], { now: at(12 * MIN) }).length, 0);
  await notify.tick({ now: at(12 * MIN), base: BASE, emailReady: true });
  assert.equal(to('sam@example.org').length, 1);
});

test('the job carries on if someone is removed while their email is sending', async () => {
  const a = signUp(); signUp({ email: 'b@example.org' }); h.addRoom();
  const record = h.mail.send;
  h.mail.send = async (m) => { if (m.to === 'sam@example.org') store.remove(a.id); return record(m); };
  try {
    const r = await tickAfterGrace();
    assert.equal(to('b@example.org').length, 1);
    assert.equal(r.emailed, 1);
  } finally { h.mail.send = record; }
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

test('a reminder that fails is tried once a day, three times at most', async () => {
  const a = signUp({}, { now: T0 });
  const end = new Date(a.expires_at).getTime();
  h.mailResult = { ok: false, reason: 'mailbox unavailable' };
  const tick = (ms) => notify.tick({ now: new Date(end - 13 * DAY + ms), base: BASE, emailReady: true });
  const tries = () => to('sam@example.org').length;
  await tick(0); assert.equal(tries(), 1);
  await tick(MIN); await tick(2 * MIN); assert.equal(tries(), 1, 'not every minute');
  await tick(DAY + MIN); assert.equal(tries(), 2);
  await tick(2 * DAY + 2 * MIN); assert.equal(tries(), 3);
  await tick(3 * DAY + 3 * MIN); await tick(4 * DAY); assert.equal(tries(), 3, 'then no more');
});

test('the office is told once about people who are about to drop off the list and cannot be emailed', async () => {
  const a = signUp({ name: 'Priya Shah', email: '', phone: '07700 900456' }, { now: T0 });
  const b = signUp({ name: 'Has Email', email: 'has@example.org' }, { now: T0 });
  const end = new Date(a.expires_at).getTime();
  await notify.tick({ now: new Date(end - 20 * DAY), base: BASE, emailReady: true });
  assert.equal(to(OFFICE).length, 0);
  await notify.tick({ now: new Date(end - 13 * DAY), base: BASE, emailReady: true });
  const office = to(OFFICE);
  assert.equal(office.length, 1);
  assert.match(office[0].subject, /about to come off/);
  assert.ok(office[0].html.includes('Priya Shah'));
  assert.ok(office[0].html.includes('07700 900456'));
  assert.ok(!office[0].html.includes('Has Email'), 'people who were emailed their own reminder are not listed');
  assert.equal(to('has@example.org').length, 1);
  await notify.tick({ now: new Date(end - 12 * DAY), base: BASE, emailReady: true });
  assert.equal(to(OFFICE).length, 1, 'only once');
  assert.ok(b);
});

test('the office is told when someone\'s reminder email keeps failing', async () => {
  const a = signUp({}, { now: T0 });
  const end = new Date(a.expires_at).getTime();
  const record = h.mail.send;
  h.mail.send = async (m) => { h.outbox.push(m); return m.to === 'sam@example.org' ? { ok: false, reason: 'mailbox unavailable' } : { ok: true }; };
  try {
    for (const d of [0, 1, 2]) await notify.tick({ now: new Date(end - 13 * DAY + d * DAY + d * MIN), base: BASE, emailReady: true });
    assert.equal(to(OFFICE).length, 0);
    await notify.tick({ now: new Date(end - 10 * DAY + 5 * MIN), base: BASE, emailReady: true });
    assert.equal(to(OFFICE).length, 1);
    assert.ok(to(OFFICE)[0].html.includes('Sam Taylor'));
  } finally { h.mail.send = record; }
});
