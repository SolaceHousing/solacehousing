# Solace Housing website

A complete website for Solace Housing with its own admin area. Staff can change every room, event, story, logo, document, photo and piece of text without a developer.

## What's included

- **Public pages:** Home, About, Services, Rooms (with filters and photo galleries), Referrals (with form download and a secure upload), Working Together, Report a Repair & Damp (with photo upload), Events Calendar with online booking and capacity limits, Tenants' Stories, News & Newsletter, Charter of Rights, Complaints (step-by-step timeline and online form), Contact (with a form and map), Downloads and Privacy.
- **WhatsApp:** a floating button on every page, a button on every room card and room page, and a sticky enquiry bar on mobile. Room enquiries arrive with the room reference already typed in (for example "SH-101"). Every click is counted by room and by source, such as Facebook, Google or the website.
- **Vacancy alerts (`/alerts`):** people looking for a room, and referrers, say which areas and room types they want. When a room is marked **Available now** or **Available soon**, everyone it suits is emailed about ten minutes later. Everyone who comes through a vacancy alert (the emails, the thank you page, a room page opened from an alert, the message staff send) must answer the screening questions at `/apply` before they can message Solace. That page then opens WhatsApp with their answers already typed in. The answers are never saved on the website. The WhatsApp buttons on the rest of the site still open a chat with the main number without the questions. If an alert email fails it is tried twice more before the person is listed for staff to contact, and the staff page says when emails are failing. Staff see who is waiting, who needs a WhatsApp or a call, and how long each room has been empty at **Admin → Vacancy alerts**. The questions, the WhatsApp number and how long sign ups are kept are in **Admin → Settings → Vacancy alerts**.
- **Residents' Guide:** a PDF in the **Tenants** menu, on the desktop menu and the phone menu, that opens in a new tab. The file is `public/tenants/residents-guide.pdf`. To publish a new version, replace that file and keep the same name.
- **Admin (`/admin`):** dashboard, inbox for all form submissions, rooms, events and registrations (with CSV export and phone bookings), stories (which only publish once consent is ticked), news, services, partners, documents, page text and images, settings, newsletter list, staff logins and a help guide. A login removed under **Staff logins** stops working straight away, everywhere on the site. Downloaded lists (CSV) show any entry that starts with `=`, `+`, `-` or `@` as plain text with a leading apostrophe, so nothing typed on a public form can run as a spreadsheet formula.
- **Edit this page:** staff who are logged in can click text on the live website and type over it, or click an image to replace it and set its focal point.

## Run it locally

```
npm install
npm start
```

Then open http://localhost:3000/admin. The first visit asks you to create the main admin account.

## Put it live on Render (recommended, about $7–8 a month)

1. Create a free GitHub account and upload this folder as a new private repository. The GitHub website lets you drag and drop the files.
2. Go to render.com, then **New + → Blueprint**, and pick the repository. `render.yaml` sets everything up: the web service, plus a 2 GB disk that holds the database and uploaded photos.
3. When it's live, open `https://<your-app>.onrender.com/admin` and create the admin account.
4. To use your own domain, add it in Render under **Settings → Custom Domains** and follow the DNS instructions it shows.
5. In **Admin → Settings**, set the office address, email inbox and email (SMTP) details, then click **Send a test email**.

Render takes a daily snapshot of the disk. Everything the site stores lives in the `DATA_DIR` folder (`/var/data` on Render), so backing up that folder backs up the whole site.

### Other hosting

The site runs on any server with Node.js 20 or newer. Set `DATA_DIR` to a folder that persists between restarts and run `npm start`. The `PORT` setting is optional and defaults to 3000.

## Before launch

- In the admin dashboard, click **Remove all sample content**. This deletes the example rooms, events, stories and news. Then add real ones.
- Upload real photos over the illustrations in **Page text & images**, or use **Edit this page**.
- Replace the placeholder referral form, Charter and complaints PDFs in **Documents** with the official versions.
- Vacancy alert emails only go out once the email (SMTP) details in **Admin → Settings** are filled in. Until then, people who sign up are listed under **Contact now** in **Admin → Vacancy alerts** for staff to message themselves.
- Mention vacancy alerts in Solace's privacy notice: the site keeps a name, an email address or mobile number, the areas wanted and which benefits someone receives, for six months unless they ask to stay on. The screening answers are sent by WhatsApp and are not kept on the website.
- Check the complaints timescales and ombudsman wording in **Page text & images → Complaints**, and make sure they match Solace's own policy.

## How the code is organised

Most of the site (`src`, `views`, `public`, `seed`) is packed inside `app-bundle.json` and unpacked into this folder every time the site starts. Do not edit the bundle or the unpacked folders by hand, because they are rewritten on every start.

Changes are made in two places:

- **Update blocks** near the top of `server.js` adjust the unpacked files at start up. Each one looks for an exact piece of text and replaces it. If the text is not found, the site still starts and prints a line such as `Update 9 skipped a changed file: views/rooms.ejs`.
- **`vacancy-alerts/`** is an ordinary folder of files (pages, emails, the once a minute job that sends alerts) that `server.js` plugs into the site. New features are best added this way.

## Tests

```
npm test
```

This starts the site against a throwaway data folder and checks vacancy alerts from sign up to the WhatsApp message. No emails are sent and nothing outside the test folder is touched.
