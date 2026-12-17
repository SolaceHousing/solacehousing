// Vacancy alerts: the emails, and the once a minute job that sends them.
const store = require('./store');
const mail = require('../src/mail');
const { Settings } = require('../src/db');
const U = require('../src/util');

const esc = U.esc;
const emailReady = () => !!(Settings.get('smtp_host') && Settings.get('smtp_user'));
const firstName = (a) => String(a.name || '').trim().split(/\s+/)[0] || 'there';
const plural = (n, one, many) => (n === 1 ? one : many);
const oneLine = (s) => String(s).replace(/[\r\n]+/g, ' ').slice(0, 160);
const btn = (href, label, bg = '#F54C61', fg = '#fff') => `<a href="${esc(href)}" style="display:inline-block;background:${bg};color:${fg};padding:12px 20px;border-radius:999px;text-decoration:none;font-weight:700;margin:6px 8px 6px 0">${esc(label)}</a>`;

function layout(heading, body, footer = '') {
  return `<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;border:1px solid #eee;border-radius:12px;overflow:hidden;color:#13303D">
  <div style="background:#013F58;color:#fff;padding:20px 24px"><div style="color:#F54C61;font-weight:700;font-size:22px">solace</div><div>${esc(heading)}</div></div>
  <div style="padding:22px 24px;font-size:15px;line-height:1.55">${body}</div>
  ${footer ? `<div style="padding:16px 24px;background:#F7F2EF;font-size:12px;line-height:1.5;color:#51606A">${footer}</div>` : ''}</div>`;
}
const stopFooter = (alert, base) => `You are getting this because you asked Solace Housing for vacancy alerts. <a href="${esc(`${base}/alerts/stop/${alert.token}`)}" style="color:#013F58">Stop these alerts</a>.`;
const wants = (alert) => `${alert.areas.length ? alert.areas.join(', ') : 'Any area'} · ${alert.types.length ? alert.types.join(', ') : 'Any room type'}`;

function roomCard(room, alert, base) {
  const cover = U.parseImg((room.images || [])[0]);
  const photo = cover && cover.src.startsWith('/') && !/\.svg$/i.test(cover.src) ? `<img src="${esc(base + cover.src)}" alt="" width="592" style="width:100%;max-width:592px;height:auto;border-radius:10px;display:block;margin-bottom:12px">` : '';
  const facts = [[room.property, room.area].filter(Boolean).join(', '), room.room_type, U.roomAvailability(room)].filter(Boolean).map(esc).join(' · ');
  return `<div style="border:1px solid #E9E2DE;border-radius:12px;padding:16px;margin:16px 0">${photo}
    <div style="font-size:12px;font-weight:700;color:#F54C61;letter-spacing:.06em">REF ${esc(room.ref || '')}</div>
    <div style="font-size:18px;font-weight:700;color:#013F58;margin:4px 0">${esc(room.title)}</div>
    <div style="color:#51606A;margin-bottom:8px">${facts}</div>
    ${room.summary ? `<div style="margin-bottom:10px">${esc(room.summary)}</div>` : ''}
    ${btn(`${base}/apply?room=${encodeURIComponent(room.ref || '')}&a=${alert.token}`, 'Answer the questions and message us on WhatsApp', '#25D366', '#06331a')}
    ${btn(`${base}/rooms/${room.slug}?src=alert`, 'See the room', '#013F58')}</div>`;
}

function alertEmail(alert, rooms, base) {
  const areas = [...new Set(rooms.map((r) => String(r.area || '').trim()).filter(Boolean))];
  const where = areas.length ? ` in ${areas.join(' and ')}` : '';
  const subject = oneLine(rooms.length === 1 ? `A room has come up${where}` : `${rooms.length} rooms have come up${where}`);
  const intro = alert.who === 'referrer'
    ? `You asked us to tell you when a room comes up. ${plural(rooms.length, 'This one', 'These')} may suit someone you support.`
    : `You asked us to tell you when a room comes up. ${plural(rooms.length, 'This one matches', 'These match')} what you are looking for.`;
  const body = `<p>Hi ${esc(firstName(alert))},</p><p>${intro}</p>${rooms.map((r) => roomCard(r, alert, base)).join('')}
    <p>Rooms go quickly. To be considered, answer a few questions and send them to our team on WhatsApp. Our rooms are only for people who are eligible for Housing Benefit, and every applicant has a short assessment first, so this message is not an offer of a room.</p>`;
  return { subject, html: layout('A room has come up', body, stopFooter(alert, base)) };
}

