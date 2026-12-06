# Handled

(Formerly Call Co-Pilot.)

One app for your healthcare calls:
- **Tabs** along the bottom: **Home**, **Dial**, and **Appointments**.
- **Home:** "Who are we calling?" with your **To do** list, a card for each provider (tap **Call**), and the next 3 appointments (**See all** opens Appointments). Tap an appointment to see it; **Delete** is in there (tap it twice).
- **Dial:** type any number on the keypad and tap the green **Call**. It's a one-tap call like any other, with your AI. If it's one of your providers' numbers, their name shows and it's their call. **Recents** (next to Keypad) has every call's recap; open one for the details and **Call again**. After a call to a number you haven't saved, **Save as provider** adds it, and its earlier calls, appointments, and to-dos go with it.
- **Appointments:** upcoming ones, then past ones. **＋** adds one (pick who it's with).
- **Follow-ups (To do):** when a recap mentions a wait ("decision in 7 to 10 business days", "call back Tuesday"), it suggests a follow-up with the date worked out: **Add to To do**, **Change**, or **No thanks**. Nothing is added without your tap. Open one for **Remind me** (adds it to your iPhone's Calendar with an alert at 9 AM that day), **Call**, or **Done**.
- **Add a provider by searching:** New Provider opens with a search box. Type "mass eye and ear" or "dr sarah cohen", pick the right location (places often have several), and the name, phone, address, and type fill in. Check them, then **Add**. Typing it in yourself stays below.
- **A page for each provider:** tap their card. Call, add a follow-up or an appointment, keep **Your numbers here** (patient or account numbers), and see their to-dos, past calls with reference numbers, and appointments. **Edit** (and Delete) is at the top.
- **Call:** your phone rings, the app dials the provider and adds your AI. A card at the top always says what's happening: ringing you, in their phone menu, on hold, who's on the line. When they ask "date of birth?", the app shows their question and exactly what the AI will say. Tap **Say** and the AI says it. **Nothing is said without your tap.** It never says SSN, passwords, or PINs.
- **Phone menus:** the choices the AI hears ("for claims, press 2") become buttons; tap one and it presses the key. **Keypad** is there for anything else. Your own phone's keypad won't reach them in this setup.
- **Spell:** next to **Say** there's a **Spell** button that says the same details letter by letter ("Name, spelled: B, A, R."). When the rep asks "can you spell that?", the app offers to spell what was just said. When they ask for two things, the AI says them in the order they asked.
- **On the next call** to a provider, their last reference number and your numbers there are ready to give, like any detail. When they ask "do you have a reference number?" or "what's your account number?", the app suggests it.
- **My Details** (your initials, top right): name, date of birth (picked from a calendar), phone, address, email, insurance company, member ID, group number, the policy holder (if the plan is in someone else's name), pharmacy, and up to 10 details of your own ("Patient ID: 448812"). The AI uses your first name from here when it introduces itself.
- **Settings** (the gear, top left): whether the AI joins when they pick up, backup, and Lock App.

Providers, recaps, appointments, follow-ups, and your details are saved **on your phone**, not on the server. (Your details are sent to the server only when you tap Say, so the AI can say them.)

---

## Settings on Render (Environment)

You already have these:
`VAPI_API_KEY`, `ASSISTANT_ID`, `PIN`, `WEBHOOK_TOKEN`, `P_NAME`, `P_DOB`, `P_PHONE`, `P_ADDRESS`, `P_INSURER`, `P_MEMBER_ID`

The `P_…` ones are now optional: they fill in **My Details** the first time and cover anything you leave empty there. Once your details are saved in the app, you can delete them from Render.

**Make `PIN` a passcode of 10+ characters** (mix letters and numbers, e.g. three random words and a number), not 4 to 6 digits. Anyone who finds your app's URL can try to guess it. After 5 wrong tries the app locks that network out for 1 minute, doubling with each further miss (up to 1 hour). After 30 wrong tries in an hour from anywhere, only a phone that has unlocked the app before can try (from any network: someone else's guessing never locks your phone out). A long passcode is what actually keeps guessers out; until it's 10+ characters, Home says so.

**Make `WEBHOOK_TOKEN` long and random** (20+ characters, e.g. from a password manager). If you change it, change it in Vapi's Server URL too (the `?token=` part).

Add these for one-tap calling:

| Name | Value |
|---|---|
| `TWILIO_SID` | Twilio Account SID (starts with AC) |
| `TWILIO_TOKEN` | Twilio Auth Token (also checks that callbacks really come from Twilio) |
| `TWILIO_NUMBER` | the Twilio number you bought, e.g. +16175550000 |
| `MY_PHONE` | your cell, e.g. +16175551234 |
| `VAPI_NUMBER` | +16175550199 (your Vapi number) |
| `PUBLIC_URL` | https://your-app.onrender.com |
| `GOOGLE_PLACES_KEY` | optional, for provider search (see below) |

If **Call** says "One-tap calling isn't set up", it lists which of these (or `WEBHOOK_TOKEN`) to check: missing, or not a phone number. Call never falls back to your phone's own dialer, since that call would have no AI.

## Provider search (optional Google key)

Search works without any setup: it uses the US government's free registry of licensed providers (NPI Registry). That's good for doctors by name ("dr sarah cohen") and for a kind of place in a town ("dentist quincy", "eye clinic near me", "pediatrician brookline"), but needs names close to the official one for clinics and hospitals ("massachusetts eye and ear"), and it doesn't list insurers. It doesn't know distances or ratings: a town's dentists come in alphabetical order (offices first), not nearest first.

For search that works like Google Maps (typos, nicknames like "mgh", "dentist near me", nearest first, the main phone number), add a Google key. For one person it stays inside Google's free allowance:
1. console.cloud.google.com → create a project → Billing → link a billing account (a card is required even for the free allowance).
2. APIs & Services → Library → enable **Places API (New)**.
3. APIs & Services → Credentials → Create credentials → API key → Edit → API restrictions: **Places API (New)** only.
4. Put a ceiling on it, so it can't bill you by surprise (the quotas are what stop it; a budget only emails you):
   - Google Maps Platform → Quotas → Places API (New): set **SearchTextRequest per day** to 150 and **GetPlaceRequest per day** to 30 (untick "Unlimited" to type a number). The console's names may differ slightly; they're the text search and the get-place (details) ones.
   - Billing → Budgets & alerts → a $1 budget that emails you.
5. Render → your service → Environment → add `GOOGLE_PLACES_KEY` with the key → Save (it redeploys).

What it costs: each search is Google's Text Search "Pro" (5,000 free a month), without phone numbers. The phone number is looked up only for the place you pick (Place Details "Enterprise", 1,000 free a month). The same search again within 10 minutes isn't sent again. If Google fails or finds nothing, the app uses the registry; if the key or billing isn't set up right, the search says so above the results.

## Twilio setup (about 10 min)

1. Sign up at twilio.com.
2. **Upgrade** the account (add about $20). Trial accounts can only call verified numbers and play a trial message.
3. **Buy a phone number** (about $1.15/month), voice enabled.
4. **Verify your cell as a Caller ID:** Phone Numbers → Verified Caller IDs → add your cell. Offices always see *your* number (`MY_PHONE`); until it's verified, calls stop and the app says so.
5. Copy **Account SID** and **Auth Token** from the Console home page.

## Vapi (optional but recommended)

Assistant → **Analysis** tab → turn on **Summary**, with this prompt:
```
Summarize this healthcare admin phone call in under 50 words: who the caller spoke with, what was decided or booked (date and time), any reference or confirmation numbers, and any follow-up needed.
```
That gives each recap a clean summary. Without it, you still get reference numbers, the rep's name, and mentioned dates.

## Using it

1. Open the app a minute before (free Render sleeps when idle).
2. Home → **Call** on a provider's card. Or **Dial** → type the number → **Call**.
3. Your phone rings → answer → **press 1**. You hear "Calling …". (If you don't answer within 20 seconds, it gives up, so your voicemail never gets connected to the office.)
4. When they pick up, everyone hears: *"This call includes an AI assistant for {your first name} and is being transcribed."* Then the AI joins (or tap **AI** if you turned auto-join off to save credits on hold). If a phone menu answered and a person comes on later, tap **Say** → **Play AI notice** so they hear it too. It also plays again by itself when the AI joins after hold.
5. Phone menu: tap one of the **Choices I heard**, or **Keypad**. On hold, the card shows how long you've waited; **AI off** saves minutes until someone picks up. (The menu buttons, hold time, and the rep's name come from what the AI hears, so the AI has to be on. When it can't tell, the card just says "Connected".)
6. Asked for details → their question shows in large type, with each detail checked and what will be said under it → **Say these 2**. **＋ Add another detail** adds more. Not asked anything? Tap details under **Give a detail**, then **Say**. **Say** at the bottom has the AI notice, "One moment, please", "{Name} will answer that", "Can you repeat that?", and a box to type anything. **Full transcript** shows the whole conversation so far, live. It's kept until your next call and never saved on your phone.
7. Hang up (or tap **End**). If the office hangs up first (or is busy, or never answers), your phone tells you why and hangs up, and the AI leaves, so nothing keeps costing minutes. The call screen then shows what was heard (reference numbers with **Copy**, who you spoke with), the transcript, and **Call again**. A recap appears under **Dial → Recents** in about a minute. If the free server was asleep or restarted in the meantime, it rebuilds the last week's recaps from Vapi's call history the next time you open the app. Tap it for the details and **Add Appointment**; tap an appointment (Home's **Coming up**, or **Appointments**) for **Add to Calendar**.

The old way still works too: call normally → Add Call → dial your Vapi number → Merge.

## Security
What the app does on its own:
- **Passcode:** needed for everything; wrong tries lock out (see above). It's sent in a header over HTTPS, never in the URL.
- **Twilio callbacks** need both the token and Twilio's signature (made with your Auth Token), so a leaked callback URL isn't enough to fake one. If you ever change your Twilio Auth Token, update `TWILIO_TOKEN` on Render right away, or calls stop connecting (Render's log says why).
- **Your details go only to your AI:** before anything is said, Vapi's API (asked with your `VAPI_API_KEY`, so keep it set) confirms the call is on your account and still going, and the app uses the address Vapi gives for it. If Vapi can't confirm it, nothing is said and Render's log says why. Someone else who calls your Vapi number (or a robocall) is ignored: their questions don't show and nothing is said to them.
- **The page** runs only its own script, loads nothing from other sites, can't be shown inside another website, and is kept out of search engines. Oversized requests are refused.

What only you can do (once):
1. **Twilio** → Voice → Settings → **Geo permissions**: allow only the United States (and Canada if you need it). That caps what a misuse could ever cost.
2. Turn on **two-step login** for Render, Twilio, Vapi, Google Cloud, and GitHub. Someone in those accounts could run up your bills, and Render's settings show your passcode.
3. **Vapi:** keep personal details out of the assistant's own prompt (the app sends them only when you tap Say). If call recording is on in the assistant's settings, turn it off: the app only uses the transcript.
4. If you think something leaked: change `PIN` (every phone then needs the new one), `WEBHOOK_TOKEN` (on Render and in Vapi), and your Twilio Auth Token (then `TWILIO_TOKEN` on Render).

## Backup, and the home-screen icon
Your providers (and your numbers there), appointments, follow-ups, recent calls, and details are saved only on your phone. In **Settings** (the gear on Home), **Export Backup** saves them to a file (Files, AirDrop, or Mail); **Restore from Backup** brings them back, after showing you what's in the file. The backup includes your details, so keep it somewhere private.

To get the app's icon on your Home Screen (or the new teal one, if you added the app before): **Export Backup** first, then remove the app from your Home Screen (that deletes what it saved), open your app's URL in Safari → Share → **Add to Home Screen**, unlock, and **Restore from Backup**.

## Cost (rough)
Twilio about $0.014/min per line × 3 lines, plus Vapi while the AI is on. Turn off auto-join (Settings) and tap **AI** after hold to save, or tap **AI off** while on hold.

## Tests
```
npm test
```
No setup or accounts needed. `test/server.test.js` runs the server against a fake Twilio (via `TWILIO_API_BASE`) and fake Vapi, and checks the call flow, passcode lockout, AI notice, late webhooks, and the security checks above. `test/app.test.js` runs the phone app's script against a local server. Nothing real is ever called.
