// Phone app test: runs the real <script> from public/index.html in Node with a stubbed DOM,
// against a local server, to check the lock screen and that the PIN goes in the x-pin header.
// Run: node test/app.test.js
// The tests use fixed dates in early October 2026, so "now" is pinned there (see pin-clock.js).
process.env.TEST_NOW ||= String(new Date(2026, 9, 5, 10).getTime());
require("./pin-clock");
const http = require("http");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { spawn } = require("child_process");
const assert = require("assert/strict");

const APP_DIR = path.join(__dirname, "..");
const MOCK_PORT = 4995, APP_PORT = 4996;
const PIN = "test-passcode-123";
const APP = `http://127.0.0.1:${APP_PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One mock for both: the Vapi control URL (so "Give" never reaches the real Vapi), and a fake Twilio
// (so a one-tap call can run, with its call buttons and keypad on screen)
const said = [];
let sayDelay = 0; // ms the mock AI takes to say something
let twilioSids = 0;
http.createServer((req, res) => {
  let b = "";
  req.on("data", (c) => (b += c));
  req.on("end", () => {
    if (req.url.startsWith("/2010-04-01/")) {
      res.writeHead(req.url.endsWith("/Calls.json") ? 201 : 200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ sid: "CA" + ++twilioSids }));
    }
    // The NPI Registry (provider search), canned; never the real one
    if (req.url.startsWith("/npi/api/")) {
      const loc = (a1, city, tel) => ({ address_purpose: "LOCATION", address_1: a1, city, state: "MA", postal_code: "02114", telephone_number: tel });
      res.writeHead(200, { "content-type": "application/json" });
      // Someone once called Eyeland (the registry matches former names too)
      if (/last_name=eye/.test(req.url)) return res.end(JSON.stringify({ results: [{ enumeration_type: "NPI-1", basic: { first_name: "MASSIMO", last_name: "DOE" },
        other_names: [{ type: "Former Name", last_name: "EYELAND" }], taxonomies: [{ desc: "Counselor", primary: true }], addresses: [loc("2 ELM ST", "BOSTON", "617-555-0111")] }] }));
      return res.end(JSON.stringify({ results: /organization_name=massachusetts/.test(req.url) ? [
        { enumeration_type: "NPI-2", basic: { organization_name: "MASSACHUSETTS EYE AND EAR INFIRMARY" }, taxonomies: [{ desc: "Ophthalmology", primary: true }], addresses: [loc("243 CHARLES ST", "BOSTON", "617-573-4050")] },
        { enumeration_type: "NPI-2", basic: { organization_name: "<IMG SRC=X ONERROR=ALERT(1)> CLINIC" }, taxonomies: [], addresses: [loc("1 MAIN ST", "BOSTON", "617-555-0100")] },
      ] : [] }));
    }
    // Google Places: a key that isn't set up right for "mass ..." searches; results (no phone numbers) otherwise
    if (req.url.startsWith("/v1/places:searchText")) {
      const q = JSON.parse(b || "{}").textQuery || "";
      if (/^mass/.test(q)) {
        res.writeHead(403, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { code: 403, message: "API key not valid." } }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ places: [{ id: "ChIJbrightSmile1", displayName: { text: "Bright Smile Dental" }, formattedAddress: "12 Main St, Quincy, MA 02169, USA", types: ["dentist"] }] }));
    }
    // Place Details: the phone number of the one picked
    if (req.url.startsWith("/v1/places/")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ nationalPhoneNumber: "(617) 555-0199" }));
    }
    // Vapi's API: before speaking, the server asks Vapi for the call and uses the control URL Vapi gives
    if (req.url.startsWith("/call")) {
      res.writeHead(200, { "content-type": "application/json" });
      const id = req.method === "GET" && (req.url.match(/^\/call\/([^/?]+)$/) || [])[1];
      return res.end(JSON.stringify(id ? { id, status: "in-progress", monitor: { controlUrl: `http://127.0.0.1:${MOCK_PORT}/` } } : req.method === "GET" ? [] : {}));
    }
    setTimeout(() => { said.push(JSON.parse(b || "{}")); res.end("{}"); }, sayDelay);
  });
}).listen(MOCK_PORT);

// ---------- DOM stubs ----------
const els = {};
// Drawing a sheet fills its text inputs with the values in the HTML, as a browser would
const unesc = (v) => v.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const sheetEl = () => {
  let html = "";
  return Object.defineProperty(stub("#sheet"), "innerHTML", {
    get: () => html,
    set(v) {
      html = String(v);
      for (const m of html.matchAll(/<input id="([\w-]+)"(?![^>]*type="(?:checkbox|radio)")[^>]*?\svalue="([^"]*)"/g)) el("#" + m[1]).value = unesc(m[2]);
    },
  });
};
const el = (sel) => els[sel] || (els[sel] = sel === "#sheet" ? sheetEl() : stub(sel));
const stub = (sel) => ({
  textContent: "", innerHTML: "", value: "", checked: false, disabled: false, style: {}, dataset: {},
  _cls: new Set(sel === "#lock" ? ["hidden"] : []),
  get classList() {
    const c = this._cls;
    return { add: (x) => c.add(x), remove: (x) => c.delete(x), contains: (x) => c.has(x), toggle: (x, on) => ((on ?? !c.has(x)) ? c.add(x) : c.delete(x)) };
  },
  set className(v) { this._cls = new Set(String(v).split(/\s+/).filter(Boolean)); },
  _on: {},
  querySelector: () => null, querySelectorAll: () => [], addEventListener(type, fn) { this._on[type] = fn; }, focus() {},
  scrollIntoView() { this._scrolled = (this._scrolled || 0) + 1; },
  scrollTo(o) { this._scrolledTo = o; }, offsetTop: 0,
});
const mem = {};
const sent = [];
const ctx = vm.createContext({
  document: { body: el("body"), querySelector: el, querySelectorAll: () => [], addEventListener() {}, getElementById: (id) => el("#" + id) },
  window: { scrollTo() {}, visualViewport: { height: 500, offsetTop: 120, _on: {}, addEventListener(t, fn) { this._on[t] = fn; } } },
  navigator: {},
  location: {},
  localStorage: { getItem: (k) => mem[k] ?? null, setItem: (k, v) => (mem[k] = String(v)), removeItem: (k) => delete mem[k] },
  fetch: (p, opts = {}) => { sent.push({ p, opts }); return fetch(APP + p, opts); },
  setInterval: () => 0, // the test calls things itself instead of polling
  setTimeout, clearTimeout, console, TextEncoder, Date,
});

