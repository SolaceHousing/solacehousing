const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot, MIN, DAY } = require('./helpers');

const h = boot();
const { store } = h;

const staffAdd = (over = {}) => store.save({ name: 'Sam Taylor', phone: '07700 900123', staff: true, ...over }).alert;
// A room that has been available for longer than the ten minute wait
const openRoom = (data = {}) => { const room = h.addRoom(data); store.trackRooms({ now: new Date(Date.now() - 20 * MIN) }); return room; };
const daysAgo = (n) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);
const page = async (url = '/admin/alerts') => h.request('GET', url, { cookie: await h.login() });
const post = async (url, form = {}) => h.request('POST', url, { cookie: await h.login(), form });

beforeEach(() => h.reset());
after(() => h.close());

test('the admin page needs a login', async () => {
  await h.login(); // makes sure a staff account exists, so the site asks for a login rather than first time setup
  const alert = staffAdd();
  for (const [method, url] of [['GET', '/admin/alerts'], ['GET', '/admin/alerts/export.csv'], ['POST', `/admin/alerts/${alert.id}/contact`], ['POST', '/admin/alerts'], ['POST', `/admin/alerts/${alert.id}/remove`], ['POST', `/admin/alerts/${alert.id}/contacted`]]) {
    const res = await h.request(method, url, method === 'POST' ? { form: { name: 'Nobody', phone: '07700 900999' } } : {});
    assert.equal(res.status, 302, `${method} ${url}`);
    assert.match(res.location, /^\/admin\/login/, `${method} ${url}`);
  }
  assert.equal(store.list().length, 1);
});

test('staff see who is waiting, the contact list and empty rooms', async () => {
  const room = openRoom({ ref: 'SH-301', available_from: daysAgo(12) });
  staffAdd();
  const res = await page();
  assert.equal(res.status, 200);
  for (const s of ['Vacancy alerts', 'Sam Taylor', 'SH-301', '12 days empty', 'Contact now', 'Everyone waiting', '1 person waiting', `/admin/alerts/${store.list()[0].id}/contact`]) assert.ok(res.text.includes(s), s);
  assert.equal(room.ref, 'SH-301');
});

test('someone with an email is not on the contact list while emails are working', async () => {
  h.Settings.set('smtp_host', 'smtp.example.org'); h.Settings.set('smtp_user', 'office@example.org');
  openRoom();
  staffAdd({ phone: '', email: 'sam@example.org' });
  const res = await page();
  assert.ok(res.text.includes('Nobody needs contacting'));
  assert.ok(!res.text.includes("Emails aren't switched on yet"));
});

test('the page says when emails are switched off, and lists people who would have been emailed', async () => {
  openRoom({ ref: 'SH-302' });
  const alert = staffAdd({ phone: '', email: 'sam@example.org' });
  const res = await page();
  assert.ok(res.text.includes("Emails aren't switched on yet"));
  assert.ok(res.text.includes('href="/admin/settings#email"'));
  assert.ok(res.text.includes('mailto:sam@example.org'));
  assert.ok(res.text.includes(`/admin/alerts/${alert.id}/contacted`));
  assert.equal(h.db.prepare('SELECT COUNT(*) n FROM alert_sent').get().n, 0);
});

test('names are shown as text', async () => {
  openRoom();
  staffAdd({ name: '<script>alert(1)</script>', organisation: '<b>Bold Ltd</b>', who: 'referrer' });
  const res = await page();
  assert.ok(res.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!res.text.includes('<script>alert(1)</script>'));
  assert.ok(res.text.includes('&lt;b&gt;Bold Ltd&lt;/b&gt;'));
  assert.ok(!res.text.includes('<b>Bold Ltd</b>'));
});

test('staff can add someone by hand, keep them on and remove them', async () => {
  h.addRoom({ area: 'Handsworth' });
  const add = await post('/admin/alerts', { name: 'Phoned In', phone: '07700 900555', email: '', who: 'self', areas: ['Handsworth'], types: 'any' });
  assert.equal(add.status, 302);
  assert.equal(add.location, '/admin/alerts');
  let [alert] = store.list();
  assert.equal(alert.name, 'Phoned In');
  assert.equal(alert.phone, '447700900555');
  assert.equal(alert.source, 'staff');
  assert.deepEqual(alert.areas, ['Handsworth']);

  h.db.prepare('UPDATE alerts SET expires_at = ? WHERE id = ?').run(new Date(Date.now() + 3 * DAY).toISOString(), alert.id);
  const keep = await post(`/admin/alerts/${alert.id}/keep`);
  assert.equal(keep.status, 302);
  assert.ok(new Date(store.get(alert.id).expires_at) - Date.now() > 150 * DAY);

  const gone = await post(`/admin/alerts/${alert.id}/remove`);
  assert.equal(gone.status, 302);
  assert.equal(store.list().length, 0);
});

