# Vacancy Alerts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let people sign up to be told when a matching room comes up, email them automatically, send them to WhatsApp +44 7448 406536 only after they answer the screening questions, and show staff who is waiting and how long rooms have been empty.

**Architecture:** A self contained `vacancy-alerts/` folder of real files (store, notifier, WhatsApp message builder, routes, templates, CSS) wired into `server.js`. Settings and editable page text are registered by adding to the arrays `src/content.js` exports. Links on existing pages are added by an "Update 9" block of string swaps in `server.js`, like Update 8. A one minute timer sends alerts, reminders and expiry.

**Tech Stack:** Node 20+, Express 5, EJS 6, better-sqlite3, nodemailer (through the existing `src/mail.js`), Node's built in test runner and `fetch`. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-17-vacancy-alerts-design.md`

## Global Constraints

1. Do not edit `app-bundle.json`. Updates 4 to 7 hash check bundled files.
2. Do not patch `src/admin.js` or `src/content.js` on disk. Extend them at run time.
3. Templates under `vacancy-alerts/views/` include shared partials by relative path (`../../views/partials/header`), because the site's `settings` local hides Express's view roots from EJS.
4. Alert WhatsApp number default: `447448406536`.
5. Statuses that trigger alerts: `Available now`, `Available soon` (as returned by `U.roomStatus`). Room must be published and not `sample`.
6. Grace period 10 minutes. New vacancy after 12 hours closed. Sign ups last 6 months by default. Reminder 14 days before the end.
7. Screening answers are never written to the database.
8. Every user supplied value is escaped in HTML and emails (`U.esc`).
9. No model identifiers in commits or files.

## Review Focus

1. **Very long answers.** A person pastes a paragraph into every question. Expect WhatsApp still to open: each answer is cut to 300 characters and the redirect URL stays under 6000 characters. Test in Task 2.
2. **Markup in names and areas.** A name like `<script>alert(1)</script>` must show as text in the admin list and in emails. Tests in Tasks 3 and 5.
3. **Phone number shapes.** `07448 406536`, `7448406536`, `+44 7448 406536` and `0044 7448 406536` all become `447448406536`; a non UK `+33 6 12 34 56 78` becomes `33612345678`. Test in Task 1.
4. **Email not set up.** Sign up still works, nothing is marked as sent, the person appears on the Contact now list and the admin page says emails are off. Tests in Tasks 3 and 5.
5. **Dead or mistyped links.** Stop, keep and thank you links with an unknown token show a friendly page, never an error. Test in Task 4.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `vacancy-alerts/store.js` | Tables, sign ups, matching, which rooms are open, vacancy tracking, stats |
| `vacancy-alerts/apply.js` | Question list, WhatsApp message and link building |
| `vacancy-alerts/notify.js` | `tick()`: alert emails, staff summary, reminders, expiry. Email templates |
| `vacancy-alerts/routes.js` | Public router and admin router |
| `vacancy-alerts/index.js` | `register()`, `mount()`, `adminLocals`, `adminRouter()`, `start()` |
| `vacancy-alerts/views/*.ejs` | `alerts`, `thanks`, `apply`, `manage`, `admin`, `cta` |
| `vacancy-alerts/public/alerts.css` | Styles for the new pages and the band |
| `server.js` | Update 9 swaps, wiring |
| `test/helpers.js`, `test/*.test.js` | Test harness and tests |
| `package.json`, `.gitignore`, `README.md` | Test script, ignore unpacked folders, docs |

---

### Task 1: Store

**Files:**
- Create: `vacancy-alerts/store.js`, `test/helpers.js`, `test/store.test.js`
- Modify: `package.json` (add `"test": "node --test --test-concurrency=1 test/"`), `.gitignore` (add `/src/`, `/views/`, `/seed/`, `/public/css/`, `/public/js/`, `/public/img/`)

