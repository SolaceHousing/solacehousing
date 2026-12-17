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

module.exports = { publicRouter };
