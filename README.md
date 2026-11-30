# Ambrocia — Anonymous 58mm Thermal Receipt Inbox

A lightweight TypeScript + HTML website on Vercel backed by Upstash Redis, paired with a local Mac print agent that feeds anonymous messages straight to a 58mm Bluetooth ESC/POS thermal printer (tested for Goojprt PT-210 at `/dev/cu.PT210L_30CC`).

## Architecture

1. **Public Web UI (`public/`)** — Receipt-paper interface with a live 32-character/line preview, optional name field (defaults to `Anonymous`), and live print status (`Queued` -> `Printed`).
2. **Vercel Serverless API (`api/`)** — Validates messages, enforces per-IP rate limiting via Upstash Redis, queues receipts while your Mac is asleep, and serves authenticated polling/ack endpoints for the Mac agent.
3. **Local Mac Print Agent (`agent/`)** — Polls your Vercel API, sends a live online/paused heartbeat, encodes ESC/POS bytes for 58mm thermal paper, writes to `/dev/cu.PT210L_30CC`, and acknowledges each receipt only after printing succeeds.

## Local Setup & Testing

1. Copy `.env.example` to `.env` and set a strong `AGENT_SECRET`:

   ```bash
   cp .env.example .env
   ```

   You can generate a secret with:

   ```bash
   openssl rand -hex 32
   ```

2. Start the local web server (uses `.local-queue.json` automatically if Upstash env vars are empty):

   ```bash
   npm run dev
   ```

3. In another terminal, start the Mac print agent:
   - **Dry-run (prints receipts to terminal without using paper):**
     ```bash
     npm run agent:dry
     ```
   - **Live Bluetooth printer (`/dev/cu.PT210L_30CC`):**
     ```bash
     npm run agent
     ```

   While the agent is running in a terminal:
   - Press `p` to **Pause / Resume** printing (new messages stay safely queued).
   - Press `t` to print a **Test receipt**.
   - Press `q` or `Ctrl+C` to quit.

4. Open `http://localhost:3000` and send a test note!

## Deploying to Vercel + Upstash Redis

1. Create a free Redis database at [Upstash](https://upstash.com/) (or add Upstash Redis from the Vercel Marketplace).
2. Deploy this folder to Vercel (`npx vercel` or connect your Git repo).
3. Set these Environment Variables in your Vercel project settings:
   - `RECIPIENT_NAME` — e.g. `Rav`
   - `AGENT_SECRET` — same random secret as in your Mac `.env`
   - `UPSTASH_REDIS_REST_URL` — from Upstash
   - `UPSTASH_REDIS_REST_TOKEN` — from Upstash
   - `RATE_LIMIT_MAX` — optional, default `5`
   - `RATE_LIMIT_WINDOW_SECONDS` — optional, default `600` (10 minutes)
4. Update your Mac `.env` so `API_BASE_URL=https://your-project.vercel.app`, then run:

   ```bash
   npm run agent
   ```
