// Handled server (formerly Call Co-Pilot)
// One-tap calling: the app asks Twilio to ring your phone, dial the provider, and add your Vapi AI,
// all in one conference call. The AI listens; your phone shows checkboxes; it speaks only when you tap Give.
// Also still works with the old merge-call method.
// No dependencies. Run: node server.js
// Personal details live in environment variables, never in this file.

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const env = (k) => process.env[k] || "";

// ---------- What the AI can say ----------
// Said one character at a time ("6, 1, 7, ..."), ignoring dashes, spaces, and brackets
const spell = (s = "") => s.replace(/[^A-Za-z0-9]/g, "").toUpperCase().split("").join(", ");
// Looks like an ID or a number ("4488-12", "XDH123456", "(617) 555-0142"), not words ("210 Main St")
function idLike(s) {
  const c = s.replace(/[\s()-]/g, ""), digits = (c.match(/\d/g) || []).length;
  return /^[A-Za-z0-9]+$/.test(c) && digits >= 4 && digits >= c.length - digits;
}

// ---------- Dates and spelling ----------
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th");
// A date as YYYY-MM-DD, read strictly (a 4-digit year, a real day; no guessing, no Feb 30 -> Mar 2): as picked in
// the app, "March 4th, 2005", "4 March 2005", or "3/4/2005". "" if it isn't one. (Not Date.parse: browsers disagree.)
const monthOf = (w) => { const x = w.toLowerCase().replace(/\.$/, ""); return x.length >= 3 ? MONTH_NAMES.findIndex((m) => m.toLowerCase().startsWith(x)) + 1 : 0; };
function isoDate(s) {
  const t = String(s || "").trim(), p = (n) => String(n).padStart(2, "0");
  let y, mo, d, m;
  if ((m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/))) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = t.match(/^([a-z]+\.?)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i))) [y, mo, d] = [+m[3], monthOf(m[1]), +m[2]];
  else if ((m = t.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]+\.?),?\s+(\d{4})$/i))) [y, mo, d] = [+m[3], monthOf(m[2]), +m[1]];
  else if ((m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) [y, mo, d] = [+m[3], +m[1], +m[2]];
  else return "";
  return mo >= 1 && mo <= 12 && d >= 1 && d <= new Date(y, mo, 0).getDate() ? `${y}-${p(mo)}-${p(d)}` : "";
}
// A picked date said naturally ("March 4th, 2005"); anything else (or a date that doesn't exist) as written
const sayDate = (s) => {
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) && isoDate(s);
  return iso ? `${MONTH_NAMES[+iso.slice(5, 7) - 1]} ${ordinal(+iso.slice(8))}, ${iso.slice(0, 4)}` : s;
};
// A date as digits to spell ("03/04/2005"), or as written if it isn't one
const dateDigits = (s) => { const iso = isoDate(s); if (!iso) return s; const [y, m, d] = iso.split("-"); return `${m}/${d}/${y}`; };
// Spelled out: "Bar Lee" -> "B, A, R. L, E, E" (letters and digits one by one, a pause between words, symbols said)
// Any alphabet (José, Zoë, Hebrew), and apostrophes said, since they matter in names on records
const SAY_CHAR = { "@": "at", ".": "dot", "-": "dash", "_": "underscore", "+": "plus", "/": "slash", "&": "and", "#": "number", "'": "apostrophe", "’": "apostrophe" };
const spellOut = (s) => String(s || "").normalize("NFC").trim().split(/\s+/)
  .map((w) => [...w].map((ch) => (/[\p{L}\p{N}]/u.test(ch) ? ch.toLocaleUpperCase() : SAY_CHAR[ch] || "")).filter(Boolean).join(", "))
  .filter(Boolean).join(". ");

// Your details: edited in the app (My Details, saved on your phone and sent with each Give).
// The P_* environment variables are the fallback for anything you haven't filled in there.
const DETAILS = {
  name: "P_NAME", dob: "P_DOB", phone: "P_PHONE", address: "P_ADDRESS", insurer: "P_INSURER", memberId: "P_MEMBER_ID", email: "P_EMAIL",
  groupNumber: "P_GROUP_NUMBER", holderName: "P_HOLDER_NAME", holderDob: "P_HOLDER_DOB", pharmacy: "P_PHARMACY",
};
function detailsFrom(sent) {
  const out = {};
  for (const [k, envName] of Object.entries(DETAILS)) {
    // What the app sends is yours, even empty (you cleared it); the server's P_* only for what it never sent
    out[k] = sent && typeof sent[k] === "string" ? sent[k].trim().slice(0, 200) : env(envName);
  }
  return out;
}

// needs: the details a field can't be said without. line: how it's said; parts: what's spelled when asked to.
// Listed in the order the old fields/custom API says them.
const FIELDS = {
  name: { label: "Name", needs: ["name"], line: (d) => `Name: ${d.name}.`, parts: (d) => [["Name", d.name]] },
  dob: { label: "Date of birth", needs: ["dob"], line: (d) => `Date of birth: ${sayDate(d.dob)}.`, parts: (d) => [["Date of birth", dateDigits(d.dob)]] },
  phone: { label: "Phone number", needs: ["phone"], line: (d) => `Phone number: ${spell(d.phone)}.`, parts: (d) => [["Phone number", d.phone]] },
  address: { label: "Address", needs: ["address"], line: (d) => `Address: ${d.address}.`, parts: (d) => [["Address", d.address]] },
  insurance: {
    label: "Member ID",
    needs: ["memberId"],
    line: (d) => (d.insurer ? `Insurance: ${d.insurer}. ` : "") + `Member ID: ${spell(d.memberId)}.`,
    parts: (d) => [["Insurance", d.insurer], ["Member ID", d.memberId]],
  },
  group: { label: "Group number", needs: ["groupNumber"], line: (d) => `Group number: ${spell(d.groupNumber)}.`, parts: (d) => [["Group number", d.groupNumber]] },
  holder: {
    label: "Policy holder",
    needs: ["holderName", "holderDob"],
    line: (d) => `Policy holder: ${d.holderName}, date of birth ${sayDate(d.holderDob)}.`,
    parts: (d) => [["Policy holder", d.holderName], ["Their date of birth", dateDigits(d.holderDob)]],
  },
  email: { label: "Email", needs: ["email"], line: (d) => `Email: ${d.email}.`, parts: (d) => [["Email", d.email]] },
  pharmacy: { label: "Pharmacy", needs: ["pharmacy"], line: (d) => `Pharmacy: ${d.pharmacy}.`, parts: (d) => [["Pharmacy", d.pharmacy]] },
};

// The caller's first name: from what the app sent, else the server's P_NAME
const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || "";
const nameFrom = (details) => firstName(detailsFrom(details).name);

const EXTRAS = {
  intro: (n) => n
    ? `Hi, I'm an AI assistant for ${n}, who is on the line. I can share ${n}'s details when you need them.`
    : "Hi, I'm an AI assistant for the caller, who is on the line. I can share their details when you need them.",
  hold: (n) => (n ? `One moment please, ${n} will be right with you.` : "One moment, please."),
  bar: (n) => (n ? `${n} will answer that one.` : "The caller will answer that one."),
  repeat: () => "Sorry, could you repeat that?",
};

// Played to everyone on a one-tap call as soon as the provider joins
const disclosure = (n) =>
  n ? `This call includes an AI assistant for ${n} and is being transcribed.` : "This call includes an AI assistant and is being transcribed.";

