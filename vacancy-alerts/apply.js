// The questions people must answer before they message Solace, and the WhatsApp message built from them.
// Answers are only ever put into the WhatsApp message. Nothing here writes them to the database.
const { Settings } = require('../src/db');
const U = require('../src/util');
const { normPhone } = require('./store');

const DEFAULT_QUESTIONS = [
  'What is your current situation?',
  'Where are you living at the moment?',
  'How did you become homeless, or why do you need to move?',
  'Do you have any mental or physical health issues?',
  'Are you on any medication?',
  'Do you have a criminal record?',
  'Do you drink, smoke or use any substances?',
  'Have you ever self harmed?',
];
const DEFAULT_NUMBER = '447448406536';
const ANSWER_MAX = 300;
const URL_TEXT_MAX = 5500; // keeps the whole wa.me link well inside what phones and browsers accept

function questions() {
  const set = String(Settings.get('alert_questions') || '').split('\n').map((q) => q.trim().slice(0, 200)).filter(Boolean).slice(0, 20);
  return set.length ? set : DEFAULT_QUESTIONS.slice();
}

// Cuts by whole characters, so an emoji is never split in half
const cut = (s, max) => { const c = [...String(s == null ? '' : s).trim()]; return c.length > max ? c.slice(0, max - 1).join('') + '…' : c.join(''); };

// answers: [[question, answer], ...]
function buildMessage({ name, who, organisation, benefits = [], room, answers = [] }) {
  const compose = (max) => [
    "Hi Solace Housing, I'd like to be considered for a room.",
    room ? `Room: ${[room.ref, room.area].filter(Boolean).join(', ')}` : '',
    `Name: ${cut(name, 80)}`,
    `This is for: ${who === 'referrer' ? 'someone I support' + (organisation ? ` (${cut(organisation, 80)})` : '') : 'me'}`,
    `Benefits: ${benefits.join(', ') || 'not given'}`,
    '',
    ...answers.map(([q, a], i) => `${i + 1}. *${q}*\n${cut(a, max)}`),
  ].filter((line, i) => line !== '' || i === 5).join('\n').trim();
  let text = '';
  for (const max of [ANSWER_MAX, 200, 120, 80, 40, 15]) { text = compose(max); if (encodeURIComponent(text).length <= URL_TEXT_MAX) break; }
  return text;
}

// The number the answers go to. Staff can type it any way they like (07..., +44..., 0044...).
// fallback is true when the setting holds something that is not a phone number, so the default number is being used.
function number() {
  const typed = String(Settings.get('alert_whatsapp') || '').trim();
  const digits = normPhone(typed);
  return { digits: digits || DEFAULT_NUMBER, fallback: !!typed && !digits };
}
const waUrl = (text) => U.waLink(number().digits, text);

// A WhatsApp link from staff to someone on the list, with the message already written
function contactUrl(alert, rooms, base) {
  const first = String(alert.name || '').trim().split(/\s+/)[0] || 'there';
  const where = [...new Set(rooms.map((r) => r.area).filter(Boolean))].join(' and ');
  const link = base ? `${base}/apply?${rooms.length === 1 && rooms[0].ref ? `room=${encodeURIComponent(rooms[0].ref)}&` : ''}a=${alert.token}` : '';
  const text = `Hi ${first}, it's Solace Housing. You asked us to tell you when a room comes up. ${rooms.length > 1 ? `${rooms.length} rooms have` : 'A room has'} just become available${where ? ` in ${where}` : ''}. `
    + (link ? `To be considered, please answer a few quick questions here: ${link}` : 'Reply to this message and we will talk you through the next step.');
  return U.waLink(alert.phone, text);
}

module.exports = { DEFAULT_QUESTIONS, DEFAULT_NUMBER, ANSWER_MAX, questions, buildMessage, number, waUrl, contactUrl };
