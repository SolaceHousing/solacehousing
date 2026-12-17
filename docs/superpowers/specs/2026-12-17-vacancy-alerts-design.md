# Vacancy alerts: design

Date: 17 December 2026. Approved by the owner in conversation ("build yes").

## Why

Solace is measured on how long rooms sit empty. Today the website loses interested
people at two points: the "No vacancies right now" message, and a room page once the
room is taken. The aim is to have people lined up before a room frees up, or the
moment it does, and to make the empty time visible to staff.

## Goals

1. People (for themselves, or professionals who refer) can ask to be told when a
   room comes up in the areas and room types they want.
2. When a room becomes Available now or Available soon, matching people are emailed
   automatically, once per vacancy.
3. Everyone is pushed to WhatsApp **+44 7448 406536**, and must answer the owner's
   screening questions before the WhatsApp message opens.
4. Rooms are only for people who are eligible for Housing Benefit. Both forms say
   so and make the person confirm it.
5. Staff see who is waiting, who needs a WhatsApp or call, demand by area, and how
   many days each room has been empty.

## Not doing

1. Automatic WhatsApp or text messages (needs a paid messaging service).
2. Accounts or passwords for the public.
3. Matching on anything beyond area and room type.
4. Changing the existing WhatsApp buttons on room cards and room pages. They still
   go to the site's main WhatsApp number without the questions.

## Would make it a failure

1. Sending the same person the same vacancy twice, or emailing about a sample room.
2. Emails going out because staff flicked a status by mistake.
3. Storing answers about health, convictions or self harm on the website.
4. No way to stop the emails.

## Constraints found in the code

1. The site's code is unpacked from `app-bundle.json` at start up and then patched
   by numbered "Update" blocks in `server.js`. Updates 4 to 7 check a hash of each
   file before patching it, so the bundle must not be edited.
2. Email goes through the SMTP details staff enter in Admin, Settings. If those are
   blank, nothing can be sent.
3. Nothing in the site runs on a timer today, and "Available soon" turns into
   "Available now" by date without any event.
4. The site's own `settings` value shadows Express's, so templates in another
   folder must include the shared header and footer by relative path.

## Approaches considered

1. **Email only.** Free and simple. Misses people who only have a phone.
2. **Email, plus a staff contact list for phone sign ups (chosen).** No running
   cost, reaches everyone, costs staff a minute per vacancy.
3. **Automatic WhatsApp or text.** Best reach. Monthly cost, Meta approval, weeks of
   setup. Can be added on top of option 2 later.

The owner chose option 2 and added the WhatsApp number, the Housing Benefit rule
and the screening questions.

## What people see

**Sign up page (`/alerts`).** Name, email and/or mobile, who it is for (myself, or
I refer or support people), organisation (optional), areas (tick boxes built from
the areas on room listings plus any staff add in Settings, with "Any area"), room
types (with "Any type"), which benefits they receive (Housing Benefit, Universal
Credit, PIP, ESA, none yet), a tick confirming they understand rooms are only for
people eligible for Housing Benefit, and a consent tick. A sign up from the public
always makes a new entry and never changes or shows an existing one, so knowing
someone's email or mobile gives no way into their details. Someone who signs up
twice appears twice on the staff list (marked as such) and gets one email per room.
Only staff, adding someone by hand, update an entry that is already there.

**After signing up.** A thank you page listing rooms that match right now, and a
button to answer the questions and message on WhatsApp. A confirmation email if
they gave one.

**Questions page (`/apply`).** Name, who it is for, benefits, then every question
from Settings as a required answer. Default questions, from the owner:

1. What is your current situation?
2. Where are you living at the moment?
3. How did you become homeless, or why do you need to move?
4. Do you have any mental or physical health issues?
5. Are you on any medication?
6. Do you have a criminal record?
7. Do you drink, smoke or use any substances?
8. Have you ever self harmed?

Submitting opens WhatsApp to the alert number with the answers typed into the
message. The answers are not saved on the website. The click is counted in the
existing WhatsApp enquiries figures.

**Alert email.** One email per person listing every newly available room that
matches, with "Answer the questions and message us on WhatsApp" and "See the room"
buttons and a stop link.

**Links to the sign up page** from the Rooms page (hero button, a band under the
room list, and the no vacancies message), each room page, the home page and the
footer.

## Rules

1. A room triggers alerts when it is shown on the website, is not a sample, and its
   public status is Available now or Available soon.
2. Alerts wait 10 minutes from when the room last became available or was last
   saved, whichever is later, so staff can undo a mistake or finish the listing.
3. One alert per person per vacancy. If a room stops being available for more than
   12 hours and then comes back, that is a new vacancy. If it comes back sooner,
   the 10 minute wait runs again but nobody is told twice.
4. Rooms already available when someone signs up are shown on the thank you page
   and not emailed.
5. People with no email, or whose email failed, appear on a "Contact now" list in
   admin with WhatsApp and call buttons carrying a ready written message. A failed
   email is tried again after 10 minutes and again an hour later before the person
   is given up on. After any failure the job leaves the mail server alone for a few
   minutes (5, then 15, then 60). The staff page shows the last error and has a
   button to try the failed emails again.
6. Sign ups last 6 months (a setting). An email 14 days before the end offers to
   keep them on. Unrenewed sign ups are deleted. A reminder that fails is tried
   once a day, three times. Anyone who cannot be reminded is listed under "Ending
   soon" on the staff page, and the office is emailed about them once.
6a. Anyone arriving from an alert (the emails, the thank you page, a room page
   opened from an alert) is sent to the questions page before WhatsApp.
7. Stopping deletes the sign up. Stop and keep links show a button first, so email
   scanners cannot trigger them.
8. Days empty for a room counts from its "Available from" date if that has passed,
   otherwise from when the site first saw it available.

## Admin

1. New "Vacancy alerts" page under Insights: headline numbers, Contact now list,
   empty rooms with days empty and people waiting, demand by area, everyone signed
   up with remove and keep buttons, add someone by hand, CSV download.
2. Dashboard tile showing how many people are waiting.
3. New Settings group: alert WhatsApp number, questions (one per line), extra
   areas, months to keep, email the office about sign ups, website address.
4. New editable page text for the sign up and questions pages.
5. A Help guide card.

## How it is built (builder's calls)

1. New code lives in real files under `vacancy-alerts/`, not inside the bundle:
   `store.js` (tables, matching), `notify.js` (timer, emails), `routes.js` (public
   and admin pages), `index.js` (wiring, settings and page text), `views/`,
   `public/alerts.css`.
2. Settings and page text are registered by adding to the arrays `src/content.js`
   exports, before the seed step fills in defaults. No patch to that file.
3. The admin pages are mounted after the admin router, so its login and origin
   checks run first. No patch to `src/admin.js`.
4. Small edits to bundled templates (links, dashboard tile, nav, help) go in an
   "Update 9" block in `server.js`, in the same style as Update 8.
5. A one minute timer does the sending, expiry and reminders. Links in emails use
   the website address from Settings, or the address staff last used to open admin.
6. Tests use Node's built in test runner against a throwaway data folder, with the
   email sender replaced by a recorder.
7. `.gitignore` gains the folders the bundle unpacks, so running the site or the
   tests leaves the working tree clean.

## Owner to check

1. The Privacy Notice PDF should mention vacancy alerts and the screening questions.
2. Email details must be filled in under Admin, Settings on the live site.