**Interfaces:**
- Consumes: `db`, `Items`, `Settings` from `src/db`; `roomStatus`, `today` from `src/util`; `COLLECTIONS` from `src/collections`.
- Produces (all times are `Date`, option `now` defaults to `new Date()`):
  - `BENEFITS: string[]` = `['Housing Benefit', 'Universal Credit', 'PIP', 'ESA', 'None of these yet']`
  - `GRACE_MIN = 10`, `REOPEN_HOURS = 12`, `REMIND_DAYS = 14`
  - `normPhone(raw: string): string`
  - `areaOptions(): string[]`, `typeOptions(): string[]`
  - `save(input, { now }): { ok: true, alert, created } | { ok: false, errors: string[] }` where `input = { who: 'self'|'referrer', name, organisation, email, phone, areas: string[], types: string[], benefits: string[], eligible: boolean, consent: boolean, source: string, staff?: boolean }`. Empty `areas` or `types` means any. `staff: true` skips the benefits, eligible and consent checks (staff adding someone by hand).
  - `get(id)`, `byToken(token)`, `list(): alert[]`, `remove(id)`, `renew(id, { now }): alert`, `setApplied(id, { now })`
  - `alert` shape: `{ id, token, who, name, organisation, email, phone, areas, types, benefits, source, created_at, expires_at, reminded_at, applied_at }` with ISO strings and arrays parsed.
  - `matches(alert, room): boolean`
  - `openRooms(): room[]`, `trackRooms({ now })`, `readyRooms({ now }): room[]`
  - `pending(alert, rooms): room[]`, `markSent(alertId, roomId, channel, { now })` with channel one of `email`, `seen`, `whatsapp`, `call`, `email_failed`
  - `contactQueue({ now, emailReady: boolean }): { alert, rooms }[]`
  - `daysEmpty(room, { now }): number | null`
  - `demandByArea(): { area, n }[]`, `stats({ now }): { waiting, referrers, emptyNow, longestEmpty }`
  - `dueReminders({ now }): alert[]`, `markReminded(id, { now })`, `purgeExpired({ now }): number`
  - `seenUrl(url)`, `baseUrl(): string`
- `test/helpers.js` produces `boot(): { app, db, Items, Settings, store, notify, applyLib, mail, outbox, request(method, path, { form, cookie }), login(): Promise<cookie>, addRoom(data, opts): room, close() }`. `boot()` sets `DATA_DIR` to a fresh temp folder before requiring `server.js`, removes sample content, and replaces `mail.send` with a recorder that pushes to `outbox` and returns `{ ok: true }`.

- [ ] **Step 1: Write `test/helpers.js` and failing tests in `test/store.test.js`**

Tests (names and the assertions that matter):
- `normPhone handles UK and foreign shapes`: the five inputs from Review Focus 3; `normPhone('123') === ''`.
- `save rejects incomplete sign ups`: missing name; no email and no phone; `consent: false`; `who: 'self'` with no benefits; `who: 'self'` with `eligible: false`. Each returns `ok: false` with one error.
- `save twice with the same email updates`: second call with upper case email returns `created: false`; `list().length === 1`; areas replaced.
- `matches on area and type`: any/any matches; `areas: ['handsworth ']` matches room area `Handsworth`; type mismatch false; room with blank area matches only an any area sign up.
- `openRooms leaves out sample, hidden, let and under offer rooms`, and includes `Available soon`.
- `readyRooms waits 10 minutes`: `trackRooms({ now: t0 })`; `readyRooms({ now: t0 + 9min })` empty; at `t0 + 10min` has the room.
- `a room that comes back after 13 hours is a new vacancy`: mark sent, set status `Let / allocated`, `trackRooms` at `t1`, set back to `Available now`, `trackRooms` at `t1 + 13h` → `pending(alert, rooms).length === 1`. Same with 1 hour → `0`.
- `daysEmpty counts from the available from date`: 5 days ago → `5`; future date → `null`.
- `areaOptions merges room areas with the setting`: rooms `Handsworth`, `handsworth`, setting `Erdington\nHandsworth` → `['Erdington', 'Handsworth']`.
- `contactQueue lists phone only people for ready rooms` and is empty once `markSent(..., 'whatsapp')`.
- `purgeExpired deletes sign ups past their end date`; `dueReminders` returns a sign up 13 days from its end and not one 20 days away, and not one already reminded.

- [ ] **Step 2: Run `npm test`. Expected: fails with "Cannot find module '../vacancy-alerts/store'".**

- [ ] **Step 3: Implement `vacancy-alerts/store.js`**

Tables, created with `CREATE TABLE IF NOT EXISTS` on require:

```sql
alerts(id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE, who TEXT NOT NULL DEFAULT 'self',
  name TEXT NOT NULL, organisation TEXT, email TEXT, phone TEXT,
  areas TEXT NOT NULL DEFAULT '[]', types TEXT NOT NULL DEFAULT '[]', benefits TEXT NOT NULL DEFAULT '[]',
  source TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, reminded_at TEXT, applied_at TEXT);
alert_sent(alert_id INTEGER NOT NULL REFERENCES alerts(id) ON DELETE CASCADE, room_id INTEGER NOT NULL,
  channel TEXT NOT NULL, sent_at TEXT NOT NULL, PRIMARY KEY (alert_id, room_id));
alert_rooms(room_id INTEGER PRIMARY KEY, open_since TEXT, closed_at TEXT);
```

