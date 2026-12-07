// End-to-end tests for server.js. Starts the server with TWILIO_API_BASE pointing at a mock Twilio,
// and Vapi control URLs pointing at the same mock, so nothing real is ever called.
// Run: node test/server.test.js   (or: node test/server.test.js /path/to/another/copy)
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const assert = require("assert/strict");

const APP_DIR = process.argv[2] || path.join(__dirname, "..");
const MOCK_PORT = 4999, APP_PORT = 4998;
const PIN = "test-passcode-123";
const DISCLOSURE = "This call includes an AI assistant for Bar and is being transcribed.";
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const APP = `http://127.0.0.1:${APP_PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check, what, ms = 2000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (await check()) return;
  throw new Error("timed out waiting for " + what);
}

// ---------- mock Twilio + Vapi control ----------
// foreignCalls: Vapi call ids on someone else's account (Vapi's API says 404). callers: who's calling, by call id.
const mock = { reqs: [], delay: 0, failNext: 0, failCode: 0, failUpdates: 0, n: 0, vapiCalls: [], npi: [], google: [], npiDown: false,
  foreignCalls: new Set(), callers: {} };
http.createServer((req, res) => {
  let b = "";
  req.on("data", (c) => (b += c));
  req.on("end", async () => {
    const form = new URLSearchParams(b);
    const r = { method: req.method, path: req.url, form, raw: b, auth: req.headers.authorization };
    mock.reqs.push(r);
    const json = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (req.url.startsWith("/vapi/control/")) return json(req.url.endsWith("/FAIL") ? 500 : 200, {});
    // Vapi's REST API: a call by id (on this account unless listed as another's), list calls, rename a call
    if (req.method === "GET" && /^\/call\/[^/?]+$/.test(req.url)) {
      const id = decodeURIComponent(req.url.slice("/call/".length));
      if (mock.foreignCalls.has(id)) return json(404, { message: "Not Found" });
      return json(200, { id, status: "in-progress", monitor: { controlUrl: `${MOCK}/vapi/control/${id}` },
        ...(mock.callers[id] ? { customer: { number: mock.callers[id] } } : {}) });
    }
    if (req.url.startsWith("/call")) return json(200, req.method === "GET" ? mock.vapiCalls : {});
    // The NPI Registry (free provider list) and Google Places, canned
    if (req.url.startsWith("/npi/api/")) {
      const q = Object.fromEntries(new URL(req.url, MOCK).searchParams);
      mock.npi.push(q);
      if (typeof mock.npiDown === "function" ? mock.npiDown(q) : mock.npiDown) return json(503, {});
      const loc = (a1, city, state, zip, tel, a2 = "") => ({ address_purpose: "LOCATION", address_1: a1, address_2: a2, city, state, postal_code: zip, telephone_number: tel });
      const org = (name, tax, addr, other = []) => ({ enumeration_type: "NPI-2", basic: { organization_name: name }, taxonomies: tax ? [{ desc: tax, primary: true }] : [],
        addresses: [{ address_purpose: "MAILING", address_1: "PO BOX 1", city: "X", state: "MA" }, addr], other_names: other.map((n) => (typeof n === "string" ? { organization_name: n } : n)) });
      const person = (first, last, credential, tax, addr, formerly) => ({ enumeration_type: "NPI-1", basic: { first_name: first, last_name: last, credential },
        taxonomies: [{ desc: tax, primary: true }], addresses: [addr], other_names: formerly ? [{ type: "Former Name", last_name: formerly }] : [] });
      // Wildcards like the registry's: "coh*" matches COHEN
      const like = (v, name) => v && (v.endsWith("*") ? name.startsWith(v.slice(0, -1)) : name === v);
      if (q.organization_name === "massachusetts eye and ear*") {
        return json(200, { result_count: 4, results: [
          org("MASSACHUSETTS EYE AND EAR INFIRMARY", "Ophthalmology", loc("243 CHARLES ST", "BOSTON", "MA", "021143002", "617-573-4050")),
          org("MASSACHUSETTS EYE AND EAR INFIRMARY", "Ophthalmology", loc("243 CHARLES ST", "BOSTON", "MA", "021143002", "617-573-4050")),
          org("MASSACHUSETTS EYE AND EAR ASSOCIATES, INC.", "Ophthalmology", loc("ONE RANDALL SQUARE", "PROVIDENCE", "RI", "02904", "401-453-4600")),
          org("MASSACHUSETTS EYE AND EAR ASSOCIATES LLC", "Otolaryngology", loc("500 CONGRESS ST STE 2B", "QUINCY", "MA", "02169", "617-774-1717")),
        ] });
      }
      if (q.organization_name === "cvs pharmacy*") return json(200, { result_count: 2, results: [
        org("CVS PHARMACY INC", "Pharmacy", loc("142 WORCESTER RD", "CHARLTON", "MA", "01507", "508-248-5473")),
        org("CVS PHARMACY INC", "Pharmacy", loc("587 BOYLSTON ST", "BOSTON", "MA", "02116", "617-437-8414"))] });
      if (q.organization_name === "brigham womens*") return json(200, { result_count: 1, results: [
        org("BRIGHAM AND WOMEN'S HOSPITAL", "General Acute Care Hospital", loc("75 FRANCIS ST", "BOSTON", "MA", "02115", "617-732-5500"))] });
      if (like(q.last_name, "cohen") && like(q.first_name, "sarah")) return json(200, { result_count: 1, results: [
        person("SARAH", "COHEN", "M.D.", "Family Medicine", loc("75 FRANCIS ST", "BOSTON", "MA", "02115", "617-732-5500"))] });
      // The registry also matches former names, and lists people alphabetically
      if (q.last_name === "smith*") return json(200, { result_count: 3, results: [
        person("ADRIANNE", "ADAMS", "LICSW", "Social Worker, Clinical", loc("1 PARK ST", "CHICOPEE", "MA", "01020", "413-555-0101"), "SMITH"),
        person("ANNA", "SMITH", null, "Social Worker, Clinical", loc("9 ELM ST", "BOSTON", "MA", "02118", "617-555-0102")),
        person("JOHN", "SMITH", "M.D., PH.D.", "Internal Medicine, Cardiovascular Disease", loc("20 MAIN ST", "WORCESTER", "MA", "01608", "508-555-0103"))] });
      if (q.organization_name === "smith*") return json(200, { result_count: 1, results: [
        org("JILL SMITH DMD PC", "Dentist, General Practice", loc("3 OAK ST", "BOSTON", "MA", "02118", "617-555-0104"))] });
      if (like(q.last_name, "o'brien") && like(q.first_name, "mary")) return json(200, { result_count: 1, results: [
        person("MARY", "O'BRIEN-MCDONALD", "MD, MPH", "Pediatrics, Pediatric Cardiology", loc("12 OAK CT", "BOSTON", "MA", "02115", "617-555-0105", "GRB 005-ATTENTION KAREN RYLE"))] });
      // A kind of place in a city (the registry's city also matches mailing addresses)
      if (q.taxonomy_description === "urgent care" && q.city === "providence") return json(200, { result_count: 1, results: [
        org("PROVIDENCE URGENT CARE INC", "Clinic/Center, Urgent Care", loc("9 WESTMINSTER ST", "PROVIDENCE", "RI", "02903", "401-555-0206"))].filter(() => !q.state || q.state === "RI") });
      if (q.organization_name === "dental associates*") return json(200, { result_count: 2, results: [
        org("DENTAL ASSOCIATES OF ARLINGTON", "Dentist", loc("22 MILL ST", "ARLINGTON", "MA", "02476", "781-555-0211")),
        org("DENTAL ASSOCIATES @ QUINCY", "Dentist", loc("1 SCHOOL ST", "QUINCY", "MA", "02169", "617-555-0210"))] });
      if (q.organization_name === "urgent care*") return json(200, { result_count: 1, results: [
        org("URGENT CARE OF WORCESTER", "Clinic/Center, Urgent Care", loc("1 MAIN ST", "WORCESTER", "MA", "01608", "508-555-0207"))] });
      if (q.organization_name === "cambridge eye doctors*") return json(200, { result_count: 2, results: [
        org("CAMBRIDGE EYE DOCTORS", "Optometrist", loc("1 MAIN ST", "CAMBRIDGE", "MA", "02139", "617-555-0208")),
        org("CAMBRIDGE EYE DOCTORS", "Optometrist", loc("7 HARBOR ST", "BOSTON", "MA", "02118", "617-555-0209"))] });
      if (q.taxonomy_description === "dentist" && (q.city === "quincy" || q.postal_code === "02169")) return json(200, { result_count: 4, results: [
        org("AA DENTAL CARE PC", "Dentist", loc("407 S 48TH ST", "QUINCY", "IL", "62305", "217-555-0200")),
        person("ANA", "ABBOUD", "DMD", "Dentist, General Practice", loc("1 HANCOCK ST", "QUINCY", "MA", "02169", "617-555-0201")),
        person("BOB", "BRAINTREE", "DDS", "Dentist", loc("5 WASHINGTON ST", "BRAINTREE", "MA", "02184", "781-555-0202")),
        org("QUINCY SMILES DENTAL PC", "Dentist", loc("2 HANCOCK ST", "QUINCY", "MA", "02169", "617-555-0203"))].filter((r) => !q.state || r.addresses.at(-1).state === q.state) });
      if (q.taxonomy_description === "ophthalmology" && q.city === "boston" && q.enumeration_type === "NPI-2") return json(200, { result_count: 1, results: [
        org("BOSTON EYE ASSOCIATES INC", "Ophthalmology", loc("1 TREMONT ST", "BOSTON", "MA", "02108", "617-555-0204")),
        org("ATRIUS HEALTH INC", "Internal Medicine", loc("133 BROOKLINE AVE", "BOSTON", "MA", "02215", "617-555-0205"))] });
      // Legal names that hide what a place is; near-duplicates (another suite, another phone)
      if (q.organization_name === "mgh*") return json(200, { result_count: 6, results: [
        org("MASSACHUSETTS GENERAL PHYSICIANS ORGANIZATION", "Dentist", loc("165 CAMBRIDGE ST", "BOSTON", "MA", "02114", "617-555-0106", "SUITE 401"), ["MGH DENTAL GROUP"]),
        org("MGH", "General Acute Care Hospital", loc("55 FRUIT ST", "BOSTON", "MA", "02114", "617-726-2000", "21ST FLOOR")),
        org("MGH", "General Acute Care Hospital", loc("55 FRUIT ST", "BOSTON", "MA", "02114", "617-726-2001", "BLDG 2")),
        org("MGH FAMILY CARE PROGRAM", "Case Management", loc("32 FRUIT ST", "BOSTON", "MA", "02114", "617-555-0107")),
        org("THE HOSPITAL CORPORATION", "Pharmacy", loc("55 FRUIT ST", "BOSTON", "MA", "02114", "617-555-0108"), ["MGH CLINICAL TRIALS PHARMACY"]),
        org("NEWCO HEALTH LLC", "Clinic/Center, Primary Care", loc("2 BOWDOIN SQ", "BOSTON", "MA", "02114", "617-555-0110"),
          [{ organization_name: "MGH OLDCO CLINIC", type: "Former Legal Business Name" }]),
        org("MGH DIVISION OF SUPERVISION", "", loc("1 BOWDOIN SQ", "BOSTON", "MA", "02114", "617-555-0109"))] });
      return json(200, { result_count: 0, results: [] });
    }
    if (req.url.startsWith("/v1/places:searchText")) {
      const body = JSON.parse(b || "{}");
      mock.google.push({ body, key: req.headers["x-goog-api-key"], mask: req.headers["x-goog-fieldmask"] });
      if (/boom/.test(body.textQuery)) return json(500, { error: { message: "boom" } });
      if (/badkey/.test(body.textQuery)) return json(403, { error: { code: 403, message: "API key not valid. Please pass a valid API key.", status: "PERMISSION_DENIED" } });
      if (/nothing/.test(body.textQuery)) return json(200, {});
      // Search results come without phone numbers (the cheaper fields)
      return json(200, { places: [
        { id: "ChIJmassEyeEar01", displayName: { text: "Mass Eye and Ear" }, formattedAddress: "243 Charles St, Boston, MA 02114, USA", types: ["hospital", "health"] },
        { id: "ChIJbrightSmile1", displayName: { text: "Bright Smile Dental" }, formattedAddress: "12 Main St, Quincy, MA 02169, USA", types: ["dentist", "health"] },
        { id: "ChIJcvsPharmacy1", displayName: { text: "<b>CVS</b> Pharmacy" }, formattedAddress: "210 Main St, Boston, MA 02118, USA", types: ["pharmacy", "store"] },
        { id: "ChIJblueCross001", displayName: { text: "Blue Cross Blue Shield of Massachusetts" }, formattedAddress: "101 Huntington Ave, Boston, MA 02199, USA", types: ["insurance_agency"] },
      ] });
    }
    // Place Details: the phone number of the one you picked
    if (req.url.startsWith("/v1/places/")) {
      const id = decodeURIComponent(req.url.slice("/v1/places/".length).split("?")[0]);
      mock.google.push({ details: id, key: req.headers["x-goog-api-key"], mask: req.headers["x-goog-fieldmask"] });
      if (id === "ChIJboom0000001") return json(500, { error: { message: "boom" } });
      return json(200, id === "ChIJcvsPharmacy1" ? {} : { nationalPhoneNumber: { ChIJmassEyeEar01: "(617) 523-7900", ChIJbrightSmile1: "(617) 555-0199" }[id] || "(800) 262-2583" });
    }
    if (!req.url.startsWith("/2010-04-01/Accounts/ACtest/")) return json(404, { message: "mock: unknown path " + req.url });
    if (req.url.endsWith("/Calls.json")) {
      if (mock.delay) await sleep(mock.delay);
      if (mock.failNext > 0) {
        mock.failNext--;
        const code = mock.failCode; mock.failCode = 0;
        // 21210: Twilio's "that From number isn't verified for your account"
        return json(400, code ? { code, message: "The source phone number provided, +16175551234, is not yet verified for your account." } : { message: "mock failure" });
      }
      r.sid = "CA" + String(++mock.n).padStart(32, "0");
      return json(201, { sid: r.sid });
    }
    if (mock.failUpdates > 0 && req.url.includes("/Calls/")) { mock.failUpdates--; return json(500, { message: "mock update failure" }); }
    return json(200, { sid: req.url.match(/\/(\w+)\.json$/)[1] });
  });
}).listen(MOCK_PORT);

const creates = (to) => mock.reqs.filter((r) => r.path.endsWith("/Calls.json") && (!to || r.form.get("To") === to));
const updates = (sid) => mock.reqs.filter((r) => r.path.endsWith(`/Calls/${sid}.json`));
const announces = () => mock.reqs.filter((r) => r.path.includes("/Conferences/"));
const says = (id) => mock.reqs.filter((r) => r.path === `/vapi/control/${id}`);

// ---------- app helpers ----------
const api = (p, payload, { pin = PIN, ip = "1.1.1.1", headers = {} } = {}) =>
  fetch(APP + p, {
    method: payload ? "POST" : "GET",
    headers: { "cf-connecting-ip": ip, ...(pin != null ? { "x-pin": encodeURIComponent(pin) } : {}), ...(payload ? { "content-type": "application/json" } : {}), ...headers },
    body: payload ? JSON.stringify(payload) : undefined,
  });
const apiJson = async (...a) => { const r = await api(...a); return { status: r.status, headers: r.headers, body: await r.json() }; };
const state = async () => (await apiJson("/api/state")).body;
// Twilio callbacks carry the call's room; default to the most recent call's
const currentRoom = () => {
  const me = creates("+16175551234").at(-1);
  return me ? new URL(me.form.get("Url")).searchParams.get("room") : "";
};
// Twilio signs each callback with the auth token ("secret" here): HMAC-SHA1 of the URL it called, then each field's
// name and value, sorted by name
const twilioSig = (url, form, authToken = "secret") => {
  const f = new URLSearchParams(form);
  let s = url;
  for (const k of [...new Set(f.keys())].sort()) for (const v of [...new Set(f.getAll(k))].sort()) s += k + v;
  return crypto.createHmac("sha1", authToken).update(s).digest("base64");
};
// signature: what to send instead of Twilio's real one
const twilio = async (p, form, token = "tok", { signature } = {}) => {
  const q = `t=${token}` + (p.includes("room=") ? "" : `&room=${currentRoom()}`);
  const pathQ = `${p}${p.includes("?") ? "&" : "?"}${q}`;
  const r = await fetch(APP + pathQ, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": signature ?? twilioSig("https://app.example" + pathQ, form) },
    body: new URLSearchParams(form).toString(),
  });
  return { status: r.status, text: await r.text() };
};
const vapi = (message, token = "tok") =>
  fetch(`${APP}/webhook?token=${token}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message }) });
