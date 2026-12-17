const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');

const h = boot();
const { store } = h;
const BASE = 'https://solace.example.org';
const QUESTIONS = 8;

const signUpForm = (over = {}) => ({ who: 'self', name: 'Sam Taylor', organisation: '', email: 'sam@example.org', phone: '', areas: 'any', types: 'any', benefits: ['Housing Benefit', 'PIP'], eligible: 'on', consent: 'on', ...over });
const answers = (over = {}) => { const f = {}; for (let i = 0; i < QUESTIONS; i++) f[`q${i}`] = `my answer number ${i + 1} zebra${i}`; return { who: 'self', name: 'Sam Taylor', benefits: ['Universal Credit'], eligible: 'on', ...f, ...over }; };
const count = (table) => h.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;
const staffAdd = (over = {}) => store.save({ name: 'Sam Taylor', email: 'sam@example.org', staff: true, ...over }).alert;

beforeEach(() => { h.reset(); h.Settings.set('site_url', BASE); });
after(() => h.close());

test('start up applies every Update 9 change', () => {
  assert.deepEqual(h.bootLog.filter((l) => /Update 9 skipped/.test(l)), []);
  assert.ok(h.bootLog.some((l) => /Update 9 applied/.test(l)));
});

test('settings and page text are registered', () => {
  const C = require('../src/content');
  assert.equal(C.SETTING_DEFAULTS.alert_whatsapp, '447448406536');
  assert.equal(C.SETTING_DEFAULTS.alert_months, '6');
  assert.equal(C.SETTING_DEFAULTS.alert_questions.split('\n').length, QUESTIONS);
  assert.ok(C.FIELD_INDEX['alerts.hero.title']);
  assert.ok(C.FIELD_INDEX['apply.hero.title']);
  assert.ok(C.SETTINGS.some((g) => g.group === 'Vacancy alerts'));
});

test('sign up page shows areas, room types and the Housing Benefit rule', async () => {
  h.addRoom({ area: 'Handsworth' }); h.Settings.set('alert_areas', 'Erdington');
  const res = await h.request('GET', '/alerts');
  assert.equal(res.status, 200);
  for (const s of ['Get vacancy alerts', 'value="Handsworth"', 'value="Erdington"', 'value="Double room"', 'value="Universal Credit"', 'eligible for Housing Benefit', 'name="website"']) assert.ok(res.text.includes(s), s);
});

test('the area in the link is already ticked', async () => {
  h.addRoom({ area: 'Handsworth' }); h.addRoom({ area: 'Lozells' });
  const res = await h.request('GET', '/alerts?area=Handsworth');
  assert.match(res.text, /value="Handsworth" checked/);
  assert.doesNotMatch(res.text, /value="Lozells" checked/);
  assert.doesNotMatch(res.text, /value="any" checked[^>]*name="areas"|name="areas" value="any" checked/);
});

test('a valid sign up is saved, confirmed by email and lands on the thank you page', async () => {
  const res = await h.request('POST', '/alerts', { form: signUpForm() });
  assert.equal(res.status, 303);
  const [a] = store.list();
  assert.equal(res.location, `/alerts/thanks?t=${a.token}`);
  assert.equal(a.name, 'Sam Taylor');
  assert.deepEqual(a.benefits, ['Housing Benefit', 'PIP']);
  assert.deepEqual(a.areas, []);
  assert.equal(a.source, 'website');
  const mine = h.outbox.filter((m) => m.to === 'sam@example.org');
  assert.equal(mine.length, 1);
  assert.ok(mine[0].html.includes(`${BASE}/apply?a=${a.token}`));
});

test('chosen areas and room types are saved', async () => {
  h.addRoom({ area: 'Handsworth' }); h.addRoom({ area: 'Lozells' });
  await h.request('POST', '/alerts', { form: signUpForm({ areas: ['Handsworth', 'Lozells'], types: 'Studio' }) });
  const [a] = store.list();
  assert.deepEqual(a.areas, ['Handsworth', 'Lozells']);
  assert.deepEqual(a.types, ['Studio']);
});

