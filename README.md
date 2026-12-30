# Elf on Duty

**Your paperwork takes care of itself.**

Hand your Elf a receipt, bill, warranty or subscription. It reads the document, remembers it, works out the dates that matter, and wakes up on its own to warn you before one slips past. It lives on a [Fly.io Sprite](https://fly.io/sprites), so it keeps working when your browser is closed.

**Try it:** https://use-elf-on-duty.fly.dev (sign up, or try the demo without an account)

[![Watch the two-minute demo video, with sound and captions](docs/images/demo.jpg)](https://github.com/Sekyna/elf-on-duty/blob/main/docs/demo.mp4)

**[Watch the two-minute demo](https://github.com/Sekyna/elf-on-duty/blob/main/docs/demo.mp4)**, with sound and captions. GitHub can't play it on the page, so choose **View raw** to download it. Most of its app screens are the live demo, with sample papers and saved AI results.

> **It woke by itself, read a company's reply and emailed its owner about a GBP 229.00 refund, in 11 seconds.** That was on the live Sprite, on its schedule, with real email. The receipt was fictional and the owner played the company. [See the log](docs/evidence/13-unattended-reply.txt)

## Why

The paper that could get your money back usually turns up too late: the return window closed last week, the free trial became a bill, or the warranty ran out a month before the screen broke. When you do complain in time, the company promises a refund and nobody checks that it arrived.

Elf on Duty is for anyone with a drawer or an inbox full of receipts. You hand over the paper once, and remembering it becomes the Elf's job.

## Try it

![The welcome page: Sign up, Sign in, or try the demo without an account](docs/images/welcome.png)

**With your own account**

1. Open the [app](https://use-elf-on-duty.fly.dev), choose **Sign up**, then open the link in the email it sends you.
2. Upload a receipt, bill or warranty. **Home** has a sample receipt and warranty to download if you don't have one to hand. Please don't upload anything private: free AI services read it.
3. In **Ask your Elf**, ask about it by text or voice, or have it draft a claim. Nothing is sent until you approve it.
4. Close the browser. Your Elf checks every hour, and emails you as dates get close. In **Settings** you can choose every six hours or once a day instead, at the time you pick, or let it sleep.

**Without an account, in 60 seconds**

![Home in the demo: an energy bill is due tomorrow, and three cases with companies are being followed](docs/images/home.png)

1. Choose **Or try the demo**.
2. On **Home**, choose **Hand over the receipt**, then **Hand over the warranty**. It matches the two and starts watching the expiry date.
3. In **Ask your Elf**, pick **"What should I know about my laptop?"** and follow the references. Then pick the warranty claim question: the draft waits for approval.
4. Open **On the case** from **Home** to see how it follows a refund a company has promised.

The demo's AI readings and answers are saved from a real run, and its cases are labelled simulations. Anything that would add, change or send something shows a "Demo only" message.

## What it does

- **Reads** PDFs, PNGs and JPGs with AI, and asks you when a detail is unclear.
- **Remembers** everything in SQLite on the Sprite's disk, and links related documents, such as a receipt and its warranty.
- **Watches** return windows, bills, renewals and warranties. Each date says whether it was printed on the document, calculated or unconfirmed.
- **Wakes itself** with a Sprites Automation, checks every deadline, and records what it did.
- **Works to your schedule.** You choose when it wakes, how many days ahead it reminds you, and which kinds of date it reminds you about.
- **Answers questions** from your documents, with references. You can ask by voice and have the answer read aloud.
- **Drafts** return requests and warranty claims. Nothing is sent to a company until you approve it, and it never makes payments.
- **Follows the case.** After you approve an email to a company, it checks for a reply every time it wakes. It tells you what the reply means, tracks any date in it and drafts your answer. If they promise something by a date, such as a refund, it tracks that too and reminds you to check it arrived. If the company stays quiet for five days, it drafts a reminder. Follow-ups need your approval too, and only money you confirm counts as recovered.

| Following a promised refund | Answers with references, by text or voice |
|---|---|
| ![A simulated case where a company promised a GBP 95.00 refund by 8 January](docs/images/case.png) | ![An answer about a laptop, with numbered references, a Listen button and a microphone](docs/images/ask.png) |

It also has a dark mode. Use the moon at the top, or choose **Light**, **Dark** or **Match my device** in **Settings**.

![Home in dark mode](docs/images/dark.png)

## How it uses Fly.io Sprites and connectors

**The Sprite is where the Elf lives.** It does the job of a server, a database host and a scheduler:

- **It wakes on its own.** One Sprites Automation wakes the Sprite every hour, the agent does its checks as its own process, and the Sprite can go back to sleep. No browser needs to be open.
- **It remembers.** Documents, dates and cases live in SQLite on the Sprite's disk, so they survive sleep and restarts.
- **It never holds a key.** The app calls the Sprites connector gateway, and the credentials stay with Fly.

| Connector | What the Elf does with it |
|---|---|
| **Box** | Its filing cabinet. Drop a paper in the "Inbox" folder and the Elf collects it on its next check, even while you're away. It also files a copy of each document. For the owner's account only |
| **AgentMail** | Sends reminders and the messages you have approved, and reads companies' replies |
| **Deepgram** | Turns a spoken question into text and reads answers aloud. Every request opts out of model training, and the app doesn't keep recordings |
| **OpenRouter** (custom API) | Reads documents, answers questions and words drafts |
| **Cloudflare Workers AI** (custom API) | The backup when OpenRouter is busy or its daily allowance is used up |

All five were tested on the live Sprite. In [one unattended run](docs/evidence/6-unattended-reminder.txt), the Sprite woke on schedule, collected a receipt from Box, found a return window closing in 2 days and emailed a reminder with AgentMail, in 11 seconds.

## Proof it works

Run on the live Sprite from 28 to 30 December 2026 (times in UTC), using fictional sample papers. The linked files hold the original output, trimmed to the lines about each test, with account IDs and addresses removed.

| What was tested | Result | Evidence |
|---|---|---|
| Memory survives a restart | The app restarted and still had all 8 documents | [1-restart.txt](docs/evidence/1-restart.txt) |
| Wakes itself, no browser open | Asleep for 73 seconds, woken by the 21:00 schedule, checked its deadlines, prepared no repeat reminders | [2-wake-up.txt](docs/evidence/2-wake-up.txt) |
| Box | Uploaded a file and read back an identical copy; collected a file from the Inbox once, not twice | [3-box.txt](docs/evidence/3-box.txt) |
| Laptop demo with real Gemini | Read a receipt and warranty, matched them by serial number, answered with references, drafted a claim that waits for approval | [4-gemini-demo.txt](docs/evidence/4-gemini-demo.txt) |
| Email | AgentMail sent a test email, and it arrived | [5-test-email.txt](docs/evidence/5-test-email.txt) |
| **The whole job, unattended** | With the app closed, the Sprite slept for 16 minutes and woke on schedule. In 11 seconds it collected a sample receipt from Box, read it with Gemini, found the return window closing in 2 days, and sent one reminder email with the receipt attached. The recipient confirmed it arrived | [6-unattended-reminder.txt](docs/evidence/6-unattended-reminder.txt) |
| Public demo, signed out | Pages load, a visitor gets the saved laptop answer, and every change, upload and email is refused. The visitor made no AI calls | [7-public-demo.txt](docs/evidence/7-public-demo.txt) |
| The next check after a reminder | Sent the planned 1-day reminder and didn't repeat the earlier one | [8-next-reminder.txt](docs/evidence/8-next-reminder.txt) |
| Reading accuracy | Gemini read all 29 checked details correctly across four sample PDFs and one photo-style image | [9-reading-accuracy.txt](docs/evidence/9-reading-accuracy.txt) |
| OpenRouter with Gemini as backup | OpenRouter read papers, answered and drafted a claim. When it was made unavailable, Gemini took over and the activity log said so | [10-openrouter.txt](docs/evidence/10-openrouter.txt) |
| Reading company replies | Four made-up company emails were read correctly with the real AI, and an instruction hidden in one was ignored. No email was sent or received | [11-on-the-case.txt](docs/evidence/11-on-the-case.txt) |
| A case by real email | An approved return request was sent. The reply was read in a check started by hand, its date was tracked and an answer was drafted for approval. The owner played the company | [12-real-reply.txt](docs/evidence/12-real-reply.txt) |
| **A reply handled unattended** | The approved answer was sent. The Sprite then woke on schedule, read the new reply, recorded a GBP 229.00 refund as offered but not yet received, and emailed the owner, all in 11 seconds. The owner played the company | [13-unattended-reply.txt](docs/evidence/13-unattended-reply.txt) |
| Voice | A spoken sample question was understood word for word, and a 516-character answer was ready to play in 3.6 seconds. That speech was computer-made. The owner then asked a question aloud in the live app, got the right two deadlines in 9 seconds, and reported that the answer was read to them. They reported that voice worked on their phone too | [14-voice.txt](docs/evidence/14-voice.txt) |
| Password recovery | The owner confirmed a recovery email, asked for a reset link on a phone and chose a new password. Both emails arrived, and every earlier sign-in was closed | [15-password-reset.txt](docs/evidence/15-password-reset.txt) |
| **The backup AI** | Tried from a demo workspace while live AI was switched on for visitors. Signed out, with OpenRouter's allowance used up, Cloudflare read a PDF and a photo-style receipt, answered from them with references and drafted a warranty claim in 10 seconds. The app asked for the backup's dates to be confirmed, and refused to send the email. The same visit also passed with OpenRouter available | [16-live-demo.txt](docs/evidence/16-live-demo.txt) |
| **Signing up** | In a throwaway copy on the Sprite, with real AI and email: a new person signed up, confirmed their address, had a sample receipt read, got an answer, approved an email and deleted the account. A second person was refused the first one's paper and email | [17-accounts.txt](docs/evidence/17-accounts.txt) |

**Automated tests:** 125 pass (`npm test`). They use stand-ins for the AI and the connectors.

## Limits

- **Not tested yet:** real photos of paper documents, a promised date passing for real, and a follow-up after five quiet days.
- **Companies were played by the owner.** No real company has replied to it yet.
- **AI can misread a document.** Check dates, amounts and drafts against the original. The Elf asks when a detail is unclear, and it never makes payments.
- **Use sample papers only on the free AI plans.** The services may use what they are sent.
- **Shared free allowances.** Everyone who signs up shares about 35 OpenRouter requests a day, then a Cloudflare allowance. After that, papers wait in the queue until midnight UTC.
- **One inbox.** Everyone's emails to companies go out from the Elf's own address. A reply that could belong to more than one person is shown to nobody.
- **Checks are hourly.** A reply can wait up to an hour to be read. Sleep times are measured to within about 5 seconds.
- **Deleting a document in the app leaves its copy in Box.**

## How it works

```
Browser ──► http service (src/server.ts) ──┐
                                           ├──► SQLite + files on the Sprite's disk
Sprites Automation ──► src/agent/run.ts ───┘
   wakes the Sprite        one "shift"
                                │
                                └──► Sprites connectors: OpenRouter, Cloudflare, Box, AgentMail, Deepgram
```

- **The agent does not depend on the web app.** The automation starts `src/agent/run.ts` as its own process.
- **Dates are code, not AI.** The model extracts what is printed; `src/deadlines.ts` calculates dates. It never assumes a standard return policy.
- **Reminders are not repeated.** Each has a unique key in the database, so overlapping runs cannot create it twice.
- **Sleep is measured.** The web service writes a heartbeat; a gap shows that the Sprite was suspended (`src/agent/heartbeat.ts`).
- **Each account is separate.** The tests try every route into another person's papers, dates, drafts and cases. Box and the connections belong to the owner only.
- **One automation wakes the Sprite for everyone.** It uses the fewest wake-ups that cover each person's chosen times, and skips anyone who isn't due.
- **Uploaded documents are untrusted.** Text inside them is treated as data, and the chat has no tool that can send anything.

## Run it yourself

Needs Node 24 or later.

```bash
npm ci
npm run build
npm start        # http://localhost:8080, then choose "Try the demo"
npm test
```

Box, email and scheduled wake-ups only work on a Sprite. The [setup guide](docs/setup.md) covers deploying to one, adding the connectors, turning on sign-ups, the AI models and the limits.
