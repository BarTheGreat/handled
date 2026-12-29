# Handled

One tap calls your doctor or insurer with an AI on the line. It gets you through the phone menu, shows you what the rep is asking, and gives your details only when you tap **Say**. After the call you get a recap with the reference number and a follow-up date.

[![Handled walkthrough video](docs/demo.jpg)](https://barmerin.com/work/handled/)

**[Try it in your browser](https://barmerin.com/work/handled/demo/)**: call a pretend insurer, no phone or account needed.

**[Watch the 1-minute walkthrough on barmerin.com](https://barmerin.com/work/handled/)**

## Why I built it

Calling an insurance company or a provider usually means long holds, phone menus, transfers, and giving the same member ID and date of birth to every new person. I kept running into this on my own calls, so I built the assistant I wanted.

## What it does

- **One tap to call.** Your phone rings, you press 1, and the app dials the provider and adds the AI to the call.
- **Phone menus become buttons.** The AI hears "for claims, press 1" and the app shows a Claims button. Tap it and the key is pressed for you.
- **You stay in control.** When the rep asks for your member ID and date of birth, the app shows their question and exactly what the AI will say. Nothing is said until you tap. It never says an SSN, password or PIN.
- **It catches what matters.** Who you spoke with, reference numbers and dates are pulled out while the call is happening.
- **A recap after every call**, with a follow-up suggested from what they said ("a decision in 7 to 10 business days" becomes a to-do on the right day). Nothing is added without your tap.
- **A page for each provider** with your numbers there, past calls and reference numbers, ready for the next call.
- **Add a provider by search** using the free NPI Registry (or Google Places if you add a key).

Your providers, recaps and details are saved on your phone, not on the server.

## How it works

- `public/index.html`: the phone app (a web app you add to your iPhone home screen)
- `server.js`: a small Node.js server with no dependencies. It starts the call through **Twilio** (your phone, the provider and the AI in one conference) and listens to **Vapi** (the voice AI) for the live transcript.
- The AI only speaks when the app tells it to, through Vapi's call control. Every Twilio callback is checked against Twilio's signature, and the app is locked behind a passcode.

## Run the tests

```
npm test
```

No accounts or setup needed: the tests run the server against a fake Twilio and a fake Vapi, so nothing real is ever called.

## The browser demo

`demo/world.js` stands in for the phone network and the people on the other end. The app and `server.js` are the real ones, running together in one page, so the demo hears, suggests and recaps exactly as a real call does.

```
node demo/build.js      # writes demo/dist/
```

## Set it up yourself

See [SETUP.md](SETUP.md) for deploying on Render and connecting Twilio and Vapi (about 15 minutes).

---

Built by [Bar Shalev Merin](https://barmerin.com).