test('email links never use the address a visitor supplies', async () => {
  h.Settings.set('site_url', '');
  const res = await h.request('POST', '/alerts', { form: signUpForm() });
  assert.equal(res.status, 303);
  assert.equal(store.list().length, 1);
  assert.equal(h.outbox.length, 0, 'no email until the website address is known');
});

test('the honeypot rejects bots', async () => {
  const res = await h.request('POST', '/alerts', { form: signUpForm({ website: 'http://spam.example' }) });
  assert.equal(res.status, 400);
  assert.equal(store.list().length, 0);
});

test('an incomplete sign up shows what is wrong and keeps what was typed', async () => {
  const res = await h.request('POST', '/alerts', { form: signUpForm({ benefits: [], consent: '' }) });
  assert.equal(res.status, 422);
  assert.equal(store.list().length, 0);
  assert.match(res.text, /which benefits you receive/);
  assert.match(res.text, /agree to us contacting you/);
  assert.match(res.text, /value="Sam Taylor"/);
  assert.match(res.text, /value="sam@example.org"/);
});

test('the thank you page lists rooms that match right now', async () => {
  h.addRoom({ ref: 'SH-201', title: 'Sunny double room', area: 'Handsworth' });
  const res = await h.request('POST', '/alerts', { form: signUpForm() });
  const [a] = store.list();
  const page = await h.request('GET', res.location);
  assert.equal(page.status, 200);
  assert.match(page.text, /Sunny double room/);
  assert.ok(page.text.includes(`/apply?a=${a.token}`));
  assert.equal(store.pending(a, store.openRooms()).length, 0, 'not emailed again about rooms they have just been shown');
});