`trackRooms` algorithm: for each open room, if no row, insert `open_since = now`; if row has `closed_at`, then when `now - closed_at >= 12h` delete that room's `alert_sent` rows and set `open_since = now`, and in both cases clear `closed_at`. For each row whose room is not open and has no `closed_at`, set `closed_at = now`. Delete rows for rooms that no longer exist.

`save` matches an existing sign up by lower cased email, else by normalised phone. Token is 24 random bytes hex. `expires_at` is `now` plus `alert_months` months (setting, default 6, clamped 1 to 24).

`baseUrl()` returns setting `site_url` (trailing slash removed) or setting `alerts_seen_url` or `''`.

- [ ] **Step 4: Run `npm test`. Expected: all store tests pass.**

- [ ] **Step 5: Commit** `git add vacancy-alerts/store.js test package.json .gitignore && git commit -m "Add vacancy alert store"`

---

### Task 2: Questions and WhatsApp message

**Files:**
- Create: `vacancy-alerts/apply.js`, `test/apply.test.js`

**Interfaces:**
- Consumes: `Settings`; `waLink` from `src/util`; `normPhone` from Task 1.
- Produces:
  - `DEFAULT_QUESTIONS: string[]` (the eight in the spec, same wording and order)
  - `ANSWER_MAX = 300`
  - `questions(): string[]` from setting `alert_questions`, one per non blank line, falling back to the defaults
  - `buildMessage({ name, who, organisation, benefits, room, answers }): string` where `answers` is `[question, answer][]` and `room` is a room object or null
  - `waUrl(text): string` to setting `alert_whatsapp` (default `447448406536`)
  - `contactUrl(alert, rooms, base): string` a `wa.me` link to the person's own number with a ready message naming the rooms and linking to `${base}/apply?a=<token>`

- [ ] **Step 1: Failing tests**
  - `questions fall back to the eight defaults` and `questions come from the setting when filled in`.
  - `buildMessage carries every answer`: contains the name, `Housing Benefit, PIP`, the room ref `SH-201`, and for each pair the question followed by the answer.
  - `waUrl points at the alert number`: starts with `https://wa.me/447448406536?text=`.
  - `long answers are cut so WhatsApp still opens`: eight answers of 5000 characters → `waUrl(buildMessage(...)).length < 6000`.

- [ ] **Step 2: Run `npm test`. Expected: fails, module missing.**
- [ ] **Step 3: Implement.** Message layout: greeting line, `Room:` line when there is a room, `Name:`, `This is for:` (`me` or `someone I support` plus organisation), `Benefits:`, blank line, then numbered `*question*` lines each followed by the answer.
- [ ] **Step 4: Run `npm test`. Expected: pass.**
- [ ] **Step 5: Commit** `git commit -m "Add screening questions and WhatsApp message builder"`

---

### Task 3: Notifier

**Files:**
- Create: `vacancy-alerts/notify.js`, `test/notify.test.js`