function confirmEmail(alert, rooms, base) {
  const now = rooms.length
    ? `<p><b>${rooms.length} ${plural(rooms.length, 'room matches', 'rooms match')} right now:</b></p><ul>${rooms.map((r) => `<li><a href="${esc(`${base}/rooms/${r.slug}?src=alert`)}" style="color:#013F58">${esc(r.title)}</a> (${esc([r.ref, r.area].filter(Boolean).join(', '))})</li>`).join('')}</ul>`
    : '<p>Nothing matches right now, so we will email you as soon as something does.</p>';
  const body = `<p>Hi ${esc(firstName(alert))},</p><p>You are on the list. We will let you know as soon as a room comes up that matches:</p>
    <p style="background:#F7F2EF;padding:12px 16px;border-radius:10px"><b>${esc(wants(alert))}</b></p>${now}
    <p>You can save time by answering our questions now and sending them to our team on WhatsApp.</p>
    <p>${btn(`${base}/apply?a=${alert.token}`, 'Answer the questions now', '#25D366', '#06331a')}</p>
    <p>Our rooms are only for people who are eligible for Housing Benefit. We will keep you on the list until ${esc(U.fmtDate(alert.expires_at.slice(0, 10)))}.</p>`;
  return { subject: 'You are on the list for vacancy alerts', html: layout('Vacancy alerts', body, stopFooter(alert, base)) };
}

function reminderEmail(alert, base) {
  const body = `<p>Hi ${esc(firstName(alert))},</p><p>Your vacancy alerts from Solace Housing end on <b>${esc(U.fmtDate(alert.expires_at.slice(0, 10)))}</b>.</p>
    <p>If you are still looking for a room, keep them switched on:</p><p>${btn(`${base}/alerts/keep/${alert.token}`, 'Yes, keep my alerts on')}</p>
    <p>If you have found somewhere, you do not need to do anything and we will remove your details.</p>`;
  return { subject: 'Still looking for a room?', html: layout('Vacancy alerts', body, stopFooter(alert, base)) };
}

const contactLine = (a) => [a.email, a.phone ? '+' + a.phone : ''].filter(Boolean).map(esc).join(' · ');

function officeNote(alert, rooms, base) {
  const rows = [['Name', alert.name], ['Contact', [alert.email, alert.phone ? '+' + alert.phone : ''].filter(Boolean).join(' · ')], ['Looking for', alert.who === 'referrer' ? `People they support${alert.organisation ? ` (${alert.organisation})` : ''}` : 'A room for themselves'],
    ['Wants', wants(alert)], ['Benefits', alert.benefits.join(', ') || 'Not given'], ['Matches right now', rooms.length ? rooms.map((r) => r.ref || r.title).join(', ') : 'Nothing yet']];
  const body = `<p>Someone has asked for vacancy alerts on the website.</p><table style="border-collapse:collapse;width:100%;font-size:14px">${rows.map(([k, v]) => `<tr><td style="padding:8px 12px;background:#F7F2EF;font-weight:600;width:150px;vertical-align:top">${esc(k)}</td><td style="padding:8px 12px">${esc(v)}</td></tr>`).join('')}</table>
    <p>${btn(`${base}/admin/alerts`, 'Open vacancy alerts')}</p>`;
  return { subject: oneLine(`Vacancy alert sign up: ${alert.name}`), html: layout('New vacancy alert sign up', body) };
}

function officeSummary(rooms, emailed, queue, base) {
  const refs = rooms.map((r) => r.ref || r.title).join(', ');
  const people = queue.map((q) => `<li><b>${esc(q.alert.name)}</b> ${contactLine(q.alert)}${q.failed ? ' (their email failed)' : ''}</li>`).join('');
  const body = `<p>${plural(rooms.length, 'This room is', 'These rooms are')} now being advertised to people on the vacancy alert list: <b>${esc(refs)}</b>.</p>
    <p>${emailed} ${plural(emailed, 'person was', 'people were')} emailed automatically.</p>
    ${queue.length ? `<p><b>${queue.length} ${plural(queue.length, 'person needs', 'people need')} a WhatsApp or a call</b> from you, because we could not email them:</p><ul>${people}</ul>` : ''}
    <p>${btn(`${base}/admin/alerts`, queue.length ? 'Open the contact list' : 'Open vacancy alerts')}</p>`;
  return { subject: oneLine(`Vacancy alerts sent: ${refs}`), html: layout('Vacancy alerts', body) };
}
// People in their last two weeks on the list whom nobody could remind by email
function officeEnding(people, base) {
  const rows = people.map((a) => `<li><b>${esc(a.name)}</b> ${[a.email, store.displayPhone(a.phone)].filter(Boolean).map(esc).join(' · ')}<br>On the list until ${esc(U.fmtDate(a.expires_at.slice(0, 10)))}. ${a.email ? 'The reminder email to them failed.' : 'They gave no email address, so they have not been reminded.'}</li>`).join('');
  const body = `<p>${people.length} ${plural(people.length, 'person is', 'people are')} about to come off the vacancy alert list, and we could not remind them by email:</p><ul>${rows}</ul>
    <p>If they are still looking for a room, press <b>Keep on list</b> next to their name. Otherwise their details are deleted on the date shown.</p>
    <p>${btn(`${base}/admin/alerts`, 'Open vacancy alerts')}</p>`;
  return { subject: oneLine(`${people.length} ${plural(people.length, 'person is', 'people are')} about to come off the vacancy alert list`), html: layout('Vacancy alerts', body) };
}
const officeInbox = () => (Settings.get('alert_staff_email') === '1' ? String(Settings.get('inbox') || '').trim() : '');