test('adding someone by hand with no way to reach them saves nothing and says why', async () => {
  const add = await post('/admin/alerts', { name: 'No Contact', phone: '', email: '' });
  assert.equal(add.status, 302);
  assert.equal(store.list().length, 0);
  // The message travels in the session cookie the reply sets, as it would in a browser
  const cookie = add.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const res = await h.request('GET', '/admin/alerts', { cookie });
  assert.ok(res.text.includes('email address or a mobile number'));
});

test('someone added by hand gets a confirmation email, and the office is not emailed about its own work', async () => {
  h.Settings.set('site_url', 'https://solace.example.org');
  await post('/admin/alerts', { name: 'Phoned In', email: 'phoned@example.org', areas: 'any', types: 'any' });
  const [alert] = store.list();
  assert.deepEqual(h.outbox.map((m) => m.to), ['phoned@example.org']);
  assert.ok(h.outbox[0].html.includes(`https://solace.example.org/alerts/stop/${alert.token}`));
});

test('someone added by hand is not told about rooms that are already open', async () => {
  const room = openRoom();
  await post('/admin/alerts', { name: 'Phoned In', phone: '07700 900555', areas: 'any', types: 'any' });
  const [alert] = store.list();
  assert.equal(h.db.prepare('SELECT channel FROM alert_sent WHERE alert_id = ? AND room_id = ?').get(alert.id, room.id).channel, 'seen');
  assert.deepEqual(store.contactQueue({ emailReady: false }), []);
});

test('the WhatsApp button marks the person as contacted', async () => {
  h.Settings.set('site_url', 'https://solace.example.org');
  const room = openRoom({ ref: 'SH-303' });
  const alert = staffAdd();
  assert.equal(store.contactQueue({ emailReady: false }).length, 1);
  const res = await post(`/admin/alerts/${alert.id}/contact`);
  assert.equal(res.status, 303);
  assert.ok(res.location.startsWith('https://wa.me/447700900123?text='), res.location);
  assert.ok(decodeURIComponent(res.location).includes(`https://solace.example.org/apply?room=SH-303&a=${alert.token}`));
  assert.deepEqual(store.contactQueue({ emailReady: false }), []);
  assert.equal(h.db.prepare('SELECT channel FROM alert_sent WHERE alert_id = ? AND room_id = ?').get(alert.id, room.id).channel, 'whatsapp');
});

test('the WhatsApp button for someone with no mobile goes back to the list', async () => {
  openRoom();
  const alert = staffAdd({ phone: '', email: 'sam@example.org' });
  const res = await post(`/admin/alerts/${alert.id}/contact`);
  assert.equal(res.status, 302);
  assert.equal(res.location, '/admin/alerts');
  assert.equal(store.contactQueue({ emailReady: false }).length, 1);
});

test('staff can mark someone as contacted after a call', async () => {
  const room = openRoom();
  const alert = staffAdd();
  const res = await post(`/admin/alerts/${alert.id}/contacted`);
  assert.equal(res.status, 302);
  assert.deepEqual(store.contactQueue({ emailReady: false }), []);
  assert.equal(h.db.prepare('SELECT channel FROM alert_sent WHERE alert_id = ? AND room_id = ?').get(alert.id, room.id).channel, 'staff');
});

test('buttons for someone who has gone do not cause an error', async () => {
  for (const url of ['/admin/alerts/999999/contact', '/admin/alerts/999999/contacted', '/admin/alerts/999999/keep', '/admin/alerts/999999/remove', '/admin/alerts/abc/contact']) {
    const res = await post(url);
    assert.equal(res.status, 302, url);
    assert.equal(res.location, '/admin/alerts', url);
  }
});

test('the CSV has a header row and the sign up', async () => {
  staffAdd({ email: 'sam@example.org', benefits: ['Universal Credit'] });
  staffAdd({ name: '=HYPERLINK("http://bad.example","Click")', phone: '07700 900777' });
  const res = await page('/admin/alerts/export.csv');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/csv/);
  const lines = res.text.split('\r\n');
  assert.equal(lines[0], '"Name","For","Organisation","Email","Mobile","Areas","Room types","Benefits","How they signed up","Signed up","On the list until","Answered the questions"');
  assert.ok(res.text.includes('"Sam Taylor"'));
  assert.ok(res.text.includes('"sam@example.org"'));
  assert.ok(res.text.includes('"Universal Credit"'));
  // A name that a spreadsheet would run as a formula is exported as plain text
  assert.ok(res.text.includes('"\'=HYPERLINK('));
});