const vcall = (id) => ({ id, monitor: { controlUrl: `${MOCK}/vapi/control/${id}` } });

let server;
const advanceClock = async (times = 1) => { for (let i = 0; i < times; i++) { server.kill("SIGUSR2"); await sleep(30); } };

// ---------- tiny runner ----------
const results = [];
async function test(name, fn) {
  try { await fn(); results.push(["PASS", name]); }
  catch (e) { results.push(["FAIL", name, e.message]); }
}

async function startCall(name = "Dr Lee", number = "617-555-9999", extra = {}) {
  await api("/api/hangup", {});
  const r = await apiJson("/api/call", { name, number, ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return creates("+16175551234").at(-1);
}

(async () => {
  server = spawn(process.execPath, ["-r", path.join(__dirname, "fake-clock.js"), "server.js"], {
    cwd: APP_DIR,
    env: {
      PATH: process.env.PATH, PORT: String(APP_PORT), PIN, WEBHOOK_TOKEN: "tok",
      TWILIO_SID: "ACtest", TWILIO_TOKEN: "secret", TWILIO_NUMBER: "+16175550000", MY_PHONE: "+16175551234", CALLER_ID: "+16175550777",
      VAPI_NUMBER: "+16175550199", PUBLIC_URL: "https://app.example/", TWILIO_API_BASE: MOCK,
      VAPI_API_KEY: "vapi-test-key", ASSISTANT_ID: "asst1", VAPI_API_BASE: MOCK, NPI_API_BASE: MOCK + "/npi",
      P_NAME: "Bar Test", P_DOB: "March 4th, 2005",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverErr = "";
  server.stderr.on("data", (d) => (serverErr += d));
  process.on("exit", () => server.kill());
  let up = false;
  for (let i = 0; i < 50 && !up; i++) { try { up = (await fetch(APP + "/health")).ok; } catch { await sleep(100); } }
  if (!up) { console.log(`Server didn't start on :${APP_PORT}\n${serverErr}`); process.exit(1); }

  // ===== PIN: header only, lockout with backoff =====
  await test("PIN in x-pin header unlocks", async () => {
    assert.equal((await api("/api/state")).status, 200);
  });
  await test("One-tap calling is ready when every setting it needs is there", async () => {
    const st = await state();
    assert.equal(st.oneTap, true);
    assert.deepEqual(st.oneTapMissing, []);
  });
  await test("PIN in ?pin= or JSON body is no longer accepted, and doesn't count as a guess", async () => {
    for (let i = 0; i < 8; i++) {
      const r = await apiJson(`/api/state?pin=${PIN}`, null, { pin: null, ip: "2.2.2.2" });
      assert.equal(r.status, 401);
      assert.match(r.body.error, /Enter your passcode/);
    }
    assert.equal((await api("/api/give", { pin: PIN, text: "hi" }, { pin: null, ip: "2.2.2.2" })).status, 401);
    assert.equal((await api("/api/state", null, { ip: "2.2.2.2" })).status, 200, "not locked out by PIN-less requests");
  });
  await test("5 wrong tries lock the IP out (429 + Retry-After), even for the right PIN", async () => {
    const ip = "3.3.3.3";
    for (let i = 1; i <= 4; i++) {
      const r = await apiJson("/api/state", null, { pin: "wrong", ip });
      assert.equal(r.status, 401);
      assert.match(r.body.error, new RegExp(`${5 - i} tr(y|ies) left`));
    }
    const fifth = await apiJson("/api/state", null, { pin: "wrong", ip });
    assert.equal(fifth.status, 429);
    assert.match(fifth.body.error, /Try again in 1 min/);
    assert.ok(Math.abs(Number(fifth.headers.get("retry-after")) - 60) <= 1, "retry-after ~60s");
    assert.equal((await api("/api/state", null, { ip })).status, 429, "correct PIN still refused while locked");
  });
  await test("Lockout is per IP; a spoofed X-Forwarded-For doesn't change the IP", async () => {
    assert.equal((await api("/api/state", null, { ip: "4.4.4.4" })).status, 200);
    assert.equal((await api("/api/state", null, { ip: "3.3.3.3", headers: { "x-forwarded-for": "9.9.9.9" } })).status, 429);
  });
  await test("Backoff doubles: 60s, then 120s, then 240s; right PIN after expiry resets", async () => {
    const ip = "3.3.3.3";
    await advanceClock(1); // 61s: first lockout over
    let r = await apiJson("/api/state", null, { pin: "wrong", ip });
    assert.equal(r.status, 429);
    assert.ok(Math.abs(Number(r.headers.get("retry-after")) - 120) <= 1, "2nd lockout ~120s, got " + r.headers.get("retry-after"));
    await advanceClock(1); // 61s of 120
    assert.equal((await api("/api/state", null, { ip })).status, 429, "still locked at 61s");
    await advanceClock(1); // 122s
    r = await apiJson("/api/state", null, { pin: "wrong", ip });
    assert.ok(Math.abs(Number(r.headers.get("retry-after")) - 240) <= 1, "3rd lockout ~240s, got " + r.headers.get("retry-after"));
    await advanceClock(4);
    assert.equal((await api("/api/state", null, { ip })).status, 200, "right PIN works after lockout");
    r = await apiJson("/api/state", null, { pin: "wrong", ip });
    assert.equal(r.status, 401);
    assert.match(r.body.error, /4 tries left/, "counter reset after success");
  });
  await test("Non-ASCII and malformed PIN headers don't crash the server", async () => {
    assert.equal((await api("/api/state", null, { pin: "שלום-בר", ip: "5.5.5.5" })).status, 401);
    const r = await fetch(APP + "/api/state", { headers: { "x-pin": "%E0%A4%A", "cf-connecting-ip": "5.5.5.6" } });
    assert.equal(r.status, 401);
    assert.equal((await fetch(APP + "/health")).status, 200);
  });
  await test("IPv6: a whole /64 is one guesser, so its many addresses share the 5 tries", async () => {
    for (let i = 1; i <= 4; i++) assert.equal((await api("/api/state", null, { pin: "wrong", ip: `2001:db8:1:2::${i}` })).status, 401);
    assert.equal((await api("/api/state", null, { pin: "wrong", ip: "2001:db8:1:2:aaaa:bbbb:cccc:dddd" })).status, 429);
    assert.equal((await api("/api/state", null, { ip: "2001:0db8:0001:0002::99" })).status, 429, "the same /64, written another way");
    assert.equal((await api("/api/state", null, { ip: "2001:db8:1:3::1" })).status, 200, "the next /64 is someone else");
  });
  await test("Many wrong guesses from many addresses: for an hour, only an address that has unlocked before can try", async () => {
    let n = 0, r;
    // Each new address guesses once (well under its own 5), until the hour's limit for everyone is used up
    do r = await apiJson("/api/state", null, { pin: "wrong", ip: `10.0.${n >> 8}.${n++ & 255}` });
    while (r.status === 401 && n < 100);
    assert.equal(r.status, 429, "guessing stopped");
    assert.match(r.body.error, /Too many wrong passcodes/);
    assert.ok(n <= 31, "at most 30 wrong guesses an hour from everywhere, got " + n);
    assert.equal((await api("/api/state", null, { ip: "10.9.9.9" })).status, 429, "a new address is refused, even with the right passcode");
    assert.equal((await api("/api/state", null, { ip: "1.1.1.1" })).status, 200, "an address that unlocked before still can");
    // A phone that has unlocked carries the server's mark: let in from any address, even one that's locked out
    const mark = (await apiJson("/api/state", null, { ip: "1.1.1.1" })).body.device;
    assert.match(mark, /^[\w-]{40,}$/);
    const withMark = { "x-device": mark };
    assert.equal((await api("/api/state", null, { ip: "10.9.9.8", headers: withMark })).status, 200, "a new address");
    assert.equal((await api("/api/state", null, { ip: "2001:db8:1:2::77", headers: withMark })).status, 200, "a locked-out /64");
    assert.equal((await api("/api/state", null, { ip: "2001:db8:1:2::77" })).status, 429, "that didn't reset the /64's lockout for others on it");
    assert.equal((await apiJson("/api/state", null, { ip: "10.9.9.8", headers: withMark })).body.device, undefined, "the mark isn't sent again");
    assert.equal((await api("/api/state", null, { pin: "wrong", ip: "10.9.9.8", headers: withMark })).status, 429, "the mark doesn't help a wrong passcode");
    assert.equal((await api("/api/state", null, { ip: "10.9.9.7", headers: { "x-device": "made-up" } })).status, 429, "a made-up mark doesn't help");
    await advanceClock(60); // an hour later
    assert.equal((await api("/api/state", null, { ip: "10.9.9.9" })).status, 200);
  });

  // ===== Voicemail: ring 20s, press 1 before the provider is dialed =====
  await test("Ringing your phone: Timeout=20, Url=/twilio/me", async () => {
    const me = await startCall();
    assert.equal(me.form.get("Timeout"), "20");
    assert.match(me.form.get("Url"), /^https:\/\/app\.example\/twilio\/me\?t=tok&room=cp\d+$/);
    assert.match(me.form.get("StatusCallback"), /^https:\/\/app\.example\/twilio\/status\?t=tok&room=cp\d+&leg=me$/);
  });
  await test("/twilio/me asks 'Press 1' with <Gather numDigits=1> and does NOT dial the provider", async () => {
    const before = creates("+16175559999").length;
    const r = await twilio("/twilio/me", { CallSid: "CAme" });
    assert.match(r.text, /<Gather numDigits="1" timeout="10" action="https:\/\/app\.example\/twilio\/connect\?t=tok&amp;room=cp\d+" method="POST">/);
    assert.match(r.text, /<Say>Press 1 to connect to Dr Lee\.<\/Say><\/Gather><Say>No key pressed\. Goodbye\.<\/Say><Hangup\/>/);
    await sleep(100);
    assert.equal(creates("+16175559999").length, before);
    assert.match((await state()).call.status, /Press 1/);
  });
  await test("Voicemail (no key, then hangup) and no-answer never dial the provider", async () => {
    const before = creates("+16175559999").length;
    await twilio("/twilio/status?leg=me", { CallSid: "CAme", CallStatus: "completed" });
    assert.equal((await state()).call, null);
    await startCall();
    await twilio("/twilio/status?leg=me", { CallSid: "CAme", CallStatus: "no-answer" });
    assert.equal((await state()).call, null);
    await sleep(100);
    assert.equal(creates("+16175559999").length, before);
  });
  await test("Wrong key re-asks; pressing 1 dials the provider once even if the webhook arrives twice", async () => {
    await startCall();
    await twilio("/twilio/me", {});
    const wrong = await twilio("/twilio/connect", { Digits: "2" });
    assert.match(wrong.text, /<Gather numDigits="1"/);
    const before = creates("+16175559999").length;
    mock.delay = 300;
    const [a, b] = await Promise.all([twilio("/twilio/connect", { Digits: "1" }), twilio("/twilio/connect", { Digits: "1" })]);
    for (const r of [a, b]) {
      assert.match(r.text, /<Say>Calling Dr Lee\.<\/Say>/);
      assert.match(r.text, /endConferenceOnExit="true"/);
    }
    // keypad while still dialing
    const k = await apiJson("/api/keypad", { digits: "1" });
    assert.equal(k.status, 400);
    assert.match(k.body.error, /Not connected/);
    await sleep(450);
    mock.delay = 0;
    assert.equal(creates("+16175559999").length - before, 1, "provider dialed exactly once");
    const dial = creates("+16175559999").at(-1);
    assert.equal(dial.form.get("From"), "+16175551234");
    assert.equal((await state()).call.status, "Calling");
  });

  // ===== AI / provider never added twice =====
  let hospitalSid;
  await test("Provider answering twice (or tap + webhook) adds the AI only once", async () => {
    hospitalSid = (await mockSidOf(creates("+16175559999").at(-1)));
    mock.delay = 300;
    const before = creates("+16175550199").length;
    await Promise.all([
      twilio("/twilio/status?leg=hospital", { CallSid: hospitalSid, CallStatus: "in-progress" }),
      twilio("/twilio/status?leg=hospital", { CallSid: hospitalSid, CallStatus: "in-progress" }),
      api("/api/add-ai", {}),
    ]);
    await sleep(450);
    mock.delay = 0;
    assert.equal(creates("+16175550199").length - before, 1);
    assert.equal((await state()).call.aiOn, true);
  });
  await test("Keypad works once connected", async () => {
    assert.equal((await api("/api/keypad", { digits: "3" })).status, 200);
    assert.match(updates(hospitalSid).at(-1).form.get("Twiml"), /<Play digits="w3"\/>/);
  });

  // ===== AI notice when the provider joins =====
  await test("Provider joining the conference plays the AI notice to everyone, once", async () => {
    const before = announces().length;
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: "CAsomeoneElse", ConferenceSid: "CF123" });
    await sleep(50);
    assert.equal(announces().length, before, "your own leg joining doesn't announce");
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: hospitalSid, ConferenceSid: "CF123" });
    await sleep(50);
    assert.equal(announces().length, before + 1);
    const a = announces().at(-1);
    assert.equal(a.path, "/2010-04-01/Accounts/ACtest/Conferences/CF123.json");
    assert.equal(a.form.get("AnnounceUrl"), "https://app.example/twilio/announce?t=tok");
    // keypad makes the provider leave and rejoin -> no repeat
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: hospitalSid, ConferenceSid: "CF123" });
    await sleep(50);
    assert.equal(announces().length, before + 1, "not repeated on rejoin");
  });
  await test("/twilio/announce returns the exact notice; bad token gets nothing", async () => {
    const r = await twilio("/twilio/announce", {});
    assert.equal(r.text, `<?xml version="1.0" encoding="UTF-8"?><Response><Say>${DISCLOSURE}</Say></Response>`);
    assert.equal((await twilio("/twilio/announce", {}, "bad")).text, "<Response/>");
    assert.equal((await twilio("/twilio/conference", {}, "bad")).status, 401);
  });
  await test("Every conference leg reports joins to /twilio/conference", async () => {
    const ai = creates("+16175550199").at(-1);
    assert.match(ai.form.get("Twiml"), /statusCallback="https:\/\/app\.example\/twilio\/conference\?t=tok&amp;room=cp\d+" statusCallbackEvent="join"/);
    const hosp = creates("+16175559999").at(-1);
    assert.match(hosp.form.get("Twiml"), /statusCallbackEvent="join"/);
  });

  // ===== AI / provider: pending, errors, late callbacks =====
  await test("Remove AI, re-add, then a late hangup from the OLD AI leg doesn't clear the new one", async () => {
    const oldSid = await mockSidOf(creates("+16175550199").at(-1));
    assert.equal((await api("/api/remove-ai", {})).status, 200);
    assert.equal(updates(oldSid).at(-1).form.get("Status"), "completed");
    assert.equal((await state()).call.aiOn, false);
    assert.equal((await api("/api/add-ai", {})).status, 200);
    const newSid = await mockSidOf(creates("+16175550199").at(-1));
    await twilio("/twilio/status?leg=ai", { CallSid: oldSid, CallStatus: "completed" });
    assert.equal((await state()).call.aiOn, true, "old leg's late hangup ignored");
    await twilio("/twilio/status?leg=ai", { CallSid: newSid, CallStatus: "completed" });
    assert.equal((await state()).call.aiOn, false);
  });
  await test("Twilio error while adding the AI clears 'pending' so you can retry", async () => {
    mock.failNext = 1;
    const r = await apiJson("/api/add-ai", {});
    assert.equal(r.status, 500);
    assert.match(r.body.error, /mock failure/);
    assert.equal((await state()).call.aiOn, false);
    assert.equal((await api("/api/add-ai", {})).status, 200);
    assert.equal((await state()).call.aiOn, true);
  });
  await test("Hanging up while the AI is still dialing ends that AI leg", async () => {
    mock.delay = 300;
    const pending = api("/api/add-ai", {});
    await sleep(50);
    await api("/api/remove-ai", {}); // clear the existing AI first so add-ai actually dials
    await pending;
    mock.delay = 300;
    const p2 = api("/api/add-ai", {});
    await sleep(50);
    await api("/api/hangup", {});
    await p2;
    await sleep(50);
    mock.delay = 0;
    const sid = await mockSidOf(creates("+16175550199").at(-1));
    assert.equal(updates(sid).at(-1)?.form.get("Status"), "completed");
  });
  await test("Hanging up while the provider is still dialing ends that provider leg", async () => {
    await startCall();
    const before = creates("+16175559999").length;
    mock.delay = 300;
    await twilio("/twilio/connect", { Digits: "1" });
    await api("/api/hangup", {});
    await sleep(450);
    mock.delay = 0;
    assert.equal(creates("+16175559999").length - before, 1, "provider was being dialed");
    const sid = await mockSidOf(creates("+16175559999").at(-1));
    assert.equal(updates(sid).at(-1)?.form.get("Status"), "completed");
    assert.equal((await state()).call, null);
  });
  await test("Twilio error dialing the provider shows the error; a repeated 'pressed 1' doesn't retry", async () => {
    await startCall();
    mock.failNext = 1;
    await twilio("/twilio/connect", { Digits: "1" });
    await waitFor(async () => /Couldn't dial: mock failure/.test((await state()).call.status), "dial error status");
    const before = creates("+16175559999").length;
    await twilio("/twilio/connect", { Digits: "1" });
    await sleep(50);
    assert.equal(creates("+16175559999").length, before, "not dialed again");
    assert.equal((await state()).call.providerDone, true);
    await api("/api/hangup", {});
  });
  await test("The office sees your number (MY_PHONE), even with CALLER_ID set", async () => {
    await startCall();
    await twilio("/twilio/me", {});
    const before = creates("+16175559999").length;
    await twilio("/twilio/connect", { Digits: "1" });
    await waitFor(() => creates("+16175559999").length > before, "provider dialed");
    assert.equal(creates("+16175559999").at(-1).form.get("From"), "+16175551234");
    await api("/api/hangup", {});
  });
  await test("Your number isn't verified in Twilio: the call screen and your phone say so", async () => {
    const me = await startCall();
    mock.failNext = 1; mock.failCode = 21210;
    await twilio("/twilio/connect", { Digits: "1" });
    await waitFor(async () => (await state()).call.status ===
      "Couldn't dial. Twilio won't show your number until you verify it: Phone Numbers → Verified Caller IDs", "verify status");
    // xmlEsc turns the apostrophe into &apos;
    await waitFor(() => updates(me.sid).some((u) => /<Say>Your number isn&apos;t verified with Twilio\. Goodbye\.<\/Say><Hangup\/>/.test(u.form.get("Twiml") || "")),
      "your phone hears why");
    assert.equal((await state()).call.providerDone, true);
    await api("/api/hangup", {});
  });

  await test("A number you dialed is read digit by digit in 'Press 1…' and 'Calling…'; names stay names", async () => {
    await startCall("(617) 555-0188", "(617) 555-0188");
    assert.match((await twilio("/twilio/me", {})).text, /<Say>Press 1 to connect to 6 1 7, 5 5 5, 0 1 8 8\.<\/Say>/);
    assert.match((await twilio("/twilio/connect", { Digits: "1" })).text, /<Say>Calling 6 1 7, 5 5 5, 0 1 8 8\.<\/Say>/);
    await startCall("+442079460958", "+442079460958");
    assert.match((await twilio("/twilio/me", {})).text, /<Say>Press 1 to connect to 4 4 2 0 7 9 4 6 0 9 5 8\.<\/Say>/);
    await startCall("Clinic 5", "617-555-9999");
    assert.match((await twilio("/twilio/me", {})).text, /<Say>Press 1 to connect to Clinic 5\.<\/Say>/);
    await api("/api/hangup", {});
  });

  // ===== Provider hangs up -> AI leaves =====
  // A one-tap call where you pressed 1 and the provider is being dialed; returns the provider leg's sid
  async function connectedCall(name = "Dr Lee") {
    await startCall(name);
    await twilio("/twilio/me", {});
    const before = creates("+16175559999").length;
    await twilio("/twilio/connect", { Digits: "1" });
    await waitFor(() => creates("+16175559999").length > before && creates("+16175559999").at(-1).sid, "provider dialed");
    return creates("+16175559999").at(-1).sid;
  }
  // The provider answers and the AI is auto-added; returns the AI leg's sid
  async function providerAnswers(hosp) {
    const before = creates("+16175550199").length;
    await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: "in-progress" });
    await waitFor(() => creates("+16175550199").length > before && creates("+16175550199").at(-1).sid, "AI dialed");
    return creates("+16175550199").at(-1).sid;
  }
  const endedByServer = (sid) => updates(sid).some((u) => u.form.get("Status") === "completed");

  // ===== Saving AI minutes =====
  await test("On hold: the AI steps off after 20 seconds, comes back when you tap, and the call gets one recap", async () => {
    const hosp = await connectedCall("Blue Cross MA");
    const aiSid = await providerAnswers(hosp);
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: aiSid, ConferenceSid: "CF777" });
    await vapi({ type: "status-update", status: "in-progress", call: vcall("H1") });
    const line = (t, id) => vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: t, call: vcall(id) });
    await line("Thank you for calling. Your call is very important to us. Please continue to hold.", "H1");
    let s = await state();
    assert.deepEqual([s.phase.kind, s.call.aiOn, s.call.aiPaused], ["hold", true, null], "not yet");
    await advanceClock(1); // a minute on hold
    s = await state();
    assert.deepEqual([s.call.aiOn, s.call.aiPaused], [false, "hold"], "stepped off");
    await waitFor(() => endedByServer(aiSid), "the AI's line hung up");
    assert.ok(s.call.aiSeconds >= 61, String(s.call.aiSeconds));
    // Its report for the first part: kept for the call's one recap
    await vapi({ type: "end-of-call-report", call: vcall("H1"), durationSeconds: 70, artifact: { transcript: "User: Your call is very important to us." } });
    assert.equal((await state()).recaps.some((r) => r.id === "H1"), false, "not yet: the call isn't over");
    // You tap: someone picked up
    const before = creates("+16175550199").length;
    assert.equal((await api("/api/add-ai", {})).status, 200);
    await waitFor(() => creates("+16175550199").length > before && creates("+16175550199").at(-1).sid, "AI dialed again");
    const ai2 = creates("+16175550199").at(-1).sid;
    s = await state();
    assert.deepEqual([s.call.aiPaused, s.phase.kind], [null, "person"], "they're back");
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: ai2, ConferenceSid: "CF777" });
    await vapi({ type: "status-update", status: "in-progress", call: vcall("H2") });
    await line("Hi, this is Maria. Your reference number is CLM-55555.", "H2");
    await advanceClock(1);
    assert.equal((await state()).call.aiOn, true, "a person on the line: the AI stays");
    // The call ends: one recap with both parts, the AI's minutes, and about what it cost
    await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: "completed" });
    await vapi({ type: "end-of-call-report", call: vcall("H2"), durationSeconds: 70, artifact: { transcript: "User: Hi, this is Maria. Your reference number is CLM-55555." } });
    const mine = (await state()).recaps.filter((r) => r.id === "H1" || r.id === "H2");
    assert.equal(mine.length, 1, JSON.stringify(mine));
    assert.deepEqual([mine[0].id, mine[0].refs, mine[0].rep], ["H1", ["CLM-55555"], "Maria"]);
    assert.ok(mine[0].ai >= 2 && mine[0].cost > 0, JSON.stringify(mine[0]));
    await api("/api/hangup", {});
  });
  // A one-tap call that goes on hold with the AI (Vapi call <id>1) until it steps off; returns the provider leg's sid
  const line = (t, id) => vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: t, call: vcall(id) });
  const report = (id, transcript) => vapi({ type: "end-of-call-report", call: vcall(id), durationSeconds: 60, artifact: { transcript } });
  async function heldCall(id, conf) {
    const hosp = await connectedCall("Blue Cross MA");
    const aiSid = await providerAnswers(hosp);
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: aiSid, ConferenceSid: conf });
    await vapi({ type: "status-update", status: "in-progress", call: vcall(id + "1") });
    await line("Hi, this is Joe. Your reference is REF-11111. Let me transfer you.", id + "1");
    await line("Your call is very important to us. Please continue to hold.", id + "1");
    await advanceClock(1);
    assert.equal((await state()).call.aiPaused, "hold");
    return hosp;
  }
  // You tap "Someone picked up": the AI comes back as Vapi call <id>2
  async function aiBack(id, conf) {
    const before = creates("+16175550199").length;
    await api("/api/add-ai", {});
    await waitFor(() => creates("+16175550199").length > before && creates("+16175550199").at(-1).sid, "AI dialed again");
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: creates("+16175550199").at(-1).sid, ConferenceSid: conf });
    await vapi({ type: "status-update", status: "in-progress", call: vcall(id + "2") });
    await line("Hi, this is Maria. Your new reference is REF-22222.", id + "2");
  }
  const recapOf = async (id) => (await state()).recaps.filter((r) => r.id.startsWith(id));
  await test("One recap however the call ends: they hang up, you hang up, or you tap End before the reports come", async () => {
    // They hang up; your phone's line ends; then the last report
    let hosp = await heldCall("RA", "CF801");
    await report("RA1", "User: Hi, this is Joe. Your reference is REF-11111.");
    await aiBack("RA", "CF801");
    await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: "completed" });
    await twilio("/twilio/status?leg=me", { CallSid: "CAme", CallStatus: "completed" });
    await report("RA2", "User: Hi, this is Maria. Your new reference is REF-22222.");
    let r = await recapOf("RA");
    assert.equal(r.length, 1, JSON.stringify(r));
    assert.deepEqual([r[0].id, r[0].refs, r[0].rep, r[0].partIds], ["RA1", ["REF-22222", "REF-11111"], "Maria", ["RA1", "RA2"]]);
    assert.ok(r[0].cost > 0);
    // You hang up your phone while the AI is off on hold
    hosp = await heldCall("RB", "CF802");
    await report("RB1", "User: Hi, this is Joe. Your reference is REF-11111.");
    await twilio("/twilio/status?leg=me", { CallSid: "CAme", CallStatus: "completed" });
    r = await recapOf("RB");
    assert.deepEqual(r.map((x) => x.refs), [["REF-11111"]], "the hold part's recap");
    // You tap End before either report arrives
    hosp = await heldCall("RC", "CF803");
    await aiBack("RC", "CF803");
    await api("/api/hangup", {});
    await report("RC1", "User: Hi, this is Joe. Your reference is REF-11111.");
    assert.equal((await recapOf("RC")).length, 0, "waiting for the other part");
    await report("RC2", "User: Hi, this is Maria. Your new reference is REF-22222.");
    r = await recapOf("RC");
    assert.deepEqual([r.length, r[0].refs], [1, ["REF-22222", "REF-11111"]]);
  });
  await test("Not paused: a phone menu that says 'stay on the line', or someone talking", async () => {
    const hosp = await connectedCall("Menu Clinic");
    const aiSid = await providerAnswers(hosp);
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: aiSid, ConferenceSid: "CF804" });
    await vapi({ type: "status-update", status: "in-progress", call: vcall("NM1") });
    await line("For pharmacy, press 2. For all other questions, please stay on the line.", "NM1");
    assert.equal((await state()).phase.kind, "menu");
    await advanceClock(1);
    assert.equal((await state()).call.aiOn, true, "a menu: the AI stays");
    // Someone picks up before the hold's 20 seconds are up (61 seconds of hold would rightly take the AI off)
    await line("Your call is very important to us. Please continue to hold.", "NM1");
    await line("Sarah speaking, what can I do for you today?", "NM1");
    await advanceClock(1);
    const s = await state();
    assert.deepEqual([s.call.aiOn, s.phase.kind], [true, "person"], "someone talking: the AI stays");
    await api("/api/hangup", {});
  });
  await test("A queue that offers a callback is still a hold; 'Spanish speaking callers' isn't a person", async () => {
    const hosp = await connectedCall("Queue Clinic");
    const aiSid = await providerAnswers(hosp);
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: aiSid, ConferenceSid: "CF807" });
    await vapi({ type: "status-update", status: "in-progress", call: vcall("QC1") });
    await line("For Spanish speaking callers, press 2. For billing, press 3.", "QC1");
    let s = await state();
    assert.deepEqual([s.phase.kind, s.phase.menu.map((o) => o.digit)], ["menu", ["2", "3"]]);
    await line("To have us call you back without losing your place in line, press 1. Otherwise, please stay on the line.", "QC1");
    assert.equal((await state()).phase.kind, "hold");
    await advanceClock(1);
    s = await state();
    assert.equal(s.call.aiPaused, "hold", "stepped off");
    assert.ok(s.phase.menu.some((o) => o.digit === "1"), "the callback choice is still there to tap");
    await api("/api/hangup", {});
  });
  await test("A report later than the 3-minute wait is a recap of its own, without the call's cost again", async () => {
    await heldCall("RL", "CF808");
    await aiBack("RL", "CF808");
    await api("/api/hangup", {});
    await report("RL1", "User: Hi, this is Joe. Your reference is REF-11111.");
    await advanceClock(4);
    await state();
    let r = await recapOf("RL");
    assert.deepEqual([r.length, r[0].partIds], [1, ["RL1"]], "what there was, after the wait");
    await report("RL2", "User: Hi, this is Maria. Your new reference is REF-22222.");
    r = await recapOf("RL");
    const late = r.find((x) => x.id === "RL2");
    assert.ok(late && late.cost === undefined && late.ai === undefined, JSON.stringify(r));
  });
  await test("The AI's minutes count even when Twilio says it joined before the call to it is confirmed", async () => {
    const hosp = await connectedCall("Race Clinic");
    await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: "in-progress" });
    await waitFor(async () => (await state()).call.aiOn, "AI added");
    await api("/api/remove-ai", {});
    mock.delay = 300;
    const adding = api("/api/add-ai", {});
    await sleep(100);
    const next = "CA" + String(mock.n + 1).padStart(32, "0"); // the sid the mock is about to give it
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: next, ConferenceSid: "CF809" });
    await adding;
    mock.delay = 0;
    await advanceClock(1);
    assert.ok((await state()).call.aiSeconds >= 61);
    await api("/api/hangup", {});
  });
  await test("The cap works even if Vapi's messages stop; turning the AI off and on during hold keeps the new one", async () => {
    let hosp = await connectedCall("Quiet Clinic");
    const aiSid = await providerAnswers(hosp);
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: aiSid, ConferenceSid: "CF805" });
    await advanceClock(60); // no Vapi webhooks at all
    assert.equal((await state()).call.aiPaused, "cap");
    await api("/api/hangup", {});
    hosp = await connectedCall("Toggle Clinic");
    const ai1 = await providerAnswers(hosp);
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: ai1, ConferenceSid: "CF806" });
    await vapi({ type: "status-update", status: "in-progress", call: vcall("TG1") });
    await line("Your call is very important to us. Please continue to hold.", "TG1");
    await api("/api/remove-ai", {});
    await advanceClock(1);
    const before = creates("+16175550199").length;
    await api("/api/add-ai", {});
    await waitFor(() => creates("+16175550199").length > before && creates("+16175550199").at(-1).sid, "AI dialed again");
    await state();
    assert.equal((await state()).call.aiOn, true, "the new AI isn't taken off for the old hold");
    await api("/api/hangup", {});
  });
  await test("Safety cap: after 60 minutes the AI leaves; tapping AI brings it back for another hour", async () => {
    const hosp = await connectedCall("Long Call Clinic");
    const aiSid = await providerAnswers(hosp);
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: aiSid, ConferenceSid: "CF778" });
    await vapi({ type: "status-update", status: "in-progress", call: vcall("CAP") });
    await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: "Hi, this is Sam, how can I help you?", call: vcall("CAP") });
    await advanceClock(58); // 59 minutes of the test clock
    assert.equal((await state()).call.aiOn, true, "59 minutes: still on");
    await advanceClock(2);
    let s = await state();
    assert.deepEqual([s.call.aiOn, s.call.aiPaused], [false, "cap"]);
    await waitFor(() => endedByServer(aiSid), "the AI's line hung up");
    assert.equal((await api("/api/add-ai", {})).status, 200);
    s = await state();
    assert.equal(s.call.aiPaused, null);
    await api("/api/hangup", {});
  });
  await test("Provider hangs up: the AI is hung up too, and can't be added back", async () => {
    const hosp = await connectedCall();
    const aiSid = await providerAnswers(hosp);
    assert.equal((await state()).call.aiOn, true);
    await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: "completed" });
    await waitFor(() => endedByServer(aiSid), "AI leg ended");
    let s = await state();
    assert.equal(s.call.status, "They hung up");
    assert.equal(s.call.providerDone, true, "the app greys out Add AI");
    // The AI leg is forgotten only once Twilio confirms it's gone
    assert.equal(s.call.aiOn, true, "still tracked until Twilio confirms");
    await twilio("/twilio/status?leg=ai", { CallSid: aiSid, CallStatus: "completed" });
    assert.equal((await state()).call.aiOn, false);
    const before = creates("+16175550199").length;
    const r = await apiJson("/api/add-ai", {});
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Dr Lee isn't on the line anymore/);
    assert.equal(creates("+16175550199").length, before, "no new AI dialed");
    await api("/api/hangup", {});
  });
  await test("If ending the AI fails, it stays tracked so Remove AI still works", async () => {
    const hosp = await connectedCall();
    const aiSid = await providerAnswers(hosp);
    mock.failUpdates = 1;
    await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: "completed" });
    await waitFor(() => updates(aiSid).length === 1, "end attempt");
    assert.equal((await state()).call.aiOn, true, "AI still shown, so Remove AI is offered");
    assert.equal((await api("/api/remove-ai", {})).status, 200);
    assert.ok(endedByServer(aiSid));
    await api("/api/hangup", {});
  });
  await test("Provider hangs up while the AI is still being dialed: that AI leg is ended", async () => {
    const hosp = await connectedCall();
    mock.delay = 300;
    const before = creates("+16175550199").length;
    await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: "in-progress" });
    await waitFor(() => creates("+16175550199").length > before, "AI dial started");
    await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: "completed" });
    await waitFor(() => creates("+16175550199").at(-1).sid, "AI dial finished");
    mock.delay = 0;
    await waitFor(() => endedByServer(creates("+16175550199").at(-1).sid), "late AI leg ended");
    assert.equal((await state()).call.aiOn, false);
    await api("/api/hangup", {});
  });
  await test("Provider busy or no answer: an AI you added by hand is hung up too", async () => {
    for (const st of ["busy", "no-answer"]) {
      const hosp = await connectedCall();
      assert.equal((await api("/api/add-ai", {})).status, 200);
      const aiSid = creates("+16175550199").at(-1).sid;
      await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: st });
      await waitFor(() => endedByServer(aiSid), "AI leg ended after " + st);
      assert.equal((await state()).call.status, { busy: "Line busy", "no-answer": "No answer" }[st]);
      await api("/api/hangup", {});
    }
  });
  await test("Twilio can't dial the provider: an AI you added is hung up too", async () => {
    await startCall();
    await twilio("/twilio/me", {});
    assert.equal((await api("/api/add-ai", {})).status, 200);
    const aiSid = creates("+16175550199").at(-1).sid;
    mock.failNext = 1;
    await twilio("/twilio/connect", { Digits: "1" });
    await waitFor(() => endedByServer(aiSid), "AI leg ended");
    assert.equal((await state()).call.providerDone, true);
    await api("/api/hangup", {});
  });
  await test("'Answered' arriving after 'hung up' doesn't add the AI", async () => {
    const hosp = await connectedCall();
    const before = creates("+16175550199").length;
    await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: "completed" });
    await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: "in-progress" });
    await sleep(100);
    assert.equal(creates("+16175550199").length, before);
    assert.match((await state()).call.status, /hung up/);
    await api("/api/hangup", {});
  });
  await test("If the auto-added AI fails after the provider hung up, the status still says hung up", async () => {
    const hosp = await connectedCall();
    mock.delay = 300;
    mock.failNext = 1;
    const before = creates("+16175550199").length;
    await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: "in-progress" });
    await waitFor(() => creates("+16175550199").length > before, "AI dial started");
    await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: "completed" });
    await sleep(400);
    mock.delay = 0;
    assert.match((await state()).call.status, /^They hung up$/);
    await api("/api/hangup", {});
  });
  await test("A 'hung up' from a provider leg that isn't the current one is ignored", async () => {
    const hosp = await connectedCall();
    const aiSid = await providerAnswers(hosp);
    await twilio("/twilio/status?leg=hospital", { CallSid: "CAorphan", CallStatus: "completed" });
    await sleep(100);
    assert.equal(updates(aiSid).length, 0, "AI leg untouched");
    const s = await state();
    assert.equal(s.call.providerDone, false);
    assert.equal(s.call.aiOn, true);
    assert.equal((await api("/api/keypad", { digits: "1" })).status, 200, "keypad still works");
    await api("/api/hangup", {});
  });
  await test("A late 'hung up' from the previous call's provider doesn't stop this call's AI", async () => {
    await startCall("Dr Old", "617-555-1111");
    const oldRoom = currentRoom();
    await api("/api/hangup", {});
    const hosp = await connectedCall();
    const aiSid = await providerAnswers(hosp);
    await twilio(`/twilio/status?leg=hospital&room=${oldRoom}`, { CallSid: hosp, CallStatus: "completed" });
    await sleep(100);
    assert.equal(updates(aiSid).length, 0, "AI leg untouched");
    assert.equal((await state()).call.aiOn, true);
    await api("/api/hangup", {});
  });

  // ===== Late Twilio callbacks from a previous call =====
  await test("Late Twilio callbacks from a previous call can't end or change the next one", async () => {
    await startCall("Dr Old", "617-555-1111");
    const oldRoom = currentRoom();
    await api("/api/hangup", {});
    await startCall();
    const ai = creates("+16175550199").length, prov = creates("+16175559999").length;
    await twilio(`/twilio/status?leg=me&room=${oldRoom}`, { CallSid: "CAold", CallStatus: "canceled" });
    await twilio(`/twilio/status?leg=hospital&room=${oldRoom}`, { CallSid: "CAold", CallStatus: "in-progress" });
    assert.match((await twilio(`/twilio/me?room=${oldRoom}`, {})).text, /<Hangup\/>/);
    assert.match((await twilio(`/twilio/connect?room=${oldRoom}`, { Digits: "1" })).text, /<Hangup\/>/);
    assert.match((await twilio("/twilio/connect?room=", { Digits: "1" })).text, /<Hangup\/>/, "no room: ignored too");
    await sleep(50);
    const s = await state();
    assert.equal(s.call?.provider, "Dr Lee", "new call still running");
    assert.match(s.call.status, /Ringing your phone/);
    assert.equal(creates("+16175550199").length, ai, "old provider answering didn't add the AI");
    assert.equal(creates("+16175559999").length, prov, "old leg pressing 1 didn't dial anyone");
    await api("/api/hangup", {});
  });
  await test("Tapping End call while your phone's leg is still being created ends that leg", async () => {
    mock.delay = 300;
    const pending = apiJson("/api/call", { name: "Dr Lee", number: "617-555-9999" });
    await sleep(50);
    await api("/api/hangup", {});
    const r = await pending;
    mock.delay = 0;
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await sleep(50);
    const sid = await mockSidOf(creates("+16175551234").at(-1));
    assert.equal(updates(sid).at(-1)?.form.get("Status"), "completed");
    assert.equal((await state()).call, null);
  });

  // ===== Late Vapi webhooks =====
  await test("Late 'ended' webhooks from an old Vapi call don't end the new one", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("A") });
    assert.equal((await state()).live, true);
    assert.equal((await api("/api/give", { text: "hello A" })).status, 200);
    assert.equal(says("A").length, 1);

    await vapi({ type: "status-update", status: "in-progress", call: vcall("B") });
    await vapi({ type: "end-of-call-report", call: vcall("A"), artifact: { transcript: "User: reference number AB1234" } });
    assert.equal((await state()).live, true, "still live after A's late report");
    await vapi({ type: "status-update", status: "ended", call: vcall("A") });
    assert.equal((await state()).live, true, "still live after A's late ended");

    assert.equal((await api("/api/give", { text: "hello B" })).status, 200);
    assert.equal(says("B").length, 1, "Give still goes to B");
    assert.equal(says("A").length, 1, "nothing sent to A");
    assert.ok((await state()).recaps.some((r) => r.id === "A" && r.refs.includes("AB1234")), "A's recap still saved");
    assert.equal((await state()).recaps.find((r) => r.id === "A").provider, "Phone call", "merged-in call isn't labeled with the last one-tap provider");

    await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: "What's your date of birth?", call: vcall("B") });
    assert.deepEqual((await state()).suggest, ["dob"]);
    await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: "And your email?", call: vcall("A") });
    await vapi({ type: "status-update", status: "in-progress", call: vcall("A") }); // out of order
    assert.deepEqual((await state()).suggest, ["dob"], "late transcript from ended A ignored");
    assert.equal((await api("/api/give", { text: "still B" })).status, 200);
    assert.equal(says("B").length, 2, "Give still goes to B after A's late messages");

    await vapi({ type: "status-update", status: "ended", call: vcall("B") });
    assert.equal((await state()).live, false, "B's own ended does end it");
    assert.equal((await vapi({ type: "status-update", status: "ended", call: vcall("B") }, "bad")).status, 401);
  });

  await test("A recap keeps the provider of its own call, even if it arrives during the next one", async () => {
    await startCall("Dr First", "617-555-2222");
    await vapi({ type: "status-update", status: "in-progress", call: vcall("C") });
    await api("/api/hangup", {});
    await startCall("Dr Next", "617-555-3333");
    await vapi({ type: "end-of-call-report", call: vcall("C"), artifact: { transcript: "" } });
    assert.equal((await state()).recaps.find((r) => r.id === "C").provider, "Dr First");
    await api("/api/hangup", {});
  });

  await test("If the AI couldn't say it, the checkboxes stay", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("FAIL") });
    await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: "Date of birth please", call: vcall("FAIL") });
    const r = await apiJson("/api/give", { fields: ["dob"] });
    assert.equal(r.status, 500);
    assert.match(r.body.error, /couldn't speak/);
    assert.deepEqual((await state()).suggest, ["dob"]);
    await vapi({ type: "status-update", status: "ended", call: vcall("FAIL") });
  });

  await test("Malformed webhook and API bodies don't crash the server", async () => {
    const bodies = ['{"message":null}', "null", '"x"', "not json", '{"message":{"type":"transcript","role":"user","transcriptType":"final","transcript":5,"call":null}}'];
    for (const body of bodies) assert.equal((await fetch(`${APP}/webhook?token=tok`, { method: "POST", body })).status, 200, body);
    const r = await fetch(APP + "/api/give", { method: "POST", headers: { "x-pin": PIN, "cf-connecting-ip": "1.1.1.1" }, body: "null" });
    assert.equal(r.status, 400);
    assert.equal((await fetch(APP + "/health")).status, 200);
  });

  await test("WEBHOOK_TOKEN unset: every webhook refused. PUBLIC_URL unset: one-tap not offered", async () => {
    const PORT2 = 4994, base = `http://127.0.0.1:${PORT2}`;
    const s2 = spawn(process.execPath, ["server.js"], {
      cwd: APP_DIR,
      env: { PATH: process.env.PATH, PORT: String(PORT2), PIN, TWILIO_SID: "ACtest", TWILIO_TOKEN: "secret", TWILIO_NUMBER: "+16175550000", MY_PHONE: "+16175551234", TWILIO_API_BASE: MOCK },
      stdio: "ignore",
    });
    try {
      let up = false;
      for (let i = 0; i < 50 && !up; i++) { try { up = (await fetch(base + "/health")).ok; } catch { await sleep(100); } }
      assert.ok(up, "second server started");
      for (const p of ["/webhook?token=", "/webhook", "/twilio/status?t=&leg=me", "/twilio/conference?t="]) {
        assert.equal((await fetch(base + p, { method: "POST", body: "{}" })).status, 401, p);
      }
      const st = await (await fetch(base + "/api/state", { headers: { "x-pin": PIN } })).json();
      assert.equal(st.oneTap, false);
      assert.deepEqual(st.oneTapMissing, ["PUBLIC_URL", "WEBHOOK_TOKEN"], "the app can say what to add on Render");
      const r = await (await fetch(base + "/api/call", { method: "POST", headers: { "x-pin": PIN, "content-type": "application/json" }, body: JSON.stringify({ number: "6175559999" }) })).json();
      assert.match(r.error, /PUBLIC_URL, WEBHOOK_TOKEN/);
    } finally {
      s2.kill();
    }
  });

  await test("Giving some of the asked-for details leaves the rest of the question", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("G") });
    await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: "Date of birth and member ID please", call: vcall("G") });
    assert.deepEqual((await state()).suggest, ["dob", "insurance"]);
    assert.equal((await api("/api/give", { fields: ["dob"] })).status, 200);
    assert.deepEqual((await state()).suggest, ["insurance"], "a question that came in meanwhile isn't wiped");
    await vapi({ type: "status-update", status: "ended", call: vcall("G") });
  });

  await test("Call timer counts from when the provider answers and stops when they hang up", async () => {
    const hosp = await connectedCall();
    assert.equal((await state()).call.seconds, null, "no timer before they answer");
    await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: "in-progress" });
    const started = (await state()).call.seconds;
    assert.ok(typeof started === "number" && started <= 1, "timer started at answer, got " + started);
    await advanceClock(1); // +61s
    assert.ok(Math.abs((await state()).call.seconds - 61) <= 1, "61s in");
    await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: "completed" });
    await advanceClock(1);
    assert.ok(Math.abs((await state()).call.seconds - 61) <= 1, "stopped when they hung up");
    await api("/api/hangup", {});
  });

  await test("Give uses the details sent from the app, falling back to the server's", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("D") });
    const give = (fields, details) => apiJson("/api/give", { fields, details });
    assert.equal((await give(["name", "dob"], { name: "Bar Shalev Merin" })).status, 200);
    assert.equal(JSON.parse(says("D").at(-1).raw).content, "Name: Bar Shalev Merin. Date of birth: March 4th, 2005.");
    // phone numbers and member IDs are said one character at a time, whatever the punctuation
    await give(["phone", "insurance"], { phone: "(617) 555-0142", insurer: "Blue Cross", memberId: "xdh-12 3" });
    assert.equal(JSON.parse(says("D").at(-1).raw).content,
      "Phone number: 6, 1, 7, 5, 5, 5, 0, 1, 4, 2. Insurance: Blue Cross. Member ID: X, D, H, 1, 2, 3.");
    // odd values are ignored, not said
    await give(["name"], { name: { evil: true } });
    assert.equal(JSON.parse(says("D").at(-1).raw).content, "Name: Bar Test.");
    await vapi({ type: "status-update", status: "ended", call: vcall("D") });
  });

  await test("Giving a detail that's empty asks for it instead of saying 'Email: .'", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("E") });
    const r = await apiJson("/api/give", { fields: ["email", "insurance"] });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "Add your member ID and email in My Details first.");
    assert.equal(says("E").length, 0, "nothing said");
    assert.equal((await apiJson("/api/give", { fields: ["email"], details: { email: "bar@example.com" } })).status, 200);
    await vapi({ type: "status-update", status: "ended", call: vcall("E") });
  });

  await test("/api/details returns the server's values (passcode required)", async () => {
    const r = await apiJson("/api/details");
    assert.equal(r.status, 200);
    assert.equal(r.body.name, "Bar Test");
    assert.equal(r.body.dob, "March 4th, 2005");
    assert.equal(r.body.email, "");
    assert.equal((await api("/api/details", null, { pin: "wrong", ip: "8.8.8.8" })).status, 401);
  });

  await test("Play AI notice: to everyone during a one-tap call; refused before the call connects", async () => {
    const hosp = await connectedCall();
    let r = await apiJson("/api/notice", {});
    assert.equal(r.status, 400);
    assert.match(r.body.error, /isn't connected yet/);
    const before = announces().length;
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: hosp, ConferenceSid: "CFn1" });
    await waitFor(() => announces().length === before + 1, "automatic notice when the provider joins");
    assert.ok((await state()).call.noticeAgo <= 1, "the app knows it just played");
    r = await apiJson("/api/notice", {});
    assert.equal(r.status, 200);
    await waitFor(() => announces().length === before + 2, "notice on demand");
    assert.equal(announces().at(-1).path, "/2010-04-01/Accounts/ACtest/Conferences/CFn1.json");
    await api("/api/hangup", {});
  });
  await test("The notice plays again when the AI joins long after it (not right after)", async () => {
    const hosp = await connectedCall();
    const aiSid = await providerAnswers(hosp);
    const before = announces().length;
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: hosp, ConferenceSid: "CFn2" });
    await waitFor(() => announces().length === before + 1, "notice on provider join");
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: aiSid, ConferenceSid: "CFn2" });
    await sleep(100);
    assert.equal(announces().length, before + 1, "AI joining right away: no second notice");
    // AI removed during hold, added back a minute later
    await api("/api/remove-ai", {});
    await advanceClock(1);
    assert.equal((await api("/api/add-ai", {})).status, 200);
    const ai2 = creates("+16175550199").at(-1).sid;
    await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", CallSid: ai2, ConferenceSid: "CFn2" });
    await waitFor(() => announces().length === before + 2, "notice again for whoever's on now");
    await api("/api/hangup", {});
  });
  await test("On a merged call (no one-tap), Play AI notice has the AI say it", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("N") });
    assert.equal((await api("/api/notice", {})).status, 200);
    assert.equal(JSON.parse(says("N").at(-1).raw).content, DISCLOSURE);
    await vapi({ type: "status-update", status: "ended", call: vcall("N") });
  });
  await test("The AI uses the caller's first name from the app; no name, no name", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("NM") });
    const said = () => JSON.parse(says("NM").at(-1).raw).content;
    await api("/api/give", { extra: "hold", details: { name: "Dana Levi" } });
    assert.equal(said(), "One moment please, Dana will be right with you.");
    await api("/api/give", { extra: "bar", details: { name: "Dana Levi" } });
    assert.equal(said(), "Dana will answer that one.");
    await api("/api/give", { extra: "intro", details: { name: "Dana Levi" } });
    assert.equal(said(), "Hi, I'm an AI assistant for Dana, who is on the line. I can share Dana's details when you need them.");
    await api("/api/give", { extra: "repeat" });
    assert.equal(said(), "Sorry, could you repeat that?");
    await api("/api/notice", { details: { name: "Dana Levi" } });
    assert.equal(said(), "This call includes an AI assistant for Dana and is being transcribed.");
    await api("/api/give", { extra: "hold" }); // no details sent: the last name the app sent
    assert.equal(said(), "One moment please, Dana will be right with you.");
    await vapi({ type: "status-update", status: "ended", call: vcall("NM") });
  });
  await test("New details: group number, policy holder (needs both), pharmacy; asked-for patterns", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("ND") });
    const said = () => JSON.parse(says("ND").at(-1).raw).content;
    const d = { groupNumber: "g-77 1", holderName: "Ruth Levi", holderDob: "May 2, 1970", pharmacy: "CVS on Main" };
    assert.equal((await api("/api/give", { fields: ["pharmacy", "holder", "group"], details: d })).status, 200);
    assert.equal(said(), "Group number: G, 7, 7, 1. Policy holder: Ruth Levi, date of birth May 2, 1970. Pharmacy: CVS on Main.");
    const r = await apiJson("/api/give", { fields: ["holder"], details: { holderName: "Ruth Levi" } });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "Add your policy holder in My Details first.");
    const asked = async (text) => {
      await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: text, call: vcall("ND") });
      return (await state()).suggest;
    };
    assert.deepEqual(await asked("And what's the group number on the card?"), ["group"]);
    await advanceClock(1);
    assert.deepEqual(await asked("Who is the policy holder?"), ["holder"]);
    await advanceClock(1);
    assert.deepEqual(await asked("Which pharmacy do you use?"), ["pharmacy"]);
    assert.equal((await state()).fields.insurance, "Member ID");
    await vapi({ type: "status-update", status: "ended", call: vcall("ND") });
  });
  await test("Your own details are said after the built-in ones, capped and cleaned", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("CU") });
    const said = () => JSON.parse(says("CU").at(-1).raw).content;
    const custom = [{ label: "Patient ID", value: "448812" }, { label: "", value: "x" }, { label: "Doctor", value: "Dr. Cohen" }, "junk"];
    assert.equal((await api("/api/give", { fields: ["name"], custom })).status, 200);
    assert.equal(said(), "Name: Bar Test. Patient ID: 4, 4, 8, 8, 1, 2. Doctor: Dr. Cohen.");
    assert.equal((await api("/api/give", { custom: [{ label: "L".repeat(99), value: "V".repeat(999) }] })).status, 200);
    assert.equal(said(), "L".repeat(40) + ": " + "V".repeat(200) + ".");
    await vapi({ type: "status-update", status: "ended", call: vcall("CU") });
  });
  await test("Phone menu: choices from 'for X, press N' and 'press N for X', newest first, one per digit", async () => {
    await startCall("Blue Cross MA", "800-555-0110");
    await vapi({ type: "status-update", status: "in-progress", call: vcall("PH") });
    const hear = (t) => vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: t, call: vcall("PH") });
    await hear("Thank you for calling Blue Cross. For claims, press 2. For billing, press three.");
    let p = (await state()).phase;
    assert.equal(p.kind, "menu");
    assert.deepEqual(p.menu, [{ digit: "2", label: "Claims" }, { digit: "3", label: "Billing" }]);
    await hear("If you are a member, press 1. To speak with a representative, press 0. Press 4 for pharmacy questions.");
    p = (await state()).phase;
    assert.deepEqual(p.menu.map((o) => o.digit + " " + o.label),
      ["1 Member", "0 Representative", "4 Pharmacy questions", "2 Claims", "3 Billing"]);
    await hear("For billing questions about a recent statement or anything else, press 3.");
    p = (await state()).phase;
    assert.equal(p.menu[0].digit, "3");
    assert.equal(p.menu[0].label, "Billing questions about…");
    assert.equal(p.menu.filter((o) => o.digit === "3").length, 1);
  });
  await test("Hold: counts from the first hold message; a person clears the menu and is named", async () => {
    const hear = (t) => vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: t, call: vcall("PH") });
    await hear("Please hold. Your call is important to us.");
    let p = (await state()).phase;
    assert.equal(p.kind, "hold");
    await advanceClock(1);
    await hear("All of our representatives are busy. Please stay on the line.");
    p = (await state()).phase;
    assert.ok(p.seconds >= 60, "hold time counts from the first message, got " + p.seconds);
    await hear("Thanks for holding, this is Blue Cross member services."); // the provider's name isn't a person's
    assert.equal((await state()).phase.kind, "hold");
    await hear("This is Bar calling about a claim."); // that's you (P_NAME Bar Test)
    assert.equal((await state()).phase.rep, "");
    await hear("Thank you for holding, my name is Maria. How can I help?");
    p = (await state()).phase;
    assert.equal(p.kind, "person");
    assert.equal(p.rep, "Maria");
    assert.deepEqual(p.menu, []);
  });
  await test("Heard on this call: reference numbers and the rep, from the live transcript", async () => {
    const hear = (t) => vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: t, call: vcall("PH") });
    await hear("Okay, I've reopened it. Your reference number is CLM-88231.");
    assert.deepEqual((await state()).heard, { refs: ["CLM-88231"], rep: "Maria" });
  });
  await test("A detail question from a person (not a phone menu) means a person; a new call starts fresh", async () => {
    await vapi({ type: "status-update", status: "ended", call: vcall("PH") });
    await startCall("Dr Lee", "617-555-9999");
    assert.deepEqual((await state()).phase, { kind: "", seconds: null, rep: "", menu: [] });
    await vapi({ type: "status-update", status: "in-progress", call: vcall("PH2") });
    const hear = (t) => vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: t, call: vcall("PH2") });
    await hear("Please enter or say your date of birth.");
    assert.notEqual((await state()).phase.kind, "person", "a menu asking for your birth date isn't a person");
    await hear("Can I have your date of birth?");
    assert.equal((await state()).phase.kind, "person");
    await vapi({ type: "status-update", status: "ended", call: vcall("PH2") });
    await api("/api/hangup", {});
  });
  await test("Menu: 'Press 1 for X, press 2 for Y' labels each key right; run-ons and 'say X or press N' too", async () => {
    await startCall("Blue Cross MA", "800-555-0110");
    await vapi({ type: "status-update", status: "in-progress", call: vcall("MN") });
    const hear = (t) => vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: t, call: vcall("MN") });
    const menu = async () => (await state()).phase.menu.map((o) => o.digit + " " + o.label);
    await hear("Press 1 for claims, press 2 for billing, or press 0 to speak with a representative.");
    assert.deepEqual(await menu(), ["1 Claims", "2 Billing", "0 Representative"]);
    await hear("Press 1 for claims press 2 for billing");
    assert.deepEqual(await menu(), ["1 Claims", "2 Billing", "0 Representative"]);
    await hear("For pharmacy, say pharmacy or press 4.");
    assert.equal((await menu())[0], "4 Pharmacy");
    const r = await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: "For   , press 5.", call: vcall("MN") });
    assert.equal(r.status, 200, "an empty choice doesn't crash");
    assert.equal((await state()).transcript.lines.at(-1).text, "For   , press 5.");
    assert.equal((await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: "x" + " ".repeat(20000) + "press", call: vcall("MN") })).status, 200);
  });
  await test("A second call's 'heard' starts empty, even before its AI joins", async () => {
    const hear = (t) => vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: t, call: vcall("MN") });
    await hear("Your reference number is CLM-11111.");
    assert.deepEqual((await state()).heard.refs, ["CLM-11111"]);
    await hear("And your reference number for today’s call is HH-48213.");
    assert.equal((await state()).heard.refs[0], "HH-48213", "a reference 'for today's call' is caught too");
    await vapi({ type: "status-update", status: "ended", call: vcall("MN") });
    await startCall("Dr Lee", "617-555-9999");
    assert.deepEqual((await state()).heard, { refs: [], rep: "" });
    await api("/api/hangup", {});
  });
  await test("Calling again right after the provider hangs up replaces the finished call", async () => {
    const hosp = await connectedCall();
    const oldMe = creates("+16175551234").at(-1).sid;
    await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: "busy" });
    assert.equal((await state()).call.providerDone, true);
    const r = await apiJson("/api/call", { name: "Dr Lee", number: "617-555-9999" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await waitFor(() => endedByServer(oldMe), "the old call's phone leg ended");
    assert.equal((await state()).call.status, "Ringing your phone…");
    await api("/api/hangup", {});
  });
  await test("Hold: only queue messages; back to the person after 'please hold'; a re-added AI doesn't keep 'on hold'", async () => {
    await startCall("Blue Cross MA", "800-555-0110");
    await vapi({ type: "status-update", status: "in-progress", call: vcall("HD") });
    const hear = (t) => vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: t, call: vcall("HD") });
    const kind = async () => (await state()).phase.kind;
    await hear("Thank you for holding, my name is Maria. How can I help?");
    await hear("The next available appointment is Thursday, and the wait time is short.");
    assert.equal(await kind(), "person", "talking about appointments isn't hold");
    await hear("Please hold while I look that up.");
    assert.equal(await kind(), "hold");
    await hear("Okay, I found your claim.");
    assert.equal(await kind(), "person", "the person is back");
    await hear("Please hold for the next available representative.");
    assert.equal(await kind(), "hold");
    await vapi({ type: "status-update", status: "ended", call: vcall("HD") }); // AI off while on hold, then back on
    await vapi({ type: "status-update", status: "in-progress", call: vcall("HD2") });
    assert.notEqual(await kind(), "hold", "a re-added AI doesn't keep the old hold");
    await vapi({ type: "status-update", status: "ended", call: vcall("HD2") });
    await api("/api/hangup", {});
  });
  await test("Rep names: capitalized names only, no titles, and a name they give isn't replaced by a guess", async () => {
    await startCall("Blue Cross MA", "800-555-0110");
    await vapi({ type: "status-update", status: "in-progress", call: vcall("RP") });
    const hear = (t) => vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: t, call: vcall("RP") });
    const rep = async () => (await state()).phase.rep;
    await hear("Hi, this is Dr. Cohen's office.");
    assert.equal(await rep(), "");
    await hear("Yes, this is correct.");
    assert.equal(await rep(), "");
    await hear("My name is Maria.");
    await hear("Yes, This is Correct.");
    assert.equal(await rep(), "Maria", "a 'this is…' guess doesn't replace the name they gave");
    // A typed Say (sent without your details) doesn't forget your name from the app
    await api("/api/hangup", {});
    assert.equal((await apiJson("/api/call", { name: "Dr Lee", number: "617-555-9999", me: "Dana Levi" })).status, 200);
    await api("/api/give", { text: "Hi" });
    await vapi({ type: "status-update", status: "in-progress", call: vcall("RP2") });
    await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: "Hi, this is Dana calling about my claim.", call: vcall("RP2") });
    assert.equal(await rep(), "", "your own name isn't the rep");
    await vapi({ type: "status-update", status: "ended", call: vcall("RP2") });
    await vapi({ type: "status-update", status: "ended", call: vcall("RP") });
    await api("/api/hangup", {});
  });
  await test("Asked-for patterns: a pharmacy greeting isn't a question; subscriber ID is the member ID", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("PT") });
    const asked = async (text) => {
      await advanceClock(1);
      await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: text, call: vcall("PT") });
      return (await state()).suggest; // the clock moved on, so only this line's
    };
    assert.deepEqual(await asked("Thank you for calling CVS Pharmacy."), []);
    assert.deepEqual(await asked("Which pharmacy do you use?"), ["pharmacy"]);
    assert.deepEqual(await asked("What's the subscriber ID?"), ["insurance"]);
    assert.deepEqual(await asked("Who is the subscriber on the plan?"), ["holder"]);
    await vapi({ type: "status-update", status: "ended", call: vcall("PT") });
  });
  await test("Your own details that look like numbers are said one character at a time", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("CN") });
    const said = () => JSON.parse(says("CN").at(-1).raw).content;
    await api("/api/give", { custom: [{ label: "Patient ID", value: "4488-12" }, { label: "Clinic", value: "210 Main St" }] });
    assert.equal(said(), "Patient ID: 4, 4, 8, 8, 1, 2. Clinic: 210 Main St.");
    await vapi({ type: "status-update", status: "ended", call: vcall("CN") });
  });
  await test("A one-tap call's recap carries the provider's id; waits are kept as dates mentioned", async () => {
    await api("/api/hangup", {});
    assert.equal((await apiJson("/api/call", { name: "Blue Cross MA", number: "800-555-0110", providerId: "p42" })).status, 200);
    await vapi({ type: "status-update", status: "in-progress", call: vcall("PI") });
    await vapi({ type: "end-of-call-report", call: vcall("PI"), durationSeconds: 60,
      artifact: { transcript: "User: Okay. Your claim will be decided in 7 to 10 business days.\nAI: Thank you." } });
    assert.equal((await state()).recaps.some((x) => x.id === "PI"), false, "the AI left, but the call's still on: one recap at the end");
    await api("/api/hangup", {});
    const r = (await state()).recaps.find((x) => x.id === "PI");
    assert.equal(r.providerId, "p42");
    assert.equal(r.provider, "Blue Cross MA");
    assert.ok(r.times.some((t) => /7 to 10 business days/.test(t)), JSON.stringify(r.times));
    await api("/api/hangup", {});
  });
  await test("'Reference number' and 'account number' questions are suggested", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("RA") });
    const asked = async (text) => {
      await advanceClock(1);
      await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: text, call: vcall("RA") });
      return (await state()).suggest;
    };
    assert.deepEqual(await asked("Do you have a reference number from your last call?"), ["reference"]);
    assert.deepEqual(await asked("And what's the claim number?"), ["reference"]);
    assert.deepEqual(await asked("Can I get your patient ID?"), ["account"]);
    assert.deepEqual(await asked("What's the account number?"), ["account"]);
    // Being told a number, or a menu choice, isn't being asked for one
    for (const said of ["Okay, your reference number for today's call is R-44718.", "Let me give you a confirmation number.",
      "Your claim number is 88231.", "For medical records, press 3.", "I'll transfer you to medical records."]) {
      assert.deepEqual(await asked(said), [], said);
    }
    assert.deepEqual(await asked("Can I have your medical record number?"), ["account"]);
    for (const offer of ["Would you like a reference number for today's call?", "Can I get a reference number for this call?",
      "What's the reference number for this call?", "Let me provide you with a reference number.",
      "I'll need to give you a confirmation number.", "Do you have a pen? I'll give you a reference number."]) {
      assert.deepEqual(await asked(offer), [], offer);
    }
    // Answered with one of your own details: the app says which question it answered
    assert.equal((await api("/api/give", { custom: [{ label: "Account", value: "A-1234" }], answered: ["account"] })).status, 200);
    assert.deepEqual((await state()).suggest, [], "answered, so no longer asked");
    await vapi({ type: "status-update", status: "ended", call: vcall("RA") });
  });
  await test("A new call starts with a clean transcript; the last AI's late lines don't count", async () => {
    await providerAnswers(await connectedCall("Blue Cross MA")); // the AI joins this call as its own leg
    await vapi({ type: "status-update", status: "in-progress", call: vcall("OLD") });
    await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: "Thanks, this is Maria. Your reference number is CLM-99999.", call: vcall("OLD") });
    await startCall("Dr Lee", "617-555-9999", { autoAi: false });
    let s = await state();
    assert.deepEqual(s.transcript.lines, [], "no AI yet: nothing from the last call");
    assert.notEqual(s.transcript.call, "OLD", "the app can tell it's a new call");
    await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: "Okay, your reference number is CLM-77777.", call: vcall("OLD") });
    s = await state();
    assert.deepEqual([s.heard, s.phase.rep, s.transcript.lines.length], [{ refs: [], rep: "" }, "", 0], "the old AI's late line is ignored");
    await api("/api/hangup", {});
  });
  await test("Call again checks the number before replacing; hostile input stays cheap; extras are only extras", async () => {
    const hosp = await connectedCall();
    await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: "busy" });
    assert.equal((await apiJson("/api/call", { name: "X", number: "12" })).status, 400);
    assert.equal((await state()).call.providerDone, true, "a bad number leaves the finished call alone");
    await api("/api/hangup", {});
    await vapi({ type: "status-update", status: "in-progress", call: vcall("HX") });
    const t0 = Date.now();
    assert.equal((await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: "reference" + " ".repeat(5000) + "x", call: vcall("HX") })).status, 200);
    assert.ok(Date.now() - t0 < 1000, "took " + (Date.now() - t0) + " ms");
    for (const extra of ["toString", "constructor", "valueOf", "__proto__"]) {
      assert.equal((await api("/api/give", { extra })).status, 400, extra);
    }
    await vapi({ type: "status-update", status: "ended", call: vcall("HX") });
  });
  await test("Recaps: waits beat chit-chat and dosing in dates mentioned; the newest reference first; IDs marked by the app are spelled", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("TM") });
    await vapi({ type: "end-of-call-report", call: vcall("TM"), durationSeconds: 60, artifact: { transcript: [
      "User: Hi, how are you today?", "User: Take it twice a day for 2 weeks.", "User: Refills come every 4 weeks.",
      "User: Your old reference was CLM-11111.", "User: It will be reprocessed in 7 to 10 business days.",
      "User: Your new reference number is CLM-22222.", "User: Call us back Friday if you don't hear."].join("\n") } });
    const r = (await state()).recaps.find((x) => x.id === "TM");
    assert.ok(r.times.some((t) => /7 to 10 business days/.test(t)), JSON.stringify(r.times));
    assert.ok(r.times.some((t) => /Friday/.test(t)), JSON.stringify(r.times));
    assert.ok(!r.times.some((t) => /how are you|twice a day|every 4 weeks/.test(t)), JSON.stringify(r.times));
    assert.deepEqual(r.refs, ["CLM-22222", "CLM-11111"], "newest first");
    await vapi({ type: "status-update", status: "in-progress", call: vcall("SP") });
    await api("/api/give", { custom: [{ label: "Reference number", value: "R-447", spell: true }] });
    assert.equal(JSON.parse(says("SP").at(-1).raw).content, "Reference number: R, 4, 4, 7.");
    await vapi({ type: "status-update", status: "ended", call: vcall("SP") });
  });
  await test("Your name from the app's header keeps you from being the rep after a restart", async () => {
    await api("/api/state", null, { headers: { "x-me": encodeURIComponent("Dana") } });
    await vapi({ type: "status-update", status: "in-progress", call: vcall("ME") });
    await vapi({ type: "end-of-call-report", call: { ...vcall("ME"), name: "Some Clinic" }, durationSeconds: 30,
      artifact: { transcript: "User: Hi, this is Dana calling about my claim." } });
    const r = (await state()).recaps.find((x) => x.id === "ME");
    assert.equal(r.rep, "", "you aren't the rep");
  });
  await test("Dates are said naturally; 'say' keeps the order it's given; a missing one is asked for", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("DT") });
    const said = () => JSON.parse(says("DT").at(-1).raw).content;
    await api("/api/give", { fields: ["dob"], details: { dob: "2005-03-04" } });
    assert.equal(said(), "Date of birth: March 4th, 2005.");
    await api("/api/give", { fields: ["dob"], details: { dob: "March 4th, 2005" } });
    assert.equal(said(), "Date of birth: March 4th, 2005.", "text is said as written");
    await api("/api/give", { say: ["insurance", { label: "Reference number", value: "CLM-1", spell: true }, "dob"],
      details: { insurer: "Blue Cross", memberId: "X1", dob: "2001-11-22" } });
    assert.equal(said(), "Insurance: Blue Cross. Member ID: X, 1. Reference number: C, L, M, 1. Date of birth: November 22nd, 2001.");
    const r = await apiJson("/api/give", { say: ["email"], details: {} });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "Add your email in My Details first.");
    // A detail you cleared in My Details is cleared, not the server's (P_NAME) again; one never sent is the server's
    const cleared = await apiJson("/api/give", { say: ["name"], details: { name: "", dob: "2005-03-04" } });
    assert.deepEqual([cleared.status, cleared.body.error], [400, "Add your name in My Details first."]);
    assert.equal((await apiJson("/api/give", { say: ["name"], details: { dob: "2005-03-04" } })).status, 200);
    await vapi({ type: "status-update", status: "ended", call: vcall("DT") });
  });
  await test("Spelled: letters and digits one by one, words apart, symbols named, dates as digits", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("SL") });
    const said = () => JSON.parse(says("SL").at(-1).raw).content;
    await api("/api/give", { spell: true, say: ["name", "email", "dob", "insurance", "holder", { label: "Patient ID", value: "44-81" }],
      details: { name: "Bar Lee", email: "b.l@x.io", dob: "2005-03-04", insurer: "Blue Cross", memberId: "XD-1", holderName: "Ruth", holderDob: "1970-05-02" } });
    assert.equal(said(), "Name, spelled: B, A, R. L, E, E. Email, spelled: B, dot, L, at, X, dot, I, O. " +
      "Date of birth, spelled: 0, 3, slash, 0, 4, slash, 2, 0, 0, 5. Insurance, spelled: B, L, U, E. C, R, O, S, S. " +
      "Member ID, spelled: X, D, dash, 1. Policy holder, spelled: R, U, T, H. Their date of birth, spelled: 0, 5, slash, 0, 2, slash, 1, 9, 7, 0. " +
      "Patient ID, spelled: 4, 4, dash, 8, 1.");
    await vapi({ type: "status-update", status: "ended", call: vcall("SL") });
  });
  await test("Questions come in the order asked; 'can you spell that' is its own question", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("OR") });
    const asked = async (text) => {
      await advanceClock(1);
      await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: text, call: vcall("OR") });
      return (await state()).suggest;
    };
    assert.deepEqual(await asked("Can I get the member ID and your date of birth?"), ["insurance", "dob"]);
    assert.deepEqual(await asked("Can you spell that for me?"), ["spell"]);
    assert.deepEqual(await asked("Could you spell your last name?"), ["spell", "name"]);
    assert.deepEqual(await asked("Let me spell that for you."), []);
    await api("/api/give", { say: ["name"], spell: true, answered: ["spell"], details: { name: "Bar" } });
    assert.deepEqual((await state()).suggest, [], "answered");
    await vapi({ type: "status-update", status: "ended", call: vcall("OR") });
  });
  await test("Spelling any alphabet and apostrophes; dates read strictly; ways of asking to spell", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("SU") });
    const said = () => JSON.parse(says("SU").at(-1).raw).content;
    await api("/api/give", { spell: true, say: ["name"], details: { name: "José Peña" } });
    assert.equal(said(), "Name, spelled: J, O, S, É. P, E, Ñ, A.");
    await api("/api/give", { spell: true, say: ["name"], details: { name: "Zoë O'Brien" } });
    assert.equal(said(), "Name, spelled: Z, O, Ë. O, apostrophe, B, R, I, E, N.");
    await api("/api/give", { spell: true, say: ["name"], details: { name: "בר שלו" } });
    assert.match(said(), /^Name, spelled: ב, ר\. ש, ל, ו\.$/);
    await api("/api/give", { spell: true, say: [{ label: "Note", value: "!!" }] });
    assert.equal(said(), "Note: !!.", "nothing to spell: said as is, never 'spelled: .'");
    await api("/api/give", { fields: ["dob"], details: { dob: "2005-13-01" } });
    assert.equal(said(), "Date of birth: 2005-13-01.", "not a real date: said as written");
    for (const [text, digits] of [["March 4", "M, A, R, C, H. 4"], ["Feb 30, 2005", "F, E, B. 3, 0. 2, 0, 0, 5"], ["3/4/2005", "0, 3, slash, 0, 4, slash, 2, 0, 0, 5"],
      ["4 March 2005", "0, 3, slash, 0, 4, slash, 2, 0, 0, 5"]]) {
      await api("/api/give", { spell: true, say: ["dob"], details: { dob: text } });
      assert.equal(said(), `Date of birth, spelled: ${digits}.`, text);
    }
    const asked = async (text) => {
      await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: text, call: vcall("SU") });
      return (await state()).suggest;
    };
    await advanceClock(1);
    assert.ok((await asked("Please spell your last name.")).includes("spell"));
    await advanceClock(1);
    assert.deepEqual(await asked("How's that spelled?"), ["spell"]);
    assert.deepEqual(await asked("And what's your date of birth?"), ["dob"], "a new question isn't spelled because the last one was");
    await advanceClock(1);
    assert.ok((await asked("What's the spelling of your last name?")).includes("spell"));
    await advanceClock(1);
    assert.deepEqual(await asked("Could you spell the name of the pharmacy?"), ["spell", "pharmacy"], "the pharmacy's name, not yours");
    await advanceClock(1);
    assert.deepEqual(await asked("And what's the name of your pharmacy?"), ["pharmacy"]);
    await advanceClock(1);
    assert.deepEqual(await asked("Can I get the last name of the patient?"), ["name"], "the patient's name is yours");
    await advanceClock(1);
    assert.deepEqual(await asked("Could you spell the first name of the patient?"), ["spell", "name"]);
    await advanceClock(1);
    assert.deepEqual(await asked("What's the first name of the account holder?"), ["name"]);
    await advanceClock(1);
    assert.deepEqual(await asked("Can you spell the last name of the insured?"), ["spell", "name"]);
    await advanceClock(1);
    assert.deepEqual(await asked("And the first name of the patient's mother?"), [], "not yours");
    await vapi({ type: "status-update", status: "ended", call: vcall("SU") });
  });
  await test("Find a provider: the free registry (organizations and people, your state, tidy names, types)", async () => {
    const find = (q, near = "") => apiJson("/api/places", { q, near }); // POST: searches stay out of request logs
    let r = await find("Mass Eye and Ear", "Boston MA 02118");
    assert.equal(r.status, 200);
    assert.equal(r.body.source, "registry");
    assert.deepEqual(r.body.results, [
      { name: "Massachusetts Eye and Ear Infirmary", phone: "(617) 573-4050", address: "243 Charles St, Boston, MA 02114", type: "Eye doctor" },
      { name: "Massachusetts Eye and Ear Associates LLC", phone: "(617) 774-1717", address: "500 Congress St Ste 2B, Quincy, MA 02169", type: "Eye doctor" },
    ], "your state only, no duplicates, 'mass' spelled out");
    const orgQ = mock.npi.find((q) => q.organization_name === "massachusetts eye and ear*");
    assert.equal(orgQ.state, "MA");
    r = await find("dr sarah cohen", "Boston MA 02118");
    assert.deepEqual(r.body.results, [{ name: "Dr. Sarah Cohen", phone: "(617) 732-5500", address: "75 Francis St, Boston, MA 02115", type: "Primary care" }]);
    r = await find("dr sarah coh", "Boston MA 02118");
    assert.deepEqual(r.body.results.map((x) => x.name), ["Dr. Sarah Cohen"], "found while you're still typing the last name");
    assert.deepEqual(mock.npi.filter((q) => q.last_name).at(-1), { version: "2.1", limit: "200", state: "MA", enumeration_type: "NPI-1", last_name: "coh*", first_name: "sarah*" });
    r = await find("brigham womens hospital center");
    assert.deepEqual(r.body.results.map((x) => [x.name, x.type]), [["Brigham and Women's Hospital", "Hospital"]], "fewer words when the whole name finds nothing");
    r = await find("cvs pharmacy", "Boston MA 02118");
    assert.deepEqual(r.body.results.map((x) => [x.name, x.address.split(", ")[1]]), [["CVS Pharmacy Inc", "Boston"], ["CVS Pharmacy Inc", "Charlton"]],
      "in your city first; CVS stays CVS");
    r = await find("xyzzy plugh");
    assert.deepEqual([r.status, r.body.results], [200, []]);
    assert.deepEqual([(await find("a")).status, (await find("a")).body.error], [400, "Type at least 2 letters."]);
    assert.deepEqual([(await find("x".repeat(81))).status, (await find("x".repeat(81))).body.error], [400, "That's too long to search. Try just the name."]);
    assert.equal((await apiJson(`/api/places?q=${encodeURIComponent("mass eye")}`)).status, 405, "not in the URL (a GET isn't a search)");
    mock.npiDown = true;
    r = await find("mass eye");
    assert.deepEqual([r.status, r.body.error], [502, "Search isn't working right now. Type it in instead."]);
    mock.npiDown = (q) => !!q.organization_name; // half the search failed and the other half found nothing: say so
    r = await find("mass eye");
    mock.npiDown = false;
    assert.deepEqual([r.status, r.body.error], [502, "Search isn't working right now. Type it in instead."]);
  });
  await test("Find a provider: \"dr smith\" finds the Smiths, doctors first; former names last, and labeled", async () => {
    const r = await apiJson("/api/places", { q: "dr smith", near: "Boston, 02118" });
    assert.deepEqual(r.body.results, [
      { name: "Dr. John Smith", phone: "(508) 555-0103", address: "20 Main St, Worcester, MA 01608", type: "Specialist" },
      { name: "Anna Smith", phone: "(617) 555-0102", address: "9 Elm St, Boston, MA 02118", type: "Specialist" },
      { name: "Jill Smith DMD PC", phone: "(617) 555-0104", address: "3 Oak St, Boston, MA 02118", type: "Dentist" },
      { name: "Adrianne Adams", phone: "(413) 555-0101", address: "1 Park St, Chicopee, MA 01020", type: "Specialist", note: "Formerly Smith" },
    ]);
    const people = mock.npi.filter((q) => q.last_name).at(-1);
    assert.deepEqual([people.last_name, people.first_name, people.state], ["smith*", undefined, "MA"], "state from the ZIP code");
  });
  await test("Find a provider: tidy names, types, and addresses; the name you know; no near-duplicates", async () => {
    let r = await apiJson("/api/places", { q: "dr mary o'brien", near: "Boston MA" });
    assert.deepEqual(r.body.results, [{ name: "Dr. Mary O'Brien-McDonald", phone: "(617) 555-0105", address: "12 Oak Ct, Boston, MA 02115", type: "Specialist" }],
      "O'Brien-McDonald; MD, MPH is a doctor; a pediatric cardiologist is a specialist; a note in the address line is dropped");
    r = await apiJson("/api/places", { q: "mgh", near: "Boston MA" });
    assert.deepEqual(r.body.results.map((x) => [x.name, x.address, x.type]), [
      ["MGH Dental Group", "165 Cambridge St Suite 401, Boston, MA 02114", "Dentist"],
      ["MGH", "55 Fruit St 21st Floor, Boston, MA 02114", "Hospital"],
      ["MGH Family Care Program", "32 Fruit St, Boston, MA 02114", "Other"],
      ["MGH Clinical Trials Pharmacy", "55 Fruit St, Boston, MA 02114", "Pharmacy"],
      ["MGH Division of Supervision", "1 Bowdoin Sq, Boston, MA 02114", "Other"],
      ["Newco Health LLC", "2 Bowdoin Sq, Boston, MA 02114", "Primary care"],
    ], "a general dentist is a dentist; a former business name comes last");
    assert.equal(r.body.results.at(-1).note, "Formerly MGH Oldco Clinic");
  });
  await test("Find a provider: a kind of place in a city (\"dentist quincy\", \"eye clinic near me\")", async () => {
    let r = await apiJson("/api/places", { q: "dentist quincy", near: "Boston MA 02118" });
    assert.deepEqual(r.body.results, [
      { name: "Quincy Smiles Dental PC", phone: "(617) 555-0203", address: "2 Hancock St, Quincy, MA 02169", type: "Dentist" },
      { name: "Dr. Ana Abboud", phone: "(617) 555-0201", address: "1 Hancock St, Quincy, MA 02169", type: "Dentist" },
    ], "practices in Quincy only, offices before the people in them");
    const kinds = () => mock.npi.filter((q) => q.taxonomy_description);
    assert.deepEqual(kinds().at(-1), { version: "2.1", limit: "50", taxonomy_description: "dentist", city: "quincy", state: "MA" }, "the town in your state first");
    assert.equal(mock.npi.filter((q) => q.last_name === "quincy*").length, 0, "no looking for a Dr. Quincy");
    r = await apiJson("/api/places", { q: "dentist quincy ma", near: "Boston MA 02118" });
    assert.deepEqual([r.body.results.length, kinds().at(-1).city, kinds().at(-1).state], [2, "quincy", "MA"], "a state typed after the town");
    r = await apiJson("/api/places", { q: "dentist 02169", near: "Boston MA 02118" });
    assert.deepEqual([r.body.results.length, kinds().at(-1).postal_code, kinds().at(-1).city], [2, "02169", undefined], "or a ZIP code");
    r = await apiJson("/api/places", { q: "urgent care providence", near: "Boston MA 02118" });
    assert.deepEqual(r.body.results.map((x) => x.name), ["Providence Urgent Care Inc"], "none in yours: another state's town, kept; no shorter name search");
    assert.equal(mock.npi.filter((q) => q.organization_name === "urgent care*").length, 0);
    r = await apiJson("/api/places", { q: "dental associates quincy", near: "Boston MA 02118" });
    assert.deepEqual(r.body.results.map((x) => x.name), ["Dental Associates @ Quincy", "Dental Associates of Arlington"],
      "no town called 'associates quincy': a shorter name, the one in Quincy first");
    r = await apiJson("/api/places", { q: "dentist near me", near: "02169" });
    assert.deepEqual([r.body.results.length, kinds().at(-1).postal_code], [2, "02169"], "near your ZIP code");
    await apiJson("/api/places", { q: "dentist quincy me", near: "Boston MA 02118" });
    assert.deepEqual([kinds().at(-1).city, kinds().at(-1).state], ["quincy", "ME"], "Quincy, Maine");
    // Words before the kind are a name: "delta dental" (an insurer), "cambridge eye doctors" (a practice)
    let before = kinds().length;
    r = await apiJson("/api/places", { q: "cambridge eye doctors", near: "Boston MA 02118" });
    assert.deepEqual(r.body.results.map((x) => x.address.split(", ")[1]), ["Boston", "Cambridge"], "its locations, yours first");
    assert.equal(kinds().length, before, "found by name: no eye doctors in a town called Cambridge");
    r = await apiJson("/api/places", { q: "delta dental", near: "Boston MA 02118" });
    assert.deepEqual(r.body.results, []);
    assert.deepEqual([kinds().at(-1).city, kinds().at(-1).state], ["delta", "MA"], "nothing by that name: a town, but only in your state");
    r = await apiJson("/api/places", { q: "quincy dentist", near: "Boston MA 02118" });
    assert.equal(r.body.results.length, 2);
    r = await apiJson("/api/places", { q: "eye clinic near me", near: "Boston, MA 02118" });
    assert.deepEqual(r.body.results.map((x) => [x.name, x.type]), [["Boston Eye Associates Inc", "Eye doctor"], ["Atrius Health Inc", "Eye doctor"]],
      "your city; clinics are organizations; found as an eye clinic, so an eye doctor");
    assert.deepEqual(mock.npi.filter((q) => q.taxonomy_description).at(-1).state, "MA");
  });
  await test("Find a provider: your state and city from however your address is written", async () => {
    const cities = async (near) => {
      const r = await apiJson("/api/places", { q: "cvs pharmacy", near });
      return [mock.npi.filter((q) => q.organization_name).at(-1).state, r.body.results.map((x) => x.address.split(", ")[1]).join(" ")];
    };
    assert.deepEqual(await cities("Boston, 02118"), ["MA", "Boston Charlton"], "the app's own 'Street, city, ZIP'");
    assert.deepEqual(await cities("boston, ma"), ["MA", "Boston Charlton"]);
    assert.deepEqual(await cities("Apt 4, Boston, Massachusetts 02118"), ["MA", "Boston Charlton"]);
    assert.deepEqual(await cities("MA 02118"), ["MA", "Charlton Boston"]);
    assert.deepEqual(await cities("Charlton"), [undefined, "Charlton Boston"]);
    assert.deepEqual((await cities("Providence, RI 02904"))[0], "RI");
    assert.deepEqual((await cities("Wheeling, West Virginia"))[0], "WV");
    assert.deepEqual(await cities("Boston, MA 02118, USA"), ["MA", "Boston Charlton"], "pasted from Maps");
    assert.deepEqual((await cities("Boston MA 02118 United States"))[0], "MA");
    assert.deepEqual((await cities("Washington, D.C."))[0], "DC");
    assert.deepEqual((await cities("ne 02445"))[0], "MA", "the ZIP code wins over two stray letters");
    assert.deepEqual((await cities("Ashburn, 20147"))[0], "VA");
  });
  await test("Find a provider: Google Places when there's a key, the registry when Google fails", async () => {
    const PORT4 = 4992, base = `http://127.0.0.1:${PORT4}`;
    const s4 = spawn(process.execPath, ["server.js"], {
      cwd: APP_DIR,
      env: { PATH: process.env.PATH, PORT: String(PORT4), PIN, WEBHOOK_TOKEN: "tok", GOOGLE_PLACES_KEY: "gkey", GOOGLE_PLACES_BASE: MOCK, NPI_API_BASE: MOCK + "/npi" },
      stdio: "ignore",
    });
    try {
      let up = false;
      for (let i = 0; i < 50 && !up; i++) { try { up = (await fetch(base + "/health")).ok; } catch { await sleep(100); } }
      assert.ok(up, "server started");
      const find = async (q, near = "") => (await fetch(`${base}/api/places`, {
        method: "POST", headers: { "x-pin": PIN, "content-type": "application/json" }, body: JSON.stringify({ q, near }) })).json();
      let r = await find("mass eye and ear", "Boston MA 02118");
      assert.equal(r.source, "google");
      assert.deepEqual(r.results, [
        { name: "Mass Eye and Ear", phone: "", address: "243 Charles St, Boston, MA 02114", type: "Eye doctor", placeId: "ChIJmassEyeEar01" },
        { name: "Bright Smile Dental", phone: "", address: "12 Main St, Quincy, MA 02169", type: "Dentist", placeId: "ChIJbrightSmile1" },
        { name: "<b>CVS</b> Pharmacy", phone: "", address: "210 Main St, Boston, MA 02118", type: "Pharmacy", placeId: "ChIJcvsPharmacy1" },
        { name: "Blue Cross Blue Shield of Massachusetts", phone: "", address: "101 Huntington Ave, Boston, MA 02199", type: "Insurance", placeId: "ChIJblueCross001" },
      ]);
      const g = mock.google.at(-1);
      assert.deepEqual([g.key, g.body.textQuery, g.body.regionCode, g.body.pageSize], ["gkey", "mass eye and ear near Boston MA 02118", "US", 8]);
      assert.equal(g.mask, "places.id,places.displayName,places.formattedAddress,places.types", "no phone numbers: 5,000 free searches a month, not 1,000");
      // The phone number only for the one you pick (and only once)
      const phone = async (id) => { const res = await fetch(`${base}/api/place-phone`, {
        method: "POST", headers: { "x-pin": PIN, "content-type": "application/json" }, body: JSON.stringify({ id }) }); return [res.status, await res.json()]; };
      assert.deepEqual(await phone("ChIJmassEyeEar01"), [200, { phone: "(617) 523-7900" }]);
      const d = mock.google.at(-1);
      assert.deepEqual([d.details, d.key, d.mask], ["ChIJmassEyeEar01", "gkey", "nationalPhoneNumber"]);
      const lookups = mock.google.length;
      assert.deepEqual(await phone("ChIJmassEyeEar01"), [200, { phone: "(617) 523-7900" }]);
      assert.equal(mock.google.length, lookups, "asked once");
      assert.deepEqual(await phone("ChIJcvsPharmacy1"), [200, { phone: "" }], "Google has no number for it");
      const before = mock.google.length;
      await Promise.all([phone("ChIJbrightSmile1"), phone("ChIJbrightSmile1")]);
      assert.equal(mock.google.length - before, 1, "two at once: asked once");
      assert.deepEqual(await phone("ChIJboom0000001"), [502, { error: "Couldn't get the phone number. Type it in." }]);
      assert.equal((await phone("../../etc"))[0], 400);
      const asked = mock.google.length;
      r = await find("Mass Eye and Ear ", "Boston MA 02118");
      assert.deepEqual([r.source, r.results.length, mock.google.length], ["google", 4, asked], "the same search again isn't sent (or billed) again");
      r = await find("mass eye and ear boom", "Boston MA");
      assert.deepEqual([r.source, r.warning], ["registry", undefined], "Google failed: the registry");
      r = await find("mass eye and ear badkey", "Boston MA");
      assert.deepEqual([r.source, r.warning], ["registry", "Google search isn't set up right (check GOOGLE_PLACES_KEY), so this is from the provider registry."],
        "a bad key or billing setup says so");
      r = await find("nothing at all");
      assert.deepEqual([r.source, r.results], ["registry", []], "Google found nothing: the registry tried too");
      const tries = mock.google.length;
      await find("nothing at all");
      assert.equal(mock.google.length, tries, "nor is a search Google just found nothing for");
      await find("mass eye", "boston ma");
      await find("mass eye boston", "ma");
      assert.equal(mock.google.length, tries + 2, "different searches aren't mixed up");
    } finally { s4.kill(); }
  });
  await test("A one-tap call's notice uses the name sent with the call", async () => {
    await api("/api/hangup", {});
    assert.equal((await apiJson("/api/call", { name: "Dr Lee", number: "617-555-9999", me: "Dana Levi" })).status, 200);
    const r = await twilio("/twilio/announce", {});
    assert.match(r.text, /AI assistant for Dana and is being transcribed/);
    await api("/api/hangup", {});
  });
  await test("When the provider is gone, your phone hears why and hangs up too", async () => {
    for (const [st, said] of [["completed", "They hung up."], ["busy", "The line is busy."], ["no-answer", "No one answered."]]) {
      const me = (await startCall()).sid;
      await twilio("/twilio/me", {});
      await twilio("/twilio/connect", { Digits: "1" });
      await waitFor(() => creates("+16175559999").at(-1).sid, "provider dialed");
      const hosp = creates("+16175559999").at(-1).sid;
      await twilio("/twilio/status?leg=hospital", { CallSid: hosp, CallStatus: st });
      await waitFor(() => updates(me).length > 0, "your leg updated after " + st);
      assert.equal(updates(me).at(-1).form.get("Twiml"), `<?xml version="1.0" encoding="UTF-8"?><Response><Say>${said} Goodbye.</Say><Hangup/></Response>`);
      await api("/api/hangup", {});
    }
    // Twilio couldn't dial them at all
    const me = (await startCall()).sid;
    await twilio("/twilio/me", {});
    mock.failNext = 1;
    await twilio("/twilio/connect", { Digits: "1" });
    await waitFor(() => updates(me).some((u) => (u.form.get("Twiml") || "").includes("<Say>The call couldn&apos;t connect. Goodbye.</Say><Hangup/>")),
      "your leg told the call couldn't connect");
    await api("/api/hangup", {});
  });
  await test("Home-screen icon and manifest are served", async () => {
    const m = await fetch(APP + "/manifest.webmanifest");
    assert.equal(m.status, 200);
    assert.equal(m.headers.get("content-type"), "application/manifest+json");
    assert.equal((await m.json()).short_name, "Handled");
    for (const p of ["/apple-touch-icon.png", "/icon-192.png", "/icon-512.png"]) {
      const r = await fetch(APP + p);
      assert.equal(r.status, 200, p);
      assert.equal(r.headers.get("content-type"), "image/png");
      assert.deepEqual([...new Uint8Array(await r.arrayBuffer()).slice(0, 4)], [0x89, 0x50, 0x4e, 0x47], p + " is a PNG");
    }
    assert.equal((await fetch(APP + "/server.js")).status, 404);
  });

  await test("A one-tap call's Vapi call is named after the provider", async () => {
    await startCall("Dr. Lee Dental");
    await vapi({ type: "status-update", status: "in-progress", call: vcall("VN1") });
    await waitFor(() => mock.reqs.some((r) => r.method === "PATCH" && r.path === "/call/VN1"), "rename request");
    const r = mock.reqs.find((x) => x.method === "PATCH" && x.path === "/call/VN1");
    assert.deepEqual(JSON.parse(r.raw), { name: "Dr. Lee Dental" });
    assert.equal(r.auth, "Bearer vapi-test-key");
    await vapi({ type: "status-update", status: "ended", call: vcall("VN1") });
    await api("/api/hangup", {});
  });

  await test("Live transcript: final lines from them and the AI; the app asks only for new ones; a new call starts fresh", async () => {
    const line = (call, role, transcript, transcriptType = "final") => vapi({ type: "transcript", role, transcriptType, transcript, call: vcall(call) });
    await vapi({ type: "status-update", status: "in-progress", call: vcall("T1") });
    await line("T1", "user", "Thanks for calling, how can I help?");
    await line("T1", "user", "Thanks for call", "partial"); // partials are skipped
    await line("T1", "assistant", "Date of birth: March 4th, 2005.");
    let t = (await state()).transcript;
    assert.equal(t.call, "T1");
    assert.deepEqual(t.lines.map((l) => [l.who, l.text]), [["call", "Thanks for calling, how can I help?"], ["ai", "Date of birth: March 4th, 2005."]]);
    const seen = t.last;
    await line("T1", "user", "Great, and your member ID?");
    t = (await apiJson(`/api/state?after=${seen}`)).body.transcript;
    assert.deepEqual(t.lines.map((l) => l.text), ["Great, and your member ID?"], "only the new line");
    await vapi({ type: "status-update", status: "ended", call: vcall("T1") });
    await line("T1", "user", "late line from the ended call");
    await vapi({ type: "status-update", status: "in-progress", call: vcall("T2") });
    t = (await state()).transcript;
    assert.equal(t.call, "T2");
    assert.deepEqual(t.lines, [], "new call: nothing from the old one");
    await vapi({ type: "status-update", status: "ended", call: vcall("T2") });
  });

  await test("After a restart, the last week's recaps are rebuilt from Vapi's call history", async () => {
    const PORT3 = 4993, base = `http://127.0.0.1:${PORT3}`;
    const ago = (ms) => new Date(Date.now() - ms).toISOString();
    mock.vapiCalls = [
      { id: "live1", status: "in-progress", startedAt: ago(60000) },
      { id: "old1", name: "Dr. Lee Dental", status: "ended", startedAt: ago(86400000 + 600000), endedAt: ago(86400000), customer: { number: "+16175550000" },
        analysis: { summary: "Booked a cleaning." }, artifact: { transcript: "User: Your confirmation number is AB1234." } },
      { id: "noname", status: "ended", startedAt: ago(7200000), endedAt: ago(7000000) },
      // Someone else who called your Vapi number: not your call
      { id: "stranger1", status: "ended", startedAt: ago(5000000), endedAt: ago(4900000), customer: { number: "+12025550123" } },
      { id: "ancient", name: "Old Office", status: "ended", startedAt: ago(30 * 86400000), endedAt: ago(30 * 86400000) },
    ];
    const before = mock.reqs.filter((r) => r.method === "GET" && r.path.startsWith("/call?")).length;
    const s3 = spawn(process.execPath, ["server.js"], {
      cwd: APP_DIR,
      env: { PATH: process.env.PATH, PORT: String(PORT3), PIN, WEBHOOK_TOKEN: "tok", VAPI_API_KEY: "vapi-test-key", ASSISTANT_ID: "asst1", VAPI_API_BASE: MOCK,
        TWILIO_NUMBER: "+16175550000", MY_PHONE: "+16175551234" },
      stdio: "ignore",
    });
    try {
      let up = false;
      for (let i = 0; i < 50 && !up; i++) { try { up = (await fetch(base + "/health")).ok; } catch { await sleep(100); } }
      assert.ok(up, "server started");
      const get = async () => (await (await fetch(base + "/api/state", { headers: { "x-pin": PIN } })).json()).recaps;
      let recaps = await get();
      await waitFor(async () => (recaps = await get()).length === 2, "rebuilt recaps");
      const old1 = recaps.find((r) => r.id === "old1");
      assert.equal(old1.provider, "Dr. Lee Dental");
      assert.equal(old1.summary, "Booked a cleaning.");
      assert.deepEqual(old1.refs, ["AB1234"]);
      assert.equal(old1.minutes, 10);
      assert.equal(recaps.find((r) => r.id === "noname").provider, "Phone call");
      assert.ok(!recaps.some((r) => r.id === "live1" || r.id === "ancient"), "not live, not older than a week");
      assert.ok(!recaps.some((r) => r.id === "stranger1"), "not a stranger's call to your Vapi number");
      for (let i = 0; i < 3; i++) await get();
      const asked = mock.reqs.filter((r) => r.method === "GET" && r.path.startsWith("/call?")).length - before;
      assert.equal(asked, 1, "asked Vapi once, not on every check-in");
      assert.match(mock.reqs.filter((r) => r.path.startsWith("/call?")).at(-1).path, /assistantId=asst1/);
    } finally {
      s3.kill();
      mock.vapiCalls = [];
    }
  });

  // ===== Security =====
  await test("Twilio callbacks need Twilio's signature: with only the token in the URL, nothing happens", async () => {
    await startCall();
    await twilio("/twilio/me", {});
    const before = creates("+16175559999").length;
    const room = currentRoom();
    const refused = [
      "", // none
      "bm90IHJlYWw=", // made up
      twilioSig(`https://app.example/twilio/connect?t=tok&room=${room}`, { Digits: "2" }), // for other fields
      twilioSig(`https://app.example/twilio/connect?t=tok&room=other`, { Digits: "1" }), // for another URL
      twilioSig(`https://app.example/twilio/connect?t=tok&room=${room}`, { Digits: "1" }, "not-the-auth-token"),
    ];
    for (const signature of refused) {
      assert.equal((await twilio("/twilio/connect", { Digits: "1" }, "tok", { signature })).text, "<Response><Hangup/></Response>");
    }
    assert.equal((await twilio("/twilio/status?leg=me", { CallStatus: "completed" }, "tok", { signature: "x" })).status, 401);
    assert.equal((await twilio("/twilio/conference", { StatusCallbackEvent: "participant-join", ConferenceSid: "CF9" }, "tok", { signature: "x" })).status, 401);
    assert.equal((await twilio("/twilio/announce", {}, "tok", { signature: "x" })).text, "<Response/>");
    assert.equal((await twilio("/twilio/me", {}, "tok", { signature: "x" })).text, "<Response><Hangup/></Response>");
    await sleep(100);
    assert.equal(creates("+16175559999").length, before, "the provider wasn't dialed");
    assert.match((await state()).call.status, /Press 1/, "the call wasn't touched");
    // Twilio's own check also accepts the address with :443
    const p = `/twilio/me?t=tok&room=${room}`;
    const r = await fetch(APP + p, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilioSig("https://app.example:443" + p, {}) }, body: "" });
    assert.match(await r.text(), /<Gather/);
    assert.match(serverErr, /signature/i, "a refused signature with the right token is logged, to spot a wrong TWILIO_TOKEN or PUBLIC_URL");
    await api("/api/hangup", {});
  });

  await test("Say goes only to the control URL Vapi's API gives for the call, never one a webhook names", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: { id: "VX1", monitor: { controlUrl: `${MOCK}/elsewhere/VX1` } } });
    assert.equal((await api("/api/give", { text: "hello" })).status, 200);
    assert.equal(mock.reqs.filter((r) => r.path.startsWith("/elsewhere/")).length, 0, "nothing sent where the webhook said");
    assert.equal(JSON.parse(says("VX1").at(-1).raw).content, "hello");
    const look = mock.reqs.find((r) => r.method === "GET" && r.path === "/call/VX1");
    assert.equal(look.auth, "Bearer vapi-test-key");
    await vapi({ type: "status-update", status: "ended", call: vcall("VX1") });
  });

  await test("A call on someone else's Vapi account is never spoken into", async () => {
    mock.foreignCalls.add("VF1");
    await vapi({ type: "status-update", status: "in-progress", call: vcall("VF1") });
    const r = await apiJson("/api/give", { text: "my date of birth" });
    assert.notEqual(r.status, 200);
    assert.match(r.body.error, /isn't on the call/);
    assert.equal(says("VF1").length, 0);
    await vapi({ type: "status-update", status: "ended", call: vcall("VF1") });
    assert.match(serverErr, /Vapi didn't confirm call VF1 \(HTTP 404\)/, "the log says why");
  });

  await test("When Vapi's API can't confirm the call but lists it as live, Say goes there and the transcript stays", async () => {
    mock.foreignCalls.add("VL1"); // GET /call/VL1 fails...
    mock.vapiCalls = [{ id: "VL1", status: "in-progress", monitor: { controlUrl: `${MOCK}/vapi/control/VL1` } }]; // ...the list has it
    await vapi({ type: "status-update", status: "in-progress", call: vcall("VL1") });
    await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: "Thanks for holding.", call: vcall("VL1") });
    assert.equal((await api("/api/give", { text: "hello" })).status, 200);
    assert.equal(says("VL1").length, 1);
    assert.deepEqual((await state()).transcript.lines.map((l) => l.text), ["Thanks for holding."], "not wiped");
    mock.vapiCalls = [];
    await vapi({ type: "status-update", status: "ended", call: vcall("VL1") });
  });

  await test("A stranger who calls your Vapi number isn't followed: their questions don't show, nothing is said to them", async () => {
    const from = (id, number) => ({ ...vcall(id), customer: { number } });
    await vapi({ type: "status-update", status: "in-progress", call: from("OURS1", "+16175550000") }); // the AI's leg, from our Twilio number
    await vapi({ type: "status-update", status: "in-progress", call: from("STR1", "+12025550123") });
    await vapi({ type: "transcript", role: "user", transcriptType: "final", transcript: "What's your date of birth?", call: from("STR1", "+12025550123") });
    let s = await state();
    assert.equal(s.transcript.call, "OURS1", "still following our call");
    assert.deepEqual(s.suggest, []);
    assert.equal((await api("/api/give", { text: "hi" })).status, 200);
    assert.equal(says("STR1").length, 0);
    assert.equal(JSON.parse(says("OURS1").at(-1).raw).content, "hi");
    await vapi({ type: "end-of-call-report", call: from("STR1", "+12025550123"), artifact: { transcript: "User: Your confirmation number is ZZ9999." } });
    assert.ok(!(await state()).recaps.some((r) => r.id === "STR1"), "a stranger's call isn't a recap");
    await vapi({ type: "status-update", status: "ended", call: from("OURS1", "+16175550000") });
    // A merged call: from your own cell
    await vapi({ type: "status-update", status: "in-progress", call: from("MINE1", "+16175551234") });
    assert.equal((await state()).transcript.call, "MINE1");
    await vapi({ type: "status-update", status: "ended", call: from("MINE1", "+16175551234") });
    // Not a plain phone number (hidden, or a SIP address): followed as before
    for (const [id, number] of [["SIP1", "sip:+16175550000@trunk.example"], ["ANON1", "anonymous"]]) {
      await vapi({ type: "status-update", status: "in-progress", call: from(id, number) });
      assert.equal((await state()).transcript.call, id);
      await vapi({ type: "status-update", status: "ended", call: from(id, number) });
    }
    assert.match(serverErr, /Ignored a call to your Vapi number from a number ending in 0123/);
    assert.doesNotMatch(serverErr, /12025550123/, "the stranger's whole number isn't logged");
    // A webhook that doesn't say who's calling: Vapi's API does, before anything is said
    mock.callers.STR2 = "+12025550123";
    await vapi({ type: "status-update", status: "in-progress", call: vcall("STR2") });
    const r = await apiJson("/api/give", { text: "my member ID" });
    assert.notEqual(r.status, 200);
    assert.equal(says("STR2").length, 0);
    await vapi({ type: "status-update", status: "ended", call: vcall("STR2") });
  });

  await test("The page: a Content-Security-Policy that runs only its own script, and it can't be framed", async () => {
    const r = await fetch(APP + "/");
    const html = await r.text(), csp = r.headers.get("content-security-policy") || "";
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.equal(scripts.length, 1);
    const hash = crypto.createHash("sha256").update(scripts[0][1]).digest("base64");
    const scriptSrc = (csp.match(/script-src ([^;]*)/) || [])[1];
    assert.equal(scriptSrc, `'sha256-${hash}'`, "only the page's own script");
    for (const d of ["default-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'", "connect-src 'self'", "img-src 'self'"]) {
      assert.ok(csp.includes(d), d);
    }
    assert.equal(r.headers.get("x-frame-options"), "DENY");
  });

  await test("Every response: no sniffing, no referrer, HTTPS only, not indexed by search engines", async () => {
    for (const p of ["/", "/api/state", "/health", "/icon-192.png", "/manifest.webmanifest", "/nope"]) {
      const r = await api(p);
      assert.equal(r.headers.get("x-content-type-options"), "nosniff", p);
      assert.equal(r.headers.get("referrer-policy"), "no-referrer", p);
      assert.match(r.headers.get("strict-transport-security") || "", /max-age=\d{7,}/, p);
      assert.match(r.headers.get("x-robots-tag") || "", /noindex/, p);
    }
    assert.match(await (await fetch(APP + "/robots.txt")).text(), /User-agent: \*\s+Disallow: \//);
  });

  await test("Anything that does something takes a POST: a GET is refused and does nothing", async () => {
    await startCall();
    for (const p of ["/api/hangup", "/api/call", "/api/give", "/api/keypad", "/api/add-ai", "/api/remove-ai", "/api/notice", "/api/places", "/api/place-phone"]) {
      assert.equal((await api(p)).status, 405, p);
    }
    assert.notEqual((await state()).call, null, "a GET to /api/hangup didn't hang up");
    assert.equal((await api("/api/details")).status, 200);
    assert.equal((await api("/api/state", {})).status, 405, "reading is a GET");
    assert.equal((await api("/api/nope", {})).status, 404);
    await api("/api/hangup", {});
  });

  await test("Oversized bodies are refused (413) and not kept; a long call's Vapi report still fits", async () => {
    const tooBig = await fetch(APP + "/api/give", { method: "POST", headers: { "x-pin": PIN, "cf-connecting-ip": "1.1.1.1", "content-type": "application/json" },
      body: JSON.stringify({ text: "x".repeat(200 * 1024) }) });
    assert.equal(tooBig.status, 413);
    assert.equal((await twilio("/twilio/status?leg=me", { Big: "x".repeat(100 * 1024) })).status, 413);
    // About 1 MB: an hour's call, its messages listed twice
    const lines = Array.from({ length: 2000 }, (_, i) => `User: line ${i} ${"blah ".repeat(40)}`);
    const report = { type: "end-of-call-report", call: vcall("BIG1"), artifact: { transcript: lines.join("\n"), messages: lines.map((message) => ({ role: "user", message })) } };
    assert.equal((await vapi(report)).status, 200);
    assert.ok((await state()).recaps.some((r) => r.id === "BIG1"));
    const huge = await fetch(`${APP}/webhook?token=tok`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: { type: "end-of-call-report", call: vcall("HUGE1"), artifact: { transcript: "x".repeat(6 * 1024 * 1024) } } }) });
    assert.equal(huge.status, 413);
    assert.ok(!(await state()).recaps.some((r) => r.id === "HUGE1"));
    assert.equal((await fetch(APP + "/health")).status, 200);
  });

  await test("A body that arrives split in the middle of a letter is read whole", async () => {
    await vapi({ type: "status-update", status: "in-progress", call: vcall("U8") });
    const body = Buffer.from(JSON.stringify({ text: "שלום, José" }));
    const cut = body.indexOf(Buffer.from("ש")) + 1; // between the two bytes of the first Hebrew letter
    const status = await new Promise((resolve, reject) => {
      const req = http.request(APP + "/api/give", { method: "POST", headers: { "x-pin": PIN, "cf-connecting-ip": "1.1.1.1", "content-type": "application/json", "content-length": body.length } },
        (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
      req.on("error", reject);
      req.write(body.subarray(0, cut));
      setTimeout(() => req.end(body.subarray(cut)), 50);
    });
    assert.equal(status, 200);
    assert.equal(JSON.parse(says("U8").at(-1).raw).content, "שלום, José");
    await vapi({ type: "status-update", status: "ended", call: vcall("U8") });
  });

  await test("A short passcode: the server warns, and tells the app", async () => {
    assert.equal((await state()).weakPin, false, "test-passcode-123 is long enough");
    const PORT5 = 4992, base = `http://127.0.0.1:${PORT5}`;
    let err = "";
    const s5 = spawn(process.execPath, ["server.js"], { cwd: APP_DIR, env: { PATH: process.env.PATH, PORT: String(PORT5), PIN: "1234", WEBHOOK_TOKEN: "tok" }, stdio: ["ignore", "ignore", "pipe"] });
    s5.stderr.on("data", (d) => (err += d));
    try {
      let up = false;
      for (let i = 0; i < 50 && !up; i++) { try { up = (await fetch(base + "/health")).ok; } catch { await sleep(100); } }
      assert.ok(up, "server started");
      assert.equal((await (await fetch(base + "/api/state", { headers: { "x-pin": "1234" } })).json()).weakPin, true);
      assert.match(err, /PIN/);
    } finally {
      s5.kill();
    }
  });

  await test("Phone app page still served", async () => {
    const r = await fetch(APP + "/");
    assert.equal(r.status, 200);
    assert.match(await r.text(), /x-pin/);
  });

  await test("Every Twilio request carried Basic auth", async () => {
    const twReqs = mock.reqs.filter((r) => r.path.startsWith("/2010-04-01/"));
    assert.ok(twReqs.length > 10);
    for (const r of twReqs) assert.equal(r.auth, "Basic " + Buffer.from("ACtest:secret").toString("base64"));
  });

  server.kill();
  for (const [s, n, e] of results) console.log(`${s}  ${n}${e ? "\n      " + e : ""}`);
  const failed = results.filter((r) => r[0] === "FAIL").length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  if (serverErr) console.log("server stderr:\n" + serverErr);
  process.exit(failed ? 1 : 0);
})();

// The sid the mock returned for a recorded create request
async function mockSidOf(createReq) {
  assert.ok(createReq && createReq.sid, "create request has no sid yet");
  return createReq.sid;
}
