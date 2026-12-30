# Setting up Elf on Duty

Back to the [README](../README.md).

## Run it locally

Needs Node 24 or later.

```bash
npm ci
npm run build
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
npm start        # http://localhost:8080
```

Choose **Try the demo** for a private workspace of fictional sample documents. Box, AgentMail and scheduled wake-ups only work on a Sprite.

```bash
npm test
npm run typecheck
```

The tests use stand-ins for Claude and the connectors, so they do not prove the live services work.

## Deploy to a Sprite

```bash
fly auth login
fly sprites create use-elf-on-duty --skip-console
bash scripts/deploy.sh use-elf-on-duty
```

The script builds the app, copies it over, starts the `http` service and leaves existing data alone. The app then creates its own hourly `elf-shift` automation.

1. In the Fly dashboard, open **Sprites → Connectors**, add OpenRouter (as a **Custom API** with the base URL `https://openrouter.ai/api`) and, as an optional backup, Cloudflare (a **Custom API** with `https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai`), Box, AgentMail and, for voice, Deepgram, and give the `use-elf-on-duty` Sprite access to each.
2. Create your one-time owner link, using your Sprite's own URL:

   ```bash
   fly sprites exec -s use-elf-on-duty --no-stdin -- bash -lc 'cd ~/elf && ELF_DATA_DIR=~/elf-data npm run owner-link -- https://YOUR-SPRITE-URL'
   ```

3. Open the link, choose a username and password, then add your reminder address and a recovery email in **Settings**. The recovery email only works once you've confirmed it from the link it receives.

The URL is private to your Fly organization by default. Making it public lets anyone try the demo. Demo workspaces are separate from yours, can't send email or reach Box, and are removed after 3 days.

**Sign-ups are off until you turn them on.** Put `ELF_SIGNUPS=1` in `.env.deploy` and deploy again. People who sign up:

- confirm their email address before the app emails them or a company for them, and get reminders at that address only.
- can approve 3 emails to companies a day each, 15 all together, to keep the app from being used for spam. `ELF_MEMBER_LETTERS=0` stops those emails.
- share the AI and voice limits below, which keep some of the allowance for you. Deleting an account doesn't hand back what it used.
- can delete their account and everything in it from **Settings**. Accounts that never confirm an address go after 14 days without use.

**The public demo doesn't call the AI.** It shows document readings, answers and a claim draft recorded from a real run on the sample papers, labelled as saved. Matching, dates, reminders and scheduled checks run live. The server refuses anything that would add, change or send something.

- To give demo visitors the live AI and voice too, set `ELF_DEMO_LIVE_AI=1` for the web service.
- Every request is counted: each account or demo gets up to 15 OpenRouter requests a day, all of them together 70% of the allowance, and they stop when 90% of it is gone, which keeps some for the owner. Cloudflare's allowance is shared out the same way and is used next. Voice is capped at 30 minutes of recordings and 20,000 characters read aloud a day, all together (`voice` in `src/config.ts`).
- To record those results again, run `scripts/record-demo.ts` (instructions are in the file).
- The app asks search engines not to list it.

## Short public address (optional)

`forwarder/` is a small Fly app that passes requests from `use-elf-on-duty.fly.dev` to the Sprite. It holds no data or secrets. It needs the Sprite's URL to be public. Put `ELF_PUBLIC_URL=https://use-elf-on-duty.fly.dev` in a file called `.env.deploy` and deploy again, so links in account emails use the short address.

```bash
fly sprites config update use-elf-on-duty --url-auth public
fly apps create use-elf-on-duty
fly deploy forwarder --ha=false
```

## Models and data

**OpenRouter** does the work, with Particle AI's free `particle-ai/particle-1:free` (change with `ELF_OPENROUTER_MODEL`). When that is busy, OpenRouter passes the request to NVIDIA's free `nvidia/nemotron-3.5-super-vl:free` (`ELF_OPENROUTER_BACKUP`). Free models may keep and train on what they are sent, so your OpenRouter privacy settings must allow that. Use papers you don't mind sharing; the app's terms and privacy pages explain this. PDFs are turned into text by OpenRouter's Cloudflare converter first, so a scanned PDF with no text in it can't be read. Photos can.

Without credit, OpenRouter allows 50 free requests a day. A document takes one, a question two to five. If your account allows more, set `ELF_OPENROUTER_DAILY`.

**Cloudflare Workers AI** is the last backup, with `@cf/google/gemma-4-26b-a4b-it` (`ELF_CLOUDFLARE_MODEL`) and its own 10,000 free neurons a day. Cloudflare says it doesn't train on what it is sent. It answers questions and writes drafts well, but in tests it missed return windows and treated an unclear date as certain. So it reads a paper only when the usual AI can't, every date it reads needs your confirmation, and the page says a backup read it. The owner's papers wait for one more try with OpenRouter first, and it never reads a company's reply.

**Gemini** is off. Its free tier can't be offered to people in the UK, the EEA or Switzerland. With a paid key, add its connector and set `ELF_GEMINI=1` and `ELF_GEMINI_PAID=1` to use it as a backup. The tests in the README that name Gemini were run before it was switched off.

**Claude**, when none of those is connected.
It uses `claude-opus-5-6`, which requires 30-day data retention. If the model declines a request, the API may use a fallback model.
