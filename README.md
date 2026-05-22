# Chatbot

A multi-turn chatbot that supports Gemini and Groq, captures every LLM call as a log, and ships the logs through a Redis stream into Postgres. Comes with a small dashboard.

## Features

- Chat with Gemini or Groq (switchable from a dropdown in the UI)
- Multi-turn memory (last 10 turns sent back as context)
- Streaming responses with a Cancel button
- Sidebar to list and resume previous conversations
- Dashboard at `/dashboard.html` showing latency, request count, errors, tokens
- Logs include: model, provider, latency, token usage, status, redacted input/output previews, session id, request id, timestamps
- Sensitive data (emails, phones, cards, API keys) is redacted before being stored

## Get the API keys (both free)

- **Gemini:** https://aistudio.google.com/apikey
- **Groq:** https://console.groq.com/keys

You only need one to get started.

## Run it

### Easiest: Docker Compose

```bash
git clone <your-repo-url> chatbot
cd chatbot
cp .env.example .env
```

Open `.env` and paste in your `GEMINI_API_KEY` and `GROQ_API_KEY`. Then:

```bash
docker compose up --build
```

Open http://localhost:3000

Postgres, Redis, the app, and the worker all come up together.

### Without Docker

You'll need Node 20+, Postgres, and Redis running locally.

```bash
git clone <your-repo-url> chatbot
cd chatbot

cp .env.example .env       # paste your API keys

createdb chatbot
brew services start redis  # or however you start redis

npm install
npm run migrate up
```

Open two terminals:

```bash
# terminal 1
node app.js

# terminal 2
node worker.js
```

Open http://localhost:3000

## Using it

1. Pick **Gemini** or **Groq** from the dropdown next to the input
2. Type a message and hit Send
3. The reply streams in. You can hit **Cancel** mid-stream.
4. Click **+ New chat** to start a fresh conversation
5. Click any past conversation in the sidebar to resume it
6. Click **Dashboard →** in the top right to see request stats

## Project layout

```
app.js              Express server (chat, sessions, dashboard, /logs)
worker.js           Reads Redis stream, writes logs into Postgres
sdk/gemini.js       Gemini wrapper
sdk/groq.js         Groq wrapper
sdk/redact.js       Strips emails, phones, cards, API keys from text
redis.js            Shared Redis client
db.js               Postgres connection pool
migrations/         node-pg-migrate files
public/             Chat UI and dashboard
docker-compose.yml  All four services for local Docker
```

## Database tables

- **sessions** — one row per conversation, holds `session_id` and a title
- **conversations** — one row per turn, with `messages` as `{"q": "...", "a": "..."}`
- **inference_logs** — one row per LLM call: model, provider, latency, tokens, status, redacted previews, timestamps

## API

| Method | Path                       | Purpose                             |
|--------|----------------------------|-------------------------------------|
| POST   | `/chat`                    | Send a message, get a reply         |
| POST   | `/chat/stream`             | Same but streams the reply over SSE |
| GET    | `/sessions`                | List recent conversations           |
| GET    | `/sessions/:id/history`    | Get all turns for one conversation  |
| POST   | `/logs`                    | Where the SDK ships logs to         |
| GET    | `/dashboard/stats`         | Stats for the dashboard             |
| GET    | `/health`                  | Liveness                            |

`/chat` and `/chat/stream` body:
```json
{ "provider": "gemini", "sessionId": "...", "message": "hello" }
```

## Environment variables

```
DATABASE_URL=postgres://user:pass@host:5432/chatbot
REDIS_URL=redis://localhost:6379

GEMINI_API_KEY=...
GEMINI_MODEL=gemini-2.5-flash-lite

GROQ_API_KEY=...
GROQ_MODEL=llama-3.1-8b-instant

LLM_PROVIDER=gemini
PORT=3000
```
