// Vacancy alerts: the pages. Public: sign up, thank you, stop, keep, and the questions before WhatsApp.
const path = require('path');
const express = require('express');
const store = require('./store');
const applyLib = require('./apply');
const notify = require('./notify');
const { db, Items } = require('../src/db');
const U = require('../src/util');

const view = (name) => path.join(__dirname, 'views', `${name}.ejs`);
const arr = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map(String);
const on = (v) => v === 'on' || v === '1' || v === 'true';
// "Any" is a tick box of its own; ticking it, or ticking nothing, means no restriction
const chosen = (v) => { const a = arr(v); return a.includes('any') ? [] : a; };

function publicRouter({ guard, clean }) {
  const router = express.Router();

  const formData = (res, { values = {}, errors = [] } = {}) => ({
    meta: { title: res.locals.t('alerts.hero.title'), description: res.locals.t('alerts.hero.text') },
    areas: store.areaOptions(), types: store.typeOptions(), BENEFITS: store.BENEFITS, values, errors,
  });

  router.get('/alerts', (req, res) => {
    const area = store.areaOptions().find((a) => a.toLowerCase() === clean(req.query.area, 80).toLowerCase());
    res.render(view('alerts'), formData(res, { values: { who: 'self', areas: area ? [area] : [], types: [], benefits: [] } }));
  });

  router.post('/alerts', guard, (req, res) => {
    const b = req.body || {};
    const input = { who: b.who, name: b.name, organisation: b.organisation, email: b.email, phone: b.phone, areas: chosen(b.areas), types: chosen(b.types), benefits: arr(b.benefits), eligible: on(b.eligible), consent: on(b.consent), source: 'website' };
    const r = store.save(input);
    if (!r.ok) return res.status(422).render(view('alerts'), formData(res, { values: { ...input, name: clean(b.name, 120), organisation: clean(b.organisation, 160), email: clean(b.email, 200), phone: clean(b.phone, 60) }, errors: r.errors }));
    notify.welcome(r.alert).catch((e) => console.error('Vacancy alerts:', e.message));
    res.redirect(303, `/alerts/thanks?t=${r.alert.token}`);
  });

  router.get('/alerts/thanks', (req, res) => {
    const alert = store.byToken(req.query.t);
    if (!alert) return res.redirect('/alerts');
    res.set('Cache-Control', 'no-store');
    res.render(view('thanks'), { meta: { title: 'You are on the list' }, alert, rooms: store.openRooms().filter((r) => store.matches(alert, r)) });
  });

  // Stop and keep links show a button first, so an email scanner opening the link changes nothing
  const manage = (mode) => (req, res) => {
    const alert = store.byToken(req.params.token);
    res.set('Cache-Control', 'no-store');
    if (!alert) return res.render(view('manage'), { meta: { title: 'Vacancy alerts' }, mode: 'gone', alert: null });
    if (req.method === 'POST' && mode === 'stop') { store.remove(alert.id); return res.render(view('manage'), { meta: { title: 'Alerts stopped' }, mode: 'stopped', alert }); }
    if (req.method === 'POST' && mode === 'keep') return res.render(view('manage'), { meta: { title: 'Alerts kept on' }, mode: 'kept', alert: store.renew(alert.id) });
    res.render(view('manage'), { meta: { title: 'Vacancy alerts' }, mode, alert });
  };
  router.get('/alerts/stop/:token', manage('stop')); router.post('/alerts/stop/:token', manage('stop'));
  router.get('/alerts/keep/:token', manage('keep')); router.post('/alerts/keep/:token', manage('keep'));

  // ---------- Questions, then WhatsApp ----------
  const findRoom = (ref) => { ref = clean(ref, 40).toLowerCase(); return (ref && Items.list('rooms').find((r) => String(r.ref || '').toLowerCase() === ref)) || null; };
  const applyData = (res, { room, alert, values, errors = [] }) => ({
    meta: { title: res.locals.t('apply.hero.title'), description: res.locals.t('apply.hero.text') },
    room, token: alert ? alert.token : '', questions: applyLib.questions(), BENEFITS: store.BENEFITS, ANSWER_MAX: applyLib.ANSWER_MAX, values, errors,
  });

  router.get('/apply', (req, res) => {
    const alert = store.byToken(req.query.a);
    res.set('Cache-Control', 'no-store'); // the page can hold someone's name and benefits, and is often opened on a shared computer
    const values = alert ? { who: alert.who, name: alert.name, organisation: alert.organisation, benefits: alert.benefits, answers: [] } : { who: 'self', benefits: [], answers: [] };
    res.render(view('apply'), applyData(res, { room: findRoom(req.query.room), alert, values }));
  });

  router.post('/apply', guard, (req, res) => {
    const b = req.body || {};
    const room = findRoom(b.room), alert = store.byToken(b.a);
    const questions = applyLib.questions();
    const values = { who: b.who === 'referrer' ? 'referrer' : 'self', name: clean(b.name, 120), organisation: clean(b.organisation, 160),
      benefits: store.BENEFITS.filter((x) => arr(b.benefits).includes(x)), answers: questions.map((q, i) => clean(b[`q${i}`], 2000)) };
    const errors = [];
    if (!values.name) errors.push('Please tell us your name.');
    if (!values.benefits.length) errors.push('Please tell us which benefits are received.');
    if (values.answers.some((a) => !a)) errors.push('Please answer every question. If something does not apply, just write "No".');
    if (!on(b.eligible)) errors.push('Please tick the box to confirm you understand our rooms are only for people who are eligible for Housing Benefit.');
    res.set('Cache-Control', 'no-store');
    if (errors.length) return res.status(422).render(view('apply'), applyData(res, { room, alert, values, errors }));

    // The answers go into the WhatsApp message only. Nothing about them is stored here.
    const text = applyLib.buildMessage({ ...values, room, answers: questions.map((q, i) => [q, values.answers[i]]) });
    db.prepare('INSERT INTO clicks (room_id, ref, source, page) VALUES (?,?,?,?)').run(room ? room.id : null, room ? room.ref : null, alert ? 'vacancy alert' : 'website', 'apply');
    if (alert) store.setApplied(alert.id);
    res.redirect(303, applyLib.waUrl(text));
  });

  return router;
}

