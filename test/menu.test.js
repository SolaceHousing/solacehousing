const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');

const h = boot();
after(() => h.close());

const GUIDE = '/tenants/residents-guide.pdf';
// How the guide's link must appear: its address, then the two attributes that open it in a new tab
const NEW_TAB = `href="${GUIDE}" target="_blank" rel="noopener"`;
const times = (text, part) => text.split(part).length - 1;

test('start up applies every Update 11 change', () => {
  assert.deepEqual(h.bootLog.filter((l) => /Update 11 skipped/.test(l)), []);
  assert.ok(h.bootLog.some((l) => /Update 11 applied/.test(l)));
});

test("the Residents' Guide is served as a PDF to anyone, without logging in", async () => {
  const res = await h.request('GET', GUIDE);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/pdf/);
  assert.ok(res.text.startsWith('%PDF-'), 'the file starts like a PDF');
});

test("the Tenants menu lists the Residents' Guide last, on the desktop menu and the phone menu", async () => {
  const { text } = await h.request('GET', '/');
  // Desktop drop down: straight after "Book an activity", the last of the four links that were there before
  assert.match(text, /<a href="\/events">Book an activity<\/a><a href="\/tenants\/residents-guide\.pdf"[^>]*>Residents&#39; Guide<\/a><\/div>/);
  // Phone menu: the same link, in the same place
  assert.match(text, /<a href="\/events" style="--i:\d+">Book an activity<\/a><a href="\/tenants\/residents-guide\.pdf"[^>]*>Residents&#39; Guide<\/a><\/div>/);
});

test("the Residents' Guide opens in a new tab from both menus, so tenants do not lose their place on the site", async () => {
  const { text } = await h.request('GET', '/');
  assert.equal(times(text, NEW_TAB), 2);
});

test('the other menu links still open in the same tab', async () => {
  const { text } = await h.request('GET', '/');
  for (const link of ['<a href="/repairs">Report a repair or damp</a>', '<a href="/charter-of-rights">Charter of Rights</a>', '<a href="/complaints">Complaints</a>', '<a href="/events">Book an activity</a>', '<a href="/stories">Tenants&#39; stories</a>']) assert.ok(text.includes(link), link);
});

test('the menu is the same on every page, not only the home page', async () => {
  const { text } = await h.request('GET', '/charter-of-rights');
  assert.equal(times(text, NEW_TAB), 2);
});
