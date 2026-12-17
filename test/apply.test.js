const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');

const h = boot();
const lib = h.applyLib;
const decode = (url) => decodeURIComponent(url.split('?text=')[1]);

beforeEach(() => h.reset());
after(() => h.close());

test('questions fall back to the eight the owner asked for', () => {
  assert.deepEqual(lib.questions(), [
    'What is your current situation?',
    'Where are you living at the moment?',
    'How did you become homeless, or why do you need to move?',
    'Do you have any mental or physical health issues?',
    'Are you on any medication?',
    'Do you have a criminal record?',
    'Do you drink, smoke or use any substances?',
    'Have you ever self harmed?',
  ]);
});

test('questions come from the setting when staff have filled it in', () => {
  h.Settings.set('alert_questions', 'Do you have a pet?\n\n  How old are you?  \n');
  assert.deepEqual(lib.questions(), ['Do you have a pet?', 'How old are you?']);
});

test('buildMessage carries every answer', () => {
  const room = h.addRoom({ ref: 'SH-201', area: 'Handsworth' });
  const answers = lib.questions().map((q, i) => [q, `answer number ${i + 1}`]);
  const msg = lib.buildMessage({ name: 'Sam Taylor', who: 'self', benefits: ['Housing Benefit', 'PIP'], room, answers });
  assert.match(msg, /Sam Taylor/);
  assert.match(msg, /Housing Benefit, PIP/);
  assert.match(msg, /SH-201/);
  assert.match(msg, /Handsworth/);
  for (const [q, a] of answers) assert.ok(msg.indexOf(q) > -1 && msg.indexOf(a) > msg.indexOf(q), q);
});

test('buildMessage says when it is for someone else', () => {
  const msg = lib.buildMessage({ name: 'Jo Worker', who: 'referrer', organisation: 'City Probation', benefits: ['Universal Credit'], room: null, answers: [] });
  assert.match(msg, /someone I support/);
  assert.match(msg, /City Probation/);
  assert.doesNotMatch(msg, /Room:/);
});

test('waUrl points at the alert number', () => {
  assert.ok(lib.waUrl('hello there').startsWith('https://wa.me/447448406536?text=hello%20there'));
  h.Settings.set('alert_whatsapp', '+44 7700 900999');
  assert.ok(lib.waUrl('hi').startsWith('https://wa.me/447700900999?text='));
});

test('long answers are cut so WhatsApp still opens', () => {
  const long = 'I have been sofa surfing since March and it is getting harder. '.repeat(90);
  const answers = lib.questions().map((q) => [q, long]);
  const url = lib.waUrl(lib.buildMessage({ name: 'Sam', who: 'self', benefits: ['ESA'], room: null, answers }));
  assert.ok(url.length < 6000, `url was ${url.length} characters`);
  for (const q of lib.questions()) assert.ok(decode(url).includes(q), q);
});

test('answers full of emoji or other alphabets still produce a valid link', () => {
  const answers = lib.questions().map((q) => [q, '😀🏠'.repeat(400) + 'مرحبا'.repeat(200)]);
  const url = lib.waUrl(lib.buildMessage({ name: 'Sam', who: 'self', benefits: ['ESA'], room: null, answers }));
  assert.ok(url.length < 6000, `url was ${url.length} characters`);
  assert.doesNotThrow(() => decode(url));
});

test('contactUrl gives staff a ready written message to the person', () => {
  const room = h.addRoom({ ref: 'SH-201', area: 'Handsworth' });
  const alert = h.store.save({ name: 'Sam Taylor', phone: '07700 900123', staff: true }).alert;
  const url = lib.contactUrl(alert, [room], 'https://solace.example.org');
  assert.ok(url.startsWith('https://wa.me/447700900123?text='));
  const text = decode(url);
  assert.match(text, /Hi Sam/);
  assert.match(text, /Handsworth/);
  assert.ok(text.includes(`https://solace.example.org/apply?room=SH-201&a=${alert.token}`));
});

test('the WhatsApp number works however staff type it', () => {
  for (const typed of ['07448 406536', '0044 7448 406536', '+44 (0)7448 406536', '+44 7448 406536', '447448406536']) {
    h.Settings.set('alert_whatsapp', typed);
    assert.ok(h.applyLib.waUrl('hello').startsWith('https://wa.me/447448406536?text='), typed);
  }
  h.Settings.set('alert_whatsapp', 'call the office');
  assert.ok(h.applyLib.waUrl('hello').startsWith('https://wa.me/447448406536?text='), 'falls back to the default number');
});