(async () => {
  const server = spawn(process.execPath, ["-r", "./test/pin-clock.js", "server.js"], {
    cwd: APP_DIR,
    env: {
      TEST_NOW: process.env.TEST_NOW, PATH: process.env.PATH, PORT: String(APP_PORT), PIN, WEBHOOK_TOKEN: "tok",
      P_NAME: "Bar Test", P_DOB: "March 4, 2005", P_PHONE: "6175550142", P_ADDRESS: "1 Main St, Boston",
      P_INSURER: "Blue Cross", P_MEMBER_ID: "XDH123", P_EMAIL: "bar@example.com",
      TWILIO_SID: "ACtest", TWILIO_TOKEN: "secret", TWILIO_NUMBER: "+16175550000", MY_PHONE: "+16175551234",
      PUBLIC_URL: "https://app.example", TWILIO_API_BASE: `http://127.0.0.1:${MOCK_PORT}`, NPI_API_BASE: `http://127.0.0.1:${MOCK_PORT}/npi`,
      GOOGLE_PLACES_KEY: "bad", GOOGLE_PLACES_BASE: `http://127.0.0.1:${MOCK_PORT}`,
      VAPI_API_KEY: "vapi-test-key", VAPI_API_BASE: `http://127.0.0.1:${MOCK_PORT}`,
    },
    stdio: "ignore",
  });
  process.on("exit", () => server.kill());
  let up = false;
  for (let i = 0; i < 50 && !up; i++) { try { up = (await fetch(APP + "/health")).ok; } catch { await sleep(100); } }
  if (!up) { console.log(`Server didn't start on :${APP_PORT}`); process.exit(1); }

  const html = fs.readFileSync(path.join(APP_DIR, "public", "index.html"), "utf8");
  const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
  vm.runInContext(script + "\n;globalThis.__app = { $, give, poll, details: () => ({ asked: [...asked], picked: [...picked] }), showQuestion, clearQuestion, fmtTimer, openSheet, go, backupData, parseBackup, callView, reload, trackCall, followupDate, dueLabel, newFollowup, mergeRecaps, nearMe, forgetPhones: () => place.results.forEach((r) => { if (r.placeId) r.phone = ''; }), refreshNotice, ageLastSaid: (ms) => (lastSaidAt -= ms), get S() { return S; }, setS: (x) => (S = x), get ended() { return ended; }, get sheetKind() { return sheetKind; }, fmtNumber, dialable, sameNumber, numberIn, newProvider, startCall, get view() { return view; }, get dialed() { return dialed; }, renderWarnings };", ctx);
  const { $, give, poll, showQuestion, clearQuestion, fmtTimer, openSheet } = ctx.__app;
  const tickBox = (value, checked) => $("#moreRows")._on.change({ target: { type: "checkbox", checked, value } });
  const details = () => JSON.parse(JSON.stringify(ctx.__app.details())); // plain arrays from this realm
  // A tap on an element matching sel inside box (the stub DOM's closest() finds only that one)
  const tapIn = (box, sel, dataset = {}) => $(box)._on.click({ target: { closest: (s) => (s === sel ? { dataset } : null) } });
  const pick = (o, ...k) => Object.fromEntries(k.map((x) => [x, o[x]]));
  const post = (p, body = {}) => fetch(APP + p, { method: "POST", headers: { "x-pin": PIN, "content-type": "application/json" }, body: JSON.stringify(body) });
  const hangup = () => post("/api/hangup");

  const tryPin = async (pin) => { $("#pin").value = pin; $("#unlock").onclick(); await sleep(150); };
  const results = [];
  const test = async (name, fn) => {
    try { await fn(); results.push(["PASS", name]); } catch (e) { results.push(["FAIL", name, e.message]); }
  };

  await test("Starts on the lock screen", async () => {
    assert.equal($("#lock").classList.contains("hidden"), false);
    assert.equal($("#lockMsg").textContent, "Enter your passcode to unlock.");
  });
  await test("Wrong passcode: sent in x-pin header (not the URL), lock screen says tries left", async () => {
    await tryPin("wrong-1");
    const req = sent.at(-1);
    assert.match(req.p, /^\/api\/state(\?after=\d+)?$/, "no PIN in the URL");
    assert.equal(req.opts.headers["x-pin"], "wrong-1");
    assert.equal($("#lockMsg").textContent, "Wrong passcode. 4 tries left.");
    assert.equal($("#lock").classList.contains("hidden"), false);
  });
  await test("Right passcode unlocks to the home screen", async () => {
    await tryPin(PIN);
    assert.equal($("#lock").classList.contains("hidden"), true);
    assert.equal($("#home").classList.contains("hidden"), false);
  });
  await test("Once unlocked, the phone keeps the server's mark and sends it, so others' wrong guesses can't lock it out", async () => {
    const mark = JSON.parse(mem.cp_device || '""');
    assert.match(mark, /^[\w-]{40,}$/);
    await poll();
    assert.equal(sent.at(-1).opts.headers["x-device"], mark);
    assert.ok(!JSON.stringify(ctx.__app.backupData()).includes(mark), "not in backups");
  });
  await test("Give sends x-pin and no pin in the JSON body", async () => {
    await fetch(`${APP}/webhook?token=tok`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: { type: "status-update", status: "in-progress", call: { id: "V1", monitor: { controlUrl: `http://127.0.0.1:${MOCK_PORT}/` } } } }),
    });
    assert.equal(await give({ text: "hi" }), true);
    const req = sent.at(-1);
    assert.equal(req.p, "/api/give");
    assert.equal(req.opts.headers["x-pin"], encodeURIComponent(PIN));
    assert.equal(JSON.parse(req.opts.body).pin, undefined);
    assert.equal(said.at(-1).content, "hi");
  });

  // ===== Home =====
  await test("Home: greeting with your first name, provider cards with Call, and Add someone", async () => {
    await sleep(100); // the server's details arrive after the first successful poll
    mem.cp_providers = JSON.stringify([{ id: "p1", name: "Dr. Sarah Cohen", phone: "(617) 555-0142", type: "Primary care" }]);
    ctx.__app.reload();
    assert.equal($("#hello").textContent, "Hi Bar");
    assert.match($("#provs").innerHTML, /data-open-provider="p1"[\s\S]*Dr\. Sarah Cohen[\s\S]*data-call="p1"[\s\S]*Call/);
    assert.match($("#provs").innerHTML, /data-add-provider[\s\S]*Add someone/);
    assert.equal($("#provsHint").classList.contains("hidden"), true);
  });
  await test("Delete takes two taps inside the sheet (provider)", async () => {
    tapIn("#provs", "[data-open-provider]", { openProvider: "p1" }); // their page
    $("#editProviderBtn").onclick();
    assert.match($("#sheet").innerHTML, /Edit Provider[\s\S]*value="Dr\. Sarah Cohen"[\s\S]*Delete Provider/);
    tapIn("#sheetWrap", "[data-delete]");
    assert.equal(JSON.parse(mem.cp_providers).length, 1, "first tap only asks");
    assert.equal($("#deleteBtn").textContent, "Tap again to delete", "asked in place, so edits in the sheet stay");
    tapIn("#sheetWrap", "[data-delete]");
    assert.equal(JSON.parse(mem.cp_providers).length, 0);
    assert.equal($("#sheetWrap").classList.contains("hidden"), true);
    assert.equal($("#home").classList.contains("hidden"), false, "back Home after deleting from their page");
    assert.equal($("#provsHint").classList.contains("hidden"), false, "hint when there are no providers");
  });
  await test("New Provider adds one; Edit Provider saves changes", async () => {
    tapIn("#provs", "[data-add-provider]");
    assert.match($("#sheet").innerHTML, /New Provider/);
    $("#pName").value = "Bright Smile Dental"; $("#pPhone").value = "617-555-0199"; $("#pType").value = "Dentist";
    tapIn("#sheetWrap", "[data-save-provider]");
    const p = JSON.parse(mem.cp_providers)[0];
    assert.deepEqual([p.name, p.type], ["Bright Smile Dental", "Dentist"]);
    tapIn("#provs", "[data-open-provider]", { openProvider: p.id });
    $("#editProviderBtn").onclick();
    $("#pName").value = "Bright Smile"; $("#pPhone").value = "617-555-0199";
    tapIn("#sheetWrap", "[data-save-provider]");
    assert.deepEqual(JSON.parse(mem.cp_providers).map((x) => x.name), ["Bright Smile"]);
    assert.match($("#providerBody").innerHTML, /Bright Smile/, "their page shows the change");
    ctx.__app.go("home");
    tapIn("#provs", "[data-add-provider]");
    $("#pName").value = "No Number"; $("#pPhone").value = "12";
    tapIn("#sheetWrap", "[data-save-provider]");
    assert.equal(JSON.parse(mem.cp_providers).length, 1, "a short number isn't saved");
    tapIn("#sheetWrap", "[data-sheet-close]");
  });
  await test("Settings sheet has the AI switch, backup, and Lock", async () => {
    $("#settingsBtn").onclick();
    assert.match($("#sheet").innerHTML, /id="autoAi"[\s\S]*Export Backup[\s\S]*Restore from Backup[\s\S]*Lock App/);
    $("#sheetWrap")._on.change({ target: { id: "autoAi", checked: false } });
    assert.equal(JSON.parse(mem.cp_autoAi), false);
    $("#sheetWrap")._on.change({ target: { id: "autoAi", checked: true } });
    tapIn("#sheetWrap", "[data-sheet-close]");
  });
  await test("New Provider: search by name fills in the name, phone, address, and type", async () => {
    const saved = mem.cp_providers;
    const searches = () => sent.filter((x) => x.p.startsWith("/api/places"));
    const before = searches().length;
    tapIn("#provs", "[data-add-provider]");
    assert.match($("#sheet").innerHTML, /id="pSearch"[\s\S]*Or type it in[\s\S]*id="pAddress"/);
    assert.match($("#sheet").innerHTML, /id="pSearch"[^>]*maxlength="80"/);
    const type = (v) => { $("#pSearch").value = v; $("#pSearch")._on.input({ target: $("#pSearch") }); };
    type("mass"); type("mass eye");
    await sleep(700);
    assert.equal(searches().length - before, 1, "one search, after you stop typing");
    const s1 = searches().at(-1);
    assert.deepEqual([s1.p, s1.opts.method, JSON.parse(s1.opts.body)], ["/api/places", "POST", { q: "mass eye", near: "Boston" }],
      "near your city from My Details; the search isn't in the URL");
    type("mass eye "); $("#pSearch")._on.keydown({ key: "Enter" });
    await sleep(700);
    assert.equal(searches().length - before, 1, "a trailing space or Return doesn't search the same thing again");
    let html = $("#pResults").innerHTML;
    assert.match(html, /isn(&#39;|')t set up right \(check GOOGLE_PLACES_KEY\)[\s\S]*From the provider registry/, "a bad Google key says so");
    assert.match(html, /Massachusetts Eye and Ear Infirmary[\s\S]*243 Charles St, Boston, MA 02114[\s\S]*\(617\) 573-4050[\s\S]*Eye doctor/);
    assert.match(html, /Massimo Doe[\s\S]*Formerly Eyeland/, "someone found by a former name says so");
    assert.doesNotMatch(html, /<img/i, "names are escaped");
    type("mass eye h"); $("#pSearch")._on.keydown({ key: "Enter" });
    assert.match($("#pResults").innerHTML, /Searching…[\s\S]*class="rows stale"[\s\S]*Massachusetts Eye and Ear Infirmary/, "what was there stays, dimmed, while it searches");
    await sleep(300); type("mass eye"); await sleep(700);
    tapIn("#sheetWrap", "[data-pick-place]", { pickPlace: "0" });
    assert.deepEqual([$("#pName").value, $("#pPhone").value, $("#pAddress").value, $("#pType").value],
      ["Massachusetts Eye and Ear Infirmary", "(617) 573-4050", "243 Charles St, Boston, MA 02114", "Eye doctor"]);
    assert.match($("#pNote").textContent, /Filled in from the provider registry\. Check it before you add\./);
    html = $("#pResults").innerHTML;
    assert.equal((html.match(/data-pick-place=/g) || []).length, 1, "the list folds to the one you picked");
    assert.match(html, /Massachusetts Eye and Ear Infirmary[\s\S]*data-show-places[^>]*>Show all 3</);
    assert.ok($("#sheet")._scrolledTo, "the sheet scrolls to what you picked and the form under it");
    tapIn("#sheetWrap", "[data-show-places]");
    assert.equal(($("#pResults").innerHTML.match(/data-pick-place=/g) || []).length, 3);
    tapIn("#sheetWrap", "[data-pick-place]", { pickPlace: "0" });
    tapIn("#sheetWrap", "[data-save-provider]");
    const p = JSON.parse(mem.cp_providers).at(-1);
    assert.equal(p.address, "243 Charles St, Boston, MA 02114");
    tapIn("#provs", "[data-open-provider]", { openProvider: p.id });
    assert.match($("#providerBody").innerHTML, /href="https:\/\/maps\.apple\.com\/\?q=Massachusetts%20Eye[^"]*"[\s\S]*243 Charles St/);
    $("#editProviderBtn").onclick();
    assert.match($("#sheet").innerHTML, /id="pAddress"[^>]*value="243 Charles St, Boston, MA 02114"/);
    assert.doesNotMatch($("#sheet").innerHTML, /id="pSearch"/, "search is for adding");
    tapIn("#sheetWrap", "[data-sheet-close]");
    ctx.__app.go("home");
    const n = searches().length;
    tapIn("#provs", "[data-add-provider]");
    type("beth isr");
    tapIn("#sheetWrap", "[data-sheet-close]");
    await sleep(600);
    assert.equal(searches().length, n, "Cancel right after typing: no search");
    assert.deepEqual(["12 Beacon St, Brookline, MA 02445", "12 Beacon St Brookline 02445", "12 Beacon St Brookline MA 02445", "12 Beacon St"].map((a) => ctx.__app.nearMe(a)),
      ["Brookline, MA 02445", "02445", "MA 02445", ""], "with no commas, just the state and ZIP (not the city's last letters)");
    const b = JSON.parse(JSON.stringify(ctx.__app.parseBackup(JSON.stringify({ app: "call-copilot", providers: [{ id: "x", name: "X", phone: "1", address: "9 Elm St" }] }))));
    assert.equal(b.providers[0].address, "9 Elm St", "backups keep the address");
    const rb = JSON.parse(JSON.stringify(ctx.__app.parseBackup(JSON.stringify({ app: "call-copilot", providers: [{ id: "x", name: "X", phone: "1" }], recaps: [{ id: "r", provider: "X", at: 1, ai: 4, cost: 1.1 }] }))));
    assert.deepEqual([rb.recaps[0].ai, rb.recaps[0].cost], [4, 1.1], "and a recap's AI minutes and cost");
    mem.cp_providers = saved; ctx.__app.reload();
  });
  await test("New Provider from Google: the phone number is looked up for the one you pick", async () => {
    const saved = mem.cp_providers;
    tapIn("#provs", "[data-add-provider]");
    $("#pSearch").value = "bright smile"; $("#pSearch")._on.input({ target: $("#pSearch") });
    await sleep(700);
    assert.match($("#pResults").innerHTML, /From Google[\s\S]*Bright Smile Dental[\s\S]*12 Main St, Quincy, MA 02169/);
    $("#pPhone").value = "";
    tapIn("#sheetWrap", "[data-pick-place]", { pickPlace: "0" });
    assert.equal($("#pName").value, "Bright Smile Dental");
    await sleep(150);
    assert.equal($("#pPhone").value, "(617) 555-0199");
    const lookup = sent.filter((x) => x.p === "/api/place-phone").at(-1);
    assert.deepEqual(JSON.parse(lookup.opts.body), { id: "ChIJbrightSmile1" });
    // "Show all" before the number comes back: it still fills in
    ctx.__app.forgetPhones(); $("#pPhone").value = "";
    tapIn("#sheetWrap", "[data-pick-place]", { pickPlace: "0" });
    tapIn("#sheetWrap", "[data-show-places]");
    await sleep(150);
    assert.equal($("#pPhone").value, "(617) 555-0199");
    // A number you typed meanwhile stays
    ctx.__app.forgetPhones();
    tapIn("#sheetWrap", "[data-pick-place]", { pickPlace: "0" });
    $("#pPhone").value = "617-000-1111";
    await sleep(150);
    assert.equal($("#pPhone").value, "617-000-1111");
    tapIn("#sheetWrap", "[data-sheet-close]");
    mem.cp_providers = saved; ctx.__app.reload();
  });
  await test("On hold with the AI stepped off: one tap brings it back; what the call costs so far", async () => {
    const S0 = ctx.__app.S;
    ctx.__app.setS({ ...S0, live: false, suggest: [], phase: { kind: "hold", seconds: 65, rep: "", menu: [] },
      call: { provider: "Blue Cross MA", status: "Connected", aiOn: false, aiPaused: "hold", providerDone: false, seconds: 600, aiSeconds: 300, cost: 0.9 } });
    ctx.__app.trackCall(ctx.__app.S.call);
    ctx.__app.go("call");
    assert.equal($("#resumeBox").classList.contains("hidden"), false);
    assert.equal($("#costLine").textContent, "AI 5 min · about $0.90 so far");
    await $("#resumeBtn").onclick(); await sleep(50);
    assert.equal(sent.filter((x) => x.p === "/api/add-ai").length > 0, true, "the AI is asked back");
    ctx.__app.setS(S0); ctx.__app.trackCall(null); ctx.__app.go("home");
  });
  await test("A recap says about what the call cost", async () => {
    const saved = [mem.cp_recaps, mem.cp_seenRecaps];
    ctx.__app.mergeRecaps([{ id: "COST1", provider: "Blue Cross MA", at: Date.now(), minutes: 12, ai: 4, cost: 1.1, rep: "Maria", refs: [], times: [], summary: "",
      partIds: ["COST1", "COST2"] }]);
    assert.match($("#recaps").innerHTML, /Spoke with Maria, 12 min, about \$1\.10/);
    // After a server restart, the second part comes back on its own: already seen
    ctx.__app.mergeRecaps([{ id: "COST2", provider: "Blue Cross MA", at: Date.now(), minutes: 3, refs: [], times: [], summary: "" }]);
    assert.equal(JSON.parse(mem.cp_recaps).filter((r) => r.id.startsWith("COST")).length, 1);
    [mem.cp_recaps, mem.cp_seenRecaps] = saved; ctx.__app.reload();
  });
  await test("A deleted recap stays deleted, though the server still has it", async () => {
    await fetch(`${APP}/webhook?token=tok`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: { type: "end-of-call-report", call: { id: "R1" }, artifact: { transcript: "" } } }),
    });
    const saved = () => JSON.parse(mem.cp_recaps || "[]").map((r) => r.id);
    await poll();
    assert.deepEqual(saved(), ["R1"]);
    tapIn("#recaps", "[data-open-recap]", { openRecap: "R1" });
    assert.match($("#sheet").innerHTML, /Delete Recap/);
    tapIn("#sheetWrap", "[data-delete]");
    assert.deepEqual(saved(), ["R1"], "first tap only asks");
    tapIn("#sheetWrap", "[data-delete]");
    assert.deepEqual(saved(), []);
    await poll();
    assert.deepEqual(saved(), [], "not re-added on the next poll");
  });
  await test("Recap sheet: Add Appointment saves the date; the appointment's sheet deletes it", async () => {
    await fetch(`${APP}/webhook?token=tok`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: { type: "end-of-call-report", call: { id: "R2" }, artifact: { transcript: "" } } }),
    });
    await poll();
    tapIn("#recaps", "[data-open-recap]", { openRecap: "R2" });
    assert.match($("#sheet").innerHTML, /Add Appointment/);
    $("#apptDate").value = "2026-10-20"; $("#apptTime").value = "";
    tapIn("#sheetWrap", "[data-save-appt]");
    const appts = () => JSON.parse(mem.cp_appts || "[]");
    assert.equal(appts().length, 1, "appointment saved from the date entered");
    assert.equal(new Date(appts()[0].when).getDate(), 20);
    assert.equal($("#sheetWrap").classList.contains("hidden"), true, "sheet closed");
    tapIn("#appts", "[data-open-appt]", { openAppt: appts()[0].id });
    assert.match($("#sheet").innerHTML, /Add to Calendar[\s\S]*Delete Appointment/);
    tapIn("#sheetWrap", "[data-delete]"); tapIn("#sheetWrap", "[data-delete]");
    assert.equal(appts().length, 0);
  });

  // ===== Call screen: details and Give =====
  const transcript = (text) => fetch(`${APP}/webhook?token=tok`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: { type: "transcript", role: "user", transcriptType: "final", transcript: text, call: { id: "V1" } } }),
  });
  await test("They ask for details: the ask card ticks them; Say sends them, plus extras, in order", async () => {
    await transcript("Can I get the member ID and your date of birth?");
    await poll();
    assert.deepEqual(details(), { asked: ["insurance", "dob"], picked: ["insurance", "dob"] }, "in the order they asked");
    assert.equal($("#askBox").classList.contains("hidden"), false, "ask card showing");
    assert.match($("#askQuote").textContent, /member ID and your date of birth/);
    assert.equal($("#giveBtn").textContent, "Say these 2");
    tickBox("name", true);
    assert.equal($("#giveBtn").textContent, "Say these 3");
    await $("#giveBtn").onclick();
    await sleep(50);
    assert.equal(said.at(-1).content, "Insurance: Blue Cross. Member ID: X, D, H, 1, 2, 3. Date of birth: March 4, 2005. Name: Bar Test.",
      "first asked, first said; then what you added");
    assert.deepEqual(JSON.parse(sent.filter((x) => x.p === "/api/give").at(-1).opts.body).say, ["insurance", "dob", "name"]);
    assert.deepEqual(details(), { asked: [], picked: [] });
    assert.equal($("#askBox").classList.contains("hidden"), true, "ask card gone");
    assert.equal($("#giveBtn2").textContent, "Choose what to say");
    assert.equal($("#giveBtn2").disabled, true);
  });
  await test("A question that goes away unanswered unticks what the app ticked", async () => {
    await transcript("What's your phone number?");
    await poll();
    tickBox("email", true);
    assert.deepEqual(details(), { asked: ["phone"], picked: ["phone", "email"] });
    // the server drops the suggestion (here: answered from elsewhere)
    await post("/api/give", { fields: ["phone"] });
    await poll();
    assert.deepEqual(details(), { asked: [], picked: ["email"] }, "your own tick stays");
    tickBox("email", false);
  });
  await test("While a Say is on its way, it can't be tapped again; ticks made meanwhile stay", async () => {
    showQuestion(["dob"]);
    sayDelay = 300;
    const before = said.length;
    const first = $("#giveBtn").onclick();
    tickBox("email", true);
    assert.equal($("#giveBtn").disabled, true, "still disabled after ticking another box");
    assert.equal($("#giveBtn").textContent, "Saying…");
    await $("#giveBtn").onclick(); // second tap does nothing
    await first;
    sayDelay = 0;
    assert.equal(said.length - before, 1, "said once");
    assert.match(said.at(-1).content, /^Date of birth: /, "only what was ticked at the tap");
    assert.deepEqual(details(), { asked: [], picked: ["email"] }, "email ticked meanwhile stays");
    tickBox("email", false);
  });
  await test("A new question unticks the old one's ticks (not yours), and keeps your unticks", async () => {
    tickBox("name", true);                     // yours
    showQuestion(["dob"]);
    showQuestion(["phone"]);                   // a different question replaces it
    assert.deepEqual(details(), { asked: ["phone"], picked: ["name", "phone"] }, "stale date of birth unticked");
    showQuestion(["dob", "insurance"]);
    $("#askRows")._on.change({ target: { type: "checkbox", checked: false, value: "insurance" } }); // you untick it
    showQuestion(["dob", "insurance", "phone"]); // follow-up merged in
    assert.deepEqual(details().picked.sort(), ["dob", "name", "phone"], "insurance stays unticked");
    clearQuestion();                           // goes away unanswered
    assert.deepEqual(details(), { asked: [], picked: ["name"] }, "only the app's ticks removed");
    tickBox("name", false);
  });
  await test("Already ticked by you, then asked: still yours when the question goes away", async () => {
    tickBox("phone", true);
    showQuestion(["phone"]);
    clearQuestion();
    assert.deepEqual(details().picked, ["phone"]);
    tickBox("phone", false);
  });
  await test("Spell: the button spells what's checked; 'can you spell that?' offers what was just said", async () => {
    const lastGive = () => JSON.parse(sent.filter((x) => x.p === "/api/give").at(-1).opts.body);
    showQuestion(["name", "email"]);
    assert.equal($("#spellBtn").classList.contains("hidden"), false);
    await $("#spellBtn").onclick(); await sleep(50);
    assert.deepEqual([lastGive().say, lastGive().spell], [["name", "email"], true]);
    assert.equal(said.at(-1).content, "Name, spelled: B, A, R. T, E, S, T. Email, spelled: B, A, R, at, E, X, A, M, P, L, E, dot, C, O, M.");
    await transcript("Sorry, can you spell that for me?");
    await poll();
    assert.equal($("#askHead").textContent, "They asked you to spell it");
    assert.deepEqual(details().asked, ["name", "email"], "what was just said");
    assert.equal($("#giveBtn").textContent, "Spell these 2");
    assert.equal($("#spellBtn").textContent, "Say", "or just say it");
    await $("#giveBtn").onclick(); await sleep(50);
    assert.equal(lastGive().spell, true);
    assert.ok(lastGive().answered.includes("spell"));
    await transcript("Could you spell your last name?");
    await poll();
    assert.deepEqual(details().asked, ["name"], "what they named");
    assert.equal($("#giveBtn").textContent, "Spell this one");
    clearQuestion();
    assert.equal($("#askHead").textContent, "They asked");
  });
  await test("Spell mode is one question's: nothing said, nothing to spell; a new call forgets; Say still says", async () => {
    const lastGive = () => JSON.parse(sent.filter((x) => x.p === "/api/give").at(-1).opts.body);
    // In spell mode, the other button says it normally
    showQuestion(["spell", "dob"]);
    assert.equal($("#giveBtn").textContent, "Spell this one");
    await $("#spellBtn").onclick(); await sleep(50);
    assert.equal(lastGive().spell, undefined, "said, not spelled");
    assert.ok(lastGive().answered.includes("spell"));
    // A new call: what was said on the last one isn't offered
    ctx.__app.trackCall({ provider: "Someone New", status: "Ringing your phone…", providerDone: false, seconds: null });
    showQuestion(["spell"]);
    assert.deepEqual(details().asked, [], "nothing said on this call yet");
    assert.equal($("#askHead").textContent, "They asked", "no spell mode left behind");
    tapIn("#chips", "[data-chip]", { chip: "phone" });
    assert.equal($("#giveBtn2").textContent, "Say this one");
    tapIn("#chips", "[data-chip]", { chip: "phone" });
    ctx.__app.trackCall(null);
    ctx.__app.setS({});
  });
  await test("'Can you spell that?' long after anything was said (likely you, asking them) offers nothing", async () => {
    showQuestion(["name"]);
    await $("#giveBtn").onclick(); await sleep(50);
    ctx.__app.ageLastSaid(3 * 60 * 1000);
    showQuestion(["spell"]);
    assert.deepEqual(details().asked, [], "said 3 minutes ago");
    assert.equal($("#askHead").textContent, "They asked");
    ctx.__app.ageLastSaid(-3 * 60 * 1000);
    showQuestion(["spell"]);
    assert.deepEqual(details().asked, ["name"], "said just now");
    ctx.__app.ageLastSaid(5 * 60 * 1000);
    ctx.__app.reload(); // My Details or a recap change while the card is up
    assert.deepEqual(details().asked, ["name"], "decided when they asked, not again later");
    ctx.__app.ageLastSaid(-5 * 60 * 1000);
    clearQuestion();
  });
  await test("A detail they asked for that you fill in mid-call gets checked; what you unchecked stays unchecked", async () => {
    const saved = mem.cp_details;
    showQuestion(["pharmacy", "dob"]);
    assert.deepEqual(details().picked, ["dob"], "no pharmacy saved yet");
    $("#askRows")._on.change({ target: { type: "checkbox", checked: false, value: "dob" } }); // you uncheck it
    $("#meBtn").onclick();
    $("#d_pharmacy").value = "CVS, 210 Main St";
    tapIn("#sheetWrap", "[data-save-details]");
    assert.deepEqual(details().picked, ["pharmacy"], "the pharmacy, now that it's there");
    clearQuestion();
    if (saved === undefined) delete mem.cp_details; else mem.cp_details = saved;
    ctx.__app.reload();
  });
  await test("Say sheet: 'Played to everyone N min ago' keeps up while it's open", async () => {
    const S0 = ctx.__app.S;
    ctx.__app.setS({ ...S0, call: { provider: "Blue Cross", noticeAgo: 20 } });
    openSheet("say");
    assert.match($("#sheet").innerHTML, /id="noticeSub"[^>]*>Played to everyone just now</);
    ctx.__app.setS({ ...S0, call: { provider: "Blue Cross", noticeAgo: 150 } });
    ctx.__app.refreshNotice();
    assert.equal($("#noticeSub").textContent, "Played to everyone 2 min ago");
    tapIn("#sheetWrap", "[data-sheet-close]");
    ctx.__app.setS(S0);
  });
  await test("Add another detail opens the rest; chips give a detail with no question", async () => {
    showQuestion(["dob"]);
    assert.equal($("#moreRows").classList.contains("hidden"), true);
    $("#moreBtn").onclick();
    assert.equal($("#moreRows").classList.contains("hidden"), false);
    assert.match($("#moreRows").innerHTML, /value="name"[\s\S]*Bar Test/);
    clearQuestion();
    assert.match($("#chips").innerHTML, /data-chip="name"[\s\S]*data-chip="dob"/);
    tapIn("#chips", "[data-chip]", { chip: "name" });
    assert.equal($("#giveBtn2").textContent, "Say this one");
    assert.match($("#chips").innerHTML, /class="chip on" data-chip="name"/);
    tapIn("#chips", "[data-chip]", { chip: "name" });
    assert.deepEqual(details().picked, []);
  });

  // ===== My Details =====
  await test("My Details: filled in from the server at first; what you save is used for Give", async () => {
    assert.equal($("#hello").textContent, "Hi Bar", "server's name shown before you save anything");
    assert.equal($("#meBtn").textContent, "BT");
    $("#meBtn").onclick();
    assert.match($("#sheet").innerHTML, /value="Bar Test"/, "form filled in from the server");
    assert.match($("#sheet").innerHTML, /value="XDH123"/);
    $("#d_name").value = "Bar Shalev Merin";
    $("#d_memberId").value = "zz-987";
    tapIn("#sheetWrap", "[data-save-details]");
    assert.equal($("#sheetWrap").classList.contains("hidden"), true, "sheet closed");
    assert.equal(JSON.parse(mem.cp_details).name, "Bar Shalev Merin", "saved on the phone");
    assert.equal($("#meBtn").textContent, "BS");
    showQuestion(["name", "insurance"]);
    await $("#giveBtn").onclick();
    await sleep(50);
    // your saved name and member ID; the insurer as the server had it (you didn't change it)
    assert.equal(said.at(-1).content, "Name: Bar Shalev Merin. Insurance: Blue Cross. Member ID: Z, Z, 9, 8, 7.");
    assert.equal(JSON.parse(sent.at(-1).opts.body).details.name, "Bar Shalev Merin", "details sent with the Give");
  });
  await test("My Details: what you clear stays cleared, in the form and when it's said", async () => {
    const saved = mem.cp_details;
    $("#meBtn").onclick();
    assert.match($("#sheet").innerHTML, /id="d_insurer"[^>]*value="Blue Cross"/);
    $("#d_insurer").value = "";
    tapIn("#sheetWrap", "[data-save-details]");
    $("#meBtn").onclick();
    assert.match($("#sheet").innerHTML, /id="d_insurer"[^>]*value=""/, "not the server's Blue Cross again");
    tapIn("#sheetWrap", "[data-sheet-close]");
    showQuestion(["insurance"]);
    await $("#giveBtn").onclick(); await sleep(50);
    assert.equal(said.at(-1).content, "Member ID: Z, Z, 9, 8, 7.", "nor said");
    mem.cp_details = saved; ctx.__app.reload();
  });
  await test("With the keyboard up, sheets fit the part of the screen you can see", async () => {
    const vv = ctx.window.visualViewport;
    vv._on.resize();
    assert.deepEqual([$("#sheetWrap").style.top, $("#sheetWrap").style.height], ["120px", "500px"]);
    Object.assign(vv, { height: 844, offsetTop: 0 }); vv._on.resize();
    assert.deepEqual([$("#sheetWrap").style.top, $("#sheetWrap").style.height], ["0px", "844px"], "keyboard down: the whole screen");
  });
  await test("Tapping outside a sheet you've changed keeps it open: Save or Cancel", async () => {
    $("#meBtn").onclick();
    tapIn("#sheetWrap", "[data-scrim]");
    assert.equal($("#sheetWrap").classList.contains("hidden"), true, "nothing changed: it closes");
    $("#meBtn").onclick();
    $("#d_email").value = "new@example.com";
    $("#sheetWrap")._on.input({ target: $("#d_email") });
    tapIn("#sheetWrap", "[data-scrim]");
    assert.equal($("#sheetWrap").classList.contains("hidden"), false, "still open, with what you typed");
    assert.equal($("#toast").textContent, "Tap Save to keep your changes, or Cancel.");
    tapIn("#sheetWrap", "[data-sheet-close]");
    assert.equal($("#sheetWrap").classList.contains("hidden"), true, "Cancel closes it");
    $("#meBtn").onclick();
    tapIn("#sheetWrap", "[data-scrim]");
    assert.equal($("#sheetWrap").classList.contains("hidden"), true, "a fresh sheet, unchanged");
  });
  await test("Birthdays come from a calendar; what was typed before carries over", async () => {
    $("#meBtn").onclick();
    assert.match($("#sheet").innerHTML, /id="d_dob" type="date" value="2005-03-04"/, "the server's 'March 4, 2005' in the picker");
    assert.match($("#sheet").innerHTML, /id="d_holderDob" type="date"/);
    $("#d_dob").value = "2001-02-03";
    tapIn("#sheetWrap", "[data-save-details]");
    assert.equal(JSON.parse(mem.cp_details).dob, "2001-02-03");
    showQuestion(["dob"]);
    assert.match($("#askRows").innerHTML, /Date of birth[\s\S]*February 3, 2001/);
    clearQuestion();
    mem.cp_details = JSON.stringify({ ...JSON.parse(mem.cp_details), dob: "sometime in spring" });
    ctx.__app.reload();
    $("#meBtn").onclick();
    assert.match($("#sheet").innerHTML, /Saved as “sometime in spring”/);
    $("#d_dob").value = "";
    tapIn("#sheetWrap", "[data-save-details]");
    assert.equal(JSON.parse(mem.cp_details).dob, "sometime in spring", "kept until you pick a date");
    // Read strictly: no guessed year, no Feb 30 rolled into March
    for (const [text, iso] of [["March 4", ""], ["Feb 30, 2005", ""], ["3/4/45", ""], ["3/4/2005", "2005-03-04"], ["4 March 2005", "2005-03-04"], ["2005-13-01", ""]]) {
      mem.cp_details = JSON.stringify({ ...JSON.parse(mem.cp_details), dob: text });
      ctx.__app.reload();
      $("#meBtn").onclick();
      assert.match($("#sheet").innerHTML, new RegExp(`id="d_dob" type="date" value="${iso}"`), text);
      if (!iso) assert.match($("#sheet").innerHTML, /Saved as “[^”]*”[\s\S]*data-clear-date="dob"/, text + " is shown, with Clear");
      tapIn("#sheetWrap", "[data-sheet-close]");
    }
    $("#meBtn").onclick();
    tapIn("#sheetWrap", "[data-clear-date]", { clearDate: "dob" });
    assert.doesNotMatch($("#sheet").innerHTML, /Saved as/);
    $("#d_dob").value = "";
    tapIn("#sheetWrap", "[data-save-details]");
    assert.equal(JSON.parse(mem.cp_details).dob, "", "cleared");
  });
  await test("My Details: new fields and your own details are saved; backups keep them", async () => {
    $("#meBtn").onclick();
    assert.match($("#sheet").innerHTML, /id="d_groupNumber"[\s\S]*id="d_holderName"[\s\S]*id="d_holderDob"[\s\S]*id="d_pharmacy"/);
    tapIn("#sheetWrap", "[data-add-custom]");
    assert.match($("#sheet").innerHTML, /id="c_label_0"[\s\S]*id="c_value_0"/);
    $("#c_label_0").value = "Patient ID"; $("#c_value_0").value = "448812";
    $("#d_groupNumber").value = "G-77";
    tapIn("#sheetWrap", "[data-save-details]");
    const saved = JSON.parse(mem.cp_details);
    assert.equal(saved.groupNumber, "G-77");
    assert.equal(saved.name, "Bar Shalev Merin", "kept what was typed before adding a row");
    assert.deepEqual(saved.custom.map((c) => [c.label, c.value]), [["Patient ID", "448812"]]);
    assert.ok(saved.custom[0].id, "each of your own details has an id");
    assert.deepEqual(["12 Beacon St, Brookline, MA 02445", "12 Beacon St Brookline 02445", "12 Beacon St Brookline MA 02445", "12 Beacon St"].map((a) => ctx.__app.nearMe(a)),
      ["Brookline, MA 02445", "02445", "MA 02445", ""], "with no commas, just the state and ZIP (not the city's last letters)");
    const b = JSON.parse(JSON.stringify(ctx.__app.parseBackup(JSON.stringify({
      app: "call-copilot", providers: [], details: { custom: [{ label: "A", value: "1" }, { label: 5 }, "x"], groupNumber: "Z" },
    }))));
    assert.deepEqual(b.details.custom, [{ id: "c0", label: "A", value: "1" }], "old backups get ids");
    assert.equal(b.details.groupNumber, "Z");
  });
  await test("Ask card shows what will be said, and what's missing", async () => {
    mem.cp_details = JSON.stringify({ name: "Bar Shalev Merin", dob: "March 4, 2005", memberId: "XDH123", insurer: "Blue Cross MA" });
    ctx.__app.reload();
    showQuestion(["dob", "insurance", "pharmacy"]);
    const rows = $("#askRows").innerHTML;
    assert.match(rows, /Date of birth[\s\S]*March 4, 2005/);
    assert.match(rows, /Member ID[\s\S]*Blue Cross MA · XDH123/);
    assert.match(rows, /Pharmacy[\s\S]*Not saved yet/);
    assert.deepEqual(details().picked.sort(), ["dob", "insurance"], "a missing detail isn't ticked");
    assert.equal($("#giveBtn").textContent, "Say these 2");
    clearQuestion();
  });
  await test("Your own details go out with Give", async () => {
    mem.cp_details = JSON.stringify({ ...JSON.parse(mem.cp_details), custom: [{ label: "Patient ID", value: "448812" }] });
    ctx.__app.reload();
    assert.match($("#chips").innerHTML, /data-chip="custom:c0"[\s\S]*Patient ID/);
    tapIn("#chips", "[data-chip]", { chip: "custom:c0" });
    await $("#giveBtn2").onclick();
    await sleep(50);
    assert.equal(said.at(-1).content, "Patient ID: 4, 4, 8, 8, 1, 2.", "said like an ID");
    assert.deepEqual(JSON.parse(sent.at(-1).opts.body).say.map((c) => [c.label, c.value]), [["Patient ID", "448812"]]);
  });
  await test("A checked detail you remove or empty in My Details is unchecked", async () => {
    const saved = mem.cp_details;
    tapIn("#chips", "[data-chip]", { chip: "custom:c0" });
    tapIn("#chips", "[data-chip]", { chip: "dob" });
    assert.equal($("#giveBtn2").textContent, "Say these 2");
    $("#meBtn").onclick();
    tapIn("#sheetWrap", "[data-remove-custom]", { removeCustom: "0" });
    $("#d_dob").value = ""; $("#d_name").value = "Bar Shalev Merin";
    tapIn("#sheetWrap", "[data-save-details]");
    assert.deepEqual(JSON.parse(mem.cp_details).custom, []);
    assert.deepEqual(details().picked, [], "the removed detail and the emptied date of birth (not the server's again)");
    mem.cp_details = saved; ctx.__app.reload();
  });

  // ===== Say sheet =====
  await test("Say sheet: notice, phrases with your name, and anything you type", async () => {
    openSheet("say");
    assert.match($("#sheet").innerHTML, /Play AI notice[\s\S]*data-extra="hold"[\s\S]*Bar will answer that[\s\S]*Can you repeat that\?/);
    tapIn("#sheetWrap", "[data-extra]", { extra: "bar" });
    await sleep(50);
    assert.equal(said.at(-1).content, "Bar will answer that one.");
    tapIn("#sheetWrap", "[data-extra]", { extra: "repeat" });
    await sleep(50);
    assert.equal(said.at(-1).content, "Sorry, could you repeat that?");
    tapIn("#sheetWrap", "[data-notice]");
    await sleep(50);
    assert.equal(said.at(-1).content, "This call includes an AI assistant for Bar and is being transcribed.");
  });
  await test("Return in the Say field doesn't send again while a Say is on its way", async () => {
    showQuestion(["name"]); await $("#giveBtn").onclick(); await sleep(50); clearQuestion(); // something said first
    openSheet("say");
    sayDelay = 300;
    const before = said.length;
    $("#custom").value = "My member ID is on the card";
    const first = $("#sayCustom").onclick();
    $("#custom")._on.keydown({ key: "Enter", isComposing: false });
    $("#custom")._on.keydown({ key: "Enter", isComposing: false });
    await first; await sleep(50);
    sayDelay = 0;
    assert.equal(said.length - before, 1, "said once");
    assert.equal(JSON.parse(sent.filter((x) => x.p === "/api/give").at(-1).opts.body).details.name, "Bar Shalev Merin", "your details go with it");
    tapIn("#sheetWrap", "[data-sheet-close]");
    showQuestion(["spell"]);
    assert.deepEqual(details().asked, [], "'can you spell that?' after something typed: not the details said before it");
    clearQuestion();
  });
  await test("A new question closes an open sheet and the keypad, so the Say button is in front", async () => {
    openSheet("say");
    assert.equal($("#sheetWrap").classList.contains("hidden"), false);
    $("#keypad").classList.remove("hidden");
    await transcript("Can I get your email address?");
    await poll();
    assert.equal($("#sheetWrap").classList.contains("hidden"), true, "sheet closed");
    assert.equal(ctx.__app.sheetKind, "");
    assert.equal($("#keypad").classList.contains("hidden"), true, "keypad hidden");
    clearQuestion();
  });
  await test("A new question doesn't throw away a form you're filling in", async () => {
    openSheet("provider:new");
    $("#pName").value = "Half typed";
    await transcript("And what's your phone number?");
    await poll();
    assert.equal(ctx.__app.sheetKind, "provider:new", "the form stays open");
    assert.equal($("#pName").value, "Half typed");
    tapIn("#sheetWrap", "[data-sheet-close]");
    clearQuestion();
  });

  // ===== One-tap calls =====
  await test("During a one-tap call, a new question closes the open keypad", async () => {
    const r = await post("/api/call", { name: "Dr Lee", number: "617-555-9999" });
    assert.equal(r.status, 200, "call started");
    ctx.__app.go("call");
    await poll();
    assert.equal($("#callCard").classList.contains("hidden"), false, "call buttons showing");
    assert.equal($("#hangLabel").textContent, "Cancel", "not connected yet");
    $("#keysBtn").onclick();
    await poll();
    assert.equal($("#keypad").classList.contains("hidden"), false, "keypad stays open between polls");
    await transcript("And what's your date of birth?");
    await poll();
    assert.equal($("#keypad").classList.contains("hidden"), true, "keypad closed for the question");
    assert.equal($("#askBox").classList.contains("hidden"), false, "question showing");
    clearQuestion();
    await hangup();
    await poll();
  });
  await test("Phone menu buttons press their digit", async () => {
    await post("/api/call", { name: "Blue Cross", number: "800-555-0110" });
    ctx.__app.go("call");
    await transcript("For claims, press 2. To speak with a representative, press 0.");
    await poll();
    assert.match($("#menuGrid").innerHTML, /data-press="2"[\s\S]*Claims[\s\S]*data-press="0"[\s\S]*Representative/);
    const before = sent.filter((x) => x.p === "/api/keypad").length;
    tapIn("#menuGrid", "[data-press]", { press: "2" });
    await sleep(50);
    const k = sent.filter((x) => x.p === "/api/keypad"); // sent; the mock call isn't connected, so the server refuses it
    assert.equal(k.length, before + 1);
    assert.equal(JSON.parse(k.at(-1).opts.body).digits, "2");
    await hangup();
    await poll();
  });
  await test("Keypad: digits go out one at a time, in order, and show what you typed", async () => {
    const press = (d) => $("#keys")._on.click({ target: { closest: (s) => (s === "[data-key]" ? { dataset: { key: d } } : null) } });
    const keypadPosts = () => sent.filter((x) => x.p === "/api/keypad").map((x) => JSON.parse(x.opts.body).digits);
    const before = keypadPosts().length;
    $("#keyDisplay").textContent = "";
    press("1"); press("2"); press("3");
    assert.equal($("#keyDisplay").textContent, "123");
    assert.ok(keypadPosts().length - before <= 1, "not all sent at once");
    await sleep(300);
    assert.deepEqual(keypadPosts().slice(before), ["1", "2", "3"], "in order");
  });
  await test("Call timer reads like the iPhone: 4:12, 1:15:03, never negative", async () => {
    assert.equal(fmtTimer(252), "4:12");
    assert.equal(fmtTimer(4503), "1:15:03");
    assert.equal(fmtTimer(-5), "0:00");
  });
  await test("Status card says what's happening at each moment", async () => {
    const v = (S, o = {}) => JSON.parse(JSON.stringify(ctx.__app.callView(
      { live: false, sensitive: false, phase: { kind: "", seconds: null, rep: "", menu: [] }, call: null, ...S }, { name: "Bar", ...o })));
    const call = (x) => ({ provider: "Blue Cross MA", status: "Connected", aiOn: true, providerDone: false, seconds: 30, ...x });
    const phase = (kind, x = {}) => ({ kind, seconds: 5, rep: "", menu: [], ...x });
    assert.deepEqual(pick(v({ call: call({ status: "Ringing your phone…", seconds: null }) }), "title", "sub", "below"),
      { title: "Answer your phone, then press 1", sub: "Then I'll call Blue Cross MA.", below: "connecting" });
    assert.equal(v({ call: call({ status: "Press 1 on your phone to connect", seconds: null }) }).title, "Press 1 on your phone");
    assert.equal(v({ call: call({ status: "Calling", seconds: null }) }).title, "Calling Blue Cross MA…");
    assert.deepEqual(pick(v({ live: true, call: call(), phase: phase("menu") }), "tone", "title", "below"),
      { tone: "busy", title: "You're in their phone menu", below: "menu" });
    assert.deepEqual(pick(v({ live: true, call: call(), phase: phase("hold", { seconds: 343 }) }), "title", "sub", "below"),
      { title: "On hold · 5:43", sub: "I'll step off in a moment to save money.", below: "hold" });
    // The AI stepped off on hold (it only heard music) or after an hour
    assert.deepEqual(pick(v({ live: false, call: call({ aiOn: false, aiPaused: "hold" }), phase: phase("hold", { seconds: 65 }) }), "tone", "title", "sub", "below"),
      { tone: "busy", title: "On hold · 1:05", sub: "I stepped off to save money. Tap below when someone picks up.", below: "paused" });
    assert.deepEqual(pick(v({ live: false, call: call({ aiOn: false, aiPaused: "cap" }) }), "title", "sub"),
      { title: "Connected · AI is off", sub: "I left after an hour, so a long call can't run up a bill. Tap AI to bring me back." });
    assert.equal(v({ live: true, call: call(), phase: phase("person", { rep: "Maria" }) }).title, "Maria is on the line");
    assert.equal(v({ live: true, call: call(), phase: phase("person") }).title, "Someone's on the line");
    assert.equal(v({ live: false, call: call({ aiOn: false }) }).title, "Connected · AI is off");
    assert.equal(v({ live: false, call: call({ aiOn: true }) }).title, "Connected · AI joining…");
    assert.equal(v({ live: true, call: call() }).title, "Connected");
    const priv = v({ live: true, call: call(), sensitive: true, phase: phase("person", { rep: "Maria" }) });
    assert.deepEqual(pick(priv, "tone", "title", "below"), { tone: "warn", title: "They asked for something private", below: "talk" });
    assert.match(priv.sub, /“Bar will answer that\.”/);
    assert.equal(v({ live: true }).title, "Listening on your merged call");
    assert.equal(v({ live: true, call: call({ status: "Connected (AI failed: boom)" }) }).sub, "Connected (AI failed: boom)");
    assert.equal(v({ live: true, call: call({ status: "AI notice failed (boom). Tap Play AI notice." }), phase: phase("menu") }).sub,
      "AI notice failed (boom). Tap Play AI notice.", "a server error shows whatever the moment");
    assert.equal(v({}, { ended: { provider: "X", reason: "Couldn't dial: Invalid number.", ai: false } }).sub, "Couldn't dial: Invalid number.");
    assert.equal(v({}).title, "No call right now");
    const ended = v({}, { ended: { provider: "Blue Cross MA", seconds: 1080, reason: "They hung up" } });
    assert.deepEqual(pick(ended, "tone", "title", "below"), { tone: "off", title: "Call ended · 18 min", below: "ended" });
    assert.equal(ended.sub, "They hung up. Your recap will be ready in about a minute.");
    assert.equal(v({}, { ended: { provider: "X", seconds: null, reason: "No answer", ai: false } }).sub, "No answer.");
    assert.equal(v({ call: call({ providerDone: true, status: "They hung up" }) }, { ended: { provider: "Blue Cross MA", seconds: 60, reason: "They hung up" } }).below, "ended");
  });
  await test("Call ended stays on screen with what was heard, and Call again dials the same provider", async () => {
    mem.cp_providers = JSON.stringify([{ id: "p9", name: "Blue Cross", phone: "800-555-0110", type: "Insurance" }]);
    ctx.__app.reload();
    await poll();
    tapIn("#provs", "[data-call]", { call: "p9" });
    await sleep(150);
    const calls = () => sent.filter((x) => x.p === "/api/call");
    assert.equal(JSON.parse(calls().at(-1).opts.body).me, "Bar Shalev Merin", "your name goes with the call");
    await transcript("Your reference number is CLM-88231.");
    await poll();
    await hangup();
    await poll();
    assert.match($("#statusTitle").textContent, /^Call ended/);
    assert.match($("#endedBox").innerHTML, /CLM-88231[\s\S]*data-copy="CLM-88231"[\s\S]*data-call-again/);
    assert.equal($("#callCard").classList.contains("hidden"), true, "no call buttons after the call");
    await poll();
    assert.match($("#statusTitle").textContent, /^Call ended/, "still showing on the next poll");
    const n = calls().length;
    tapIn("#endedBox", "[data-call-again]");
    await sleep(150);
    assert.equal(calls().length, n + 1);
    assert.equal(JSON.parse(calls().at(-1).opts.body).name, "Blue Cross");
    assert.doesNotMatch($("#statusTitle").textContent, /^Call ended/, "a new call replaces the ended screen");
    await hangup();
    await poll();
    ctx.__app.go("home");
  });

  await test("After they hang up, more check-ins don't lose what the ended screen knows", async () => {
    const live = { provider: "Blue Cross", status: "Connected", aiOn: true, providerDone: false, seconds: 60 };
    const done = { ...live, aiOn: false, providerDone: true, status: "They hung up", seconds: 1080 };
    ctx.__app.setS({ live: true, heard: { refs: ["R-1"], rep: "Maria" } });
    ctx.__app.trackCall(live);
    ctx.__app.setS({ live: false, heard: { refs: [], rep: "" } });
    ctx.__app.trackCall(done); ctx.__app.trackCall(done); ctx.__app.trackCall(done); ctx.__app.trackCall(null);
    const e = JSON.parse(JSON.stringify(ctx.__app.ended));
    assert.deepEqual(pick(e, "ai", "reason", "seconds"), { ai: true, reason: "They hung up", seconds: 1080 });
    assert.deepEqual(e.heard, { refs: ["R-1"], rep: "Maria" });
    assert.equal(ctx.__app.callView({ call: null }, { ended: ctx.__app.ended }).sub, "They hung up. Your recap will be ready in about a minute.");
    ctx.__app.go("call");
    showQuestion(["dob"]); // a question the server still remembers from the call
    assert.equal($("#askBox").classList.contains("hidden"), true, "not under Call ended");
    clearQuestion();
    ctx.__app.go("home");
  });

  // ===== Phase 2: between calls =====
  await test("Follow-up dates from what was said", async () => {
    const sat = new Date(2026, 9, 3, 15, 30).getTime(); // Sat, Oct 3 2026, 3:30 PM
    const f = (t) => { const r = ctx.__app.followupDate(t, sat); return r && new Date(r.due).toDateString(); };
    const on = (y, m, d) => new Date(y, m, d).toDateString();
    assert.equal(f("Decision in 7 to 10 business days."), on(2026, 9, 16), "10 business days, weekends skipped");
    assert.equal(f("within three business days"), on(2026, 9, 7));
    assert.equal(f("give it 5 days"), on(2026, 9, 8));
    assert.equal(f("about two weeks"), on(2026, 9, 17));
    assert.equal(f("call back next week"), on(2026, 9, 10));
    assert.equal(f("try again tomorrow"), on(2026, 9, 4));
    assert.equal(f("call back Tuesday"), on(2026, 9, 6));
    assert.equal(f("next Saturday"), on(2026, 9, 10), "the next one, not today");
    assert.equal(f("I have you down for Tuesday, January 5 at 10:30 AM"), on(2027, 0, 5), "a weekday with its date is that date, not the next Tuesday");
    assert.equal(f("Tuesday, Oct. 20th works"), on(2026, 9, 20));
    assert.equal(f("Tuesday 10/20"), on(2026, 9, 20));
    assert.equal(f("The visit on Saturday, September 12 was denied."), null, "a past visit's weekday isn't a follow-up either");
    assert.equal(f("on October 15th"), on(2026, 9, 15));
    assert.equal(f("by Jan 5"), on(2027, 0, 5), "past this year: next year");
    assert.equal(f("by 10/20"), on(2026, 9, 20));
    assert.equal(f("born 3/4/2005"), null, "not a date of birth");
    assert.equal(f("Thanks, have a good one."), null);
    // Things that sound like dates but aren't when to follow up
    assert.equal(f("This is about the visit on September 12."), null, "a recent date of service is in the past");
    assert.equal(f("The 9/12 visit was denied; resubmit by 10/20."), on(2026, 9, 20), "the past date is skipped, the next one used");
    assert.equal(f("Your claim was received 3 days ago. We'll call you Monday."), on(2026, 9, 5), "'ago' is the past");
    assert.equal(f("Take it twice a day"), null);
    assert.equal(f("Our office hours are Monday through Friday, 8 AM to 5 PM."), null, "office hours");
    assert.equal(f("on Feb 30"), null, "no such day");
    assert.equal(f("Born 3/4/05"), null);
    assert.equal(f("It's about a 1/2 hour wait"), null);
    assert.equal(f("You may 2 or 3 things"), null);
    assert.equal(ctx.__app.followupDate("in 5 days", 0), null, "no call time, no date");
    assert.equal(ctx.__app.followupDate("Dr. Lee said to call back in 5 days.", sat).phrase, "Dr. Lee said to call back in 5 days");
    assert.equal(f("Date of birth, March 4, 2005."), null, "a written year in the past");
    assert.equal(f("The visit on June 3, 2026 was denied."), null);
    assert.equal(f("Your hearing is on January 12, 2027."), on(2027, 0, 12), "a written year in the future");
    assert.equal(new Date(ctx.__app.followupDate("in 5 days", sat).due).getHours(), 9, "9 AM");
    assert.equal(ctx.__app.followupDate("Okay. Decision in 7 to 10 business days. Bye.", sat).phrase, "Decision in 7 to 10 business days");
    const now = new Date(2026, 9, 10, 12).getTime();
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.__app.dueLabel(new Date(2026, 9, 10, 9).getTime(), now))), { text: "Due today", late: true });
    assert.equal(ctx.__app.dueLabel(new Date(2026, 9, 8, 9).getTime(), now).text.startsWith("Overdue · "), true);
    assert.equal(ctx.__app.dueLabel(new Date(2026, 9, 11, 9).getTime(), now).text, "Tomorrow");
  });
  await test("To do: soonest first, late ones flagged, Call pill, hidden when empty", async () => {
    const day = 86400000, now = Date.now();
    mem.cp_providers = JSON.stringify([{ id: "p1", name: "Blue Cross MA", phone: "800-555-0110", type: "Insurance" }]);
    mem.cp_followups = JSON.stringify([
      { id: "f2", providerId: "", provider: "Dr. Lee", note: "Ask about the referral", due: now + 3 * day, ref: "", recapId: "" },
      { id: "f1", providerId: "p1", provider: "Blue Cross MA", note: "Check claim CLM-88231", due: now, ref: "CLM-88231", recapId: "" },
    ]);
    ctx.__app.reload();
    const html = $("#todo").innerHTML;
    assert.equal($("#todoBox").classList.contains("hidden"), false);
    assert.match(html, /Check claim CLM-88231[\s\S]*Due today[\s\S]*data-call="p1"[\s\S]*Ask about the referral/);
    assert.doesNotMatch(html.split("Ask about the referral")[1], /data-call=/, "no Call pill for a provider you don't have");
    mem.cp_followups = "[]"; ctx.__app.reload();
    assert.equal($("#todoBox").classList.contains("hidden"), true);
  });
  await test("Follow-up sheet: add, change, Remind me, Done", async () => {
    ctx.__app.newFollowup({ providerId: "p1", note: "Check claim CLM-88231", ref: "CLM-88231" });
    assert.match($("#sheet").innerHTML, /New Follow-up[\s\S]*value="Check claim CLM-88231"/);
    $("#fNote").value = "Check claim CLM-88231"; $("#fDate").value = "2026-10-16"; $("#fProvider").value = "p1";
    tapIn("#sheetWrap", "[data-save-followup]");
    const saved = JSON.parse(mem.cp_followups);
    assert.equal(saved.length, 1);
    assert.equal(new Date(saved[0].due).toDateString(), new Date(2026, 9, 16).toDateString());
    assert.equal(new Date(saved[0].due).getHours(), 9);
    assert.deepEqual([saved[0].provider, saved[0].ref], ["Blue Cross MA", "CLM-88231"]);
    tapIn("#todo", "[data-open-followup]", { openFollowup: saved[0].id });
    const sheet = $("#sheet").innerHTML;
    assert.match(sheet, /Remind me[\s\S]*Call Blue Cross MA[\s\S]*Done/);
    const ics = decodeURIComponent(sheet.match(/href="data:text\/calendar;charset=utf-8,([^"]+)"/)[1]);
    assert.match(ics, /DTSTART:2026101\dT\d{6}Z/);
    assert.match(ics, /SUMMARY:Follow up: Check claim CLM-88231/);
    assert.match(ics, /BEGIN:VALARM[\s\S]*TRIGGER:PT0M/);
    $("#fNote").value = "Check claim CLM-88231 again"; $("#fDate").value = "2026-10-19"; $("#fProvider").value = "p1";
    tapIn("#sheetWrap", "[data-save-followup]");
    assert.equal(JSON.parse(mem.cp_followups)[0].note, "Check claim CLM-88231 again");
    assert.equal(JSON.parse(mem.cp_followups).length, 1, "changed, not added");
    tapIn("#todo", "[data-open-followup]", { openFollowup: saved[0].id });
    tapIn("#sheetWrap", "[data-done-followup]");
    assert.deepEqual(JSON.parse(mem.cp_followups), []);
    assert.equal($("#sheetWrap").classList.contains("hidden"), true);
  });
  await test("A follow-up with an emoji in a long note still opens", async () => {
    mem.cp_followups = JSON.stringify([{ id: "fe", providerId: "", provider: "", note: "x".repeat(53) + "🙂" + "y".repeat(40), due: Date.now(), ref: "", recapId: "" }]);
    ctx.__app.reload();
    tapIn("#todo", "[data-open-followup]", { openFollowup: "fe" });
    assert.match($("#sheet").innerHTML, /Remind me[\s\S]*data-done-followup/);
    const ics = decodeURIComponent($("#sheet").innerHTML.match(/href="data:text\/calendar;charset=utf-8,([^"]+)"/)[1]);
    assert.ok(ics.split("\r\n").every((l) => new TextEncoder().encode(l).length <= 75), "lines at most 75 bytes");
    tapIn("#sheetWrap", "[data-done-followup]");
  });
  await test("A recap suggests a follow-up: Add, Change, No thanks", async () => {
    const at = new Date(2026, 9, 3, 15).getTime();
    mem.cp_recaps = JSON.stringify([
      { id: "S1", provider: "Blue Cross MA", providerId: "p1", at, minutes: 12, rep: "Maria", refs: ["CLM-88231"], times: [],
        summary: "Spoke with Maria about the denied claim. She reopened it; decision in 7 to 10 business days." },
      { id: "S2", provider: "Blue Cross MA", at: at - 1000, minutes: 3, rep: "", refs: [], times: ["Call back Tuesday"], summary: "" },
    ]);
    mem.cp_seenRecaps = JSON.stringify(["S1", "S2"]);
    ctx.__app.reload();
    tapIn("#recaps", "[data-open-recap]", { openRecap: "S1" });
    assert.match($("#sheet").innerHTML, /Follow up Fri, Oct 16\?[\s\S]*Check claim CLM-88231[\s\S]*decision in 7 to 10 business days[\s\S]*data-add-suggested/);
    tapIn("#sheetWrap", "[data-add-suggested]");
    const f = JSON.parse(mem.cp_followups).at(-1);
    assert.deepEqual([f.note, f.ref, f.providerId, f.recapId], ["Check claim CLM-88231", "CLM-88231", "p1", "S1"]);
    assert.match($("#sheet").innerHTML, /Added to To do · Fri, Oct 16/);
    tapIn("#sheetWrap", "[data-sheet-close]");
    tapIn("#recaps", "[data-open-recap]", { openRecap: "S2" });
    assert.match($("#sheet").innerHTML, /Follow up Tue, Oct 6\?[\s\S]*Call Blue Cross MA back/);
    tapIn("#sheetWrap", "[data-change-suggested]");
    assert.match($("#sheet").innerHTML, /New Follow-up[\s\S]*value="Call Blue Cross MA back"/);
    tapIn("#sheetWrap", "[data-sheet-close]");
    tapIn("#recaps", "[data-open-recap]", { openRecap: "S2" });
    tapIn("#sheetWrap", "[data-dismiss-suggested]");
    assert.doesNotMatch($("#sheet").innerHTML, /data-add-suggested/);
    assert.equal(JSON.parse(mem.cp_recaps).find((r) => r.id === "S2").suggestDismissed, true);
    assert.match($("#sheet").innerHTML, /data-new-followup/, "you can still add one by hand");
    tapIn("#sheetWrap", "[data-sheet-close]");
  });
  await test("Provider page: numbers, to-dos, calls, Edit, Follow-up, Appointment", async () => {
    tapIn("#provs", "[data-open-provider]", { openProvider: "p1" });
    assert.equal($("#provider").classList.contains("hidden"), false);
    assert.equal($("#home").classList.contains("hidden"), true);
    const html = $("#providerBody").innerHTML;
    assert.match(html, /Blue Cross MA[\s\S]*Insurance · 800-555-0110[\s\S]*Your numbers here[\s\S]*Add a number/);
    assert.match(html, /To do[\s\S]*Check claim CLM-88231/);
    assert.match(html, /Calls[\s\S]*data-open-recap="S1"[\s\S]*Ref CLM-88231/);
    tapIn("#providerBody", "[data-edit-numbers]");
    tapIn("#sheetWrap", "[data-add-number]");
    $("#n_label_0").value = "Member services ID"; $("#n_value_0").value = "BC-55120";
    tapIn("#sheetWrap", "[data-save-numbers]");
    assert.deepEqual(JSON.parse(mem.cp_providers)[0].numbers.map((n) => [n.label, n.value]), [["Member services ID", "BC-55120"]]);
    assert.match($("#providerBody").innerHTML, /Member services ID[\s\S]*BC-55120/);
    tapIn("#providerBody", "[data-new-followup]");
    assert.match($("#sheet").innerHTML, /New Follow-up[\s\S]*<option value="p1" selected>/);
    tapIn("#sheetWrap", "[data-sheet-close]");
    tapIn("#providerBody", "[data-new-appt]");
    $("#aDate").value = "2026-11-02"; $("#aTime").value = "10:30"; $("#aRef").value = "";
    tapIn("#sheetWrap", "[data-save-new-appt]");
    const a = JSON.parse(mem.cp_appts).at(-1);
    assert.deepEqual([a.provider, a.providerId, new Date(a.when).getHours()], ["Blue Cross MA", "p1", 10]);
    assert.match($("#providerBody").innerHTML, /Coming up/);
    $("#editProviderBtn").onclick();
    assert.match($("#sheet").innerHTML, /Edit Provider/);
    tapIn("#sheetWrap", "[data-sheet-close]");
    ctx.__app.go("home");
  });
  await test("A follow-up keeps a deleted provider's name; any follow-up from a recap stops its suggestion; notes for unknown calls", async () => {
    mem.cp_followups = JSON.stringify([{ id: "fx", providerId: "gone", provider: "Old Clinic", note: "Ask again", due: Date.now(), ref: "", recapId: "" }]);
    ctx.__app.reload();
    tapIn("#todo", "[data-open-followup]", { openFollowup: "fx" });
    $("#fNote").value = "Ask again soon"; $("#fDate").value = "2026-10-20"; $("#fProvider").value = "";
    tapIn("#sheetWrap", "[data-save-followup]");
    assert.equal(JSON.parse(mem.cp_followups)[0].provider, "Old Clinic");
    mem.cp_followups = "[]";
    mem.cp_recaps = JSON.stringify([{ id: "S3", provider: "Phone call", at: Date.now() - 3600000, refs: [], times: ["Call back tomorrow"], summary: "" },
      ...JSON.parse(mem.cp_recaps).filter((r) => r.id !== "S3")]);
    ctx.__app.reload();
    tapIn("#recaps", "[data-open-recap]", { openRecap: "S3" });
    assert.match($("#sheet").innerHTML, /Call them back/, "not 'Call Phone call back'");
    tapIn("#sheetWrap", "[data-new-followup]");
    $("#fNote").value = "Call them back"; $("#fDate").value = "2026-10-21"; $("#fProvider").value = "";
    tapIn("#sheetWrap", "[data-save-followup]");
    assert.equal(JSON.parse(mem.cp_recaps).find((r) => r.id === "S3").suggestDismissed, true, "saved from the recap: no more suggestion");
    mem.cp_followups = "[]"; ctx.__app.reload();
  });
  await test("Calling a provider: their last reference and your numbers there are ready to give", async () => {
    await poll();
    tapIn("#provs", "[data-call]", { call: "p1" });
    await sleep(150);
    assert.equal(JSON.parse(sent.filter((x) => x.p === "/api/call").at(-1).opts.body).providerId, "p1");
    await poll();
    assert.match($("#chips").innerHTML, /data-chip="reference"[\s\S]*Reference number[\s\S]*Member services ID/);
    await transcript("Do you have a reference number from your last call?");
    await poll();
    assert.deepEqual(details().asked, ["reference"]);
    assert.match($("#askRows").innerHTML, /Reference number[\s\S]*call<\/span>[\s\S]*CLM-88231/);
    await $("#giveBtn").onclick(); await sleep(50);
    assert.equal(said.at(-1).content, "Reference number: C, L, M, 8, 8, 2, 3, 1.");
    assert.deepEqual(JSON.parse(sent.filter((x) => x.p === "/api/give").at(-1).opts.body).answered, ["reference"]);
    assert.equal(JSON.parse(sent.filter((x) => x.p === "/api/give").at(-1).opts.body).say[0].spell, true, "marked to be spelled");
    assert.equal(sent.filter((x) => x.p === "/api/give").at(-1).opts.headers["x-me"], encodeURIComponent("Bar"), "your first name goes along");
    await transcript("And what's your account number with us?");
    await poll();
    assert.deepEqual(details().asked.map((k) => k.slice(0, 5)), ["pnum:"], "the account question gets your number there");
    await $("#giveBtn").onclick(); await sleep(50);
    assert.equal(said.at(-1).content, "Member services ID: B, C, 5, 5, 1, 2, 0.");
    assert.deepEqual(JSON.parse(sent.filter((x) => x.p === "/api/give").at(-1).opts.body).answered, ["account"]);
    // A pick of theirs doesn't outlive the call
    tapIn("#chips", "[data-chip]", { chip: "reference" });
    assert.deepEqual(details().picked, ["reference"]);
    const gone = { provider: "Blue Cross MA", providerId: "p1", status: "They hung up", providerDone: true, seconds: 30 };
    ctx.__app.setS({ live: false, call: gone, heard: { refs: [], rep: "" } }); // what poll() sees, then hands to trackCall
    ctx.__app.trackCall(gone);
    assert.deepEqual(details().picked, [], "unchecked when they hang up");
    await post("/api/hangup"); await poll();
    ctx.__app.go("home");
  });
  await test("Mid-call changes show at once: a number you add for the asked account, a newer reference", async () => {
    mem.cp_providers = JSON.stringify([{ id: "p1", name: "Blue Cross MA", phone: "800-555-0110", type: "Insurance" }]);
    ctx.__app.reload();
    ctx.__app.setS({ live: true, lastHeard: "", call: { provider: "Blue Cross MA", providerId: "p1", status: "Connected", aiOn: true, seconds: 5 } });
    showQuestion(["account"]);
    assert.match($("#askRows").innerHTML, /Not saved yet/);
    openSheet("numbers:p1");
    tapIn("#sheetWrap", "[data-add-number]");
    $("#n_label_0").value = "Patient ID"; $("#n_value_0").value = "448812";
    tapIn("#sheetWrap", "[data-save-numbers]");
    assert.match($("#askRows").innerHTML, /Patient ID[\s\S]*448812/, "the asked account is your new number");
    assert.ok(details().picked.some((k) => k.startsWith("pnum:")), "and it's checked");
    clearQuestion();
    showQuestion(["reference"]);
    assert.match($("#askRows").innerHTML, /CLM-88231/);
    ctx.__app.mergeRecaps([{ id: "N9", provider: "Blue Cross MA", providerId: "p1", at: Date.now(), minutes: 1, refs: ["CLM-99999"], times: [], summary: "" }]);
    assert.match($("#askRows").innerHTML, /CLM-99999/, "what's shown is what will be said");
    clearQuestion();
    // a new call doesn't show the last call's last line
    $("#heard").textContent = "“Old line from another call”";
    ctx.__app.setS({ live: true, lastHeard: "", call: { provider: "Blue Cross MA", providerId: "p1", status: "Connected", aiOn: true, seconds: 1 } });
    ctx.__app.go("call");
    assert.match($("#heard").textContent, /^Nothing yet/);
    ctx.__app.setS({}); ctx.__app.go("home");
  });
  await test("A recap rebuilt after a server restart (a name, no id) is tied to that provider when it arrives", async () => {
    const saved = [mem.cp_recaps, mem.cp_seenRecaps];
    ctx.__app.mergeRecaps([{ id: "RB1", provider: "Blue Cross MA", at: Date.now(), minutes: 2, refs: ["RB-777"], times: [], summary: "" },
      { id: "RB2", provider: "Someone Else", at: Date.now(), minutes: 1, refs: [], times: [], summary: "" }]);
    const stored = JSON.parse(mem.cp_recaps);
    assert.deepEqual([stored.find((r) => r.id === "RB1").providerId, stored.find((r) => r.id === "RB2").providerId], ["p1", undefined]);
    const provs = mem.cp_providers;
    mem.cp_providers = JSON.stringify([{ id: "c1", name: "CVS Pharmacy", phone: "6175550001", type: "Pharmacy" }, { id: "c2", name: "CVS Pharmacy", phone: "6175550002", type: "Pharmacy" }]);
    ctx.__app.reload();
    ctx.__app.mergeRecaps([{ id: "RB3", provider: "CVS Pharmacy", at: Date.now(), minutes: 1, refs: [], times: [], summary: "" }]);
    assert.equal(JSON.parse(mem.cp_recaps).find((r) => r.id === "RB3").providerId, undefined, "two with that name: neither, so it shows on both");
    mem.cp_providers = provs;
    [mem.cp_recaps, mem.cp_seenRecaps] = saved; ctx.__app.reload();
  });
  await test("Renaming a provider keeps their older calls; a number with no label isn't dropped silently", async () => {
    mem.cp_recaps = JSON.stringify([{ id: "OLD", provider: "Blue Cross MA", at: Date.now() - 86400000, refs: ["OLD-1234"], times: [], summary: "" }]);
    mem.cp_seenRecaps = JSON.stringify(["OLD"]);
    ctx.__app.reload();
    tapIn("#provs", "[data-open-provider]", { openProvider: "p1" });
    $("#editProviderBtn").onclick();
    $("#pName").value = "Blue Cross"; $("#pPhone").value = "800-555-0110"; $("#pType").value = "Insurance";
    tapIn("#sheetWrap", "[data-save-provider]");
    assert.match($("#providerBody").innerHTML, /OLD-1234/, "the older call still shows on their page");
    tapIn("#providerBody", "[data-edit-numbers]");
    tapIn("#sheetWrap", "[data-add-number]");
    $("#n_label_0").value = ""; $("#n_value_0").value = "5551";
    tapIn("#sheetWrap", "[data-save-numbers]");
    assert.equal(ctx.__app.sheetKind, "numbers:p1", "not saved: it says what's missing");
    assert.match($("#toast").textContent, /label/i);
    tapIn("#sheetWrap", "[data-sheet-close]");
    ctx.__app.go("home");
  });
  await test("Missing numbers say where to add them; locking hides a provider's page", async () => {
    mem.cp_providers = JSON.stringify([{ id: "p1", name: "Blue Cross MA", phone: "800-555-0110", type: "Insurance" }]);
    ctx.__app.reload();
    ctx.__app.setS({ ...JSON.parse(JSON.stringify(ctx.__app.S || {})), live: true, call: { provider: "Blue Cross MA", providerId: "p1", status: "Connected", aiOn: true, seconds: 5 } });
    showQuestion(["account"]);
    assert.match($("#askRows").innerHTML, /Account or patient number[\s\S]*Not saved yet\. Add it on Blue Cross MA&#39;s page\./); // escaped apostrophe
    clearQuestion();
    ctx.__app.setS({});
    tapIn("#provs", "[data-open-provider]", { openProvider: "p1" });
    assert.equal($("#provider").classList.contains("hidden"), false);
    $("#settingsBtn").onclick(); tapIn("#sheetWrap", "[data-lock]");
    assert.equal($("#provider").classList.contains("hidden"), true, "Your numbers aren't left under the lock screen");
    await tryPin(PIN);
    mem.cp_providers = JSON.stringify([{ id: "p1", name: "Blue Cross MA", phone: "800-555-0110", type: "Insurance", numbers: [{ id: "n1", label: "Member services ID", value: "BC-55120" }] }]);
    ctx.__app.reload();
  });

  // ===== Backup, transcript, lock =====
  await test("Backup: export has your data; a backup restores only after you confirm", async () => {
    const b = JSON.parse(JSON.stringify(ctx.__app.backupData()));
    assert.equal(b.app, "call-copilot");
    assert.ok(Array.isArray(b.followups), "includes follow-ups");
    assert.ok(b.providers.some((p) => (p.numbers || []).length), "includes your numbers at providers");
    assert.equal(b.details.name, "Bar Shalev Merin", "includes My Details");
    assert.ok(Array.isArray(b.providers) && Array.isArray(b.recaps) && Array.isArray(b.appts));
    assert.throws(() => ctx.__app.parseBackup("not json"), /isn't a Handled backup/);
    assert.throws(() => ctx.__app.parseBackup('{"app":"other"}'), /isn't a Handled backup/);

    const backup = {
      app: "call-copilot", version: 1,
      providers: [{ id: "p1", name: "Dr. Lee Dental", type: "Dentist", phone: "(617) 555-0142",
        numbers: Array.from({ length: 7 }, (_, i) => ({ label: "N" + i, value: String(i) })) }, { id: "bad" }, { id: "p2", name: "X", type: "<script>" },
        { id: "p3", name: "Y", type: "constructor" }, { id: "p4", name: "Z", type: "__proto__" }],
      followups: [{ id: "f1", providerId: "p1", provider: "Dr. Lee Dental", note: "Call back", due: Date.now() + 86400000, ref: "", recapId: "" }, { id: "x" }],
      appts: [{ id: "a1", provider: "Dr. Lee Dental", when: Date.now() + 86400000, ref: "DL-1" }],
      recaps: [{ id: "old1", provider: "Blue Cross", at: Date.now() - 86400000, refs: ["BC1", 5], times: [] }],
      seenRecaps: ["old0"],
      details: { name: "Restored Name", memberId: "R123", extra: "ignored" },
      autoAi: false,
    };
    const pickFile = (text) => $("#restoreFile")._on.change({ target: { files: [{ text: async () => text }], value: "x" } });
    await pickFile(JSON.stringify(backup));
    assert.equal($("#sheetWrap").classList.contains("hidden"), false, "confirm sheet open");
    assert.match($("#sheet").innerHTML, /Restore Backup[\s\S]*Follow-ups/);
    assert.equal(JSON.parse(mem.cp_details).name, "Bar Shalev Merin", "nothing replaced before you confirm");
    tapIn("#sheetWrap", "[data-restore]");
    assert.deepEqual(JSON.parse(mem.cp_providers).map((p) => [p.name, p.type]), [["Dr. Lee Dental", "Dentist"], ["X", "Other"], ["Y", "Other"], ["Z", "Other"]],
      "bad rows dropped, unknown type made Other (even one that's a built-in property name)");
    assert.equal(JSON.parse(mem.cp_details).name, "Restored Name");
    assert.equal(JSON.parse(mem.cp_details).extra, undefined);
    assert.deepEqual(JSON.parse(mem.cp_recaps)[0].refs, ["BC1"]);
    assert.deepEqual(JSON.parse(mem.cp_followups).map((f) => f.note), ["Call back"], "the bad follow-up is dropped");
    assert.equal(JSON.parse(mem.cp_providers)[0].numbers.length, 5, "at most 5 numbers");
    assert.ok(JSON.parse(mem.cp_providers)[0].numbers.every((n) => n.id), "numbers get ids");
    assert.ok(JSON.parse(mem.cp_seenRecaps).includes("old1"), "restored recaps won't be re-added from the server");
    assert.equal(JSON.parse(mem.cp_autoAi), false);
    assert.equal($("#hello").textContent, "Hi Restored");
    assert.equal($("#sheetWrap").classList.contains("hidden"), true);
    await pickFile("garbage"); // a bad file: nothing changes
    assert.equal(JSON.parse(mem.cp_details).name, "Restored Name");
  });
  await test("Live transcript: polls ask only for new lines; the sheet shows them, AI lines marked", async () => {
    const line = (role, text) => fetch(`${APP}/webhook?token=tok`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: { type: "transcript", role, transcriptType: "final", transcript: text, call: { id: "V1" } } }),
    });
    await line("user", "Okay, one moment while I pull that up.");
    await line("assistant", "One moment please, Bar will be right with you.");
    await poll();
    assert.match(sent.filter((x) => x.p.startsWith("/api/state")).at(-1).p, /\?after=\d+$/);
    assert.equal($("#txBtn").classList.contains("hidden"), false, "Full transcript row showing");
    openSheet("transcript");
    const html = $("#txList").innerHTML;
    assert.match(html, /Okay, one moment while I pull that up\./);
    assert.match(html, /class="row tx-line ai"[\s\S]*>AI<[\s\S]*Bar will be right with you/);
    const count = (html.match(/tx-line/g) || []).length;
    await line("user", "Got it, thanks.");
    await poll();
    assert.equal(($("#txList").innerHTML.match(/tx-line/g) || []).length, count + 1, "new line appended while open");
    await poll();
    assert.equal(($("#txList").innerHTML.match(/tx-line/g) || []).length, count + 1, "no duplicates");
    tapIn("#sheetWrap", "[data-sheet-close]");
  });

  // ===== Tabs, Dial, and your number =====
  const H = 3600000;
  const callsMade = () => sent.filter((x) => x.p === "/api/call");
  const dialKey = (k) => tapIn("#dialKeys", "[data-dial]", { dial: k });
  await test("Phone numbers: what can be dialed, how it's shown, the same number written two ways", async () => {
    const { dialable, fmtNumber, sameNumber, numberIn } = ctx.__app;
    assert.deepEqual(["6175550188", "16175550188", "+442079460958", "617555018", "1617555018", "0175550188", "+4420", "+1234567890123456"].map(dialable),
      [true, true, true, false, false, false, false, false]);
    assert.deepEqual(["6175550188", "1 617 555 0188", "+442079460958", "61755", "+"].map(fmtNumber),
      ["(617) 555-0188", "(617) 555-0188", "+442079460958", "61755", "+"]);
    assert.equal(sameNumber("(617) 555-0188", "+1 617-555-0188"), true);
    assert.equal(sameNumber("617-555-0188", "617-555-0189"), false);
    assert.equal(sameNumber("", ""), false);
    assert.deepEqual(["(617) 555-0188", "+442079460958", "Blue Cross", "Room 101", "מרפאה 6175550188", ""].map(numberIn),
      ["(617) 555-0188", "+442079460958", "", "", "", ""]);
  });

  await test("Tabs: Home, Dial, Appointments; Home lit on a provider's page; no tabs on the call screen", async () => {
    mem.cp_providers = JSON.stringify([{ id: "p1", name: "Blue Cross", phone: "800-555-0110", type: "Insurance" }]);
    ctx.__app.reload();
    ctx.__app.go("home");
    const bar = () => $("#tabbar").innerHTML;
    assert.equal($("#tabbar").classList.contains("hidden"), false);
    assert.match(bar(), /data-tab="home" aria-current="page">[\s\S]*Home[\s\S]*data-tab="dial">[\s\S]*Dial[\s\S]*data-tab="appointments">[\s\S]*Appointments/);
    tapIn("#tabbar", "[data-tab]", { tab: "dial" });
    assert.equal($("#dial").classList.contains("hidden"), false);
    assert.equal($("#home").classList.contains("hidden"), true);
    assert.match(bar(), /class="tab on" data-tab="dial" aria-current="page"/);
    tapIn("#tabbar", "[data-tab]", { tab: "appointments" });
    assert.equal($("#appointments").classList.contains("hidden"), false);
    assert.equal($("#dial").classList.contains("hidden"), true);
    tapIn("#tabbar", "[data-tab]", { tab: "home" });
    tapIn("#provs", "[data-open-provider]", { openProvider: "p1" });
    assert.match(bar(), /data-tab="home" aria-current="page"/, "a provider's page is part of Home");
    ctx.__app.go("call");
    assert.equal($("#tabbar").classList.contains("hidden"), true);
    ctx.__app.go("home");
  });
  await test("Home keeps the next 3 appointments (See all opens Appointments); recent calls are in Dial", async () => {
    const now = Date.now();
    mem.cp_appts = JSON.stringify([4, 1, 3, 2].map((d) => ({ id: "a" + d, provider: "Blue Cross", providerId: "p1", when: now + d * 24 * H })));
    const many = Array.from({ length: 12 }, (_, i) => ({ id: "RC" + i, provider: "Someone " + i, at: now - (i + 1) * H, refs: [], times: [], summary: "" }));
    mem.cp_recaps = JSON.stringify(many);
    mem.cp_seenRecaps = JSON.stringify(many.map((r) => r.id));
    ctx.__app.reload();
    assert.deepEqual([...$("#appts").innerHTML.matchAll(/data-open-appt="(\w+)"/g)].map((m) => m[1]), ["a1", "a2", "a3"]);
    assert.match(html, /<h2 class="h">Coming up<\/h2>\s*<button class="see-all" data-go="appointments">See all/);
    const section = (id) => html.match(new RegExp(`<section id="${id}"[\\s\\S]*?</section>`))[0];
    assert.doesNotMatch(section("home"), /Recent calls|id="recaps"/);
    assert.match(section("dial"), /id="recentsBox"[\s\S]*id="recaps"/);
    ctx.__app.go("dial");
    assert.match($("#dialSeg").innerHTML, /data-dial-mode="keypad" aria-pressed="true"[\s\S]*data-dial-mode="recents" aria-pressed="false"/);
    assert.equal($("#recentsBox").classList.contains("hidden"), true, "opens on Keypad");
    tapIn("#dialSeg", "[data-dial-mode]", { dialMode: "recents" });
    assert.equal($("#recentsBox").classList.contains("hidden"), false);
    assert.equal($("#dialPad").classList.contains("hidden"), true);
    assert.equal(($("#recaps").innerHTML.match(/data-open-recap=/g) || []).length, 12, "every recap, not just 10");
    tapIn("#tabbar", "[data-tab]", { tab: "dial" });
    assert.equal($("#recentsBox").classList.contains("hidden"), false, "tapping Dial again keeps Recents");
    ctx.__app.go("home"); ctx.__app.go("dial");
    assert.equal($("#recentsBox").classList.contains("hidden"), true, "back on Keypad each time");
    ctx.__app.go("home");
  });
  await test("Appointments tab: Upcoming soonest first, then Past newest first; empty says how to add one", async () => {
    const now = Date.now();
    mem.cp_appts = JSON.stringify([
      { id: "U1", provider: "Blue Cross", providerId: "p1", when: now + 24 * H },
      { id: "U0", provider: "Blue Cross", providerId: "p1", when: now - 0.5 * H }, // half an hour ago: still upcoming
      { id: "P1", provider: "Blue Cross", providerId: "p1", when: now - 120 * H },
      { id: "P2", provider: "Blue Cross", providerId: "p1", when: now - 2 * H },
    ]);
    ctx.__app.reload(); ctx.__app.go("appointments");
    const ids = (sel) => [...$(sel).innerHTML.matchAll(/data-open-appt="(\w+)"/g)].map((m) => m[1]);
    assert.deepEqual(ids("#apptsUp"), ["U0", "U1"]);
    assert.deepEqual(ids("#apptsPast"), ["P2", "P1"]);
    assert.equal($("#apptsPastBox").classList.contains("hidden"), false);
    assert.equal($("#apptsEmpty").classList.contains("hidden"), true);
    tapIn("#appointments", "[data-open-appt]", { openAppt: "P1" });
    assert.match($("#sheet").innerHTML, /Add to Calendar[\s\S]*Delete Appointment/);
    tapIn("#sheetWrap", "[data-sheet-close]");
    mem.cp_appts = JSON.stringify([{ id: "P3", provider: "Blue Cross", when: now - 48 * H }]);
    ctx.__app.reload();
    assert.match($("#apptsUp").innerHTML, /Nothing coming up\./);
    mem.cp_appts = "[]"; ctx.__app.reload();
    assert.equal($("#apptsEmpty").classList.contains("hidden"), false);
    assert.equal($("#apptsUpBox").classList.contains("hidden"), true);
    assert.equal($("#apptsPastBox").classList.contains("hidden"), true);
    ctx.__app.go("home");
  });
  await test("Dial keypad: builds and formats the number; + only first; ⌫, and holding it clears; Call greyed out until whole", async () => {
    ctx.__app.go("dial");
    const back = () => tapIn("#dialKeys", "[data-dial-back]");
    const hold = (type) => $("#dialKeys")._on[type]({ target: { closest: (s) => (s === "[data-dial-back]" ? { dataset: {} } : null) } });
    assert.equal($("#dialCall").disabled, true);
    dialKey("6"); dialKey("+");
    assert.equal($("#dialNumber").textContent, "6", "+ only as the first character");
    for (const k of "17555018") dialKey(k);
    assert.equal($("#dialNumber").textContent, "617555018");
    assert.equal($("#dialCall").disabled, true, "not a whole number yet");
    dialKey("8");
    assert.equal($("#dialNumber").textContent, "(617) 555-0188");
    assert.equal($("#dialCall").disabled, false);
    back();
    assert.equal($("#dialNumber").textContent, "617555018");
    hold("pointerdown"); hold("pointerup"); back(); // a quick tap on ⌫: one digit
    assert.equal($("#dialNumber").textContent, "61755501");
    dialKey("8");
    hold("pointerdown"); await sleep(700); hold("pointerup"); back(); // the tap that ends the hold doesn't delete again
    assert.equal(ctx.__app.dialed, "");
    dialKey("+"); for (const k of "442079460958") dialKey(k);
    assert.equal($("#dialNumber").textContent, "+442079460958");
    assert.equal($("#dialCall").disabled, false);
    for (const k of "12345") dialKey(k);
    assert.equal(ctx.__app.dialed, "+442079460958123", "15 digits at most");
    hold("pointerdown"); await sleep(700); hold("pointerup"); back();
    ctx.__app.go("home");
  });
  await test("Dial: a saved provider's number shows their name and is their call; another number is named by the number", async () => {
    await poll(); // one-tap calling is set up on the test server
    mem.cp_providers = JSON.stringify([{ id: "p1", name: "Blue Cross", phone: "800-555-0110", type: "Insurance" }]);
    ctx.__app.reload(); ctx.__app.go("dial");
    for (const k of "18005550110") dialKey(k);
    assert.equal($("#dialWho").textContent, "Blue Cross");
    await $("#dialCall").onclick();
    let body = JSON.parse(callsMade().at(-1).opts.body);
    assert.deepEqual([body.name, body.providerId, body.number], ["Blue Cross", "p1", "800-555-0110"]);
    assert.equal(ctx.__app.view, "call");
    assert.equal(ctx.__app.dialed, "", "the keypad clears once the call starts");
    await sleep(150); await hangup(); await poll();
    ctx.__app.go("dial");
    for (const k of "6175550188") dialKey(k);
    assert.equal($("#dialWho").textContent, "");
    await $("#dialCall").onclick();
    body = JSON.parse(callsMade().at(-1).opts.body);
    assert.deepEqual([body.name, body.providerId, body.number], ["(617) 555-0188", "", "6175550188"]);
    await sleep(150); await hangup(); await poll();
    ctx.__app.go("home");
  });
  await test("Dial: Call can't go twice while it's starting; if the call can't start, the number stays", async () => {
    await poll();
    mem.cp_providers = JSON.stringify([{ id: "p1", name: "Blue Cross", phone: "800-555-0110", type: "Insurance" }]);
    ctx.__app.reload(); ctx.__app.go("dial");
    for (const k of "6175550166") dialKey(k);
    const n = callsMade().length;
    await Promise.all([$("#dialCall").onclick(), $("#dialCall").onclick()]);
    assert.equal(callsMade().length, n + 1, "one call, however many taps");
    await sleep(150);
    ctx.__app.go("dial");
    for (const k of "6175550177") dialKey(k);
    await $("#dialCall").onclick(); // a call is already running: the server says no
    assert.equal(ctx.__app.dialed, "6175550177", "the number stays, to try again");
    assert.equal($("#dialCall").disabled, false);
    await hangup(); await poll();
    ctx.__app.go("home");
  });
  await test("After a dialed call: Call again and Save as provider, which moves that number's calls, appointments, and to-dos", async () => {
    const now = Date.now(), num = "(617) 555-0188";
    mem.cp_providers = JSON.stringify([{ id: "p1", name: "Blue Cross", phone: "800-555-0110", type: "Insurance" }]);
    mem.cp_recaps = JSON.stringify([{ id: "D1", provider: num, at: now - H, refs: [], times: [], summary: "" }]);
    mem.cp_seenRecaps = JSON.stringify(["D1", ...(ctx.__app.S.recaps || []).map((r) => r.id)]);
    mem.cp_appts = JSON.stringify([{ id: "DA", provider: num, when: now + 48 * H }]);
    mem.cp_followups = JSON.stringify([{ id: "DF", providerId: "", provider: num, note: "Ask about the bill", due: now, ref: "", recapId: "D1" }]);
    ctx.__app.reload();
    await ctx.__app.startCall({ number: "6175550188" });
    await sleep(150); await hangup(); await poll();
    assert.match($("#endedBox").innerHTML,
      /data-call-again-number="\(617\) 555-0188">Call \(617\) 555-0188 again[\s\S]*data-save-number="\(617\) 555-0188">Save as provider[\s\S]*Back to Home/);
    const n = callsMade().length;
    tapIn("#endedBox", "[data-call-again-number]", { callAgainNumber: num });
    await sleep(150);
    assert.equal(callsMade().length, n + 1);
    assert.equal(JSON.parse(callsMade().at(-1).opts.body).name, num);
    await hangup(); await poll();
    tapIn("#endedBox", "[data-save-number]", { saveNumber: num });
    assert.equal(ctx.__app.sheetKind, "provider:new");
    assert.equal($("#pPhone").value, num, "the number is filled in");
    $("#pName").value = "Dr. Amy Park"; $("#pType").value = "Specialist";
    tapIn("#sheetWrap", "[data-save-provider]");
    const id = JSON.parse(mem.cp_providers).find((p) => p.name === "Dr. Amy Park").id;
    const theirs = (k, rid) => pick(JSON.parse(mem[k]).find((x) => x.id === rid), "providerId", "provider");
    assert.deepEqual(theirs("cp_recaps", "D1"), { providerId: id, provider: "Dr. Amy Park" });
    assert.deepEqual(theirs("cp_appts", "DA"), { providerId: id, provider: "Dr. Amy Park" });
    assert.deepEqual(theirs("cp_followups", "DF"), { providerId: id, provider: "Dr. Amy Park" });
    assert.doesNotMatch($("#endedBox").innerHTML, /data-save-number/, "saved: no second Save as provider");
    assert.match($("#endedBox").innerHTML, new RegExp(`data-call-again="${id}">Call Dr\\. Amy Park again`));
    ctx.__app.mergeRecaps([{ id: "D2", provider: num, at: now, refs: [], times: [], summary: "" }]);
    assert.deepEqual(theirs("cp_recaps", "D2"), { providerId: id, provider: "Dr. Amy Park" }, "a recap that arrives later is theirs too");
    tapIn("#provs", "[data-add-provider]");
    assert.equal($("#pPhone").value, "", "Add someone starts empty");
    tapIn("#sheetWrap", "[data-sheet-close]");
    ctx.__app.go("home");
  });
  await test("Call back from a recap or a to-do: their provider, or the number you dialed", async () => {
    const now = Date.now(), num = "(617) 555-0177";
    mem.cp_providers = JSON.stringify([{ id: "p1", name: "Blue Cross", phone: "800-555-0110", type: "Insurance" }]);
    mem.cp_recaps = JSON.stringify([
      { id: "Q1", provider: num, at: now - H, refs: [], times: [], summary: "" },
      { id: "Q2", provider: "Blue Cross", providerId: "p1", at: now - 2 * H, refs: [], times: [], summary: "" },
      { id: "Q3", provider: "Dr. Gone", providerId: "pX", at: now - 3 * H, refs: [], times: [], summary: "" },
    ]);
    mem.cp_seenRecaps = JSON.stringify(["Q1", "Q2", "Q3", ...(ctx.__app.S.recaps || []).map((r) => r.id)]);
    mem.cp_followups = JSON.stringify([{ id: "F9", providerId: "", provider: num, note: "Ask about the bill", due: now, ref: "", recapId: "" }]);
    ctx.__app.reload();
    openSheet("recap:Q3");
    assert.doesNotMatch($("#sheet").innerHTML, /data-call-recap/, "no one to call");
    openSheet("recap:Q2");
    assert.match($("#sheet").innerHTML, /data-call-recap>[\s\S]*Call Blue Cross again/);
    openSheet("recap:Q1");
    assert.match($("#sheet").innerHTML, /data-call-recap>[\s\S]*Call \(617\) 555-0177 again/);
    tapIn("#sheetWrap", "[data-call-recap]");
    await sleep(150);
    assert.equal(JSON.parse(callsMade().at(-1).opts.body).name, num);
    await hangup(); await poll();
    ctx.__app.go("home");
    assert.match($("#todo").innerHTML, /data-call-number="\(617\) 555-0177"/);
    tapIn("#todo", "[data-call-number]", { callNumber: num });
    await sleep(150);
    assert.equal(JSON.parse(callsMade().at(-1).opts.body).name, num);
    await hangup(); await poll();
    openSheet("followup:F9");
    assert.match($("#sheet").innerHTML, /data-call-followup>[\s\S]*Call \(617\) 555-0177/);
    tapIn("#sheetWrap", "[data-sheet-close]");
    ctx.__app.go("home");
  });
  await test("Appointments ＋: pick who it's with; with no providers, Add is greyed out", async () => {
    const now = Date.now(), day = (n) => new Date(now + n * 24 * H).toISOString().slice(0, 10);
    mem.cp_providers = JSON.stringify([{ id: "p1", name: "Blue Cross", phone: "800-555-0110", type: "Insurance" },
      { id: "p2", name: "Dr. Lee", phone: "617-555-0142", type: "Primary care" }]);
    mem.cp_appts = "[]";
    ctx.__app.reload(); ctx.__app.go("appointments");
    $("#newApptBtn").onclick();
    assert.equal(ctx.__app.sheetKind, "appt-new:");
    assert.match($("#sheet").innerHTML, /New Appointment[\s\S]*id="aWith"[\s\S]*value="p1">Blue Cross[\s\S]*value="p2">Dr\. Lee/);
    $("#aWith").value = "p2"; $("#aDate").value = day(30); $("#aTime").value = "10:30"; $("#aRef").value = "";
    tapIn("#sheetWrap", "[data-save-new-appt]");
    const a = JSON.parse(mem.cp_appts)[0];
    assert.deepEqual([a.provider, a.providerId], ["Dr. Lee", "p2"]);
    assert.match($("#apptsUp").innerHTML, new RegExp(`data-open-appt="${a.id}"`));
    assert.match($("#appts").innerHTML, new RegExp(`data-open-appt="${a.id}"`), "on Home's Coming up too");
    mem.cp_providers = "[]"; mem.cp_appts = "[]"; ctx.__app.reload();
    $("#newApptBtn").onclick();
    assert.match($("#sheet").innerHTML, /data-save-new-appt disabled[\s\S]*Add a provider on Home first\./);
    tapIn("#sheetWrap", "[data-sheet-close]");
    ctx.__app.go("home");
  });

  await test("Save as provider, then picking a search result, keeps the number you dialed and moves its calls", async () => {
    const saved = [mem.cp_providers, mem.cp_recaps, mem.cp_seenRecaps];
    const type = (v) => { $("#pSearch").value = v; $("#pSearch")._on.input({ target: $("#pSearch") }); };
    for (const [num, hand] of [["(617) 555-0166", ""], ["(617) 555-0167", "(617) 555-0123"]]) {
      mem.cp_providers = "[]";
      mem.cp_recaps = JSON.stringify([{ id: "DN" + num.slice(-1), provider: num, at: Date.now(), minutes: 2, refs: [], times: [], summary: "" }]);
      mem.cp_seenRecaps = JSON.stringify(["DN" + num.slice(-1)]); ctx.__app.reload();
      ctx.__app.newProvider({ phone: num });
      type("mass eye"); await sleep(700);
      tapIn("#sheetWrap", "[data-pick-place]", { pickPlace: "0" });
      assert.deepEqual([$("#pName").value, $("#pPhone").value, $("#pAddress").value], ["Massachusetts Eye and Ear Infirmary", num, "243 Charles St, Boston, MA 02114"],
        "the number you dialed stays; the rest comes from the result");
      if (hand) $("#pPhone").value = hand;
      tapIn("#sheetWrap", "[data-save-provider]");
      const p = JSON.parse(mem.cp_providers).at(-1), r = JSON.parse(mem.cp_recaps)[0];
      assert.deepEqual([r.providerId, r.provider], [p.id, p.name], hand ? "moves even if you changed the phone field" : "moves with the dialed number");
    }
    [mem.cp_providers, mem.cp_recaps, mem.cp_seenRecaps] = saved; ctx.__app.reload(); ctx.__app.go("home");
  });

  await test("Call never opens your phone's own dialer: before the server answers, it says to try again in a moment", async () => {
    const S0 = ctx.__app.S;
    mem.cp_providers = JSON.stringify([{ id: "pc", name: "Dr. Call", phone: "(617) 555-0142", type: "Primary care" }]);
    ctx.__app.reload();
    delete ctx.location.href;
    ctx.__app.setS({});
    assert.equal(await ctx.__app.startCall({ providerId: "pc" }), false);
    assert.equal(ctx.location.href, undefined, "not the phone app");
    assert.match($("#toast").textContent, /Still reaching the server/);
    ctx.__app.setS(S0);
  });
  await test("One-tap calling not set up: Call says which settings to check on Render, and doesn't open the phone app", async () => {
    const S0 = ctx.__app.S;
    ctx.__app.setS({ ...S0, oneTap: false, oneTapMissing: ["MY_PHONE", "PUBLIC_URL"] });
    assert.equal(await ctx.__app.startCall({ providerId: "pc" }), false);
    assert.equal(ctx.location.href, undefined, "not the phone app");
    assert.match($("#toast").textContent, /One-tap calling isn't set up\. On Render \(Environment\), check: MY_PHONE, PUBLIC_URL\./);
    ctx.__app.setS(S0);
  });
  await test("A short passcode on the server: Home says so, with how to fix it", async () => {
    const S0 = ctx.__app.S;
    ctx.__app.renderWarnings();
    assert.equal($("#weakPin").classList.contains("hidden"), true, "not for a long passcode");
    ctx.__app.setS({ ...S0, weakPin: true });
    ctx.__app.renderWarnings();
    assert.equal($("#weakPin").classList.contains("hidden"), false);
    ctx.__app.setS(S0);
    ctx.__app.renderWarnings();
  });
  await test("Lock App in Settings shows the default text", async () => {
    $("#settingsBtn").onclick();
    tapIn("#sheetWrap", "[data-lock]");
    assert.equal($("#lockMsg").textContent, "Enter your passcode to unlock.");
    assert.equal($("#lock").classList.contains("hidden"), false);
  });
  await test("5 wrong tries: lock screen says to wait", async () => {
    for (let i = 0; i < 5; i++) await tryPin("wrong-x");
    assert.equal($("#lockMsg").textContent, "Too many wrong tries. Try again in 1 min.");
  });
  await test("Offline, a typed passcode doesn't open the app", async () => {
    const realFetch = ctx.fetch;
    ctx.fetch = () => Promise.reject(new TypeError("Load failed"));
    $("#pin").value = "0000"; await $("#unlock").onclick(); await sleep(50);
    ctx.fetch = realFetch;
    assert.equal($("#lock").classList.contains("hidden"), false, "still locked");
    assert.equal($("#home").classList.contains("hidden"), true);
    assert.match($("#lockMsg").textContent, /Can't reach/);
    assert.equal(JSON.parse(mem.cp_pin), "", "not saved for next time");
  });
  await test("Non-ASCII passcode is encoded, so fetch doesn't throw", async () => {
    await tryPin("שלום");
    assert.equal(sent.at(-1).opts.headers["x-pin"], encodeURIComponent("שלום"));
  });

  for (const [s, n, e] of results) console.log(`${s}  ${n}${e ? "\n      " + e : ""}`);
  const failed = results.filter((r) => r[0] === "FAIL").length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
