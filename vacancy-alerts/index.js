// Vacancy alerts: people ask to be told when a room comes up, are emailed when one does,
// and answer the screening questions before they message Solace on WhatsApp.
//
// This folder holds real files (unlike the rest of the site, which is unpacked from app-bundle.json),
// and plugs into the site from server.js: register() before the seed step, mount() with the public pages,
// adminLocals before the admin router and adminRouter() after it.
const store = require('./store');
const applyLib = require('./apply');
const notify = require('./notify');
const routes = require('./routes');
const C = require('../src/content');

const SETTINGS_GROUP = { group: 'Vacancy alerts', fields: [
  { key: 'alert_whatsapp', label: 'WhatsApp number for room applications', help: 'People who answer the questions are sent to this number. International format, digits only, e.g. 447448406536', def: applyLib.DEFAULT_NUMBER },
  { key: 'alert_questions', label: 'Questions people must answer before they message you', type: 'textarea', help: 'One question per line. Every one must be answered before WhatsApp opens. The answers go into the WhatsApp message and are not saved on the website.', def: applyLib.DEFAULT_QUESTIONS.join('\n') },
  { key: 'alert_areas', label: 'Extra areas to offer on the sign up form', type: 'textarea', help: 'One per line. Areas from your room listings are added automatically.', def: '' },
  { key: 'alert_months', label: 'Keep sign ups for (months)', help: 'People get an email two weeks before the end asking if they are still looking. After that their details are deleted.', def: '6' },
  { key: 'alert_staff_email', label: 'Email the office when someone signs up or needs a WhatsApp or call', type: 'checkbox', def: '1' },
  { key: 'site_url', label: 'Website address', help: 'Used for the links in alert emails, e.g. https://www.solacehousing.co.uk. Leave blank to use the address you open this admin area with.', def: '' },
] };

const PAGE = { id: 'alerts', label: 'Vacancy alerts', path: '/alerts', fields: [
  { key: 'alerts.hero.title', label: 'Sign up page title', type: 'text', def: 'Get vacancy alerts' },
  { key: 'alerts.hero.text', label: 'Sign up page introduction', type: 'textarea', def: 'Tell us where you would like to live and we will let you know as soon as a room comes up.' },
  { key: 'alerts.eligibility', label: 'Who the rooms are for', type: 'textarea', def: 'Our rooms are only for people who are eligible for Housing Benefit. If you are not sure whether you are, tell us and we will help you check.' },
  { key: 'alerts.thanks', label: 'Message after signing up', type: 'textarea', def: 'We will be in touch as soon as a room comes up that matches what you are looking for.' },
  { key: 'alerts.cta.title', label: 'Banner title (Rooms page)', type: 'text', def: 'Want to hear first when a room comes up?' },
  { key: 'alerts.cta.text', label: 'Banner text (Rooms page)', type: 'textarea', def: 'Tell us the area you want and we will let you know as soon as a room is available.' },
  { key: 'apply.hero.title', label: 'Questions page title', type: 'text', def: 'A few questions before you message us' },
  { key: 'apply.hero.text', label: 'Questions page introduction', type: 'textarea', def: 'We ask everyone the same questions, so we can find the right home and the right support. Please answer every one, then send them to our team on WhatsApp.' },
  { key: 'apply.note', label: 'Questions page privacy note', type: 'textarea', def: 'Your answers are not saved on this website. They go into your WhatsApp message and are only sent when you press send.' },
] };

// Adds the settings and editable page text to the lists the admin area is built from.
// Must run before the seed step in server.js, which saves the default for any setting not yet stored.
let registered = false;
function register() {
  if (registered) return;
  registered = true;
  C.SETTINGS.splice(C.SETTINGS.findIndex((g) => g.group === 'WhatsApp') + 1, 0, SETTINGS_GROUP);
  for (const f of SETTINGS_GROUP.fields) C.SETTING_DEFAULTS[f.key] = f.def;
  C.PAGES.splice(C.PAGES.findIndex((p) => p.id === 'rooms') + 1, 0, PAGE);
  for (const f of PAGE.fields) { C.DEFAULTS[f.key] = f.def; C.FIELD_INDEX[f.key] = { ...f, page: PAGE.id }; }
}

const mount = (app, deps) => app.use(routes.publicRouter(deps));

// Runs on every /admin request, before the site's admin router. Gives the menu and dashboard their numbers,
// and notes the address staff use for the site, which is what the links in alert emails are built from.
// Only a logged in member of staff is believed about the address, never a visitor.
const count = (fn) => { try { return fn(); } catch (e) { console.error('Vacancy alerts:', e.message); return 0; } };
function adminLocals(req, res, next) {
  res.locals.va = {
    waiting: () => count(store.waiting),
    // People staff need to act on: a room has come up they cannot be emailed about, or they are about to drop off the list unreminded
    toContact: () => count(() => new Set([...store.contactQueue({ emailReady: notify.emailReady() }).map((q) => q.alert.id), ...store.endingSoon().filter((a) => !a.reminded_at).map((a) => a.id)]).size),
  };
  if (req.session && req.session.uid) store.seenUrl(`${req.protocol}://${req.get('host')}`);
  next();
}

module.exports = { store, applyLib, notify, register, mount, adminLocals, adminRouter: routes.adminRouter, start: notify.start };