// ---------- What it listens for ----------
const PATTERNS = {
  dob: /date of birth|birth ?date|\bd\.?o\.?b\b|birthday|when were you born/i,
  // "the name of the pharmacy" (or of the patient's mother) isn't yours; "the last name of the patient" is
  name: /\b(your|the patient'?s?|full|first|last) name\b(?! of (the|your) (?!(patient|account ?holder|card ?holder|guarantor|insured)\b(?!')))|who am i speaking|spell (your|the)( last| first)? name\b(?! of (the|your) (?!(patient|account ?holder|card ?holder|guarantor|insured)\b(?!')))|name on the (account|policy)/i,
  phone: /phone number|call ?back number|best number|number (to reach|we can reach)|cell number/i,
  address: /\baddress\b|zip ?code|postal code|where do you live/i,
  insurance: /insurance|member (id|number)|subscriber (id|number|#)|policy (number|id)|insurance carrier|plan id/i,
  group: /group (number|#|no\b|id)/i,
  holder: /policy ?holder|subscriber(?! ?(id|number|#))|primary (insured|member)|insured'?s? (name|date)|whose name is the (policy|plan)/i,
  email: /e-?mail/i,
  // Not just "pharmacy": "Thank you for calling CVS Pharmacy" isn't a question
  pharmacy: /(which|what|your|preferred) pharmacy|pharmacy (do|would|should|you)|name of (the|your) pharmacy|where should we send (it|the prescription)/i,
  // Not FIELDS (the server can't say them alone): the app answers these with the provider's details
  reference: /(reference|confirmation|case|ticket) (number|#|no\b|id)|reference from|claim number/i,
  account: /account (number|#|id)|patient (id|number|#)|medical record (number|#|no\b)|\bmrn\b|chart number/i,
  // "Can you spell that?": spell what was just said (or what they name in the same breath)
  spell: /\b(can|could|would) you (please )?spell|\bspell (that|it|this|them|those|your|the)\b|\bhow do you spell\b|\bspelling\b|\bhow('s| is| was) (that|it) spelled\b/i,
};
const NOT_ASKING_SPELL = /\b(let me|i('ll| will| can)|i'm going to) spell\b|\bi'm spelling\b/i; // the rep spelling something
// "Your reference number is R-44718" is being told one, not asked: these two count only as questions
const ASKING = /\?|\b(do you have|what('?s| is| was)|can (i|you) (get|have|give)|could (i|you) (get|have|give)|may i (have|get)|i('ll| will)? need|provide|give me|tell me)\b/i;
// ...and offering one for this call isn't asking for the last one
const OFFER = /\b(would you like|do you want|let me (give|provide)|i('ll| will| can)( need to)? (give|provide)|(can|could|may) i (get|have) (a|another|one)\b)|\bfor (this|today'?s|the|our) call\b/i;
const SENSITIVE = /social security|\bssn\b|last four|password|\bpin\b|security question|mother'?s maiden/i;

// ---------- Live state (one user) ----------
let state = {
  vapiCallId: null,
  controlUrl: null,
  live: false,
  lastHeard: "",
  suggest: [],
  suggestAt: 0,
  sensitiveAt: 0,
  call: null, // one-tap call: { room, provider, number, autoAi, meSid, hospitalSid, aiSid, disclosed, providerDone,
  //                               connectedAt, doneAt (call timer), conferenceSid, noticeAt, status }
  lastProvider: "",
  myFirst: "", // the caller's first name, as last sent by the app (so a recap doesn't list you as the rep)
  recaps: [], // recent recaps, the phone saves them for good
  recent: [], // one-tap calls just over, kept for AI reports still on their way (newest first, up to 3)
  transcript: [], // the current Vapi call, line by line: { n, who: "call" | "ai", text }
  phase: null, // what's happening on the call: phone menu, on hold, a person (set from PHASE0 below)
};
let lineN = 0; // numbers transcript lines across calls, so the app can ask for just the new ones

// The AI of a one-tap call that's over: its late lines must not count toward the next call
function forgetAi() {
  if (state.vapiCallId) remember(vapiEnded, () => vapiEnded.add(state.vapiCallId));
  state.vapiCallId = null; state.controlUrl = null; state.live = false;
}

function resetVapi(callId, controlUrl) {
  // A re-added AI on a one-tap call keeps the menu choices and who you've talked to, but not "on hold":
  // it doesn't know what happened while it was off. A merged call starts fresh.
  const p = state.phase;
  state = { ...state, vapiCallId: callId, controlUrl, live: true, suggest: [], lastHeard: "", transcript: [],
    phase: state.call ? { ...p, kind: p.person ? "person" : "", since: p.person ? Date.now() : 0 } : PHASE0() };
}

// Per Vapi call: who it was with (noted when the call starts, since its recap arrives after it ends)
// and whether it has ended (so a late message from it can't make it the live call again)
const vapiProvider = new Map();
const vapiEnded = new Set();
function remember(collection, add) {
  add();
  if (collection.size > 50) collection.delete(collection.keys().next().value);
}

function handleTranscript(text) {
  state.lastHeard = text;
  if (SENSITIVE.test(text)) state.sensitiveAt = Date.now();
  const line = text.replace(/\s+/g, " ").slice(0, 500); // what's matched stays short, whatever arrives
  // In the order they were asked: "member ID and your date of birth" -> member ID first
  const found = Object.keys(PATTERNS).filter((k) => PATTERNS[k].test(line) &&
    !((k === "reference" || k === "account") && (!ASKING.test(line) || OFFER.test(line) || extractRefs(line).length)) &&
    !(k === "spell" && NOT_ASKING_SPELL.test(line)))
    .sort((a, b) => line.search(PATTERNS[a]) - line.search(PATTERNS[b]));
  if (found.length) {
    // A new question that isn't about spelling isn't spelled because the last one was
    const recent = (Date.now() - state.suggestAt < 20000 ? state.suggest : []).filter((k) => k !== "spell" || found.includes("spell"));
    state.suggest = [...new Set([...recent, ...found])];
    state.suggestAt = Date.now();
  }
  handlePhase(line, found.length > 0);
}

// ---------- What's happening on the call: phone menu, on hold, a person ----------
// Guessed from what the AI hears, so it only works while the AI is on the call.
const PHASE0 = () => ({ kind: "", since: 0, rep: "", menu: [], person: false }); // person: someone's talked on this call
state.phase = PHASE0();
const KEY_WORDS = { zero: "0", oh: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", star: "*", pound: "#", hash: "#" };
const KEY = "(\\d|zero|oh|one|two|three|four|five|six|seven|eight|nine|star|pound|hash)\\b";
// "For claims, press 2" / "If you are a member, press 1" / "For billing, say billing or press 3" /
// "Press 4 for pharmacy questions" (the choice stops at the next "press": "press 1 for claims press 2 for…")
const MENU_BEFORE = new RegExp(`\\b(?:for|to|if you(?:'re| are)?)\\s+([^,.;:?!]{2,60}?),?\\s+(?:say\\s+[^,.;:?!]{1,30}?,?\\s+or\\s+)?(?:please\\s+)?press\\s+${KEY}`, "gi");
const MENU_AFTER = new RegExp(`\\bpress\\s+${KEY}\\s+(?:for|to|if you(?:'re| are)?)\\s+((?:(?!\\bpress\\b)[^,.;:?!]){2,60})`, "gi");
const PRESS = new RegExp(`\\bpress\\s+${KEY}`, "i");
// Queue messages only: "the next available appointment" or "the wait time is short" from a person isn't hold
const HOLD = /please (continue to )?hold|stay on the line|remain on the line|your call is (very )?important|all (of )?(our )?(agents|representatives|associates|team members) are|next available (agent|representative|associate|team member|specialist|nurse)|in the order (it was|they were|calls are) received|(estimated|current|approximate) wait time|wait time is (approximately|about|currently|estimated)/i;
const HELP = /how (can|may) i (help|assist)|what can i (do|help you with)/i;
const SPEAKING = /\b[A-Z][a-z]+ speaking\b/; // "Sarah speaking" (not "you're speaking with")
const LANGUAGE_SPEAKING = /\b(spanish|english|portuguese|french|chinese|mandarin|cantonese|vietnamese|haitian|creole|russian|arabic|korean) speaking\b/i;
// A queue's "press 1 to have us call you back" or "to leave a message" is still a queue
const QUEUE_OFFER = /call(ed)? (you )?back|callback|leave (a|us a) (message|voicemail)|voicemail|place in (line|the queue)/i;
const NOT_NAMES = new Set(["the", "a", "an", "your", "our", "my", "not", "just", "going", "calling", "regarding", "about", "in", "on", "for", "to", "being", "still", "also", "actually", "really", "so", "it", "we", "me",
  "dr", "doctor", "nurse", "mr", "mrs", "ms", "miss", "correct", "right", "yes", "no", "she", "he", "they"]);

// "speak with a representative" -> "Representative"
function menuLabel(raw) {
  let t = raw.trim()
    .replace(/^(speak|talk) (with|to)\s+/i, "")
    .replace(/^(reach|hear|check( on)?|get|make|request|schedule|ask about|report|have)\s+/i, "")
    .replace(/^(a|an|the|our|your)\s+/i, "");
  if (!t) return "";
  if (t.length > 24) t = t.slice(0, 24).replace(/\s+\S*$/, "") + "…";
  return t[0].toUpperCase() + t.slice(1);
}
// The choices in one line, in the order they were said, one per key
function menuOptions(text) {
  const key = (k) => KEY_WORDS[k.toLowerCase()] || k;
  const after = [...text.matchAll(MENU_AFTER)].map((m) => ({ at: m.index, end: m.index + m[0].length, digit: key(m[1]), label: menuLabel(m[2]) }));
  // In "press 1 for claims, press 2 for billing", "for claims, press 2" isn't a choice: it's inside "press 1 for claims"
  const before = [...text.matchAll(MENU_BEFORE)].map((m) => ({ at: m.index, digit: key(m[2]), label: menuLabel(m[1]) }))
    .filter((o) => !after.some((a) => o.at >= a.at && o.at < a.end));
  const out = [];
  for (const o of [...before, ...after].sort((a, b) => a.at - b.at)) {
    if (o.label && !out.some((x) => x.digit === o.digit)) out.push({ digit: o.digit, label: o.label });
  }
  return out;
}
// A rep saying their name ("this is Maria"), but not you, the provider ("this is Blue Cross"), a title, or a
// filler word. Names are capitalized in transcripts ("this is correct" isn't one). sure: they said "my name is".
function repName(text, provider = "") {
  const own = [state.myFirst, firstName(env("P_NAME"))].map((s) => s.toLowerCase()).filter(Boolean);
  const theirs = String(provider).toLowerCase().split(/\W+/);
  for (const m of String(text).matchAll(/(my name is|this is|you're speaking with|you are speaking with)\s+([A-Za-z]+)/gi)) {
    const w = m[2].toLowerCase();
    if (/^[A-Z]/.test(m[2]) && !NOT_NAMES.has(w) && !own.includes(w) && !theirs.includes(w)) {
      return { name: w[0].toUpperCase() + w.slice(1), sure: !/^this is$/i.test(m[1]) };
    }
  }
  return { name: "", sure: false };
}
function handlePhase(raw, askedDetail) {
  const text = raw.replace(/\s+/g, " ").slice(0, 500); // what's matched stays short, whatever arrives
  const p = state.phase;
  const set = (kind) => { if (p.kind !== kind) { p.kind = kind; p.since = Date.now(); } };
  const opts = menuOptions(text);
  if (opts.length) p.menu = [...opts, ...p.menu.filter((o) => !opts.some((x) => x.digit === o.digit))].slice(0, 8);
  const rep = repName(text, state.call?.provider || state.lastProvider);
  // "Please enter or say your date of birth" is a phone menu asking, not a person
  const isMenu = PRESS.test(text) || /\benter\b|using your keypad/i.test(text);
  const hold = HOLD.test(text);
  if (!hold) p.otherAt = Date.now(); // something besides a queue message: the AI doesn't step off right after it
  const speaking = SPEAKING.test(text) && !isMenu && !LANGUAGE_SPEAKING.test(text); // not "For Spanish speaking callers, press 2"
  if (rep.name || HELP.test(text) || speaking || (askedDetail && !isMenu && ASKING.test(text))) {
    set("person");
    p.person = true;
    if (rep.name && (rep.sure || !p.rep)) p.rep = rep.name; // a "this is…" guess doesn't replace a name they gave
    p.menu = [];
  } else if (PRESS.test(text) && !(hold && QUEUE_OFFER.test(text))) set("menu"); // "press 2… or stay on the line" is a menu
  else if (hold) set("hold");
  // Someone was already talking: anything that isn't a queue message or a menu means they're back
  else if (p.person && !isMenu) set("person");
}

// Reference numbers and the rep's name heard so far on this call (for the call-ended screen). On a one-tap
// call, only lines since it started: the last call's transcript stays until this call's AI joins.
let heardCache = { key: "", value: { refs: [], rep: "" } };
function heard() {
  const from = state.call?.fromLine ?? 0;
  const key = `${from}:${state.transcript.at(-1)?.n ?? 0}`;
  if (heardCache.key !== key) {
    const text = state.transcript.filter((l) => l.who === "call" && l.n > from).map((l) => l.text).join("\n");
    heardCache = { key, value: { refs: extractRefs(text), rep: repName(text, state.call?.provider || state.lastProvider).name } };
  }
  return heardCache.value;
}

// ---------- Recap extraction ----------
const MONTHS = "jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?";
const DAYS = "monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today|next week";

// Reference numbers heard, the newest first (on a call back, the old one is often read out before the new one)
function extractRefs(text) {
  const refs = new Set();
  // Each optional part carries its own spaces, so a run of spaces can't make this slow
  // "...reference number for today's call is HH-48213": a short "for/on this call" can sit before "is"
  const refRe = /(reference|confirmation|claim|case|authorization|auth|ticket)(?:\s*(?:number|#|no\.?|id))?(?:\s+(?:for|on)\s+(?:today['\u2019]?s|this|your|the)\s+(?:call|records?|visit))?(?:\s*(?:is|was|:))?\s*([A-Z0-9][A-Z0-9-]{3,19})/gi;
  let m;
  while ((m = refRe.exec(text))) if (/\d/.test(m[2])) { refs.delete(m[2].toUpperCase()); refs.add(m[2].toUpperCase()); }
  return [...refs].reverse().slice(0, 5);
}

function extractRecap(text, provider = "") {
  text = String(text).replace(/\b(Dr|Mr|Mrs|Ms)\./g, "$1").split("\n").map((l) => l.slice(0, 500)).join("\n");
  const refs = extractRefs(text);
  const rep = repName(text, provider).name;
  let m;

  const times = [];
  // A day, a month, a time, a date, or a wait ("in 7 to 10 business days")
  const WAIT = "\\d{1,2}(\\s*(to|-|or)\\s*\\d{1,2})?\\s+(business |working )?(days?|weeks?)";
  const timeRe = new RegExp(`[^.?!\\n]*\\b(${DAYS}|${MONTHS}|\\d{1,2}(:\\d{2})?\\s*(am|pm|a\\.m\\.|p\\.m\\.)|\\d{1,2}/\\d{1,2}|${WAIT})\\b[^.?!\\n]*`, "gi");
  while ((m = timeRe.exec(text)) && times.length < 5) {
    if (/^\s*(AI|Assistant|Bot):/i.test(m[0])) continue; // skip our own AI's lines
    const s = m[0].replace(/^\s*(User|Customer):\s*/i, "").trim();
    if (/date of birth|birthday/i.test(s)) continue;
    if (/\b(every|once|twice|\d+ times)\b/i.test(s)) continue; // how often, not when
    if (!new RegExp(`\\d|tomorrow|next week|(mon|tues|wednes|thurs|fri|satur|sun)day|\\b(${MONTHS})\\b`, "i").test(s)) continue; // just "today"
    if (s.length > 8) times.push(s.slice(0, 120));
  }
  return { refs, rep, times };
}

// ---------- Recaps ----------
function recapFrom({ id, provider, providerId, at, seconds, summary, transcript }) {
  return {
    id, provider, at,
    ...(providerId ? { providerId } : {}),
    minutes: Math.round(((seconds || 0) / 60) * 10) / 10,
    summary: typeof summary === "string" ? summary : "",
    ...extractRecap(transcript || "", provider),
  };
}
function addRecap(r) {
  if (state.recaps.some((x) => x.id === r.id)) return;
  state.recaps = [...state.recaps, r].sort((a, b) => a.at - b.at).slice(-10);
}
// A one-tap call's AI can leave and come back (on hold, or you tapped AI): each time Vapi sends a report. They're
// kept with the call and made into one recap when it's over, with the AI's minutes and about what it cost.
const callOver = (c) => Boolean(c.over || c.providerDone);
// The call is over on your side (you hung up, your phone's line ended, or a new call replaced it): its AI time
// stops, and it's kept a while for reports still on their way
function finishCall(c) {
  if (c.over) return;
  c.over = true;
  if (c.connectedAt && !c.doneAt) c.doneAt = Date.now();
  if (!c.endedAt) c.endedAt = Date.now();
  aiStopped(c);
  state.recent = [c, ...state.recent.filter((x) => x !== c)];
  for (const old of state.recent.splice(3)) flushRecap(old); // long over: what there is
  tryFlush(c);
}
// The recap once the call's over and a report has come for each time the AI was on it
function tryFlush(c) {
  if (!callOver(c)) return;
  const have = new Set((c.recapParts || []).map((p) => p.id));
  if ([...(c.vapiIds || [])].every((id) => have.has(id))) flushRecap(c);
}
function flushRecap(c) {
  const parts = c.recapParts || [];
  if (!parts.length) return;
  c.recapParts = []; c.flushed = true;
  const last = parts.at(-1), later = [...parts].reverse(); // the newest reference first
  const minutes = c.connectedAt ? Math.round((callSecondsOf(c) / 60) * 10) / 10 : parts.reduce((n, p) => n + (p.minutes || 0), 0);
  addRecap({
    ...parts[0], at: last.at, minutes,
    summary: parts.map((p) => p.summary).filter(Boolean).join(" "),
    refs: [...new Set(later.flatMap((p) => p.refs || []))],
    times: [...new Set(later.flatMap((p) => p.times || []))],
    rep: later.find((p) => p.rep)?.rep || "",
    ai: Math.round((aiSecondsOf(c) / 60) * 10) / 10, cost: costOf(c),
    partIds: parts.map((p) => p.id), // the phone marks them all seen: a restart's rebuild doesn't bring parts back
  });
}

// Render's free plan sleeps and restarts, which empties the recaps above. On the first check-in after a
// start, rebuild the last week's from Vapi's call history (at most one try a minute until it works).
// The phone skips recaps it has already seen, so one you deleted never comes back.
let recapsRebuilt = false, recapsTriedAt = 0;
async function rebuildRecaps() {
  if (recapsRebuilt || Date.now() - recapsTriedAt < 60 * 1000 || !env("VAPI_API_KEY") || !env("ASSISTANT_ID")) return;
  recapsTriedAt = Date.now();
  const calls = await vapiCalls(10);
  if (!calls) return;
  recapsRebuilt = true;
  const weekAgo = Date.now() - 7 * 86400000;
  for (const c of calls) {
    const end = Date.parse(c.endedAt || ""), start = Date.parse(c.startedAt || "");
    if (c.status !== "ended" || !c.id || !(end > weekAgo) || strangerCall(c)) continue;
    addRecap(recapFrom({
      id: String(c.id), provider: typeof c.name === "string" && c.name ? c.name : "Phone call", at: end,
      seconds: start ? (end - start) / 1000 : 0, summary: c.analysis?.summary, transcript: c.artifact?.transcript || c.transcript,
    }));
  }
}

// ---------- Vapi helpers ----------
const vapiApi = (p, opts = {}) =>
  fetch(`${env("VAPI_API_BASE") || "https://api.vapi.ai"}${p}`, {
    signal: AbortSignal.timeout(8000), // a slow Vapi doesn't leave Say waiting
    ...opts,
    headers: { Authorization: `Bearer ${env("VAPI_API_KEY")}`, "content-type": "application/json" },
  });

// Recent calls to this assistant, newest first; null if Vapi can't be reached
async function vapiCalls(limit = 10) {
  const r = await vapiApi(`/call?assistantId=${encodeURIComponent(env("ASSISTANT_ID"))}&limit=${limit}`).catch(() => null);
  if (!r || !r.ok) return null;
  const data = await r.json().catch(() => null);
  return Array.isArray(data) ? data : Array.isArray(data?.results) ? data.results : null;
}

async function findLiveVapiCall() {
  const calls = await vapiCalls(10);
  return (calls || []).find((c) => c.status === "in-progress" && c.monitor?.controlUrl && !strangerCall(c)) || null;
}

// The AI's calls come from our Twilio number (one-tap) or your cell (merged). Someone else who calls your Vapi number
// (or a robocall) isn't followed: what they say doesn't show, it's no recap, and nothing is said into their call.
// (Only once MY_PHONE is set: before that, there's nothing to tell them apart by. A call with no number, a hidden
// one, or one that isn't a plain phone number is followed as before.)
const strangersLogged = new Set();
function strangerCall(call) {
  if (!env("MY_PHONE")) return false;
  const from = String(call?.customer?.number || "").replace(/[\s().-]/g, "");
  if (!/^\+\d{8,15}$/.test(from)) return false;
  if ([env("TWILIO_NUMBER"), env("MY_PHONE"), env("P_PHONE")].map(normalizeNumber).includes(normalizeNumber(from))) return false;
  if (call.id && !strangersLogged.has(call.id)) { // so your own call wrongly taken for a stranger's would show in the log
    remember(strangersLogged, () => strangersLogged.add(call.id));
    console.warn(`Ignored a call to your Vapi number from a number ending in ${from.slice(-4)} (not TWILIO_NUMBER or MY_PHONE).`);
  }
  return true;
}

// A webhook only names a call. Before anything is said into one, Vapi's API (asked with your key, so it only knows
// your account's calls) has to say it's going and isn't a stranger's, and what's said goes to the control URL Vapi
// gives, never one a webhook sent. With no API key to ask, only a Vapi address is used.
const controlUrls = new Map(); // Vapi call id -> its control URL, on its way ("" if nothing is to be said into it)
const vapiAddress = (u) => { try { const x = new URL(u); return x.protocol === "https:" && /(^|\.)vapi\.ai$/i.test(x.hostname); } catch { return false; } };
function controlUrlOf(id, named = "") {
  id = String(id);
  if (!controlUrls.has(id)) {
    // Not kept when it's "": asked again next time (Vapi may just not have answered)
    const look = lookUpControlUrl(id, named)
      .catch((e) => { console.warn(`Couldn't reach Vapi to confirm call ${id} (${e.message}): nothing is said into it until it does.`); return ""; })
      .then((u) => { if (!u) controlUrls.delete(id); return u; });
    remember(controlUrls, () => controlUrls.set(id, look));
  }
  return controlUrls.get(id);
}
async function lookUpControlUrl(id, named) {
  if (!env("VAPI_API_KEY")) return vapiAddress(named) ? named : "";
  const r = await vapiApi(`/call/${encodeURIComponent(id)}`);
  if (!r.ok) {
    console.warn(`Vapi didn't confirm call ${id} (HTTP ${r.status}): nothing is said into it.${r.status === 401 ? " Check VAPI_API_KEY." : ""}`);
    return "";
  }
  const c = await r.json();
  if (c.status === "ended" || strangerCall(c)) return "";
  if (typeof c.monitor?.controlUrl !== "string") console.warn(`Vapi gave no control URL for call ${id}: is the assistant's monitoring (control) on?`);
  return typeof c.monitor?.controlUrl === "string" ? c.monitor.controlUrl : "";
}

// Put the provider's name on the call in Vapi, so a recap rebuilt after a restart knows who it was with
function nameVapiCall(id, name) {
  if (!env("VAPI_API_KEY")) return;
  vapiApi(`/call/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ name }) }).catch(() => {});
}

async function say(content) {
  // The call the webhooks follow, once Vapi's API says it's ours to speak into
  if (!state.controlUrl && state.live && state.vapiCallId && !vapiEnded.has(state.vapiCallId)) {
    const id = state.vapiCallId, url = await controlUrlOf(id);
    if (url && state.vapiCallId === id) state.controlUrl = url;
  }
  if (!state.controlUrl) {
    const call = await findLiveVapiCall(); // from Vapi's API: on your account, and not a stranger's
    if (!call) throw new Error("The AI isn't on the call yet. Tap AI or merge it in.");
    if (call.id === state.vapiCallId) Object.assign(state, { controlUrl: call.monitor.controlUrl, live: true }); // the same call: what was heard stays
    else resetVapi(call.id, call.monitor.controlUrl);
  }
  const r = await fetch(state.controlUrl, {
    signal: AbortSignal.timeout(10000),
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "say", content, endCallAfterSpoken: false }),
  }).catch(() => null);
  if (!r || !r.ok) {
    controlUrls.delete(String(state.vapiCallId));
    state.controlUrl = null;
    throw new Error("The AI couldn't speak. Is it still on the call?");
  }
}

// ---------- Twilio helpers (plain REST, no SDK) ----------
// What one-tap calling still needs, by setting name (the app shows them, so you know what to fix on Render).
// WEBHOOK_TOKEN too: without it, Twilio's callbacks can't get in. A number that isn't one counts as missing.
const ONE_TAP = ["TWILIO_SID", "TWILIO_TOKEN", "TWILIO_NUMBER", "MY_PHONE", "PUBLIC_URL", "WEBHOOK_TOKEN"];
const oneTapMissing = () => ONE_TAP.filter((k) => !env(k) || (/NUMBER|PHONE/.test(k) && !normalizeNumber(env(k))));
const twilioReady = () => oneTapMissing().length === 0;

async function tw(p, params) {
  const body = new URLSearchParams();
  for (const [k, v] of params) body.append(k, v);
  const r = await fetch(`${env("TWILIO_API_BASE") || "https://api.twilio.com"}/2010-04-01/Accounts/${env("TWILIO_SID")}${p}`, {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(`${env("TWILIO_SID")}:${env("TWILIO_TOKEN")}`).toString("base64"),
      "content-type": "application/x-www-form-urlencoded",
    },
    body,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.message || `Twilio error ${r.status}`), { code: data.code }); // code: Twilio's error number
  return data;
}

// The token encoded all the way (encodeURIComponent leaves !'()* as they are), so the URL Twilio signs and the one
// it sends can't differ
const urlEnc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const hook = (p, extra = "") => `${env("PUBLIC_URL").replace(/\/$/, "")}${p}?t=${urlEnc(env("WEBHOOK_TOKEN"))}${extra}`;
// Twilio callbacks carry the call's room, so a late callback from an earlier call can't touch the current one
const roomHook = (p, room, extra = "") => hook(p, `&room=${room}${extra}`);
const xmlEsc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]));

// Twilio signs every callback with your auth token (X-Twilio-Signature: an HMAC of the URL it called, then each
// field's name and value, sorted by name). Checked on top of the ?t= token, so a callback URL that leaks (say, from
// a log) isn't enough to fake one.
function twilioSignature(url, form) {
  let s = url;
  for (const k of [...new Set(form.keys())].sort()) for (const v of [...new Set(form.getAll(k))].sort()) s += k + v;
  return crypto.createHmac("sha1", env("TWILIO_TOKEN")).update(s, "utf8").digest("base64");
}
let signatureWarnedAt = 0;
function fromTwilio(req, form) {
  const given = String(req.headers["x-twilio-signature"] || "");
  const base = env("PUBLIC_URL").replace(/\/$/, "");
  // The URL as we gave it to Twilio (see hook); like Twilio's own check, with or without :443
  const urls = new Set([base, base.replace(/^(https:\/\/[^/:]+)(:443)?$/i, "$1:443"), base.replace(/:443$/, "")].map((b) => b + req.url));
  if (given && env("TWILIO_TOKEN") && [...urls].some((u) => crypto.timingSafeEqual(sha(twilioSignature(u, form)), sha(given)))) return true;
  // The right token but not Twilio's signature: most likely TWILIO_TOKEN or PUBLIC_URL is off, so say so (once a minute)
  if (Date.now() - signatureWarnedAt > 60 * 1000) {
    signatureWarnedAt = Date.now();
    console.warn(`Refused a Twilio callback to ${new URL(req.url, "http://x").pathname}: its signature doesn't match. ` +
      "Check that TWILIO_TOKEN is your Twilio Auth Token and PUBLIC_URL is exactly your app's address.");
  }
  return false;
}

// A call to a number you dialed is named by the number: your phone reads it digit by digit ("6 1 7, 5 5 5, 0 1 8 8")
function spokenName(name) {
  const s = String(name || ""), d = s.replace(/\D/g, "");
  if (/\p{L}/u.test(s) || !d) return s;
  const us = d.length === 10 ? d : d.length === 11 && d[0] === "1" ? d.slice(1) : "";
  return us ? [us.slice(0, 3), us.slice(3, 6), us.slice(6)].map((g) => g.split("").join(" ")).join(", ") : d.split("").join(" ");
}

function conferenceTwiml(room, { endOnExit = false, say: sayText = "", playDigits = "" } = {}) {
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Response>` +
    (sayText ? `<Say>${xmlEsc(sayText)}</Say>` : "") +
    (playDigits ? `<Play digits="${playDigits}"/>` : "") +
    `<Dial><Conference beep="false" waitUrl="" startConferenceOnEnter="true" endConferenceOnExit="${endOnExit}"` +
    ` statusCallback="${xmlEsc(roomHook("/twilio/conference", room))}" statusCallbackEvent="join">${room}</Conference></Dial>` +
    `</Response>`
  );
}

// Your phone picked up: make sure it's you, not your voicemail, before dialing the provider
function confirmTwiml(c) {
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Response>` +
    `<Gather numDigits="1" timeout="10" action="${xmlEsc(roomHook("/twilio/connect", c.room))}" method="POST">` +
    `<Say>Press 1 to connect to ${xmlEsc(spokenName(c.provider))}.</Say></Gather>` +
    `<Say>No key pressed. Goodbye.</Say><Hangup/></Response>`
  );
}

function normalizeNumber(raw = "") {
  const s = String(raw).trim();
  const d = s.replace(/\D/g, "");
  if (s.startsWith("+") && d.length >= 8) return "+" + d;
  if (d.length === 10) return "+1" + d;
  if (d.length === 11 && d.startsWith("1")) return "+" + d;
  return null;
}

const LEG_DONE = ["completed", "busy", "no-answer", "failed", "canceled"];
// What the app shows when the provider's leg ends (statuses never repeat the provider's name)
const LEG_DONE_STATUS = { completed: "They hung up", busy: "Line busy", "no-answer": "No answer", failed: "Couldn't connect", canceled: "Canceled" };
// ...and what your phone hears before it hangs up too
const LEG_DONE_SAY = { completed: "They hung up.", busy: "The line is busy.", "no-answer": "No one answered.", failed: "The call couldn't connect.", canceled: "The call couldn't connect." };

// Twilio error 21210: it won't call from a number that isn't yours or verified there (offices see your cell)
const UNVERIFIED_STATUS = "Couldn't dial. Twilio won't show your number until you verify it: Phone Numbers → Verified Caller IDs";

async function endTwilioCall(sid) {
  if (!sid || sid === "pending") return;
  await tw(`/Calls/${sid}.json`, [["Status", "completed"]]).catch(() => {});
}

// ---------- Saving AI minutes ----------
// The AI costs about 10 cents a minute on top of the call's 4 (Vapi, its transcriber, and its own phone line).
// On hold it only hears music, so after HOLD_PAUSE_MS of hold it steps off; you tap when someone picks up.
// And no call keeps it longer than AI_CAP_MS unless you add it back.
const HOLD_PAUSE_MS = 20 * 1000;
const AI_CAP_MS = 60 * 60 * 1000;
const COST_PER_MIN = { call: 0.04, ai: 0.10 }; // estimates, for "about $1.70"
const aiSecondsOf = (c) => Math.floor(((c.aiMs || 0) + (c.aiFrom ? Date.now() - c.aiFrom : 0)) / 1000);
const callSecondsOf = (c) => (c.connectedAt ? Math.floor(((c.doneAt || Date.now()) - c.connectedAt) / 1000) : 0);
const costOf = (c) => Math.round(((callSecondsOf(c) / 60) * COST_PER_MIN.call + (aiSecondsOf(c) / 60) * COST_PER_MIN.ai) * 100) / 100;
function aiStopped(c) { if (c.aiFrom) { c.aiMs = (c.aiMs || 0) + Date.now() - c.aiFrom; c.aiFrom = null; } }
// Take the AI off the call, and say why ("hold" or "cap")
function pauseAi(c, why) {
  aiStopped(c);
  const sid = c.aiSid;
  c.aiSid = null; c.aiPaused = why;
  // Hung up again until Twilio says it's gone, so a failed hang-up doesn't leave it running unseen
  c.pausedSid = sid; c.pausedAt = Date.now(); c.pauseTries = 1;
  forgetAi();
  endTwilioCall(sid);
}
// Every few seconds, and on each check-in and line heard
function watchAi() {
  const c = state.call;
  if (c && c.aiSid && c.aiSid !== "pending" && c.aiFrom && !c.providerDone) {
    const p = state.phase;
    // On hold for a while, with nothing else said meanwhile (a menu, a person), and this AI listening
    if (state.live && p.kind === "hold" && p.since && Date.now() - Math.max(p.since, p.otherAt || 0) >= HOLD_PAUSE_MS) pauseAi(c, "hold");
    // The cap counts the AI's phone line, whether or not Vapi's messages arrive
    else if (aiSecondsOf(c) * 1000 >= (c.aiCapMs || AI_CAP_MS)) pauseAi(c, "cap");
  }
  if (c && c.pausedSid && c.pauseTries < 6 && Date.now() - c.pausedAt > 10 * 1000) {
    c.pausedAt = Date.now(); c.pauseTries++;
    endTwilioCall(c.pausedSid);
  }
  // A call that's over whose last report never came: its recap from what there is
  for (const x of [c, ...state.recent]) {
    if (x && callOver(x) && x.recapParts?.length && Date.now() - (x.endedAt || 0) > 3 * 60 * 1000) flushRecap(x);
  }
}
setInterval(watchAi, 5000).unref();

async function addAi() {
  const c = state.call;
  if (!c || c.aiSid) return;
  if (c.providerDone) {
    throw Object.assign(new Error(`${c.provider} isn't on the line anymore. End this call to start a new one.`), { status: 400 });
  }
  if (!env("VAPI_NUMBER")) throw new Error("VAPI_NUMBER is not set on the server.");
  // Back from a hold you tapped through: someone picked up. Back after the cap: another hour.
  if (c.aiPaused === "hold") Object.assign(state.phase, { kind: "person", person: true, since: Date.now() });
  if (c.aiPaused === "cap") c.aiCapMs = (c.aiMs || 0) + AI_CAP_MS;
  c.aiPaused = null;
  c.aiSid = "pending"; // a second tap or status webhook while Twilio is dialing must not add the AI again
  try {
    const res = await tw("/Calls.json", [
      ["To", env("VAPI_NUMBER")],
      ["From", env("TWILIO_NUMBER")],
      ["Twiml", conferenceTwiml(c.room)],
      ["StatusCallback", roomHook("/twilio/status", c.room, "&leg=ai")],
      ["StatusCallbackEvent", "completed"],
    ]);
    if (state.call === c && c.aiSid === "pending") {
      c.aiSid = res.sid;
      if (c.joined?.has(res.sid) && !c.aiFrom) c.aiFrom = Date.now();
    }
    else endTwilioCall(res.sid); // removed or hung up while it was dialing
  } catch (e) {
    if (c.aiSid === "pending") c.aiSid = null;
    throw e;
  }
}

// The provider is gone (hung up, busy, no answer, or couldn't be dialed): stop the AI so it stops costing
// Vapi minutes, and don't add it again. A live AI leg is cleared by its own "completed" callback, so if
// ending it fails, Remove AI still shows and works. One still being dialed is ended by addAi.
function providerGone(c, why = LEG_DONE_SAY.failed) {
  c.providerDone = true;
  if (c.connectedAt && !c.doneAt) c.doneAt = Date.now();
  if (!c.endedAt) c.endedAt = Date.now();
  aiStopped(c);
  if (c.aiSid === "pending") c.aiSid = null;
  else endTwilioCall(c.aiSid);
  tryFlush(c);
  // Nobody left to talk to: tell you why, then hang up your phone too (instead of a silent call)
  if (c.meSid) {
    const twiml = `<?xml version="1.0" encoding="UTF-8"?><Response><Say>${xmlEsc(why)} Goodbye.</Say><Hangup/></Response>`;
    tw(`/Calls/${c.meSid}.json`, [["Twiml", twiml]]).catch(() => {});
  }
}

// ---------- The AI notice ----------
// Played by Twilio to everyone in the conference, so it works before the AI joins too
const NOTICE_AGAIN_MS = 20 * 1000;
async function playNotice(c) {
  if (!c.conferenceSid) throw Object.assign(new Error("The call isn't connected yet."), { status: 400 });
  await tw(`/Conferences/${c.conferenceSid}.json`, [["AnnounceUrl", hook("/twilio/announce")]]);
  c.noticeAt = Date.now();
  if (/^AI notice failed/.test(c.status)) c.status = "Connected"; // it played this time
}

// ---------- Find a provider: Google Places (with a key), else the free NPI Registry ----------
const SEARCH_FAILED = "Search isn't working right now. Type it in instead.";
const ABBREV = { mass: "massachusetts", gen: "general", hosp: "hospital", st: "saint", mt: "mount", ctr: "center", univ: "university", med: "medical" };
const SMALL_WORDS = new Set(["and", "of", "the", "at", "for", "in", "on", "a", "an", "to"]);
const KEEP_UPPER = new Set(["LLC", "PC", "PLLC", "PA", "LLP", "MD", "DO", "DDS", "DMD", "OD", "II", "III", "IV", "NE", "NW", "SE", "SW",
  "CVS", "MGH", "BMC", "NYU", "UCLA", "UCSF", "VA", "ENT", "MRI", "IVF", "HMO", "PPO", "USA", "OB", "GYN", "OBGYN"]);
// "MASSACHUSETTS EYE AND EAR INFIRMARY" -> "Massachusetts Eye and Ear Infirmary"; O'Brien-McDonald; "21st Floor"
const tidyWords = (s) => String(s || "").toLowerCase().split(/(\s+)/).map((w, i) => {
  if (!/[a-z0-9]/.test(w) || /^\d+(st|nd|rd|th)\W*$/.test(w)) return w;
  if (/\d/.test(w)) return w.toUpperCase(); // "2B", ZIP codes
  if (i > 0 && SMALL_WORDS.has(w.replace(/\W/g, ""))) return w;
  return w.split("-").map((part) => {
    if (KEEP_UPPER.has(part.replace(/[^a-z0-9]/g, "").toUpperCase())) return part.toUpperCase(); // LLC, OB-GYN
    return part.replace(/[a-z]/, (c) => c.toUpperCase())
      .replace(/^(\W*[A-Z]')([a-z])(?=[a-z])/, (_, a, c) => a + c.toUpperCase()) // O'Brien, D'Angelo
      .replace(/^(\W*Mc)([a-z])(?=[a-z])/, (_, a, c) => a + c.toUpperCase()); // McDonald
  }).join("-");
}).join("");
// "617-523-7900" -> "(617) 523-7900"
const fmtPhone = (s) => {
  const d = String(s || "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : String(s || "").slice(0, 40);
};
// The app's provider types. Insurers first: "VSP Vision Care" and "EyeMed" are insurance, not eye doctors.
const TYPE_RULES = [
  ["Insurance", /insurance|\bvsp\b|eyemed|blue cross|blue shield|aetna|cigna|humana|unitedhealth|anthem/],
  ["Eye doctor", /\beye|ophthalm|optomet|optician|optical|\bvision\b/],
  ["Dentist", /dentist|dental|orthodont|endodont|periodont|prosthodont|oral surg/],
  ["Pharmacy", /pharmac|drugstore/],
  ["Hospital", /hospitals?(?![a-z])/], // not "hospitalist"
  ["Primary care", /family|internal medicine|general practi|pediatrics|primary care|adult medicine|geriatric/],
];
const kindOf = (text, noPrimary) => (TYPE_RULES.find(([k, re]) => !(noPrimary && k === "Primary care") && re.test(String(text).toLowerCase())) || [""])[0];
const GENERIC = /\bdoctor\b|physician|medical_clinic|clinic/;
// Google: the name and its place types ("Mass Eye and Ear", a hospital, is an eye doctor here)
const googleType = (text) => kindOf(text) || (GENERIC.test(text.toLowerCase()) ? "Specialist" : "Other");
// The registry: the specialty first, then the name. Specialties read "Parent, Child": a dentist, eye doctor, pharmacy,
// or hospital parent decides; otherwise the child does ("Internal Medicine, Cardiovascular Disease" is a specialist;
// "Clinic/Center, Primary Care" is primary care).
// A name alone doesn't make primary care ("MGH Family Care Program" does case management).
function registryType(specialty, name, person) {
  const [parent, ...rest] = String(specialty).split(", "), child = rest.join(", ");
  const byChild = child && kindOf(child), byParent = kindOf(parent);
  if (byParent && byParent !== "Primary care") return byParent; // "Dentist, General Practice" is a dentist
  if (byChild) return byChild;
  if (byParent) return child ? "Specialist" : byParent;
  return kindOf(name, true) || (person || GENERIC.test(`${name} ${specialty}`.toLowerCase()) ? "Specialist" : "Other");
}

// Where you are, from your address however it's written: "Boston, MA 02118", "boston, ma", "Apt 4, Boston, Massachusetts",
// "Boston, 02118" (the state from the ZIP code), "Boston, MA 02118, USA" -> { city: "boston", state: "MA" }
const STATES = { AL: "alabama", AK: "alaska", AZ: "arizona", AR: "arkansas", CA: "california", CO: "colorado", CT: "connecticut",
  DE: "delaware", DC: "district of columbia", FL: "florida", GA: "georgia", HI: "hawaii", ID: "idaho", IL: "illinois", IN: "indiana",
  IA: "iowa", KS: "kansas", KY: "kentucky", LA: "louisiana", ME: "maine", MD: "maryland", MA: "massachusetts", MI: "michigan",
  MN: "minnesota", MS: "mississippi", MO: "missouri", MT: "montana", NE: "nebraska", NV: "nevada", NH: "new hampshire", NJ: "new jersey",
  NM: "new mexico", NY: "new york", NC: "north carolina", ND: "north dakota", OH: "ohio", OK: "oklahoma", OR: "oregon", PA: "pennsylvania",
  RI: "rhode island", SC: "south carolina", SD: "south dakota", TN: "tennessee", TX: "texas", UT: "utah", VT: "vermont", VA: "virginia",
  WA: "washington", WV: "west virginia", WI: "wisconsin", WY: "wyoming", PR: "puerto rico" };
const STATE_NAMES = Object.entries(STATES).sort((a, b) => b[1].length - a[1].length); // "west virginia" before "virginia"
// Where each state's ZIP codes start (their first three digits)
const ZIP_STATES = [[5, "NY"], [6, "PR"], [10, "MA"], [28, "RI"], [30, "NH"], [39, "ME"], [50, "VT"], [60, "CT"], [70, "NJ"], [90, ""],
  [100, "NY"], [150, "PA"], [197, "DE"], [200, "DC"], [201, "VA"], [202, "DC"], [206, "MD"], [220, "VA"], [247, "WV"], [270, "NC"], [290, "SC"], [300, "GA"],
  [320, "FL"], [350, "AL"], [370, "TN"], [386, "MS"], [398, "GA"], [400, "KY"], [430, "OH"], [460, "IN"], [480, "MI"], [500, "IA"],
  [530, "WI"], [550, "MN"], [570, "SD"], [580, "ND"], [590, "MT"], [600, "IL"], [630, "MO"], [660, "KS"], [680, "NE"], [700, "LA"],
  [716, "AR"], [730, "OK"], [750, "TX"], [800, "CO"], [820, "WY"], [832, "ID"], [840, "UT"], [850, "AZ"], [870, "NM"], [885, "TX"],
  [889, "NV"], [900, "CA"], [962, ""], [967, "HI"], [969, ""], [970, "OR"], [980, "WA"], [995, "AK"]];
function whereFrom(near) {
  let s = String(near || "").toLowerCase().replace(/\./g, "").replace(/\s+/g, " ").trim() // "D.C." -> "dc"
    .replace(/[\s,]*\b(usa|us|united states( of america)?)$/, ""); // pasted from Maps
  const zip = (s.match(/\b(\d{5})(-\d{4})?$/) || [])[1] || "";
  const zipState = zip ? (ZIP_STATES.findLast(([start]) => start <= Number(zip.slice(0, 3))) || [])[1] || "" : "";
  s = s.replace(/\b\d{5}(-\d{4})?$/, "").replace(/[\s,]+$/, "");
  let state = "";
  const named = STATE_NAMES.find(([, name]) => s === name || s.endsWith(" " + name) || s.endsWith("," + name));
  if (named) { state = named[0]; s = s.slice(0, -named[1].length); }
  else {
    const code = (s.match(/(?:^|[\s,])([a-z]{2})$/) || [])[1];
    // Two letters the ZIP code disagrees with are more likely the end of something else
    if (code && STATES[code.toUpperCase()] && (!zipState || zipState === code.toUpperCase())) { state = code.toUpperCase(); s = s.slice(0, -2); }
  }
  if (!state) state = zipState;
  const city = (s.replace(/[\s,]+$/, "").split(",").pop() || "").trim();
  return { city: /\d/.test(city) ? "" : city, state, zip };
}
const dedupePlaces = (list) => list.filter((x, i) => list.findIndex((y) => y.name === x.name && y.address === x.address) === i);

async function googlePlaces(q, near) {
  const r = await fetch(`${env("GOOGLE_PLACES_BASE") || "https://places.googleapis.com"}/v1/places:searchText`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-Goog-Api-Key": env("GOOGLE_PLACES_KEY"),
      // No phone numbers here: they'd make every search Google's "Enterprise" tier (1,000 free a month instead of
      // 5,000). The phone is looked up only for the place you pick (placePhone).
      "X-Goog-FieldMask": "places.id,places.displayName,places.formattedAddress,places.types",
    },
    body: JSON.stringify({ textQuery: near ? `${q} near ${near}` : q, regionCode: "US", pageSize: 8 }),
    signal: AbortSignal.timeout(6000),
  });
  if (!r.ok) {
    // Google says why ("API key not valid", "billing isn't enabled"): keep it for the logs
    const why = await r.json().then((d) => d?.error?.message || "", () => "");
    throw Object.assign(new Error(`Google Places ${r.status}${why ? ": " + why : ""}`), { setup: [400, 401, 403].includes(r.status) });
  }
  const data = await r.json();
  return (Array.isArray(data.places) ? data.places : []).map((p) => {
    const name = String(p.displayName?.text || "").slice(0, 60);
    const types = Array.isArray(p.types) ? p.types.join(" ") : "";
    return { name, phone: "", address: String(p.formattedAddress || "").replace(/,\s*USA$/, "").slice(0, 200), type: googleType(`${name} ${types}`),
      placeId: String(p.id || "").slice(0, 300) };
  }).filter((x) => x.name);
}

// The phone number of the place you picked (Place Details; 1,000 free a month), once per place
const PLACE_ID = /^[A-Za-z0-9_-]{6,300}$/;
const phoneCache = new Map(); // id -> the lookup (on its way, or done): two taps or two requests ask Google once
function placePhone(id) {
  if (!phoneCache.has(id)) {
    phoneCache.set(id, lookUpPhone(id).catch((e) => { phoneCache.delete(id); throw e; }));
    if (phoneCache.size > 200) phoneCache.delete(phoneCache.keys().next().value);
  }
  return phoneCache.get(id);
}
async function lookUpPhone(id) {
  const r = await fetch(`${env("GOOGLE_PLACES_BASE") || "https://places.googleapis.com"}/v1/places/${encodeURIComponent(id)}`, {
    headers: { "X-Goog-Api-Key": env("GOOGLE_PLACES_KEY"), "X-Goog-FieldMask": "nationalPhoneNumber" },
    signal: AbortSignal.timeout(6000),
  });
  if (!r.ok) {
    const why = await r.json().then((d) => d?.error?.message || "", () => "");
    throw new Error(`Google Place Details ${r.status}${why ? ": " + why : ""}`);
  }
  return fmtPhone((await r.json().catch(() => null))?.nationalPhoneNumber);
}

// The registry matches names literally, so: common abbreviations spelled out, a trailing *, fewer words if nothing.
// It also matches former and "doing business as" names: show the name you searched for, and people who were
// only once called that last, labeled.
const DR_CREDENTIALS = new Set(["MD", "DO", "OD", "DDS", "DMD", "DPM"]);
const SUITE = /^(?:#|(?:ste|suite|fl|floor|unit|bldg|building|rm|room)\b|\d+(?:st|nd|rd|th)\s+(?:fl|floor)\b)/i; // not notes like "ATTN Karen"
const plain = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9' ]/g, " ").replace(/\s+/g, " ").trim();
const startsWithName = (name, typed) => plain(name).startsWith(plain(typed));
// A kind of place ("dentist quincy", "eye clinic near me"): the registry's specialty, and the city typed (or yours)
// [what you type, the registry's specialty, the app's type]
const KINDS = [
  [/\b(eye (doctor|clinic|center|care|specialist)s?|ophthalmolog\w*)\b/, "ophthalmology", "Eye doctor"],
  [/\b(optometrists?|optometry|eye exams?)\b/, "optometrist", "Eye doctor"],
  [/\borthodont\w*\b/, "orthodontics", "Dentist"],
  [/\b(dentists?|dental)\b/, "dentist", "Dentist"],
  [/\b(pharmacy|pharmacies|drugstores?)\b/, "pharmacy", "Pharmacy"],
  [/\burgent care\b/, "urgent care", "Other"],
  [/\bhospitals?\b/, "general acute care hospital", "Hospital"],
  [/\b(pediatricians?|pediatrics|kids'? doctors?)\b/, "pediatrics", "Primary care"],
  [/\b(family (doctors?|medicine|practice)|primary care( doctors?)?|pcp)\b/, "family medicine", "Primary care"],
  [/\bdermatolog\w*\b/, "dermatology", "Specialist"],
  [/\b(ob ?gyn|obstetric\w*|gynecolog\w*)\b/, "obstetrics", "Specialist"],
  [/\bcardiolog\w*\b/, "cardiovascular disease", "Specialist"],
  [/\bphysical therap\w*\b/, "physical therapist", "Specialist"],
];
const KIND_FILLER = new Set(["near", "in", "me", "by", "around", "nearby", "close", "to", "the", "a", "an", "my", "dr", "doctor", "doctors",
  "clinic", "clinics", "office", "offices", "center", "centers", "practice", "best", "good", "local", "open", "now", "today", "here",
  "nearest", "closest", "for", "of"]);
// The words before the kind are a name ("delta dental", "cambridge eye doctors"); the words after it, a town
// ("dentist quincy", "dentist quincy ma", "dentist 02169")
function kindSearched(q) {
  const text = plain(q), hit = KINDS.map(([re, taxonomy, type]) => ({ m: text.match(re), taxonomy, type })).find((x) => x.m);
  if (!hit) return null;
  const words = (part) => part.split(" ").filter(Boolean).filter((w, i, all) =>
    !KIND_FILLER.has(w) || (i === all.length - 1 && i > 0 && STATES[w.toUpperCase()] && !KIND_FILLER.has(all[i - 1]))).join(" ");
  return { taxonomy: hit.taxonomy, type: hit.type, before: words(text.slice(0, hit.m.index)), after: whereFrom(words(text.slice(hit.m.index + hit.m[0].length))),
    orgsOnly: /\b(clinic|center|office|hospital|pharmac|drugstore|urgent care)/.test(text) };
}
async function npiSearch(q, near) {
  const base = env("NPI_API_BASE") || "https://npiregistry.cms.hhs.gov";
  const { city, state, zip } = whereFrom(near);
  const typed = plain(q).split(" ").filter(Boolean);
  const drTyped = typed.some((w) => w === "dr" || w === "doctor");
  const words = typed.filter((w) => w !== "dr" && w !== "doctor");
  const full = words.map((w) => ABBREV[w] || w);
  const get = async (params, anyState = false) => {
    const u = new URL(base + "/api/");
    u.search = new URLSearchParams({ version: "2.1", limit: "20", ...(state && !anyState ? { state } : {}), ...params }).toString();
    const r = await fetch(u, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error("NPI Registry " + r.status);
    const data = await r.json();
    return Array.isArray(data.results) ? data.results : [];
  };
  const kind = kindSearched(q), kindFirst = Boolean(kind && !kind.before); // "dentist quincy", not "delta dental"
  const orgSearch = (async () => {
    if (!full.length) return { found: [], name: "" };
    let name = full.join(" "), found = await get({ organization_name: name + "*" });
    // (Not "urgent care" for "urgent care providence": that's the kind, and the town)
    if (!found.length && full.length > 2 && !kindFirst) found = await get({ organization_name: (name = full.slice(0, 2).join(" ")) + "*" });
    return { found, name };
  })();
  // People: "sarah coh" finds Sarah Cohen while you type (a * needs 2 letters before it). 200 at once, as people
  // once called Smith come back with the Smiths, in alphabetical order.
  // (Not for "dentist quincy": there's no Dr. Quincy to find.)
  const wild = (w) => (w.length >= 2 ? w + "*" : w);
  const first = words.length >= 2 && words[0].length >= 2 ? words[0] : "", last = words.at(-1) || "";
  const peopleSearch = last.length >= 2 && !kind
    ? get({ limit: "200", enumeration_type: "NPI-1", last_name: wild(last), ...(first ? { first_name: wild(first) } : {}) })
    : Promise.resolve([]);
  // A kind of place in a town: the registry's specialty there, practices located there only (its city also
  // matches mailing addresses). Offices before the people in them.
  const typedTown = Boolean(kind && (kind.after.city || kind.after.zip || kind.after.state));
  const kindIn = (where) => {
    if (!where.city && !where.zip && !where.state) return Promise.resolve([]);
    return get({ limit: "50", taxonomy_description: kind.taxonomy, ...(where.city ? { city: where.city } : {}), ...(where.zip ? { postal_code: where.zip } : {}),
      ...(where.state && !where.zip ? { state: where.state } : {}), ...(kind.orgsOnly ? { enumeration_type: "NPI-2" } : {}) }, true)
      .then((found) => {
        const isThere = (a) => a.address_purpose === "LOCATION" && (where.zip ? String(a.postal_code || "").startsWith(where.zip) : !where.city || plain(a.city) === where.city);
        const there = found.filter((r) => (r.addresses || []).some(isThere));
        return Object.assign(there.length ? there : found, { inTown: Boolean(where.city) && there.length > 0, town: where.city });
      });
  };
  // "dentist quincy": the town you typed, in your state if it's there, else anywhere (or in the state you typed).
  // "eye clinic near me": your town, or your ZIP code, or else your state.
  const kindSearch = !kindFirst ? Promise.resolve([]) : (async () => {
    const a = kind.after;
    if (typedTown) {
      if (!a.state && !a.zip && state) { const mine = await kindIn({ ...a, state }); if (mine.inTown) return mine; }
      return kindIn(a);
    }
    if (city || !zip) return kindIn({ city, state });
    const byZip = await kindIn({ zip });
    return byZip.length ? byZip : kindIn({ state });
  })();
  const [orgs, people, kinds] = await Promise.allSettled([orgSearch, peopleSearch, kindSearch]);
  let orgName = orgs.value?.name || "";
  const named = [...(orgs.value?.found || []), ...(people.value || [])];
  let failed = [orgs, people, kinds].find((x) => x.status === "rejected"), byKind = kinds.value || [];
  // "dental associates quincy": no dentists in a town called "associates quincy", so the shorter name after all
  if (kindFirst && !named.length && !byKind.length && !failed && full.length > 2) {
    try { named.push(...(await get({ organization_name: (orgName = full.slice(0, 2).join(" ")) + "*" }))); } catch (e) { failed = { reason: e }; }
  }
  // "quincy dentist", "delta dental": nothing by that name, so maybe a town, but only in your state
  // (Delta Dental is an insurer, not dentists in Delta, Colorado)
  if (kind && !kindFirst && !named.length && !failed && state) {
    try { byKind = await kindIn(typedTown ? kind.after : { city: kind.before, state }); } catch (e) { failed = { reason: e }; }
  }
  const records = [...named.map((r) => ({ ...r, by: "name" })), ...byKind.map((r) => ({ ...r, by: "kind" }))];
  if (failed && !records.length) throw failed.reason; // not "No matches" when part of the search didn't run
  const places = records.map((r) => {
    const loc = (r.addresses || []).find((a) => a.address_purpose === "LOCATION");
    if (!loc) return null;
    const b = r.basic || {}, person = r.enumeration_type === "NPI-1", others = Array.isArray(r.other_names) ? r.other_names : [];
    const dr = person && String(b.credential || "").toUpperCase().replace(/\./g, "").split(/[^A-Z]+/).some((c) => DR_CREDENTIALS.has(c));
    let name, note = "", former = false;
    if (person) {
      name = `${dr ? "Dr. " : ""}${tidyWords(b.first_name)} ${tidyWords(b.last_name)}`;
      former = r.by === "name" && !startsWithName(b.last_name, last);
      const was = former && others.find((o) => o.last_name && startsWithName(o.last_name, last));
      if (was) note = `Formerly ${tidyWords(was.last_name)}`;
    } else {
      // "Massachusetts General Physicians Organization" is the "MGH Dental Group" you searched for; a former name is labeled
      const known = r.by === "name" && !startsWithName(b.organization_name, orgName) && others.find((o) => o.organization_name && startsWithName(o.organization_name, orgName));
      former = Boolean(known && /former/i.test(String(known.type || "")));
      name = tidyWords(known && !former ? known.organization_name : b.organization_name);
      if (former) note = `Formerly ${tidyWords(known.organization_name)}`;
    }
    const tax = ((r.taxonomies || []).find((t) => t.primary) || (r.taxonomies || [])[0] || {}).desc || "";
    const street = [loc.address_1, SUITE.test(String(loc.address_2 || "").trim()) ? loc.address_2 : ""].filter(Boolean).map(tidyWords).join(" ");
    // Found as "eye clinic": an eye doctor, whatever its main specialty (a group practice's is often internal medicine)
    return { name: name.slice(0, 60), phone: fmtPhone(loc.telephone_number), type: r.by === "kind" ? kind.type : registryType(tax, name, person),
      address: `${street}, ${tidyWords(loc.city)}, ${loc.state} ${String(loc.postal_code || "").slice(0, 5)}`.trim().slice(0, 200),
      ...(note ? { note } : {}), state: loc.state, same: `${plain(name)}|${plain(loc.address_1).split(" ").slice(0, 2).join(" ")}|${plain(loc.city)}`, person, dr, former, by: r.by, town: plain(loc.city) };
  }).filter((x) => x && x.name.trim());
  // The registry's state filter also matches mailing addresses: keep the practices in your state when there are any
  // (and those in a town you typed, wherever it is)
  const inState = state ? places.filter((p) => p.state === state || (p.by === "kind" && typedTown)) : places;
  // One row per place: the same name, street number, and street ("330 Brookline Ave Shapiro 9", another department phone)
  const list = (inState.length ? inState : places).filter((p, i, all) => all.findIndex((o) => o.same === p.same) === i);
  // Former names last; "dr ..." puts doctors first; then your city (the registry has no "near"); else the registry's order
  // "dentist quincy", "dental associates quincy": Quincy (your state's first); then your city; offices before
  // the people in them
  const typedTownWords = kindFirst ? ` ${kind.after.city} ` : "";
  const cityFirst = byKind.inTown ? byKind.town : city;
  const rank = (p) => [p.former, drTyped && !p.person, drTyped && p.person && !p.dr, Boolean(state) && p.state !== state,
    !(typedTownWords.trim() && p.town && typedTownWords.includes(` ${p.town} `)),
    !(cityFirst && p.address.toLowerCase().includes(`, ${cityFirst},`)), p.by === "kind" && p.person];
  const byRank = (a, b) => { const x = rank(a), y = rank(b); const i = x.findIndex((v, k) => v !== y[k]); return i < 0 ? 0 : x[i] - y[i]; };
  return list.sort(byRank).slice(0, 10).map(({ state: _s, same: _k, person: _p, dr: _d, former: _f, by: _b, town: _t, ...p }) => p);
}

// Google searches you just ran, for 10 minutes (found something or not): each one is billed
const googleCache = new Map();
const GOOGLE_SETUP = "Google search isn't set up right (check GOOGLE_PLACES_KEY), so this is from the provider registry.";
async function searchPlaces(q, near) {
  let warning = "";
  if (env("GOOGLE_PLACES_KEY")) {
    const key = JSON.stringify([plain(q), plain(near)]), hit = googleCache.get(key);
    try {
      const found = hit && Date.now() - hit.at < 10 * 60 * 1000 ? hit.found : await googlePlaces(q, near);
      if (found !== hit?.found) {
        googleCache.delete(key); googleCache.set(key, { at: Date.now(), found });
        if (googleCache.size > 50) googleCache.delete(googleCache.keys().next().value);
      }
      if (found.length) return { source: "google", results: dedupePlaces(found).slice(0, 10) };
    } catch (e) {
      console.error("Google Places:", e.message); // the registry next
      if (e.setup) warning = GOOGLE_SETUP;
    }
  }
  return { source: "registry", results: await npiSearch(q, near), ...(warning ? { warning } : {}) };
}

// ---------- PIN check with lockout ----------
// Render sits behind Cloudflare, which sets CF-Connecting-IP to the real client and overwrites any value
// the client sends. X-Forwarded-For starts with whatever the client claims, so it can't be trusted here.
const clientIp = (req) => req.headers["cf-connecting-ip"] || req.socket.remoteAddress || "?";
// Who's guessing: an IPv4 address, or a whole IPv6 /64 (one phone or home gets billions of those addresses)
function guesser(req) {
  const ip = String(clientIp(req)).trim().replace(/%.*$/, ""); // (an IPv6 zone like "%en0" isn't part of it)
  const v4 = ip.match(/^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (v4 || !ip.includes(":")) return v4 ? v4[1] : ip;
  const part = (s) => (s ? s.split(":") : []), [head, tail] = ip.split("::");
  const groups = ip.includes("::") ? [...part(head), ...Array(Math.max(0, 8 - part(head).length - part(tail).length)).fill("0"), ...part(tail)] : part(ip);
  return groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(":") + "::/64";
}
const MAX_TRIES = 5;
const LOCK_MS = 60 * 1000; // first lockout; doubles with each further wrong try
const MAX_LOCK_MS = 60 * 60 * 1000;
const failures = new Map(); // guesser -> { count, until }
// And from everywhere together: once ALL_MAX wrong guesses came within an hour (someone guessing from many
// addresses), only an address that has unlocked before can try, until the oldest of them is an hour old
const ALL_MAX = 30, ALL_MS = 60 * 60 * 1000, KNOWN_MS = 30 * 86400000;
let misses = []; // when each of the last hour's wrong guesses came
const known = new Map(); // guesser -> when it last gave the right passcode
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest();

// A phone that has unlocked gets a mark (x-device) that only this server can make, from the passcode and its other
// secrets. With the right passcode, a marked phone is never held up by the limits above, so someone guessing can't
// keep you out (or lock you out mid-call). Guessing with it changes nothing. A new passcode (or secret) retires it.
const deviceMark = () => crypto.createHmac("sha256", ["PIN", "WEBHOOK_TOKEN", "TWILIO_TOKEN", "VAPI_API_KEY"].map(env).join("\n"))
  .update("Handled: a phone that has unlocked").digest("base64url");
const markOk = (req) => crypto.timingSafeEqual(sha(String(req.headers["x-device"] || "")), sha(deviceMark()));

// Returns null if the PIN is right, otherwise { code, error, retryAfter? }
function checkPin(req) {
  const who = guesser(req), now = Date.now();
  let given = "";
  try { given = decodeURIComponent(req.headers["x-pin"] || ""); } catch {}
  const right = Boolean(given && env("PIN")) && crypto.timingSafeEqual(sha(given), sha(env("PIN")));
  // (Nothing is reset for its address: someone else there, still guessing, stays held up)
  if (right && markOk(req)) return null;

  const f = failures.get(who);
  if (f && f.until > now) return lockedOut(f.until);
  // No PIN sent: nothing was guessed, so don't count it (older app versions sent it in the URL)
  if (!given) return { code: 401, error: "Enter your passcode." };
  misses = misses.filter((t) => now - t < ALL_MS);
  if (misses.length >= ALL_MAX && !(now - (known.get(who) || 0) < KNOWN_MS)) return lockedOut(misses[0] + ALL_MS, "Too many wrong passcodes were tried");
  if (right) {
    failures.delete(who);
    known.delete(who); known.set(who, now); // re-inserted, so the Map stays oldest-first
    if (known.size > 1000) known.delete(known.keys().next().value);
    return null;
  }

  misses.push(now);
  const count = (f?.count || 0) + 1;
  const until = count >= MAX_TRIES ? now + Math.min(LOCK_MS * 2 ** (count - MAX_TRIES), MAX_LOCK_MS) : 0;
  failures.delete(who); // re-insert so the Map stays oldest-first
  failures.set(who, { count, until });
  if (failures.size > 10000) failures.delete(failures.keys().next().value);
  if (until) return lockedOut(until);
  const left = MAX_TRIES - count;
  return { code: 401, error: `Wrong passcode. ${left} ${left === 1 ? "try" : "tries"} left.` };
}

function lockedOut(until, why = "Too many wrong tries") {
  const secs = Math.ceil((until - Date.now()) / 1000);
  return { code: 429, error: `${why}. Try again in ${Math.ceil(secs / 60)} min.`, retryAfter: secs };
}
// Easy to guess: anyone who finds the app's address can try (the app shows a warning, and so does the log)
const weakPin = () => env("PIN").length < 10;

// ---------- HTTP plumbing ----------
// The most a body can be. Bigger is refused (413) and read to the end without being kept. Vapi's end-of-call report
// is the big one: an hour's transcript, and each line again with its timing.
const LIMIT = { api: 64 * 1024, twilio: 64 * 1024, vapi: 5 * 1024 * 1024 };
function readRaw(req, limit = LIMIT.api) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, over = false;
    const tooBig = () => { over = true; chunks.length = 0; reject(Object.assign(new Error("That's too big to send."), { status: 413 })); };
    if (Number(req.headers["content-length"]) > limit) tooBig();
    req.on("data", (c) => {
      if (over) return;
      size += c.length;
      if (size > limit) tooBig(); else chunks.push(c);
    });
    // Joined before decoding, so a letter split between two pieces arrives whole
    req.on("end", () => { if (!over) resolve(Buffer.concat(chunks).toString("utf8")); });
    req.on("close", () => reject(Object.assign(new Error("The request was cut off."), { status: 400 }))); // (after "end": nothing)
  });
}
async function readJson(req, limit) {
  const raw = await readRaw(req, limit);
  try {
    const v = JSON.parse(raw || "{}");
    return v && typeof v === "object" ? v : {};
  } catch { return {}; }
}

// On every response. The page's own script is allowed by its hash: the browser runs nothing else (no injected
// script, no inline handler), loads nothing from other sites, and shows the app in no other site's frame.
const PAGE = fs.readFileSync(path.join(__dirname, "public", "index.html"), "utf8");
const scriptHashes = [...PAGE.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map((m) => `'sha256-${crypto.createHash("sha256").update(m[1].replace(/\r\n?/g, "\n")).digest("base64")}'`);
const PAGE_CSP = ["default-src 'none'", `script-src ${scriptHashes.join(" ")}`, "style-src 'unsafe-inline'", "img-src 'self'",
  "connect-src 'self'", "manifest-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join("; ");
const SECURITY_HEADERS = {
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'", // anything that isn't the page
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer", // the app's address isn't passed on (to Apple Maps, say)
  "strict-transport-security": "max-age=31536000",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "x-robots-tag": "noindex, nofollow", // kept out of search results
};
const send = (res, code, obj, headers = {}) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(obj));
};
const sendXml = (res, xml) => {
  res.writeHead(200, { "content-type": "text/xml" });
  res.end(xml);
};

// Reading is a GET; anything that does something takes a POST
const API_METHODS = { "/api/state": "GET", "/api/details": "GET", "/api/call": "POST", "/api/add-ai": "POST", "/api/remove-ai": "POST",
  "/api/keypad": "POST", "/api/hangup": "POST", "/api/notice": "POST", "/api/places": "POST", "/api/place-phone": "POST", "/api/give": "POST" };

async function handle(req, res) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  const url = new URL(req.url, "http://x");
  // Twilio callbacks use ?t=, Vapi uses ?token=. An unset WEBHOOK_TOKEN lets nothing in.
  const tokenOk = () =>
    Boolean(env("WEBHOOK_TOKEN")) &&
    crypto.timingSafeEqual(sha(url.searchParams.get("t") ?? url.searchParams.get("token") ?? ""), sha(env("WEBHOOK_TOKEN")));
  const twCall = () => (state.call && url.searchParams.get("room") === state.call.room ? state.call : null);
  // A Twilio callback: the token, then Twilio's signature over the fields it sent (f)
  let f = null;
  const twilioOk = async () => {
    if (!tokenOk()) return false;
    f = new URLSearchParams(await readRaw(req, LIMIT.twilio));
    return fromTwilio(req, f);
  };

  // ---- Vapi webhook: transcripts, status, end-of-call report ----
  if (url.pathname === "/webhook" && req.method === "POST") {
    if (!tokenOk()) return send(res, 401, {});
    const { message } = await readJson(req, LIMIT.vapi);
    const m = message && typeof message === "object" ? message : {};
    const call = m.call && typeof m.call === "object" ? m.call : {};
    if (strangerCall(call)) return send(res, 200, {}); // someone else who called your Vapi number
    const ended = m.type === "end-of-call-report" || (m.type === "status-update" && m.status === "ended");
    if (call.id && !vapiProvider.has(call.id) && !ended) {
      const vapiName = typeof call.name === "string" && call.name ? call.name.slice(0, 60) : "";
      remember(vapiProvider, () => vapiProvider.set(call.id, { name: state.call?.provider || vapiName || "Phone call", providerId: state.call?.providerId || "", room: state.call?.room || "" }));
      if (state.call) (state.call.vapiIds ||= new Set()).add(call.id); // a report is due from each
      if (state.call) nameVapiCall(call.id, state.call.provider);
    }
    if (call.id && ended) remember(vapiEnded, () => vapiEnded.add(call.id));
    // A late message from an earlier call must not switch us back to that call
    // (Its control URL comes from Vapi's API, asked now so it's ready when you tap Say: see controlUrlOf)
    if (call.id && call.id !== state.vapiCallId && call.monitor?.controlUrl && !vapiEnded.has(call.id)) {
      resetVapi(call.id, null);
      controlUrlOf(call.id, call.monitor.controlUrl);
    }
    // An "ended" message only ends the call it's about, not a newer one that's live now
    const isCurrent = Boolean(call.id) && call.id === state.vapiCallId;
    if (ended && isCurrent) {
      state.live = false;
      state.controlUrl = null;
    }
    if (m.type === "transcript" && m.transcriptType === "final" && !vapiEnded.has(call.id)) {
      const text = String(m.transcript || "").trim();
      // "user" is everything the AI hears (you and them); "assistant" is the AI itself
      if (text && m.role === "user") handleTranscript(text);
      if (text && (m.role === "user" || m.role === "assistant")) {
        state.transcript = [...state.transcript.slice(-199), { n: ++lineN, who: m.role === "assistant" ? "ai" : "call", text: text.slice(0, 500) }];
      }
    }
    if (m.type === "end-of-call-report") {
      const who = vapiProvider.get(call.id);
      const r = recapFrom({
        id: String(call.id || Date.now()),
        provider: who?.name || state.call?.provider || state.lastProvider || "Phone call",
        providerId: who ? who.providerId : state.call?.providerId || "",
        at: Date.now(),
        seconds: m.durationSeconds,
        summary: m.analysis?.summary || m.summary,
        transcript: m.artifact?.transcript || m.transcript,
      });
      // Part of a one-tap call: kept with it until it's over (a merged call's recap is its own)
      const c = [state.call, ...state.recent].find((x) => x && who?.room && x.room === who.room);
      // (After the call's recap was made, a very late report is a recap of its own, without the call's cost again)
      if (!c || c.flushed) addRecap(r);
      else {
        c.recapParts = [...(c.recapParts || []), r];
        tryFlush(c);
      }
    }
    return send(res, 200, {});
  }

  // ---- Twilio: your phone picked up -> ask for 1, so voicemail never reaches the provider ----
  if (url.pathname === "/twilio/me") {
    if (!(await twilioOk())) return sendXml(res, "<Response><Hangup/></Response>");
    const c = twCall();
    if (!c) return sendXml(res, "<Response><Say>No call is set up.</Say><Hangup/></Response>");
    c.status = "Press 1 on your phone to connect";
    return sendXml(res, confirmTwiml(c));
  }

  // ---- Twilio: you pressed a key -> dial the provider, join the conference ----
  if (url.pathname === "/twilio/connect") {
    if (!(await twilioOk())) return sendXml(res, "<Response><Hangup/></Response>");
    const c = twCall();
    if (!c) return sendXml(res, "<Response><Say>No call is set up.</Say><Hangup/></Response>");
    if (f.get("Digits") !== "1") return sendXml(res, confirmTwiml(c));
    if (!c.hospitalSid && !c.providerDone) {
      c.hospitalSid = "pending"; // a retried webhook must not dial the provider twice
      c.status = "Calling";
      tw("/Calls.json", [
        ["To", c.number],
        ["From", normalizeNumber(env("MY_PHONE"))], // offices always see your cell (verified in Twilio)
        ["Twiml", conferenceTwiml(c.room)],
        ["StatusCallback", roomHook("/twilio/status", c.room, "&leg=hospital")],
        ["StatusCallbackEvent", "answered"],
        ["StatusCallbackEvent", "completed"],
      ])
        .then((r) => {
          if (state.call === c && c.hospitalSid === "pending") c.hospitalSid = r.sid;
          else endTwilioCall(r.sid); // you hung up while it was dialing
        })
        .catch((e) => {
          if (c.hospitalSid === "pending") c.hospitalSid = null;
          const unverified = e.code === 21210;
          c.status = unverified ? UNVERIFIED_STATUS : "Couldn't dial: " + e.message;
          providerGone(c, unverified ? "Your number isn't verified with Twilio." : undefined);
        });
    }
    return sendXml(res, conferenceTwiml(c.room, { endOnExit: true, say: `Calling ${spokenName(c.provider)}.` }));
  }

  // ---- Twilio: someone joined the conference -> when it's the provider, play the AI notice to everyone ----
  if (url.pathname === "/twilio/conference") {
    if (!(await twilioOk())) return send(res, 401, {});
    const c = twCall();
    const conf = f.get("ConferenceSid") || "";
    if (c && f.get("StatusCallbackEvent") === "participant-join" && /^CF\w+$/.test(conf)) {
      c.conferenceSid = conf;
      const who = f.get("CallSid");
      const failed = (e) => { c.status = "AI notice failed (" + e.message + "). Tap Play AI notice."; };
      // The provider joining: once per call (they leave and rejoin every time you use the keypad)
      if (who === c.hospitalSid && !c.disclosed) {
        c.disclosed = true;
        playNotice(c).catch((e) => { c.disclosed = false; failed(e); });
      }
      if (who === c.aiSid && !c.aiFrom) c.aiFrom = Date.now(); // its minutes start
      (c.joined ||= new Set()).add(who); // (Twilio can say it joined before addAi hears the call's sid)
      // The AI joining long after the last notice: play it again for whoever's on the line now
      if (who === c.aiSid && c.noticeAt && Date.now() - c.noticeAt > NOTICE_AGAIN_MS) {
        playNotice(c).catch(failed);
      }
    }
    return send(res, 200, {});
  }

  if (url.pathname === "/twilio/announce") {
    if (!(await twilioOk())) return sendXml(res, "<Response/>");
    const notice = disclosure(firstName(state.call?.me || env("P_NAME")));
    return sendXml(res, `<?xml version="1.0" encoding="UTF-8"?><Response><Say>${xmlEsc(notice)}</Say></Response>`);
  }

  // ---- Twilio: call status updates for each leg ----
  if (url.pathname === "/twilio/status") {
    if (!(await twilioOk())) return send(res, 401, {});
    const leg = url.searchParams.get("leg");
    const st = f.get("CallStatus");
    const c = twCall();
    if (c) {
      // Only the provider leg that's on now counts (like the AI leg below)
      const isProvider = leg === "hospital" && (f.get("CallSid") === c.hospitalSid || c.hospitalSid === "pending");
      // providerDone: Twilio can deliver "answered" after "hung up"; don't add the AI to a call that's over
      if (isProvider && st === "in-progress" && !c.providerDone) {
        c.status = "Connected";
        if (!c.connectedAt) c.connectedAt = Date.now();
        if (c.autoAi) addAi().catch((e) => { if (!c.providerDone) c.status = "Connected (AI failed: " + e.message + ")"; });
      }
      if (isProvider && LEG_DONE.includes(st)) {
        c.hospitalSid = null;
        c.status = LEG_DONE_STATUS[st];
        providerGone(c, LEG_DONE_SAY[st]);
      }
      // Only for the AI leg that's on now: an earlier, removed AI hanging up late must not clear a newer one
      if (leg === "ai" && f.get("CallSid") === c.aiSid && LEG_DONE.includes(st)) { aiStopped(c); c.aiSid = null; }
      if (leg === "ai" && f.get("CallSid") === c.pausedSid && LEG_DONE.includes(st)) c.pausedSid = null;
      if (leg === "me" && LEG_DONE.includes(st)) {
        state.lastProvider = c.provider;
        endTwilioCall(c.hospitalSid);
        endTwilioCall(c.aiSid);
        finishCall(c);
        state.call = null;
      }
    }
    return send(res, 200, {});
  }

  // ---- Phone app API (PIN-protected) ----
  if (url.pathname.startsWith("/api/")) {
    const denied = checkPin(req);
    if (denied) return send(res, denied.code, { error: denied.error }, denied.retryAfter ? { "retry-after": String(denied.retryAfter) } : {});
    const method = API_METHODS[url.pathname];
    if (method && req.method !== method) return send(res, 405, { error: `That takes a ${method}.` }, { allow: method });
    const body = req.method === "POST" ? await readJson(req) : {};
    // The app's first name for you (before a restarted server rebuilds recaps, so you aren't taken for the rep)
    let me = "";
    try { me = decodeURIComponent(String(req.headers["x-me"] || "")); } catch {}
    if (me) state.myFirst = firstName(me).slice(0, 40);

    try {
      if (url.pathname === "/api/state") {
        rebuildRecaps(); // no wait: rebuilt recaps show up on a later check-in
        watchAi();
        const c = state.call;
        const after = Number(url.searchParams.get("after")) || 0;
        return send(res, 200, {
          live: state.live,
          lastHeard: state.lastHeard,
          suggest: Date.now() - state.suggestAt < 45000 ? state.suggest : [],
          suggestAt: state.suggestAt,
          sensitive: Date.now() - state.sensitiveAt < 30000,
          fields: Object.fromEntries(Object.entries(FIELDS).map(([k, v]) => [k, v.label])),
          oneTap: twilioReady(),
          oneTapMissing: oneTapMissing(),
          weakPin: weakPin(),
          ...(markOk(req) ? {} : { device: deviceMark() }), // this phone's mark, until it has it (see deviceMark)
          call: c ? { status: c.status, provider: c.provider, providerId: c.providerId || "", aiOn: Boolean(c.aiSid), providerOn: Boolean(c.hospitalSid), providerDone: Boolean(c.providerDone),
            seconds: c.connectedAt ? Math.floor(((c.doneAt || Date.now()) - c.connectedAt) / 1000) : null,
            noticeAgo: c.noticeAt ? Math.floor((Date.now() - c.noticeAt) / 1000) : null,
            aiPaused: c.aiPaused || null, aiSeconds: aiSecondsOf(c), cost: costOf(c) } : null,
          recaps: state.recaps,
          phase: { kind: state.phase.kind, rep: state.phase.rep, menu: state.phase.menu,
            seconds: state.phase.since ? Math.floor((Date.now() - state.phase.since) / 1000) : null },
          heard: heard(),
          // last: the newest line number, so the app notices a restart (numbers start over)
          // call: the AI's call, or the one-tap call before its AI joins (so the app starts a new transcript)
          transcript: { call: state.vapiCallId || c?.room || null, last: lineN, lines: state.transcript.filter((l) => l.n > after) },
        });
      }

      if (url.pathname === "/api/call") {
        if (!twilioReady()) return send(res, 400, { error: `One-tap calling isn't set up. On Render (Environment), check: ${oneTapMissing().join(", ")}.` });
        if (state.call && !state.call.providerDone) return send(res, 409, { error: "A call is already running. Hang up first." });
        const number = normalizeNumber(body.number);
        if (!number) return send(res, 400, { error: "That phone number doesn't look right." });
        if (state.call) {
          // The provider is gone but your phone is still hearing why: call again right away
          const old = state.call;
          state.call = null;
          if (old.aiSid) forgetAi();
          finishCall(old);
          await Promise.all([endTwilioCall(old.meSid), endTwilioCall(old.aiSid)]);
        }
        const provider = String(body.name || "Provider").slice(0, 60);
        const room = "cp" + Date.now();
        const c = (state.call = {
          room,
          provider,
          number,
          me: String(body.me || "").slice(0, 60), // your name, for the AI notice
          providerId: String(body.providerId || "").slice(0, 40), // the app's id for them, so the recap can say whose it is
          fromLine: lineN, // transcript lines after this one are this call's
          autoAi: body.autoAi !== false,
          meSid: null, hospitalSid: null, aiSid: null, disclosed: false, providerDone: false,
          status: "Ringing your phone…",
        });
        state.lastProvider = provider;
        state.myFirst = firstName(c.me || env("P_NAME"));
        state.phase = PHASE0();
        state.suggest = [];
        state.lastHeard = "";
        state.transcript = []; // this call's lines only
        try {
          const r = await tw("/Calls.json", [
            ["To", normalizeNumber(env("MY_PHONE"))],
            ["From", env("TWILIO_NUMBER")],
            ["Url", roomHook("/twilio/me", room)],
            ["Timeout", "20"], // give up before your voicemail picks up
            ["StatusCallback", roomHook("/twilio/status", room, "&leg=me")],
            ["StatusCallbackEvent", "completed"],
          ]);
          c.meSid = r.sid;
          if (state.call !== c) endTwilioCall(r.sid); // you tapped End call while it was dialing
        } catch (e) {
          if (state.call === c) state.call = null;
          throw e;
        }
        return send(res, 200, { ok: true });
      }

      if (url.pathname === "/api/add-ai") {
        if (!state.call) return send(res, 400, { error: "No call running." });
        await addAi();
        return send(res, 200, { ok: true });
      }

      if (url.pathname === "/api/remove-ai") {
        if (state.call) aiStopped(state.call);
        if (state.call?.aiSid) { forgetAi(); await endTwilioCall(state.call.aiSid); }
        if (state.call) { state.call.aiSid = null; state.call.aiPaused = null; }
        return send(res, 200, { ok: true });
      }

      if (url.pathname === "/api/keypad") {
        const c = state.call;
        const d = String(body.digits || "");
        if (!c || !c.hospitalSid || c.hospitalSid === "pending") return send(res, 400, { error: "Not connected to the provider yet." });
        if (!/^[0-9*#]{1,20}$/.test(d)) return send(res, 400, { error: "Only 0-9, * and #." });
        await tw(`/Calls/${c.hospitalSid}.json`, [["Twiml", conferenceTwiml(c.room, { playDigits: "w" + d })]]);
        return send(res, 200, { ok: true });
      }

      if (url.pathname === "/api/hangup") {
        const c = state.call;
        if (c) {
          state.lastProvider = c.provider;
          finishCall(c);
          await endTwilioCall(c.meSid);
          await endTwilioCall(c.hospitalSid);
          await endTwilioCall(c.aiSid);
          if (c.aiSid) forgetAi();
          state.call = null;
        }
        return send(res, 200, { ok: true });
      }

      // Play AI notice: to everyone via Twilio on a one-tap call; on a merged call, the AI says it
      if (url.pathname === "/api/notice") {
        const c = state.call;
        if (body.details && typeof body.details === "object") state.myFirst = nameFrom(body.details);
        if (c) await playNotice(c);
        else await say(disclosure(state.myFirst));
        return send(res, 200, { ok: true });
      }

      // Find a doctor, clinic, or hospital by name, to fill in New Provider. POST: what you search for
      // ("fertility clinic") and your city stay out of request logs.
      if (url.pathname === "/api/places") {
        const q = String(body.q || "").trim(), near = String(body.near || "").trim().slice(0, 80);
        if (q.length < 2) return send(res, 400, { error: "Type at least 2 letters." });
        if (q.length > 80) return send(res, 400, { error: "That's too long to search. Try just the name." });
        try { return send(res, 200, await searchPlaces(q, near)); }
        catch (e) { console.error("Provider search:", e.message); return send(res, 502, { error: SEARCH_FAILED }); }
      }

      // The phone number of the Google result you picked
      if (url.pathname === "/api/place-phone") {
        const id = String(body.id || "");
        if (!PLACE_ID.test(id) || !env("GOOGLE_PLACES_KEY")) return send(res, 400, { error: "Type the phone number in." });
        try { return send(res, 200, { phone: await placePhone(id) }); }
        catch (e) { console.error("Place phone:", e.message); return send(res, 502, { error: "Couldn't get the phone number. Type it in." }); }
      }

      // What's on the server (the P_* variables), to fill in My Details the first time
      if (url.pathname === "/api/details") return send(res, 200, detailsFrom({}));

      if (url.pathname === "/api/give") {
        let content = "";
        if (body.details && typeof body.details === "object") state.myFirst = nameFrom(body.details);
        const fields = Array.isArray(body.fields) ? body.fields : [];
        // Your own details ("Patient ID: 448812"); spell: the app marks references and numbers to say one by one
        const item = (x) => {
          if (!x || typeof x !== "object") return null;
          const it = { label: String(x.label ?? "").trim().slice(0, 40), value: String(x.value ?? "").trim().slice(0, 200), spell: x.spell === true };
          return it.label && it.value ? it : null;
        };
        // What to say, in order: say (the app's order: what they asked first, first), or the older fields + custom
        const order = Array.isArray(body.say)
          ? body.say.slice(0, 30).map((x) => (typeof x === "string" ? (Object.hasOwn(FIELDS, x) ? x : null) : item(x)))
            .filter((x, i, all) => x && (typeof x !== "string" || all.indexOf(x) === i))
          : [...Object.keys(FIELDS).filter((k) => fields.includes(k)), ...(Array.isArray(body.custom) ? body.custom : []).slice(0, 20).map(item).filter(Boolean)];
        const keys = order.filter((x) => typeof x === "string");
        if (order.length) {
          const d = detailsFrom(body.details);
          // Never say "Email: ." — ask for the detail instead
          const missing = keys.filter((k) => FIELDS[k].needs.some((n) => !d[n]));
          if (missing.length) {
            const lc = (s) => s[0].toLowerCase() + s.slice(1);
            return send(res, 400, { error: `Add your ${missing.map((k) => lc(FIELDS[k].label)).join(" and ")} in My Details first.` });
          }
          // "Can you spell that?": "Name, spelled: B, A, R." (nothing to spell: said as usual, never "spelled: .")
          const spelled = (label, value) => { const out = spellOut(value); return out ? `${label}, spelled: ${out}.` : ""; };
          content = order.map((x) => {
            if (typeof x === "string") {
              if (body.spell !== true) return FIELDS[x].line(d);
              return FIELDS[x].parts(d).filter(([, v]) => v).map(([l, v]) => spelled(l, v)).filter(Boolean).join(" ") || FIELDS[x].line(d);
            }
            if (body.spell === true) return spelled(x.label, x.value) || `${x.label}: ${x.value}.`;
            return `${x.label}: ${x.spell || idLike(x.value) ? spell(x.value) : x.value}.`;
          }).join(" ");
        } else if (typeof body.extra === "string" && Object.hasOwn(EXTRAS, body.extra)) {
          content = EXTRAS[body.extra](state.myFirst || firstName(env("P_NAME")));
        } else if (body.text) {
          content = String(body.text).slice(0, 300).trim();
        }
        if (!content) return send(res, 400, { error: "Nothing selected" });
        await say(content);
        // Answered: drop what was said (and the questions the app says it answered, like "reference").
        // Kept if the AI couldn't say it, and a question that came in meanwhile stays.
        const answered = [...keys, ...(Array.isArray(body.answered) ? body.answered.slice(0, 20) : [])];
        state.suggest = state.suggest.filter((k) => !answered.includes(k));
        return send(res, 200, { ok: true });
      }
    } catch (e) {
      return send(res, e.status || 500, { error: e.message });
    }
    return send(res, 404, { error: "Not found" });
  }

  if (url.pathname === "/" || url.pathname === "/index.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": PAGE_CSP });
    return res.end(PAGE);
  }
  if (url.pathname === "/robots.txt") {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    return res.end("User-agent: *\nDisallow: /\n");
  }
  // Home-screen icon and web app manifest
  const STATIC = {
    "/manifest.webmanifest": "application/manifest+json",
    "/apple-touch-icon.png": "image/png",
    "/icon-192.png": "image/png",
    "/icon-512.png": "image/png",
  };
  if (STATIC[url.pathname]) {
    return fs.readFile(path.join(__dirname, "public", url.pathname.slice(1)), (err, data) => {
      if (err) return send(res, 404, { error: "Not found" });
      res.writeHead(200, { "content-type": STATIC[url.pathname], "cache-control": "public, max-age=86400" });
      res.end(data);
    });
  }
  if (url.pathname === "/health") return send(res, 200, { ok: true });
  send(res, 404, { error: "Not found" });
}

const server = http.createServer((req, res) =>
  handle(req, res).catch((e) => {
    if (!e.status) console.error(e); // (a body too big or cut off is the sender's doing, not a bug here)
    if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : "Server error" });
  })
);
// A slow sender can't hold a connection open for long
server.headersTimeout = 20 * 1000;
server.requestTimeout = 30 * 1000;

if (!env("PIN")) console.warn("PIN isn't set, so the app can't be unlocked. Set it on Render (Environment).");
else if (weakPin()) console.warn("PIN is under 10 characters, so it's easy to guess. Make it longer on Render (Environment).");
if (!env("WEBHOOK_TOKEN")) console.warn("WEBHOOK_TOKEN isn't set, so Twilio and Vapi can't reach the app.");
else if (env("WEBHOOK_TOKEN").length < 20) console.warn("WEBHOOK_TOKEN is under 20 characters. Make it a long random one (on Render, and in Vapi's Server URL).");

server.listen(PORT, () => console.log(`Handled running on :${PORT}`));