// Called once when someone signs up: rooms already open are shown to them on the spot rather than emailed later.
// office: false when staff added the person themselves, so the office is not emailed about its own work.
async function welcome(alert, { now = new Date(), base = store.baseUrl(), office = true } = {}) {
  store.trackRooms({ now });
  const rooms = store.openRooms().filter((r) => store.matches(alert, r));
  for (const r of rooms) store.markSent(alert.id, r.id, 'seen', { now });
  if (!base) return rooms; // without the site's own address the links would be useless (and a visitor's word for it is not trusted)
  if (alert.email) await mail.send({ to: alert.email, ...confirmEmail(alert, rooms, base) });
  const inbox = office ? officeInbox() : '';
  if (inbox) await mail.send({ to: inbox, ...officeNote(alert, rooms, base), replyTo: alert.email || undefined });
  return rooms;
}

// One pass of the job: note which rooms are open, clear out old sign ups, email matches, remind, tell the office
async function tick({ now = new Date(), base = store.baseUrl(), emailReady: ready = emailReady() } = {}) {
  const out = { emailed: 0, failed: 0, reminded: 0, expired: 0 };
  store.trackRooms({ now });
  out.expired = store.purgeExpired({ now });
  if (!base) return out; // links in emails would lead nowhere

  // A send that fails ends this pass, and the job then leaves the mail server alone for a while (store.mailOnHold),
  // so a wrong password or a server that is down is not hammered once a minute
  let canSend = ready && !store.mailOnHold({ now });
  const send = async (msg) => {
    const r = await mail.send(msg);
    if (r && r.ok) { store.clearMailProblem(); return true; }
    store.setMailProblem(r && r.reason, { now }); canSend = false;
    return false;
  };

  const rooms = store.readyRooms({ now });
  if (rooms.length) {
    for (const alert of store.list().reverse()) { // oldest sign up first
      if (!canSend) break;
      if (!alert.email) continue;
      const todo = [];
      for (const room of store.pending(alert, rooms, { now })) {
        // Someone on the list twice with one email address gets one email about a room
        if (store.alreadyEmailed(alert, room.id)) store.markSent(alert.id, room.id, 'email', { now }); else todo.push(room);
      }
      if (!todo.length) continue;
      const ok = await send({ to: alert.email, ...alertEmail(alert, todo, base) });
      if (!store.get(alert.id)) continue; // they stopped their alerts, or staff removed them, while it was sending
      for (const room of todo) { if (ok) store.markSent(alert.id, room.id, 'email', { now }); else store.markFailed(alert.id, room.id, { now }); }
      if (ok) out.emailed++; else out.failed++;
    }
  }

  for (const alert of canSend ? store.dueReminders({ now }) : []) {
    if (!canSend) break;
    if (await send({ to: alert.email, ...reminderEmail(alert, base) })) { store.markReminded(alert.id, { now }); out.reminded++; } else store.markRemindFailed(alert.id, { now });
  }

  const inbox = officeInbox();
  // Tell the office once about people who are about to drop off the list and could not be reminded
  const ending = canSend && inbox ? store.officeDue({ now }) : [];
  if (ending.length && await send({ to: inbox, ...officeEnding(ending, base) })) store.markOfficeTold(ending.map((a) => a.id), { now });

  // Tell the office once per vacancy who was emailed and who still needs a WhatsApp or a call.
  // It waits while email is failing or a failed email is still to be retried, so it can say how things ended.
  const since = store.openSince();
  let told = {}; try { told = JSON.parse(Settings.get('alerts_summarised') || '{}') || {}; } catch (e) {}
  const fresh = rooms.filter((r) => told[r.id] !== since.get(r.id));
  if (fresh.length && !(ready && (!canSend || store.retrying(fresh)))) {
    const ids = new Set(fresh.map((r) => r.id));
    const queue = store.contactQueue({ now, emailReady: ready }).map((q) => ({ ...q, rooms: q.rooms.filter((r) => ids.has(r.id)) })).filter((q) => q.rooms.length);
    const emailed = store.emailedCount([...ids]);
    let done = true;
    if (inbox && (queue.length || emailed)) done = ready ? await send({ to: inbox, ...officeSummary(fresh, emailed, queue, base) }) : false;
    if (done) {
      const keep = {}; for (const r of rooms) keep[r.id] = ids.has(r.id) ? since.get(r.id) : told[r.id];
      Settings.set('alerts_summarised', JSON.stringify(keep));
    }
  }
  return out;
}

let timer = null, running = false;
function start() {
  if (timer) return timer;
  const run = async () => {
    if (running) return; running = true;
    try { await tick(); } catch (e) { console.error('Vacancy alerts:', e.message); } finally { running = false; }
  };
  timer = setInterval(run, 60 * 1000); timer.unref();
  return timer;
}

module.exports = { emailReady, tick, welcome, alertEmail, confirmEmail, reminderEmail, start };
