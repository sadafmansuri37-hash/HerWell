# HerWell backend (v0.1)

A small Node server that (1) serves the HerWell website from `public/` and (2) answers the website's AI assistant through `POST /api/assistant`, keeping your Anthropic API key on the server. No npm packages are needed. Node 18 or newer.

## Run it
    export ANTHROPIC_API_KEY=your-key
    node server.js            # http://localhost:3000
    node test/smoke.js        # 17 checks using a stand-in AI service (no key needed)

## Deploy
Any host that runs Node works (Render, Railway, Fly.io, a small VPS). Set the environment variables from `.env.example` in the host's dashboard, set the start command to `node server.js`, and use HTTPS (hosts give it free). If a proxy or CDN sits in front, set `TRUST_PROXY=1` so rate limits use real visitor IPs.

## What it does
- Keeps the API key server-side. The page never sees it.
- Checks every request: mode, 1 to 9 alternating messages, user messages up to 500 characters, 20 KB body limit.
- Limits each IP to 10 questions a minute and 60 a day (change in `.env`). The limiter is in memory, so use your CDN or Redis if you run several servers.
- Never logs question text. Errors from the AI service are not passed to the visitor.
- Sends security headers and blocks path traversal.
- Uses the same safety rules as the in-page assistant (`assistant-prompt.js`). Have a clinician review them.

## Not built yet
Accounts and OTP login, appointment requests stored in a database, the provider directory, the admin dashboard and role-based access. The database design is in `herwell_schema.sql`. Until then the screening form is a demonstration and sends nothing.

## Before launch
- Set a spending limit on your Anthropic account and rotate the key if it is ever exposed.
- Add a privacy notice that tells visitors their questions go to an AI service. A lawyer should review it against the Digital Personal Data Protection Act, 2023.
- The server was tested only against a stand-in for the AI service. Try it once with your real key and test questions in Hindi, about symptoms, medicines and insurance claims.