test('stop needs a button press', async () => {
  const a = staffAdd();
  const page = await h.request('GET', `/alerts/stop/${a.token}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /<form[^>]+method="post"/);
  assert.equal(store.list().length, 1);
  const done = await h.request('POST', `/alerts/stop/${a.token}`);
  assert.equal(done.status, 200);
  assert.match(done.text, /alerts have been stopped/i);
  assert.equal(store.list().length, 0);
});

test('keep needs a button press', async () => {
  const a = store.save({ name: 'Sam', email: 'sam@example.org', staff: true }, { now: new Date('2026-01-10T10:00:00Z') }).alert;
  await h.request('GET', `/alerts/keep/${a.token}`);
  assert.equal(store.get(a.id).expires_at, a.expires_at);
  const done = await h.request('POST', `/alerts/keep/${a.token}`);
  assert.equal(done.status, 200);
  assert.ok(store.get(a.id).expires_at > a.expires_at);
});

test('unknown links are friendly', async () => {
  for (const [method, url] of [['GET', '/alerts/stop/nope'], ['POST', '/alerts/stop/nope'], ['GET', '/alerts/keep/nope'], ['POST', '/alerts/keep/nope']]) {
    const res = await h.request(method, url);
    assert.equal(res.status, 200, `${method} ${url}`);
    assert.match(res.text, /no longer active/i);
  }
  const res = await h.request('GET', '/alerts/thanks?t=nope');
  assert.equal(res.status, 302);
  assert.equal(res.location, '/alerts');
  assert.equal((await h.request('GET', '/apply?room=NOPE&a=nope')).status, 200);
});

test('the questions page asks every question and names the room', async () => {
  h.addRoom({ ref: 'SH-201', title: 'Sunny double room' });
  const res = await h.request('GET', '/apply?room=sh-201');
  assert.equal(res.status, 200);
  for (const q of h.applyLib.questions()) assert.ok(res.text.includes(q), q);
  assert.match(res.text, /SH-201/);
  assert.match(res.text, /eligible for Housing Benefit/);
  assert.match(res.text, /not saved on this website/);
});

test('the questions page fills in what a sign up already told us', async () => {
  const a = staffAdd({ benefits: ['ESA'] });
  const res = await h.request('GET', `/apply?a=${a.token}`);
  assert.match(res.text, /name="name"[^>]*value="Sam Taylor"/);
  assert.match(res.text, /value="ESA" checked/);
});

test('an unanswered question keeps you on the page', async () => {
  const res = await h.request('POST', '/apply', { form: answers({ q3: '   ' }) });
  assert.equal(res.status, 422);
  assert.match(res.text, /answer every question/i);
  assert.match(res.text, /my answer number 1 zebra0/);
  assert.equal(count('clicks'), 0);
});

test('you cannot reach WhatsApp without confirming the Housing Benefit rule or saying which benefits', async () => {
  assert.equal((await h.request('POST', '/apply', { form: answers({ eligible: '' }) })).status, 422);
  assert.equal((await h.request('POST', '/apply', { form: answers({ benefits: [] }) })).status, 422);
  assert.equal(count('clicks'), 0);
});

test('answering everything opens WhatsApp to the alert number', async () => {
  const room = h.addRoom({ ref: 'SH-201', area: 'Handsworth' });
  const a = staffAdd();
  const res = await h.request('POST', '/apply', { form: answers({ room: 'SH-201', a: a.token }) });
  assert.equal(res.status, 303);
  assert.ok(res.location.startsWith('https://wa.me/447448406536?text='), res.location.slice(0, 60));
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const text = decodeURIComponent(res.location.split('?text=')[1]);
  for (let i = 0; i < QUESTIONS; i++) assert.ok(text.includes(`my answer number ${i + 1} zebra${i}`));
  assert.match(text, /SH-201/); assert.match(text, /Sam Taylor/); assert.match(text, /Universal Credit/);
  const clicks = h.db.prepare('SELECT * FROM clicks').all();
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].room_id, room.id); assert.equal(clicks[0].ref, 'SH-201');
  assert.equal(clicks[0].source, 'vacancy alert'); assert.equal(clicks[0].page, 'apply');
  assert.ok(store.get(a.id).applied_at);
});

test('the answers are not saved anywhere on the website', async () => {
  const a = staffAdd();
  const res = await h.request('POST', '/apply', { form: answers({ a: a.token }) });
  assert.equal(res.status, 303);
  for (const table of ['alerts', 'alert_sent', 'submissions', 'clicks', 'settings']) {
    assert.doesNotMatch(JSON.stringify(h.db.prepare(`SELECT * FROM ${table}`).all()), /zebra/, table);
  }
});

test('someone who has not signed up can still answer the questions', async () => {
  const res = await h.request('POST', '/apply', { form: answers() });
  assert.equal(res.status, 303);
  assert.equal(h.db.prepare('SELECT source FROM clicks').get().source, 'website');
});

test('existing pages link to the sign up page', async () => {
  const empty = await h.request('GET', '/rooms');
  assert.match(empty.text, /No vacancies right now/);
  assert.match(empty.text, /href="\/alerts"[^>]*>Tell me when a room comes up/);
  h.addRoom({ ref: 'SH-201', area: 'Handsworth' });
  const rooms = await h.request('GET', '/rooms');
  assert.match(rooms.text, /href="\/alerts"[^>]*>Get vacancy alerts/);
  assert.match(rooms.text, /class="va-band"/);
  assert.match((await h.request('GET', '/rooms/sh-201')).text, /href="\/alerts\?area=Handsworth"/);
  const home = await h.request('GET', '/');
  assert.match(home.text, /href="\/alerts"[^>]*>Tell me when a room comes up/);
  assert.match(home.text, /<li><a href="\/alerts">Vacancy alerts<\/a><\/li>/);
  assert.match(home.text, /\/vacancy-alerts\/alerts\.css/);
  assert.match((await h.request('GET', '/sitemap.xml')).text, /\/alerts<\/loc>/);
  assert.equal((await h.request('GET', '/vacancy-alerts/alerts.css')).status, 200);
});

// A "#form" on the form's address would be carried over by the browser onto the WhatsApp link it is sent to next
test('the forms post to a plain address and jump to the messages when something is missing', async () => {
  const signUp = await h.request('GET', '/alerts');
  assert.ok(signUp.text.includes('<form method="post" action="/alerts" '));
  const apply = await h.request('GET', '/apply');
  assert.ok(apply.text.includes('<form method="post" action="/apply" '));
  const bad = await h.request('POST', '/apply', { form: answers({ q3: '' }) });
  assert.equal(bad.status, 422);
  assert.ok(bad.text.includes('id="va-errors"'));
  const bad2 = await h.request('POST', '/alerts', { form: signUpForm({ name: '' }) });
  assert.equal(bad2.status, 422);
  assert.ok(bad2.text.includes('id="va-errors"'));
});

test('signing up with an email that is already on the list shows nothing about the first person', async () => {
  h.addRoom({ area: 'Handsworth' });
  const one = await h.request('POST', '/alerts', { form: signUpForm({ name: 'Victim Person', phone: '07700 900123', areas: ['Handsworth'], benefits: ['PIP', 'ESA'] }) });
  const first = store.byToken(new URL(one.location, 'http://x').searchParams.get('t'));
  const two = await h.request('POST', '/alerts', { form: signUpForm({ name: 'A Stranger', benefits: ['Housing Benefit'] }) });
  assert.equal(two.status, 303);
  const token = new URL(two.location, 'http://x').searchParams.get('t');
  assert.notEqual(token, first.token);
  const thanks = await h.request('GET', two.location);
  const apply = await h.request('GET', `/apply?a=${token}`);
  for (const page of [thanks.text, apply.text]) {
    assert.ok(!page.includes('Victim Person'));
    assert.ok(!page.includes('07700'));
    assert.ok(!/value="(PIP|ESA)"[^>]*checked/.test(page));
  }
  assert.deepEqual(store.get(first.id), first);
  // and the stranger's link cannot stop the first person's alerts
  await h.request('POST', `/alerts/stop/${token}`);
  assert.ok(store.get(first.id));
});

test('rooms on the thank you page lead to the questions, not straight to WhatsApp', async () => {
  const room = h.addRoom({ ref: 'SH-410' });
  const alert = staffAdd();
  const res = await h.request('GET', `/alerts/thanks?t=${alert.token}`);
  assert.ok(res.text.includes(`href="/apply?room=SH-410&amp;a=${alert.token}"`) || res.text.includes(`href="/apply?room=SH-410&a=${alert.token}"`));
  assert.ok(!res.text.includes(`/wa?room=${room.id}`));
});

test('a room WhatsApp button reached from an alert goes to the questions first', async () => {
  const room = h.addRoom({ ref: 'SH-411' });
  const res = await h.request('GET', `/wa?room=${room.id}&src=alert`);
  assert.equal(res.status, 302);
  assert.equal(res.location, '/apply?room=SH-411');
  assert.equal(count('clicks'), 0);
  const page = await h.request('GET', `/rooms/${room.slug}?src=alert`);
  assert.ok(page.text.includes(`/wa?room=${room.id}&amp;src=alert`) || page.text.includes(`/wa?room=${room.id}&src=alert`));
  // the site's ordinary WhatsApp buttons are unchanged
  const usual = await h.request('GET', `/wa?room=${room.id}`);
  assert.ok(usual.location.startsWith('https://wa.me/'));
  assert.ok(!usual.location.startsWith('https://wa.me/447448406536'));
});

test('the questions page is not kept by the browser for the next person on a shared computer', async () => {
  const res = await h.request('GET', '/apply');
  assert.match(res.headers.get('cache-control') || '', /no-store/);
  assert.ok(res.text.includes('autocomplete="off"'));
});