// ---------- Staff page ----------
// Mounted on /admin/alerts after the site's own admin router, which has by then checked the login
// and the form's origin, and set the menu's locals. Nothing here is reachable without a staff login.
const CSV_HEAD = ['Name', 'For', 'Organisation', 'Email', 'Mobile', 'Areas', 'Room types', 'Benefits', 'How they signed up', 'Signed up', 'On the list until', 'Answered the questions'];
// A cell starting with = + - or @ would be run as a formula by a spreadsheet, so it is exported as plain text
const cell = (v) => { const s = String(v == null ? '' : v); return `"${(/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`; };

function adminRouter() {
  const router = express.Router();
  const flash = (req, type, msg) => { req.session.flash = { type, msg }; };
  const back = (res) => res.redirect('/admin/alerts');
  // The person a button was pressed for, or a note that they have gone
  const person = (req, res) => { const a = store.get(req.params.id); if (!a) { flash(req, 'err', 'That person is no longer on the list.'); back(res); } return a; };
  // Rooms this person still needs telling about by a member of staff
  const owed = (alert, now) => { const q = store.contactQueue({ now, emailReady: notify.emailReady() }).find((x) => x.alert.id === alert.id); return q ? q.rooms : []; };

  router.get('/', (req, res) => {
    const now = new Date();
    store.trackRooms({ now });
    const emailReady = notify.emailReady();
    const people = store.list();
    const rooms = store.openRooms()
      .map((r) => ({ ...r, days: store.daysEmpty(r, { now }), waiting: people.filter((a) => store.matches(a, r)).length }))
      .sort((a, b) => (b.days === null ? -1 : b.days) - (a.days === null ? -1 : a.days));
    // Anyone sharing an email address or mobile with another entry has signed up more than once
    const seen = new Map();
    for (const a of people) for (const k of [a.email && `e:${a.email}`, a.phone && `p:${a.phone}`]) if (k) seen.set(k, (seen.get(k) || 0) + 1);
    const twice = new Set(people.filter((a) => seen.get(`e:${a.email}`) > 1 || seen.get(`p:${a.phone}`) > 1).map((a) => a.id));
    res.render(view('admin'), {
      emailReady, people, rooms, stats: store.stats({ now }), queue: store.contactQueue({ now, emailReady }), demand: store.demandByArea(),
      areas: store.areaOptions(), types: store.typeOptions(), BENEFITS: store.BENEFITS, phone: store.displayPhone,
      months: store.months(), soon: new Date(now.getTime() + store.REMIND_DAYS * 24 * 3600 * 1000).toISOString(),
      twice, unreminded: store.endingSoon({ now }).filter((a) => !a.reminded_at), mailProblem: emailReady ? store.mailProblem() : null, waNumber: applyLib.number(),
    });
  });

  router.get('/export.csv', (req, res) => {
    const rows = store.list().map((a) => [a.name, a.who === 'referrer' ? 'People they support' : 'Themselves', a.organisation, a.email, store.displayPhone(a.phone),
      a.areas.join('; ') || 'Any area', a.types.join('; ') || 'Any room type', a.benefits.join('; '), a.source, a.created_at.slice(0, 10), a.expires_at.slice(0, 10), a.applied_at ? 'Yes' : 'No']);
    res.attachment(`vacancy-alerts-${U.today()}.csv`).type('text/csv').send([CSV_HEAD, ...rows].map((r) => r.map(cell).join(',')).join('\r\n'));
  });

  // Add someone who asked by phone, on WhatsApp or in person
  router.post('/', (req, res) => {
    const b = req.body || {};
    const r = store.save({ who: b.who, name: b.name, organisation: b.organisation, email: b.email, phone: b.phone, areas: chosen(b.areas), types: chosen(b.types), benefits: arr(b.benefits), source: 'staff', staff: true });
    if (!r.ok) { flash(req, 'err', r.errors.join(' ')); return back(res); }
    // Rooms already open are not alerted about later, so staff are told which ones to mention
    const open = store.openRooms().filter((room) => store.matches(r.alert, room)).map((room) => room.ref || room.title);
    notify.welcome(r.alert, { office: false }).catch((e) => console.error('Vacancy alerts:', e.message));
    flash(req, 'ok', (r.created ? `${r.alert.name} is on the list.` : `${r.alert.name} was already on the list, so their details have been updated.`)
      + (open.length ? ` ${open.length === 1 ? 'A room that suits them is' : 'Rooms that suit them are'} open right now: ${open.join(', ')}. Tell them yourself, because alerts only go out for rooms that come up from now on.` : ''));
    back(res);
  });

  // Staff have fixed the email settings, or an address: email everyone whose alert failed
  router.post('/retry-email', (req, res) => {
    store.retryFailed();
    flash(req, 'ok', 'The emails that failed will be tried again in the next minute or two.');
    back(res);
  });

  // Opens WhatsApp with the message already written, and takes the person off the Contact now list
  router.post('/:id/contact', (req, res) => {
    const alert = person(req, res); if (!alert) return;
    if (!alert.phone) { flash(req, 'err', `${alert.name} did not give a mobile number.`); return back(res); }
    const now = new Date();
    store.trackRooms({ now });
    const rooms = owed(alert, now);
    for (const r of rooms) store.markSent(alert.id, r.id, 'whatsapp', { now });
    res.redirect(303, applyLib.contactUrl(alert, rooms.length ? rooms : store.readyRooms({ now }).filter((r) => store.matches(alert, r)), store.baseUrl()));
  });

  router.post('/:id/contacted', (req, res) => {
    const alert = person(req, res); if (!alert) return;
    const now = new Date();
    store.trackRooms({ now });
    for (const r of owed(alert, now)) store.markSent(alert.id, r.id, 'staff', { now });
    flash(req, 'ok', `${alert.name} marked as contacted.`);
    back(res);
  });

  router.post('/:id/keep', (req, res) => {
    const alert = person(req, res); if (!alert) return;
    const kept = store.renew(alert.id);
    flash(req, 'ok', `${alert.name} stays on the list until ${U.fmtDate(kept.expires_at.slice(0, 10))}.`);
    back(res);
  });

  router.post('/:id/remove', (req, res) => {
    const alert = person(req, res); if (!alert) return;
    store.remove(alert.id);
    flash(req, 'ok', `${alert.name} has been removed and their details deleted.`);
    back(res);
  });

  return router;
}

module.exports = { publicRouter, adminRouter };
