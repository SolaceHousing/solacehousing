// Vacancy alerts: who has asked to be told about rooms, which rooms are open, and who has been told.
const crypto = require('crypto');
const { db, Items, Settings } = require('../src/db');
const U = require('../src/util');
const { COLLECTIONS } = require('../src/collections');

const BENEFITS = ['Housing Benefit', 'Universal Credit', 'PIP', 'ESA', 'None of these yet'];
const OPEN = ['Available now', 'Available soon'];
const GRACE_MIN = 10;     // minutes a room must stay available before anyone is told, so staff can undo a slip
const REOPEN_HOURS = 12;  // a room unavailable for longer than this and then back is a new vacancy
const REMIND_DAYS = 14;   // "still looking?" email this long before a sign up ends
const REMIND_TRIES = 3;   // a reminder email that fails is tried once a day, this many times
const RETRY_MIN = [10, 60]; // a failed alert email is tried again after ten minutes, then an hour later, then given up on
const HOLD_MIN = [5, 15, 60]; // after emails fail, how long the job waits before trying any again (first, second, later failures)
const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;

db.exec(`
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL UNIQUE,
  who TEXT NOT NULL DEFAULT 'self',
  name TEXT NOT NULL, organisation TEXT, email TEXT, phone TEXT,
  areas TEXT NOT NULL DEFAULT '[]', types TEXT NOT NULL DEFAULT '[]', benefits TEXT NOT NULL DEFAULT '[]',
  source TEXT,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, reminded_at TEXT, applied_at TEXT,
  remind_tries INTEGER NOT NULL DEFAULT 0, remind_tried_at TEXT, office_told_at TEXT
);
CREATE TABLE IF NOT EXISTS alert_sent (
  alert_id INTEGER NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  room_id INTEGER NOT NULL,
  channel TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (alert_id, room_id)
);
CREATE TABLE IF NOT EXISTS alert_rooms (room_id INTEGER PRIMARY KEY, open_since TEXT, closed_at TEXT, opened_at TEXT, ready_at TEXT);
`);

