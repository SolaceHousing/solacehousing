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
const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;

db.exec(`
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL UNIQUE,
  who TEXT NOT NULL DEFAULT 'self',
  name TEXT NOT NULL, organisation TEXT, email TEXT, phone TEXT,
  areas TEXT NOT NULL DEFAULT '[]', types TEXT NOT NULL DEFAULT '[]', benefits TEXT NOT NULL DEFAULT '[]',
  source TEXT,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, reminded_at TEXT, applied_at TEXT
);
CREATE TABLE IF NOT EXISTS alert_sent (
  alert_id INTEGER NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  room_id INTEGER NOT NULL,
  channel TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (alert_id, room_id)
);
CREATE TABLE IF NOT EXISTS alert_rooms (room_id INTEGER PRIMARY KEY, open_since TEXT, closed_at TEXT);
`);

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

// Creates a sign up, or updates the one already held for that email or mobile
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
  const existing = (email && db.prepare('SELECT id FROM alerts WHERE email = ?').get(email)) || (phone && db.prepare('SELECT id FROM alerts WHERE phone = ?').get(phone));
  if (existing) {
    db.prepare('UPDATE alerts SET who = @who, name = @name, organisation = @organisation, email = @email, phone = @phone, areas = @areas, types = @types, benefits = @benefits, expires_at = @expires_at, reminded_at = NULL WHERE id = @id').run({ ...row, id: existing.id });
    return { ok: true, alert: get(existing.id), created: false };
  }
  const info = db.prepare('INSERT INTO alerts (token, who, name, organisation, email, phone, areas, types, benefits, source, created_at, expires_at) VALUES (@token, @who, @name, @organisation, @email, @phone, @areas, @types, @benefits, @source, @created_at, @expires_at)')
    .run({ ...row, token: crypto.randomBytes(24).toString('hex'), created_at: iso(now) });
  return { ok: true, alert: get(info.lastInsertRowid), created: true };
}

function renew(id, { now = new Date() } = {}) {
  db.prepare('UPDATE alerts SET expires_at = ?, reminded_at = NULL WHERE id = ?').run(endDate(now), Number(id) || 0);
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

// Notes when each room became available and when it stopped, so each vacancy is only announced once
function trackRooms({ now = new Date() } = {}) {
  const open = new Set(openRooms().map((r) => r.id));
  const exists = new Set(db.prepare("SELECT id FROM items WHERE collection = 'rooms'").all().map((r) => r.id));
  const rows = new Map(db.prepare('SELECT * FROM alert_rooms').all().map((r) => [r.room_id, r]));
  db.transaction(() => {
    for (const id of open) {
      const row = rows.get(id);
      if (!row) db.prepare('INSERT INTO alert_rooms (room_id, open_since) VALUES (?, ?)').run(id, iso(now));
      else if (row.closed_at) {
        if (new Date(now) - new Date(row.closed_at) >= REOPEN_HOURS * HOUR) {
          db.prepare('DELETE FROM alert_sent WHERE room_id = ?').run(id);
          db.prepare('UPDATE alert_rooms SET open_since = ?, closed_at = NULL WHERE room_id = ?').run(iso(now), id);
        } else db.prepare('UPDATE alert_rooms SET closed_at = NULL WHERE room_id = ?').run(id);
      }
    }
    for (const [id, row] of rows) {
      if (!exists.has(id)) { db.prepare('DELETE FROM alert_rooms WHERE room_id = ?').run(id); db.prepare('DELETE FROM alert_sent WHERE room_id = ?').run(id); }
      else if (!open.has(id) && !row.closed_at) db.prepare('UPDATE alert_rooms SET closed_at = ? WHERE room_id = ?').run(iso(now), id);
    }
  })();
}

const openSince = () => new Map(db.prepare('SELECT room_id, open_since FROM alert_rooms WHERE closed_at IS NULL').all().map((r) => [r.room_id, r.open_since]));

// Open rooms that have stayed available for the grace period
function readyRooms({ now = new Date() } = {}) {
  const since = openSince();
  return openRooms().filter((r) => since.has(r.id) && new Date(now) - new Date(since.get(r.id)) >= GRACE_MIN * MIN);
}

const sentFor = (alertId) => new Map(db.prepare('SELECT room_id, channel FROM alert_sent WHERE alert_id = ?').all(alertId).map((r) => [r.room_id, r.channel]));
function pending(alert, rooms) { const sent = sentFor(alert.id); return rooms.filter((r) => matches(alert, r) && !sent.has(r.id)); }
function markSent(alertId, roomId, channel, { now = new Date() } = {}) {
  db.prepare('INSERT INTO alert_sent (alert_id, room_id, channel, sent_at) VALUES (?,?,?,?) ON CONFLICT(alert_id, room_id) DO UPDATE SET channel = excluded.channel, sent_at = excluded.sent_at').run(alertId, roomId, channel, iso(now));
}

// People staff need to WhatsApp or call themselves: no email, email switched off, or their email bounced
function contactQueue({ now = new Date(), emailReady = false } = {}) {
  const rooms = readyRooms({ now });
  if (!rooms.length) return [];
  const out = [];
  for (const alert of list()) {
    const sent = sentFor(alert.id);
    const need = rooms.filter((r) => matches(alert, r) && (!sent.has(r.id) || sent.get(r.id) === 'email_failed'));
    if (!need.length) continue;
    const failed = need.some((r) => sent.get(r.id) === 'email_failed');
    if (alert.email && emailReady && !failed) continue; // the timer will email them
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
  return db.prepare("SELECT * FROM alerts WHERE email != '' AND reminded_at IS NULL AND expires_at > ? AND expires_at <= ?").all(iso(now), iso(new Date(now).getTime() + REMIND_DAYS * DAY)).map(parse);
}
const markReminded = (id, { now = new Date() } = {}) => { db.prepare('UPDATE alerts SET reminded_at = ? WHERE id = ?').run(iso(now), id); };
const purgeExpired = ({ now = new Date() } = {}) => db.prepare('DELETE FROM alerts WHERE expires_at <= ?').run(iso(now)).changes;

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
  BENEFITS, OPEN, GRACE_MIN, REOPEN_HOURS, REMIND_DAYS,
  normPhone, displayPhone, months, areaOptions, typeOptions, save, get, byToken, list, remove, renew, setApplied,
  matches, openRooms, trackRooms, openSince, readyRooms, pending, markSent, contactQueue,
  daysEmpty, demandByArea, stats, waiting, dueReminders, markReminded, purgeExpired, seenUrl, baseUrl,
};
