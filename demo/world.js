// The demo's pretend world: a fake Twilio, a fake Vapi and two pretend offices, so Handled can run in a browser
// with no accounts and no phone. The app (public/index.html) and the server (server.js) are the real ones,
// unchanged: this file only stands in for the phone network and the people on the other end.
/* global runServer */
(() => {
  const ENV = {
    PIN: "demo-passcode-123", WEBHOOK_TOKEN: "demo-webhook-token-0123456789", PUBLIC_URL: "https://handled.demo",
    TWILIO_SID: "ACdemo", TWILIO_TOKEN: "demo-twilio-token", TWILIO_NUMBER: "+16175550100", MY_PHONE: "+16175550142",
    VAPI_NUMBER: "+16175550199", VAPI_API_KEY: "demo", ASSISTANT_ID: "demo",
  };

  // ---------- Sample data, saved the way the app saves it ----------
  const store = (k, v) => { try { localStorage.setItem("cp_" + k, JSON.stringify(v)); } catch { /* private window */ } };
  const saved = (k) => { try { return localStorage.getItem("cp_" + k); } catch { return null; } };
  function seed() {
    store("pin", ENV.PIN);
    store("details", { name: "Alex Rivera", dob: "1999-04-18", phone: "617-555-0142", address: "12 Elm St, Waltham, MA 02452",
      email: "alex@example.com", insurer: "Harbor Health", memberId: "HHP448210937", groupNumber: "20417", pharmacy: "Main St Pharmacy", custom: [] });
    store("providers", [
      { id: "harbor", name: "Harbor Health", type: "Insurance", phone: "(800) 555-0123", address: "", numbers: [] },
      { id: "kim", name: "Dr. Sarah Kim", type: "Primary care", phone: "(617) 555-0147", address: "200 River St, Waltham, MA 02453", numbers: [] },
      { id: "main", name: "Main St Pharmacy", type: "Pharmacy", phone: "(617) 555-0163", address: "40 Main St, Waltham, MA 02451", numbers: [] },
    ]);
    ["recaps", "appts", "followups", "seenRecaps"].forEach((k) => store(k, []));
  }
  if (!saved("providers") || saved("pin") !== JSON.stringify(ENV.PIN)) seed();

  // ---------- The bar at the top ----------
  const hint = (text) => { const el = document.getElementById("demoHint"); if (el) el.textContent = text; };
  const START = "Tap Call on Harbor Health to try it.";
  document.addEventListener("click", (e) => {
    if (e.target.closest("#demoReset")) { seed(); location.reload(); }
  });

  // ---------- Node's modules, as much of them as server.js uses ----------
  // Nothing secret crosses here, so the "hash" is just the text: it only has to match itself
  const digest = (text) => ({ digest: () => text });
  const modules = {
    crypto: {
      createHash: () => ({ update: (s) => digest("hash:" + s) }),
      createHmac: (_, key) => ({ update: (s) => digest(`mac:${key}:${s}`) }),
      timingSafeEqual: (a, b) => a === b,
    },
    fs: { readFileSync: () => "" },
    path: { join: (...p) => p.join("/") },
    http: { createServer: (fn) => { handler = fn; return { listen: (_, cb) => cb && cb() }; } },
  };
  let handler = null;
  const Buffer = { from: (s) => ({ toString: () => btoa(s) }), concat: (parts) => ({ toString: () => parts.join("") }) };

  // One request to the real server, without a network
  function ask(method, url, headers = {}, body = "") {
    return new Promise((resolve) => {
      const on = {};
      const req = { method, url, headers, socket: { remoteAddress: "127.0.0.1" }, on: (name, fn) => { on[name] = fn; return req; } };
      const res = { headersSent: false, code: 200, setHeader() {}, writeHead(code) { res.code = code; res.headersSent = true; },
        end: (text = "") => resolve({ status: res.code, text: String(text) }) };
      handler(req, res);
      queueMicrotask(() => { if (body && on.data) on.data(body); if (on.end) on.end(); });
    });
  }

  // ---------- Fake Twilio and Vapi ----------
  let sids = 0, call = null; // the pretend call: { legs: { me, provider, ai }, vapiId, lines, ... }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const unxml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  // Twilio calling the server back, signed like the real one
  function twilio(fullUrl, form) {
    const f = new URLSearchParams(form);
    let signed = fullUrl;
    for (const k of [...new Set(f.keys())].sort()) for (const v of [...new Set(f.getAll(k))].sort()) signed += k + v;
    return ask("POST", fullUrl.slice(ENV.PUBLIC_URL.length), { "x-twilio-signature": `mac:${ENV.TWILIO_TOKEN}:${signed}` }, f.toString());
  }
  const vapi = (message, c) => ask("POST", `/webhook?token=${ENV.WEBHOOK_TOKEN}`, {}, JSON.stringify({ message: { ...message,
    call: { id: c.vapiId, status: "in-progress", customer: { number: ENV.TWILIO_NUMBER }, monitor: { controlUrl: `https://demo.vapi.ai/${c.vapiId}` } } } }));
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  const joined = (c, sid) => twilio(c.conferenceUrl, { StatusCallbackEvent: "participant-join", CallSid: sid, ConferenceSid: "CFdemo" });

  async function dial(params) {
    const sid = "CA" + ++sids, to = params.get("To"), twiml = params.get("Twiml") || "";
    const leg = { sid, status: params.get("StatusCallback"), over: false };
    if (to === ENV.MY_PHONE) {
      call = { legs: { me: leg }, vapiId: "", lines: [], events: [] };
      const c = call;
      hint("Your phone would ring now. The demo answers and presses 1 for you.");
      (async () => {
        await sleep(2200);
        if (leg.over) return;
        const menu = await twilio(params.get("Url"), { CallSid: sid });
        await sleep(1600);
        if (leg.over) return;
        await twilio(unxml(menu.text.match(/action="([^"]+)"/)[1]), { CallSid: sid, Digits: "1" });
      })();
      return c.legs.me.sid;
    }
    const c = call;
    c.conferenceUrl ||= unxml((twiml.match(/statusCallback="([^"]+)"/) || [])[1] || "");
    if (to === ENV.VAPI_NUMBER) {
      c.legs.ai = leg;
      c.vapiId = `demo-${Date.now()}-${sid}`; // new every time: the app never shows a recap it has already seen
      (async () => {
        await sleep(700);
        if (leg.over) return;
        await joined(c, sid);
        await vapi({ type: "status-update", status: "in-progress" }, c);
        c.aiReady?.();
      })();
      return sid;
    }
    c.legs.provider = leg;
    c.number = to;
    (async () => {
      hint("Calling. The AI joins as soon as they pick up.");
      await sleep(2000);
      if (leg.over) return;
      const ready = new Promise((r) => (c.aiReady = r));
      await twilio(leg.status, { CallSid: sid, CallStatus: "in-progress" });
      await joined(c, sid);
      await Promise.race([ready, sleep(4000)]);
      await sleep(1200);
      talk(c).catch((e) => { if (e !== HUNG_UP) throw e; });
    })();
    return sid;
  }

  // A leg hangs up: Twilio tells the server; when it's the AI's, Vapi sends its report
  async function hangUp(leg, c) {
    if (!leg || leg.over) return;
    leg.over = true;
    await sleep(300);
    if (leg.status) await twilio(leg.status, { CallSid: leg.sid, CallStatus: "completed" });
    if (leg === c.legs.ai) {
      await sleep(1500);
      await vapi({ type: "end-of-call-report", durationSeconds: Math.round((Date.now() - (c.startedAt || Date.now())) / 1000),
        analysis: { summary: c.summary || "" }, artifact: { transcript: c.lines.map((l) => `${l.ai ? "AI" : "User"}: ${l.text}`).join("\n") } }, c);
      hint("That's the whole call. Go Back to Home, then Dial, Recents for the recap.");
    }
  }

  async function network(input, opts = {}) {
    const url = new URL(String(input)), method = opts.method || "GET";
    if (url.hostname === "api.twilio.com") {
      const p = new URLSearchParams(String(opts.body || ""));
      if (url.pathname.endsWith("/Calls.json")) return json({ sid: await dial(p) }, 201);
      const sid = (url.pathname.match(/\/Calls\/(\w+)\.json$/) || [])[1];
      const c = call, leg = c && Object.values(c.legs).find((l) => l.sid === sid);
      if (leg && p.get("Status") === "completed") hangUp(leg, c);
      const twiml = p.get("Twiml") || "";
      if (leg && /<Hangup\/>/.test(twiml)) sleep(1200).then(() => hangUp(leg, c));
      const digits = (twiml.match(/digits="w([^"]+)"/) || [])[1];
      if (digits) c.events.push({ digits });
      return json({ sid: sid || "CFdemo" });
    }
    if (url.hostname === "demo.vapi.ai") { // the AI speaks
      const c = call, { content } = JSON.parse(opts.body);
      await line(c, content, true);
      c.events.push({ said: content });
      return json({});
    }
    if (url.hostname === "api.vapi.ai") {
      const id = (url.pathname.match(/^\/call\/([^/]+)$/) || [])[1];
      return json(id ? { id, status: "in-progress", customer: { number: ENV.TWILIO_NUMBER }, monitor: { controlUrl: `https://demo.vapi.ai/${id}` } } : []);
    }
    if (url.pathname === "/api/") return json({ results: directory(url.searchParams) });
    return json({}, method === "GET" ? 404 : 400);
  }

  // Provider search: a handful of pretend places instead of the government registry
  function directory(q) {
    const at = (a, city, tel) => [{ address_purpose: "LOCATION", address_1: a, city, state: "MA", postal_code: "02453", telephone_number: tel }];
    const places = [["HARBOR EYE CARE", "Ophthalmology", at("8 HARBOR WAY", "BOSTON", "617-555-0171")], ["HARBOR DENTAL GROUP", "Dentist", at("31 MOODY ST", "WALTHAM", "781-555-0118")],
      ["RIVER STREET PEDIATRICS", "Pediatrics", at("210 RIVER ST", "WALTHAM", "781-555-0126")], ["RIVER DERMATOLOGY", "Dermatology", at("77 RIVER ST", "WALTHAM", "781-555-0184")]];
    const name = (q.get("organization_name") || "").replace(/\*/g, "").trim().toUpperCase();
    return name ? places.filter(([n]) => n.startsWith(name)).map(([n, desc, addresses]) => ({ enumeration_type: "NPI-2", basic: { organization_name: n }, taxonomies: [{ desc, primary: true }], addresses })) : [];
  }

  // ---------- The people on the other end ----------
  const HUNG_UP = Symbol("hung up");
  async function line(c, text, ai = false) {
    if (c !== call || c.legs.provider.over) throw HUNG_UP;
    if (!ai) c.events = []; // a new line from them: only what's said or pressed after it answers it
    c.lines.push({ ai, text });
    // Like the real AI, it only hears the call while it's on it
    if (c.legs.ai && !c.legs.ai.over) await vapi({ type: "transcript", transcriptType: "final", role: ai ? "assistant" : "user", transcript: text }, c);
  }
  // Takes about as long as saying it would; a key press or an answer cuts it short
  async function says(c, text) {
    await line(c, text);
    const end = Date.now() + 900 + text.length * 28;
    while (Date.now() < end && !c.events.length) await sleep(100);
    if (c.legs.provider.over) throw HUNG_UP;
  }
  // Wait for a key or something the AI says; ask again if nothing comes
  async function until(c, ok, again) {
    let nudged = Date.now();
    for (;;) {
      if (c.legs.provider.over) throw HUNG_UP;
      const got = c.events.shift();
      if (got && ok(got)) return got;
      if (/repeat that/i.test(got?.said || "") || Date.now() - nudged > 32000) { await sleep(700); await says(c, again); nudged = Date.now(); }
      else await sleep(200);
    }
  }
  async function askFor(c, question, needs) { // needs: [[/Member ID/, "member ID"], ...]
    await says(c, question);
    let left = needs;
    while (left.length) {
      const again = `Sorry, I still need the ${left.map(([, n]) => n).join(" and the ")}.`;
      const got = await until(c, (g) => left.some(([re]) => re.test(g.said || "")), again);
      left = left.filter(([re]) => !re.test(got.said));
      await sleep(900);
      if (left.length) await says(c, `Thank you. And the ${left.map(([, n]) => n).join(" and the ")}?`);
    }
  }
  const nextTuesday = () => { const d = new Date(); d.setDate(d.getDate() + 7 + ((2 - d.getDay() + 7) % 7)); return d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }); };

  async function talk(c) {
    c.startedAt = Date.now();
    const insurer = c.number.endsWith("8005550123");
    const menu = insurer
      ? "Thank you for calling Harbor Health. For claims, press 1. For benefits and coverage, press 2. For pharmacy, press 3. To talk to a person, press 0."
      : "Thank you for calling. For appointments, press 1. For prescription refills, press 2. For billing, press 3.";
    hint("The phone menu became buttons. Tap one and the app presses the key.");
    await says(c, menu);
    await until(c, (g) => g.digits, menu);
    hint("On hold. The app keeps the time so you don't have to listen.");
    await sleep(900);
    await says(c, "Please hold for the next available representative. Your call is important to us.");
    await sleep(5000);
    if (insurer) {
      await says(c, "Hi, this is Danielle with Harbor Health. How can I help you?");
      await says(c, "Hi, I'm calling about a claim that was denied. I'd like it looked at again."); // you, on your phone
      hint("She wants your details. Tap Say, and the AI reads them out for you.");
      await askFor(c, "Sure. Can I get the member ID and date of birth on the account?", [[/member id/i, "member ID"], [/date of birth/i, "date of birth"]]);
      hint("She asked for a spelling. Tap Spell, or Say to give it again.");
      await says(c, "Thank you. Could you spell the last name for me?");
      await until(c, (g) => /spelled|name/i.test(g.said || ""), "Sorry, could you spell the last name?");
      await sleep(900);
      hint("Nothing to tap now. The app is catching the reference number and the dates.");
      await says(c, "Got it, thank you Alex. I sent the claim back for review.");
      await says(c, "You should have a decision in 7 to 10 business days.");
      await says(c, "Your reference number is HH-448210.");
      await says(c, "Great, thank you for your help."); // you
      await says(c, "You're welcome. Have a good day.");
      c.summary = "Spoke with Danielle at Harbor Health. The denied claim was sent back for review, with a decision in 7 to 10 business days. Reference number HH-448210.";
    } else {
      const when = nextTuesday();
      await says(c, "Good morning, this is Marcus. How can I help you?");
      await says(c, "Hi, I'd like to book an appointment."); // you
      hint("He wants your details. Tap Say, and the AI reads them out for you.");
      await askFor(c, "Of course. What's the patient's name and date of birth?", [[/name:|name,/i, "patient's name"], [/date of birth/i, "date of birth"]]);
      hint("Nothing to tap now. The app is catching the date and the confirmation number.");
      await says(c, `Thank you. I have you down for ${when} at 10:30 AM.`);
      await says(c, "Your confirmation number is RS-552901.");
      await says(c, "Perfect, thank you."); // you
      c.summary = `Spoke with Marcus and booked an appointment for ${when} at 10:30 AM. Confirmation number RS-552901.`;
    }
    await sleep(600);
    hint("They hung up. Your recap is on its way.");
    await hangUp(c.legs.provider, c);
  }

  // ---------- Start the real server, and give the app its /api ----------
  const timer = (...a) => { setInterval(...a); return { unref() {} }; };
  const quiet = { log() {}, warn() {}, error: (...a) => console.error(...a) };
  runServer((m) => modules[m], { env: ENV }, Buffer, network, timer, quiet, "");
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, opts = {}) => {
    const url = String(input);
    if (!url.startsWith("/api/")) return realFetch(input, opts);
    const headers = Object.fromEntries(Object.entries(opts.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const r = await ask(opts.method || "GET", url, headers, opts.body || "");
    return new Response(r.text, { status: r.status, headers: { "content-type": "application/json" } });
  };
  document.addEventListener("DOMContentLoaded", () => hint(START));
})();