test('the dashboard and menu link to vacancy alerts', async () => {
  staffAdd(); staffAdd({ name: 'Second Person', phone: '07700 900124' });
  const res = await page('/admin');
  assert.equal(res.status, 200);
  assert.equal(res.text.split('href="/admin/alerts"').length - 1, 2);
  assert.match(res.text, /<b>2<\/b><span>people waiting for a room<\/span>/);
});

test('the help guide explains vacancy alerts', async () => {
  const res = await page('/admin/help');
  assert.ok(res.text.includes('<h2>Vacancy alerts</h2>'));
});

test('settings show the vacancy alerts group', async () => {
  require('../src/seed')(); // the start up step that stores the default for any setting not yet saved
  const res = await page('/admin/settings');
  assert.ok(res.text.includes('Vacancy alerts'));
  assert.ok(res.text.includes('447448406536'));
  assert.ok(res.text.includes('What is your current situation?'));
});

test('opening admin records the website address, but only for logged in staff', async () => {
  await h.login();
  h.reset();
  await h.request('GET', '/admin/login');
  assert.equal(store.baseUrl(), '');
  await page('/admin');
  assert.match(store.baseUrl(), /^http:\/\/127\.0\.0\.1:\d+$/);
});

test('adding someone by hand names the rooms that are open for them right now', async () => {
  openRoom({ ref: 'SH-320', area: 'Handsworth' });
  const add = await post('/admin/alerts', { name: 'Phoned In', phone: '07700 900555', areas: 'any', types: 'any' });
  const cookie = add.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const res = await h.request('GET', '/admin/alerts', { cookie });
  assert.match(res.text, /Phoned In is on the list\.[^<]*SH-320/);
});

test('people about to drop off the list who have not been reminded are shown to staff', async () => {
  const a = staffAdd({ name: 'Priya Shah' });
  h.db.prepare('UPDATE alerts SET expires_at = ? WHERE id = ?').run(new Date(Date.now() + 5 * DAY).toISOString(), a.id);
  const res = await page();
  assert.ok(res.text.includes('Ending soon'));
  assert.match(res.text, /Priya Shah[\s\S]*has not been reminded/);
  const dash = await page('/admin');
  assert.match(dash.text, /Vacancy alerts<span class="pill">1<\/span>/);
});

test('the page says when alert emails are failing, and staff can ask for them to be tried again', async () => {
  h.Settings.set('smtp_host', 'smtp.example.org'); h.Settings.set('smtp_user', 'office@example.org');
  const room = openRoom();
  const a = staffAdd({ phone: '', email: 'sam@example.org' });
  store.markSent(a.id, room.id, 'email_failed');
  store.setMailProblem('Invalid login: 535 wrong password');
  const res = await page();
  assert.ok(res.text.includes('Invalid login: 535 wrong password'));
  assert.ok(res.text.includes('action="/admin/alerts/retry-email"'));
  assert.equal(store.contactQueue({ emailReady: true }).length, 1);
  const again = await post('/admin/alerts/retry-email');
  assert.equal(again.status, 302);
  assert.equal(h.db.prepare("SELECT COUNT(*) n FROM alert_sent WHERE channel = 'email_failed'").get().n, 0);
  assert.deepEqual(store.contactQueue({ emailReady: true }), []);
  assert.equal(store.pending(a, [room]).length, 1, 'the next run of the job will email them');
});

test('someone who signed up more than once is pointed out to staff', async () => {
  const form = { who: 'self', name: 'Sam Taylor', email: 'sam@example.org', benefits: ['PIP'], eligible: true, consent: true };
  store.save(form); store.save({ ...form, name: 'Sam T' });
  staffAdd({ name: 'Someone Else', phone: '07700 900999' });
  const res = await page();
  assert.equal(res.text.split('Signed up more than once').length - 1, 2);
});

test('the staff page shows which WhatsApp number the answers go to, and warns when the setting is not a number', async () => {
  h.Settings.set('alert_whatsapp', '07448 406536');
  let res = await page();
  assert.ok(res.text.includes('href="https://wa.me/447448406536"'));
  assert.ok(!res.text.includes('does not look like a mobile number'));
  h.Settings.set('alert_whatsapp', 'call the office');
  res = await page();
  assert.ok(res.text.includes('does not look like a mobile number'));
  assert.ok(res.text.includes('href="https://wa.me/447448406536"'));
});
