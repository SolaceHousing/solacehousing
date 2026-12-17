const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot, MIN, HOUR, DAY } = require('./helpers');

const h = boot();
const store = h.store;
const T0 = new Date();
const at = (ms) => new Date(T0.getTime() + ms);
const isoDay = (d) => d.toISOString().slice(0, 10);

const person = (over = {}) => ({ who: 'self', name: 'Sam Taylor', email: 'sam@example.org', phone: '', areas: [], types: [], benefits: ['Housing Benefit'], eligible: true, consent: true, source: 'test', ...over });
const signUp = (over, opts) => { const r = store.save(person(over), opts); assert.equal(r.ok, true, JSON.stringify(r.errors)); return r.alert; };

beforeEach(() => h.reset());
after(() => h.close());

test('normPhone handles UK and foreign shapes', () => {
  for (const raw of ['07448 406536', '7448406536', '+44 7448 406536', '0044 7448 406536', '447448406536', '+44 (0)7448 406536']) assert.equal(store.normPhone(raw), '447448406536', raw);
  assert.equal(store.normPhone('+33 6 12 34 56 78'), '33612345678');
  assert.equal(store.normPhone('123'), '');
  assert.equal(store.normPhone(''), '');
});

test('save rejects incomplete sign ups', () => {
  for (const bad of [{ name: '  ' }, { email: '', phone: '' }, { consent: false }, { benefits: [] }, { eligible: false }, { email: 'not an email' }, { email: '', phone: '12' }]) {
    const r = store.save(person(bad));
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.equal(r.errors.length, 1, JSON.stringify(bad));
  }
  assert.equal(store.list().length, 0);
});

test('a referrer does not have to say which benefits they receive', () => {
  assert.equal(store.save(person({ who: 'referrer', benefits: [], organisation: 'Probation' })).ok, true);
});

test('staff can add someone by hand without the public tick boxes', () => {
  const r = store.save({ name: 'Phone Caller', phone: '07700 900123', staff: true });
  assert.equal(r.ok, true);
  assert.equal(r.alert.phone, '447700900123');
});

test('save twice with the same email updates the sign up', () => {
  h.addRoom({ area: 'Handsworth' }); h.addRoom({ area: 'Lozells' });
  const a = signUp({ areas: ['Handsworth'] });
  const r = store.save(person({ email: 'SAM@Example.org', areas: ['Lozells'], name: 'Sam T' }));
  assert.equal(r.created, false);
  assert.equal(store.list().length, 1);
  assert.deepEqual(store.get(a.id).areas, ['Lozells']);
  assert.equal(store.get(a.id).token, a.token);
});

test('a sign up keeps only areas and room types the site offers', () => {
  h.addRoom({ area: 'Handsworth' });
  const a = signUp({ areas: ['handsworth', 'Atlantis'], types: ['Double room', 'Castle'] });
  assert.deepEqual(a.areas, ['Handsworth']);
  assert.deepEqual(a.types, ['Double room']);
});

test('matches on area and type', () => {
  const room = h.addRoom({ area: 'Handsworth', room_type: 'Double room' });
  const noArea = h.addRoom({ area: '' });
  h.Settings.set('alert_areas', 'Lozells');
  assert.equal(store.matches(signUp({ email: 'a@example.org' }), room), true);
  assert.equal(store.matches(signUp({ email: 'b@example.org', areas: ['handsworth '] }), room), true);
  assert.equal(store.matches(signUp({ email: 'c@example.org', areas: ['Lozells'] }), room), false);
  assert.equal(store.matches(signUp({ email: 'd@example.org', types: ['Studio'] }), room), false);
  assert.equal(store.matches(signUp({ email: 'e@example.org', types: ['Double room'] }), room), true);
  assert.equal(store.matches(signUp({ email: 'f@example.org', areas: ['Handsworth'] }), noArea), false);
  assert.equal(store.matches(signUp({ email: 'g@example.org' }), noArea), true);
});

test('openRooms leaves out sample, hidden, let and under offer rooms', () => {
  const now = h.addRoom({ status: 'Available now' });
  const soon = h.addRoom({ status: 'Available soon', available_from: isoDay(at(20 * DAY)) });
  h.addRoom({ sample: true });
  h.addRoom({}, { published: false });
  h.addRoom({ status: 'Let / allocated' });
  h.addRoom({ status: 'Under offer' });
  assert.deepEqual(store.openRooms().map((r) => r.id).sort(), [now.id, soon.id].sort());
});

test('readyRooms waits 10 minutes', () => {
  const room = h.addRoom();
  store.trackRooms({ now: T0 });
  assert.equal(store.readyRooms({ now: at(9 * MIN) }).length, 0);
  assert.deepEqual(store.readyRooms({ now: at(10 * MIN) }).map((r) => r.id), [room.id]);
});

test('a room that comes back after 13 hours is a new vacancy', () => {
  const room = h.addRoom();
  const a = signUp();
  store.trackRooms({ now: T0 });
  store.markSent(a.id, room.id, 'email', { now: T0 });
  assert.equal(store.pending(a, store.openRooms()).length, 0);
  h.Items.patch(room.id, { status: 'Let / allocated' });
  store.trackRooms({ now: at(HOUR) });
  h.Items.patch(room.id, { status: 'Available now' });
  store.trackRooms({ now: at(14 * HOUR) });
  assert.equal(store.pending(a, store.openRooms()).length, 1);
  assert.equal(store.readyRooms({ now: at(14 * HOUR + 9 * MIN) }).length, 0, 'the grace period starts again');
});