// Adds the columns a database made by an earlier version of this code does not have yet
function migrate() {
  const add = (table, col, type) => { if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`); };
  add('alerts', 'remind_tries', 'INTEGER NOT NULL DEFAULT 0'); add('alerts', 'remind_tried_at', 'TEXT'); add('alerts', 'office_told_at', 'TEXT');
  add('alert_rooms', 'opened_at', 'TEXT'); add('alert_rooms', 'ready_at', 'TEXT');
}
migrate();

const iso = (d) => new Date(d).toISOString();
const key = (s) => String(s == null ? '' : s).trim().toLowerCase();
const text = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const arr = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);

// Mobile numbers in the form WhatsApp links need: digits only, with the country code
function normPhone(raw) {
  const s = String(raw == null ? '' : raw).trim();
  let d = s.replace(/\D/g, '');
  if (!d) return '';
  if (s.startsWith('+')) { /* already international */ }
  else if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = '44' + d.slice(1);
  else if (d.length === 10) d = '44' + d; // UK number typed without the leading 0
  if (d.startsWith('440')) d = '44' + d.slice(3); // +44 (0)7...
  return d.length >= 9 && d.length <= 15 ? d : '';
}
// The way staff would dial it: 07448 406536 for UK mobiles, +country code for anything else
function displayPhone(digits) {
  const d = String(digits || '');
  return /^44\d{10}$/.test(d) ? `0${d.slice(2, 6)} ${d.slice(6)}` : d ? `+${d}` : '';
}

function months() { return Math.min(24, Math.max(1, parseInt(Settings.get('alert_months'), 10) || 6)); }
function endDate(now) { const d = new Date(now); d.setUTCMonth(d.getUTCMonth() + months()); return iso(d); }

// Areas offered on the sign up form: anything staff list in Settings, plus every area on a room listing
function areaOptions() {
  const seen = new Map();
  const add = (a) => { a = String(a || '').trim(); if (a && !seen.has(key(a))) seen.set(key(a), a); };
  String(Settings.get('alert_areas') || '').split('\n').forEach(add);
  Items.list('rooms', { all: true }).sort((a, b) => a.id - b.id).forEach((r) => add(r.area));
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}
const typeOptions = () => COLLECTIONS.rooms.fields.find((f) => f.name === 'room_type').options.slice();

function parse(row) {
  if (!row) return null;
  const list = (v) => { try { return JSON.parse(v || '[]') || []; } catch (e) { return []; } };
  return { ...row, areas: list(row.areas), types: list(row.types), benefits: list(row.benefits) };
}
const get = (id) => parse(db.prepare('SELECT * FROM alerts WHERE id = ?').get(Number(id) || 0));
const byToken = (token) => parse(db.prepare('SELECT * FROM alerts WHERE token = ?').get(String(token || '')));
const list = () => db.prepare('SELECT * FROM alerts ORDER BY id DESC').all().map(parse);
const remove = (id) => { db.prepare('DELETE FROM alerts WHERE id = ?').run(Number(id) || 0); };

// Adds a sign up. A sign up from the public always makes a new entry, so knowing someone's email or mobile
// can never show, change or remove what they gave us. Only staff (adding by hand) update an entry already on the list.
function save(input = {}, { now = new Date() } = {}) {
  const who = input.who === 'referrer' ? 'referrer' : 'self';
  const name = text(input.name, 120);
  const email = text(input.email, 200).toLowerCase();
  const rawPhone = text(input.phone, 60);
  const phone = normPhone(rawPhone);
  const pick = (chosen, offered) => offered.filter((o) => arr(chosen).some((c) => key(c) === key(o)));
  const areas = pick(input.areas, areaOptions());
  const types = pick(input.types, typeOptions());
  const benefits = pick(input.benefits, BENEFITS);

  const errors = [];
  if (!name) errors.push('Please tell us your name.');
  if (!email && !rawPhone) errors.push('Please give an email address or a mobile number, so we can reach you.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('That email address does not look right.');
  if (rawPhone && !phone) errors.push('That mobile number does not look right.');
  if (!input.staff) {
    if (who === 'self' && !benefits.length) errors.push('Please tell us which benefits you receive.');
    if (!input.eligible) errors.push('Please tick the box to confirm you understand our rooms are only for people who are eligible for Housing Benefit.');
    if (!input.consent) errors.push('Please tick the box to agree to us contacting you.');
  }
  if (errors.length) return { ok: false, errors };

  const row = { who, name, organisation: text(input.organisation, 160), email, phone, areas: JSON.stringify(areas), types: JSON.stringify(types), benefits: JSON.stringify(benefits), source: text(input.source, 40), expires_at: endDate(now) };
  const existing = input.staff
    ? (email && db.prepare('SELECT id FROM alerts WHERE email = ? ORDER BY id DESC').get(email)) || (phone && db.prepare('SELECT id FROM alerts WHERE phone = ? ORDER BY id DESC').get(phone))
    : null;
  if (existing) {
    // Anything staff left blank keeps what the person gave before
    const cur = get(existing.id);
    const kept = { ...row, id: cur.id, organisation: row.organisation || cur.organisation || '', email: email || cur.email || '', phone: phone || cur.phone || '', benefits: benefits.length ? row.benefits : JSON.stringify(cur.benefits) };
    db.prepare('UPDATE alerts SET who = @who, name = @name, organisation = @organisation, email = @email, phone = @phone, areas = @areas, types = @types, benefits = @benefits, expires_at = @expires_at, reminded_at = NULL, remind_tries = 0, remind_tried_at = NULL, office_told_at = NULL WHERE id = @id').run(kept);
    return { ok: true, alert: get(cur.id), created: false };
  }
  const info = db.prepare('INSERT INTO alerts (token, who, name, organisation, email, phone, areas, types, benefits, source, created_at, expires_at) VALUES (@token, @who, @name, @organisation, @email, @phone, @areas, @types, @benefits, @source, @created_at, @expires_at)')
    .run({ ...row, token: crypto.randomBytes(24).toString('hex'), created_at: iso(now) });
  return { ok: true, alert: get(info.lastInsertRowid), created: true };
}

function renew(id, { now = new Date() } = {}) {
  db.prepare('UPDATE alerts SET expires_at = ?, reminded_at = NULL, remind_tries = 0, remind_tried_at = NULL, office_told_at = NULL WHERE id = ?').run(endDate(now), Number(id) || 0);
  return get(id);
}
const setApplied = (id, { now = new Date() } = {}) => { db.prepare('UPDATE alerts SET applied_at = ? WHERE id = ?').run(iso(now), Number(id) || 0); };

// ---------- Rooms ----------
function matches(alert, room) {
  const areaOk = !alert.areas.length || (key(room.area) !== '' && alert.areas.some((a) => key(a) === key(room.area)));
  const typeOk = !alert.types.length || alert.types.includes(room.room_type);
  return areaOk && typeOk;
}

// Rooms worth telling people about: on the website, not a sample, and available now or soon
function openRooms() {
  return Items.list('rooms').filter((r) => !r.sample).map((r) => ({ ...r, status: U.roomStatus(r) })).filter((r) => OPEN.includes(r.status));
}

// When a room was last saved in admin (the site stores UTC as "YYYY-MM-DD HH:MM:SS")
const savedAt = (room) => { const t = Date.parse(String(room.updated_at || '').replace(' ', 'T') + 'Z'); return Number.isNaN(t) ? 0 : t; };
// The ten minute wait runs from when the room last became available or was last saved, whichever is later,
// so a status changed by mistake, or a listing still being written, tells nobody
const waited = (row, room, now) => new Date(now) - Math.max(new Date(row.opened_at || row.open_since).getTime(), savedAt(room)) >= GRACE_MIN * MIN;

// Notes when each room became available and when it stopped, so each vacancy is only announced once
function trackRooms({ now = new Date() } = {}) {
  const openList = openRooms();
  const open = new Map(openList.map((r) => [r.id, r]));
  const exists = new Set(db.prepare("SELECT id FROM items WHERE collection = 'rooms'").all().map((r) => r.id));
  const rows = new Map(db.prepare('SELECT * FROM alert_rooms').all().map((r) => [r.room_id, r]));
  db.transaction(() => {
    for (const id of open.keys()) {
      const row = rows.get(id);
      if (!row) db.prepare('INSERT INTO alert_rooms (room_id, open_since, opened_at) VALUES (?, ?, ?)').run(id, iso(now), iso(now));
      else if (row.closed_at) {
        if (new Date(now) - new Date(row.closed_at) >= REOPEN_HOURS * HOUR) {
          db.prepare('DELETE FROM alert_sent WHERE room_id = ?').run(id);
          db.prepare('UPDATE alert_rooms SET open_since = ?, opened_at = ?, ready_at = NULL, closed_at = NULL WHERE room_id = ?').run(iso(now), iso(now), id);
        } else db.prepare('UPDATE alert_rooms SET opened_at = ?, ready_at = NULL, closed_at = NULL WHERE room_id = ?').run(iso(now), id);
      } else if (!row.ready_at && waited(row, open.get(id), now)) db.prepare('UPDATE alert_rooms SET ready_at = ? WHERE room_id = ?').run(iso(now), id);
    }
    for (const [id, row] of rows) {
      if (!exists.has(id)) { db.prepare('DELETE FROM alert_rooms WHERE room_id = ?').run(id); db.prepare('DELETE FROM alert_sent WHERE room_id = ?').run(id); }
      else if (!open.has(id) && !row.closed_at) db.prepare('UPDATE alert_rooms SET closed_at = ? WHERE room_id = ?').run(iso(now), id);
    }
  })();
}

const openSince = () => new Map(db.prepare('SELECT room_id, open_since FROM alert_rooms WHERE closed_at IS NULL').all().map((r) => [r.room_id, r.open_since]));

// Open rooms that have had their ten minute wait. Once a vacancy has been announced, later edits to the room do not hide it again.
function readyRooms({ now = new Date() } = {}) {
  const rows = new Map(db.prepare('SELECT * FROM alert_rooms WHERE closed_at IS NULL').all().map((r) => [r.room_id, r]));
  return openRooms().filter((r) => { const row = rows.get(r.id); return !!row && ((row.ready_at && row.ready_at <= iso(now)) || waited(row, r, now)); });
}

const sentFor = (alertId) => new Map(db.prepare('SELECT room_id, channel, sent_at FROM alert_sent WHERE alert_id = ?').all(alertId).map((r) => [r.room_id, r]));
// 1 or 2 while an alert email that failed is waiting to be tried again, otherwise 0
const retryNo = (channel) => { const m = /^email_retry(\d)$/.exec(channel || ''); return m ? Number(m[1]) : 0; };

// Rooms this person has not been told about yet, including any where an email failed and it is time to try again
function pending(alert, rooms, { now = new Date() } = {}) {
  const sent = sentFor(alert.id);
  return rooms.filter((r) => {
    if (!matches(alert, r)) return false;
    const s = sent.get(r.id);
    if (!s) return true;
    const n = retryNo(s.channel);
    return n > 0 && new Date(now) - new Date(s.sent_at) >= RETRY_MIN[n - 1] * MIN;
  });
}
function markSent(alertId, roomId, channel, { now = new Date() } = {}) {
  db.prepare('INSERT INTO alert_sent (alert_id, room_id, channel, sent_at) VALUES (?,?,?,?) ON CONFLICT(alert_id, room_id) DO UPDATE SET channel = excluded.channel, sent_at = excluded.sent_at').run(alertId, roomId, channel, iso(now));
}
// An alert email did not go: the first two failures are tried again later, the third puts the person on the Contact now list
function markFailed(alertId, roomId, { now = new Date() } = {}) {
  const cur = db.prepare('SELECT channel FROM alert_sent WHERE alert_id = ? AND room_id = ?').get(alertId, roomId);
  const n = retryNo(cur && cur.channel);
  markSent(alertId, roomId, n >= RETRY_MIN.length ? 'email_failed' : `email_retry${n + 1}`, { now });
}
// True when another sign up with the same email address has already been emailed about this room
const alreadyEmailed = (alert, roomId) => !!db.prepare("SELECT 1 FROM alert_sent s JOIN alerts a ON a.id = s.alert_id WHERE a.email = ? AND a.id != ? AND s.room_id = ? AND s.channel = 'email'").get(alert.email, alert.id, roomId);
// How many different people have been emailed about any of these rooms, and whether anyone is still waiting for a retry
const inList = (ids) => ids.map(() => '?').join(',');
const emailedCount = (roomIds) => (roomIds.length ? db.prepare(`SELECT COUNT(DISTINCT a.email) n FROM alert_sent s JOIN alerts a ON a.id = s.alert_id WHERE s.channel = 'email' AND s.room_id IN (${inList(roomIds)})`).get(...roomIds).n : 0);
function retrying(rooms) {
  return list().some((alert) => { if (!alert.email) return false; const sent = sentFor(alert.id); return rooms.some((r) => matches(alert, r) && retryNo((sent.get(r.id) || {}).channel) > 0); });
}
// Staff have fixed the email settings and want everyone whose alert failed to be emailed after all
function retryFailed() {
  clearMailProblem();
  return db.prepare("DELETE FROM alert_sent WHERE channel = 'email_failed' OR channel LIKE 'email_retry%'").run().changes;
}

// People staff need to WhatsApp or call themselves: no email, email switched off, or the email to them failed for good
function contactQueue({ now = new Date(), emailReady = false } = {}) {
  const rooms = readyRooms({ now });
  if (!rooms.length) return [];
  const working = emailReady && !mailDown();
  const out = [];
  for (const alert of list()) {
    const sent = sentFor(alert.id);
    const state = (r) => (sent.get(r.id) || {}).channel;
    const need = rooms.filter((r) => matches(alert, r) && (!state(r) || state(r) === 'email_failed' || retryNo(state(r)) > 0));
    if (!need.length) continue;
    const failed = need.some((r) => state(r) === 'email_failed');
    if (alert.email && working && !failed) continue; // the timer will email them
    out.push({ alert, rooms: need, failed });
  }
  return out;
}

// Whole days a room has been sitting empty, or null when it is not available yet
function daysEmpty(room, { now = new Date() } = {}) {
  const day = iso(now).slice(0, 10);
  if (U.roomStatus(room, day) !== 'Available now') return null;
  const seen = (openSince().get(room.id) || '').slice(0, 10);
  const from = room.available_from && room.available_from <= day ? room.available_from : seen || day;
  return Math.max(0, Math.round((Date.parse(day) - Date.parse(from)) / DAY));
}

function demandByArea() {
  const n = new Map();
  for (const a of list()) for (const area of a.areas.length ? a.areas : ['Any area']) n.set(area, (n.get(area) || 0) + 1);
  return [...n].map(([area, count]) => ({ area, n: count })).sort((a, b) => b.n - a.n || a.area.localeCompare(b.area));
}

function stats({ now = new Date() } = {}) {
  const all = list();
  const empty = openRooms().map((r) => daysEmpty(r, { now })).filter((d) => d !== null);
  return { waiting: all.length, referrers: all.filter((a) => a.who === 'referrer').length, emptyNow: empty.length, longestEmpty: empty.length ? Math.max(...empty) : 0 };
}
const waiting = () => db.prepare('SELECT COUNT(*) n FROM alerts').get().n;

// ---------- Reminders and expiry ----------
function dueReminders({ now = new Date() } = {}) {
  const t = new Date(now).getTime();
  return db.prepare("SELECT * FROM alerts WHERE email != '' AND reminded_at IS NULL AND remind_tries < ? AND (remind_tried_at IS NULL OR remind_tried_at <= ?) AND expires_at > ? AND expires_at <= ?")
    .all(REMIND_TRIES, iso(t - DAY), iso(t), iso(t + REMIND_DAYS * DAY)).map(parse);
}
const markReminded = (id, { now = new Date() } = {}) => { db.prepare('UPDATE alerts SET reminded_at = ? WHERE id = ?').run(iso(now), id); };
const markRemindFailed = (id, { now = new Date() } = {}) => { db.prepare('UPDATE alerts SET remind_tries = remind_tries + 1, remind_tried_at = ? WHERE id = ?').run(iso(now), id); };
const purgeExpired = ({ now = new Date() } = {}) => db.prepare('DELETE FROM alerts WHERE expires_at <= ?').run(iso(now)).changes;

// People in their last two weeks on the list, soonest first
function endingSoon({ now = new Date() } = {}) {
  const t = new Date(now).getTime();
  return db.prepare('SELECT * FROM alerts WHERE expires_at > ? AND expires_at <= ? ORDER BY expires_at, id').all(iso(t), iso(t + REMIND_DAYS * DAY)).map(parse);
}
// Those of them nobody could remind by email (no address, or the reminder kept failing) and the office has not been told about yet
const officeDue = ({ now = new Date() } = {}) => endingSoon({ now }).filter((a) => !a.reminded_at && !a.office_told_at && (!a.email || a.remind_tries >= REMIND_TRIES));
function markOfficeTold(ids, { now = new Date() } = {}) { const st = db.prepare('UPDATE alerts SET office_told_at = ? WHERE id = ?'); for (const id of ids) st.run(iso(now), id); }

// ---------- Is the mail server working? ----------
// Set when an email from the job fails, cleared when one gets through. Shown to staff, and used to slow the job down
// so a wrong password is not retried every minute.
function mailProblem() {
  try { const p = JSON.parse(Settings.get('alerts_mail_error') || 'null'); return p && p.at ? p : null; } catch (e) { return null; }
}
function setMailProblem(reason, { now = new Date() } = {}) {
  const prev = mailProblem();
  Settings.set('alerts_mail_error', JSON.stringify({ at: iso(now), reason: text(reason, 300) || 'The email could not be sent.', fails: (prev ? prev.fails || 1 : 0) + 1 }));
}
function clearMailProblem() { if (Settings.get('alerts_mail_error')) Settings.set('alerts_mail_error', ''); }
// Two sends in a row have failed and none has got through since: treat email as not working
const mailDown = () => { const p = mailProblem(); return !!p && (p.fails || 1) >= 2; };
// True while the job should leave the mail server alone after a failure
function mailOnHold({ now = new Date() } = {}) {
  const p = mailProblem();
  return !!p && new Date(now) - new Date(p.at) < HOLD_MIN[Math.min(p.fails || 1, HOLD_MIN.length) - 1] * MIN;
}

// ---------- Website address for links in emails ----------
function seenUrl(url) {
  url = String(url || '').replace(/\/+$/, '');
  if (/^https?:\/\/[^\s/]+$/i.test(url) && Settings.get('alerts_seen_url') !== url) Settings.set('alerts_seen_url', url);
}
function baseUrl() {
  const set = String(Settings.get('site_url') || '').trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(set) ? set : String(Settings.get('alerts_seen_url') || '');
}

module.exports = {
  BENEFITS, OPEN, GRACE_MIN, REOPEN_HOURS, REMIND_DAYS, REMIND_TRIES, migrate,
  normPhone, displayPhone, months, areaOptions, typeOptions, save, get, byToken, list, remove, renew, setApplied,
  matches, openRooms, trackRooms, openSince, readyRooms, pending, markSent, markFailed, alreadyEmailed, emailedCount, retrying, retryFailed, contactQueue,
  daysEmpty, demandByArea, stats, waiting, dueReminders, markReminded, markRemindFailed, purgeExpired,
  endingSoon, officeDue, markOfficeTold, mailProblem, setMailProblem, clearMailProblem, mailDown, mailOnHold, seenUrl, baseUrl,
};