**Interfaces:**
- Consumes: Task 1 store, Task 2 `contactUrl`; `mail` from `src/mail` (always called as `mail.send(...)` so tests can replace it); `Settings`.
- Produces:
  - `emailReady(): boolean` (settings `smtp_host` and `smtp_user` both set)
  - `tick({ now, base, emailReady }): Promise<{ emailed, failed, reminded, expired }>`; `base` defaults to `store.baseUrl()`, `emailReady` to `emailReady()`
  - `welcome(alert, { now, base }): Promise<room[]>` marks currently open matching rooms as `seen`, sends the confirmation email if the person gave one, sends the office note if setting `alert_staff_email` is `1`, returns the matching rooms
  - `alertEmail(alert, rooms, base): { subject, html }`
  - `start(): Timer` (`setInterval` every 60 seconds, unref'd, errors logged and swallowed)

- [ ] **Step 1: Failing tests**
  - `tick emails a matching sign up once`: one message to the person after the grace period; subject includes the area; html includes `/apply?room=SH-201` and `/alerts/stop/`; second `tick` sends nothing.
  - `two rooms go in one email`.
  - `nothing is sent inside the grace period`.
  - `nothing is sent without a website address`: `base: ''` → no mail, `pending` still 1.
  - `email not set up leaves people on the contact list`: `emailReady: false` → no mail, nothing marked, `contactQueue` has the person.
  - `a failed send is marked and not retried`: recorder returns `{ ok: false }` → `failed: 1`, second tick sends nothing, person is in `contactQueue`.
  - `rooms open at sign up are not emailed later`: `welcome` then `tick` after grace → no alert email.
  - `welcome sends a confirmation and an office note`, and no office note when the setting is off.
  - `phone only sign ups produce an office summary, not an email to them`: after `tick`, one mail to the `inbox` setting mentioning `1` person to contact; a second tick sends no second summary.
  - `reminder goes once, 14 days before the end`, and `expired sign ups are deleted`.
  - `names are escaped in emails`: name `<script>alert(1)</script>` → html has `&lt;script&gt;` and no `<script>`.

- [ ] **Step 2: Run `npm test`. Expected: fails, module missing.**
- [ ] **Step 3: Implement.** `tick` order: `store.trackRooms`, `store.purgeExpired`, then if `base` is set: alert emails (only when `emailReady`, one per person, mark `email` or `email_failed`), reminders (only when `emailReady`), then the office summary. The office summary is sent at most once per room: remember summarised room ids in setting `alerts_summarised` (JSON map of room id to `open_since`) and only include rooms not yet there.
- [ ] **Step 4: Run `npm test`. Expected: pass.**
- [ ] **Step 5: Commit** `git commit -m "Add vacancy alert emails, reminders and expiry"`

---

### Task 4: Public pages and wiring

**Files:**
- Create: `vacancy-alerts/index.js`, `vacancy-alerts/routes.js`, `vacancy-alerts/views/alerts.ejs`, `thanks.ejs`, `apply.ejs`, `manage.ejs`, `cta.ejs`, `vacancy-alerts/public/alerts.css`, `test/public.test.js`
- Modify: `server.js`

**Interfaces:**
- Consumes: Tasks 1 to 3; `guard`, `clean` passed in from `server.js`.
- Produces:
  - `index.register()` adds the Settings group and page text (keys below) and must run before `require('./src/seed')()`.
  - `index.mount(app, { guard, clean })` registers the public routes.
  - Routes: `GET /alerts` (query `area`, `error`), `POST /alerts`, `GET /alerts/thanks?t=`, `GET|POST /alerts/stop/:token`, `GET|POST /alerts/keep/:token`, `GET /apply` (query `room`, `a`, `error`), `POST /apply`.
  - Settings keys and defaults: `alert_whatsapp` `447448406536`; `alert_questions` the eight defaults joined by new lines (textarea); `alert_areas` blank (textarea); `alert_months` `6`; `alert_staff_email` `1` (checkbox); `site_url` blank.
  - Page text keys: `alerts.hero.title`, `alerts.hero.text`, `alerts.eligibility`, `alerts.thanks`, `alerts.cta.title`, `alerts.cta.text`, `apply.hero.title`, `apply.hero.text`, `apply.note`.

`server.js` wiring, in this order:
1. Update 9 block after Update 8 (public page swaps only in this task: header CSS link with `site.css?v=9` kept, footer link, Rooms hero button, no vacancies button, band include before the "how it works" section, room page link and allocated message link, home page link). Each swap warns `Update 9 skipped a changed file: <file>` when its anchor is missing.
2. `const VA = require('./vacancy-alerts'); VA.register();` straight after the `mail` require.
3. `app.use('/vacancy-alerts', express.static(...public))` beside the other static mounts.
4. `VA.mount(app, { guard, clean })` before the admin section; `/alerts` added to the sitemap list.
5. `VA.start()` inside the existing `app.listen` branch.

- [ ] **Step 1: Failing tests in `test/public.test.js`**
  - `sign up page shows areas, room types and the Housing Benefit rule`.
  - `a valid sign up is saved, confirmed by email and lands on the thank you page`: 302 to `/alerts/thanks?t=<token>`; one row; outbox has a mail to the person.
  - `the honeypot rejects bots` (400) and `an incomplete sign up goes back with an error` (302 to `/alerts?error=`, no row).
  - `the thank you page lists rooms that match right now` and links to `/apply?a=<token>`.
  - `stop needs a button press`: GET leaves the row; POST deletes it and shows a confirmation.
  - `keep needs a button press`: GET leaves `expires_at`; POST extends it.
  - `unknown links are friendly`: GET `/alerts/stop/nope`, `/alerts/keep/nope`, `/alerts/thanks?t=nope` all 200 or 302 to `/alerts`, never 500.
  - `the questions page asks every question and names the room`.
  - `an unanswered question sends you back`: 302 to `/apply?...error=1`; `clicks` table unchanged.
  - `answering everything opens WhatsApp to the alert number`: 303 with `Location` starting `https://wa.me/447448406536?text=`; decoded text has each answer; one `clicks` row with `source = 'apply'`; a search of every text column of `alerts`, `submissions` and `clicks` finds none of the answers; sign up from `a=<token>` has `applied_at` set.
  - `existing pages link to the sign up page`: `/`, `/rooms`, a room page and the footer each contain `href="/alerts`.
  - `settings and page text are registered`: `Settings.get('alert_whatsapp') === '447448406536'`; `FIELD_INDEX['alerts.hero.title']` exists.

- [ ] **Step 2: Run `npm test`. Expected: public tests fail with 404s.**
- [ ] **Step 3: Implement.** Forms follow the existing public forms (`form-card`, `fgrid`, `field`, honeypot named `website`, `notice danger` for errors). POST `/apply` responds with `Cache-Control: no-store` and a 303.
- [ ] **Step 4: Run `npm test`. Expected: pass.**
- [ ] **Step 5: Commit** `git commit -m "Add vacancy alert sign up and screening pages"`

---

### Task 5: Admin

**Files:**
- Create: `vacancy-alerts/views/admin.ejs`, `test/admin.test.js`
- Modify: `vacancy-alerts/routes.js`, `vacancy-alerts/index.js`, `server.js`

**Interfaces:**
- Produces:
  - `index.adminLocals` middleware, mounted on `/admin` before the admin router: sets `res.locals.va = { waiting(): number }` and, for a logged in request, calls `store.seenUrl(protocol://host)`.
  - `index.adminRouter()` mounted on `/admin/alerts` after the admin router: `GET /`, `POST /` (add by hand), `POST /:id/remove`, `POST /:id/keep`, `GET /:id/contact?ch=whatsapp|call` (marks every pending ready room as contacted, then redirects to the `wa.me` or `tel:` link), `GET /export.csv`.
  - Update 9 additions: admin nav link after "WhatsApp enquiries", dashboard tile after the enquiries tile, Help guide card.

- [ ] **Step 1: Failing tests in `test/admin.test.js`**
  - `the admin page needs a login`: 302 to `/admin/login`.
  - `staff see who is waiting, the contact list and empty rooms`: page contains the sign up's name, the room ref, and `days empty`.
  - `the page says when emails are switched off`.
  - `names are shown as text`: `<script>alert(1)</script>` appears escaped.
  - `staff can add someone by hand, keep them on and remove them`.
  - `the WhatsApp button marks the person as contacted`: 302 to `https://wa.me/447700900123?text=`; `contactQueue` then empty.
  - `the CSV has a header row and the sign up`.
  - `the dashboard and menu link to vacancy alerts`: `/admin` contains `href="/admin/alerts"` twice and `people waiting for a room`.
  - `settings show the vacancy alerts group`: `/admin/settings` contains `Vacancy alerts` and `447448406536`.
  - `opening admin records the website address`: `store.baseUrl()` starts with `http://127.0.0.1`.
  - `start up applies every Update 9 change`: boot output captured in the helper contains no `Update 9 skipped`.

- [ ] **Step 2: Run `npm test`. Expected: admin tests fail.**
- [ ] **Step 3: Implement.** Page layout follows `views/admin/enquiries.ejs` and `registrations.ejs` (`topbar`, `stats`, `two`, `card`, `table-wrap`, `t`).
- [ ] **Step 4: Run `npm test`. Expected: every test passes.**
- [ ] **Step 5: Commit** `git commit -m "Add vacancy alerts admin page"`

---

### Task 6: Docs and a look at the real thing

**Files:**
- Modify: `README.md`

- [ ] **Step 1:** Add a "Vacancy alerts" bullet under "What's included", a short "How updates are added" note (bundle, Update blocks, `vacancy-alerts/`), and `npm test`.
- [ ] **Step 2:** Start the site against a scratch data folder, sign up, add a room, run `tick`, and take screenshots at phone and desktop width of `/alerts`, the thank you page, `/apply`, `/rooms` with and without rooms, and `/admin/alerts`. Fix anything that looks wrong.
- [ ] **Step 3:** Run `npm test` one last time. Expected: all pass.
- [ ] **Step 4: Commit** `git commit -m "Document vacancy alerts"` and push the branch.