test('a room that comes back after 1 hour is the same vacancy', () => {
  const room = h.addRoom();
  const a = signUp();
  store.trackRooms({ now: T0 });
  store.markSent(a.id, room.id, 'email', { now: T0 });
  h.Items.patch(room.id, { status: 'Under offer' });
  store.trackRooms({ now: at(HOUR) });
  h.Items.patch(room.id, { status: 'Available now' });
  store.trackRooms({ now: at(2 * HOUR) });
  assert.equal(store.pending(a, store.openRooms()).length, 0);
  assert.equal(store.readyRooms({ now: at(2 * HOUR) }).length, 1);
});

test('daysEmpty counts from the available from date', () => {
  const empty = h.addRoom({ available_from: isoDay(at(-5 * DAY)) });
  const soon = h.addRoom({ status: 'Available soon', available_from: isoDay(at(9 * DAY)) });
  const undated = h.addRoom({});
  store.trackRooms({ now: at(-2 * DAY) });
  assert.equal(store.daysEmpty(empty, { now: T0 }), 5);
  assert.equal(store.daysEmpty(soon, { now: T0 }), null);
  assert.equal(store.daysEmpty(undated, { now: T0 }), 2, 'falls back to when the site first saw it available');
});

test('areaOptions merges room areas with the setting', () => {
  h.addRoom({ area: 'Handsworth' }); h.addRoom({ area: 'handsworth' }); h.addRoom({ area: '' });
  h.Settings.set('alert_areas', 'Erdington\nHandsworth\n');
  assert.deepEqual(store.areaOptions(), ['Erdington', 'Handsworth']);
});

test('contactQueue lists phone only people for ready rooms', () => {
  const room = h.addRoom();
  const a = signUp({ email: '', phone: '07700 900123' });
  signUp({ email: 'has.email@example.org' });
  store.trackRooms({ now: T0 });
  assert.equal(store.contactQueue({ now: at(5 * MIN), emailReady: true }).length, 0, 'not during the grace period');
  const q = store.contactQueue({ now: at(11 * MIN), emailReady: true });
  assert.deepEqual(q.map((x) => x.alert.id), [a.id]);
  assert.deepEqual(q[0].rooms.map((r) => r.id), [room.id]);
  store.markSent(a.id, room.id, 'whatsapp', { now: at(12 * MIN) });
  assert.equal(store.contactQueue({ now: at(13 * MIN), emailReady: true }).length, 0);
});

test('contactQueue includes everyone when email is switched off, and failed emails', () => {
  const room = h.addRoom();
  const a = signUp();
  store.trackRooms({ now: T0 });
  assert.equal(store.contactQueue({ now: at(11 * MIN), emailReady: false }).length, 1);
  store.markSent(a.id, room.id, 'email_failed', { now: at(11 * MIN) });
  assert.equal(store.contactQueue({ now: at(12 * MIN), emailReady: true }).length, 1);
});

test('sign ups last the number of months in settings', () => {
  const a = signUp({}, { now: new Date('2026-01-15T12:00:00Z') });
  assert.equal(a.expires_at.slice(0, 10), '2026-07-15');
  h.Settings.set('alert_months', '3');
  assert.equal(store.renew(a.id, { now: new Date('2026-02-01T12:00:00Z') }).expires_at.slice(0, 10), '2026-05-01');
});

test('reminders are due 14 days before the end, once, and only with an email', () => {
  const a = signUp({}, { now: T0 });
  signUp({ email: '', phone: '07700 900123' }, { now: T0 });
  const end = new Date(a.expires_at).getTime();
  assert.equal(store.dueReminders({ now: new Date(end - 20 * DAY) }).length, 0);
  assert.deepEqual(store.dueReminders({ now: new Date(end - 13 * DAY) }).map((x) => x.id), [a.id]);
  store.markReminded(a.id, { now: new Date(end - 13 * DAY) });
  assert.equal(store.dueReminders({ now: new Date(end - 12 * DAY) }).length, 0);
});

test('purgeExpired deletes sign ups past their end date', () => {
  const a = signUp({}, { now: T0 });
  const end = new Date(a.expires_at).getTime();
  assert.equal(store.purgeExpired({ now: new Date(end - DAY) }), 0);
  assert.equal(store.purgeExpired({ now: new Date(end + DAY) }), 1);
  assert.equal(store.list().length, 0);
});

test('stats and demand by area count who is waiting', () => {
  h.addRoom({ area: 'Handsworth', available_from: isoDay(at(-3 * DAY)) });
  h.addRoom({ area: 'Lozells', status: 'Available soon', available_from: isoDay(at(9 * DAY)) });
  signUp({ email: 'a@example.org', areas: ['Handsworth'] });
  signUp({ email: 'b@example.org', areas: ['Handsworth', 'Lozells'] });
  signUp({ email: 'c@example.org', who: 'referrer' });
  assert.deepEqual(store.demandByArea(), [{ area: 'Handsworth', n: 2 }, { area: 'Any area', n: 1 }, { area: 'Lozells', n: 1 }]);
  assert.deepEqual(store.stats({ now: T0 }), { waiting: 3, referrers: 1, emptyNow: 1, longestEmpty: 3 });
});

test('the website address comes from settings, or from where staff last opened admin', () => {
  assert.equal(store.baseUrl(), '');
  store.seenUrl('https://solace.example.org');
  assert.equal(store.baseUrl(), 'https://solace.example.org');
  store.seenUrl('javascript:alert(1)');
  assert.equal(store.baseUrl(), 'https://solace.example.org');
  h.Settings.set('site_url', 'https://www.solacehousing.co.uk/');
  assert.equal(store.baseUrl(), 'https://www.solacehousing.co.uk');
});

test('mobile numbers are shown the way staff would dial them', () => {
  assert.equal(store.displayPhone('447448406536'), '07448 406536');
  assert.equal(store.displayPhone('33612345678'), '+33612345678');
  assert.equal(store.displayPhone(''), '');
});
