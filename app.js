require('dotenv').config();
const express = require('express');
const path = require('path');
const { randomUUID } = require('crypto');
const pool = require('./db');
const { redis, STREAM } = require('./redis');
const { GeminiClient } = require('./sdk/gemini');
const { GroqClient } = require('./sdk/groq');

const app = express();
const port = process.env.PORT || 3000;
const HISTORY_LIMIT = 10;

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const ingestUrl = process.env.INGEST_URL || `http://localhost:${port}/logs`;

function makeClient(name) {
  if (name === 'groq') {
    return new GroqClient({
      apiKey: process.env.GROQ_API_KEY,
      model: process.env.GROQ_MODEL,
      ingestUrl,
    });
  }
  return new GeminiClient({
    apiKey: process.env.GEMINI_API_KEY,
    model: process.env.GEMINI_MODEL,
    ingestUrl,
  });
}

const defaultProvider = process.env.LLM_PROVIDER || 'gemini';
const clients = {
  gemini: makeClient('gemini'),
  groq: process.env.GROQ_API_KEY ? makeClient('groq') : null,
};

function pickClient(name) {
  const key = name && clients[name] ? name : defaultProvider;
  return clients[key] || clients.gemini;
}

// ---------- helpers ----------

async function getOrCreateSession(sessionKey, title) {
  if (sessionKey) {
    const { rows } = await pool.query(
      'SELECT id, session_id FROM sessions WHERE session_id = $1',
      [sessionKey],
    );
    if (rows[0]) return rows[0];
  }
  const key = sessionKey || randomUUID();
  const { rows } = await pool.query(
    'INSERT INTO sessions (session_id, title) VALUES ($1, $2) RETURNING id, session_id',
    [key, title || null],
  );
  return rows[0];
}

async function getHistory(sessionUuid) {
  const { rows } = await pool.query(
    `SELECT messages FROM conversations
     WHERE session_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [sessionUuid, HISTORY_LIMIT],
  );
  return rows.reverse().flatMap((r) => [
    { role: 'user', content: r.messages.q },
    { role: 'assistant', content: r.messages.a },
  ]);
}

async function saveTurn(sessionUuid, question, answer) {
  await pool.query(
    'INSERT INTO conversations (session_id, messages) VALUES ($1, $2)',
    [sessionUuid, { q: question, a: answer }],
  );
  await pool.query(
    'UPDATE sessions SET title = COALESCE(title, $2) WHERE id = $1',
    [sessionUuid, question.slice(0, 80)],
  );
}

// ---------- chat ----------

app.post('/chat', async (req, res) => {
  try {
    const { sessionId, message, provider } = req.body || {};
    if (!message) return res.status(400).json({ error: 'message required' });

    const session = await getOrCreateSession(sessionId, message);
    const history = await getHistory(session.id);
    const client = pickClient(provider);

    const { text, requestId, latencyMs } = await client.chat({
      sessionId: session.id,
      history,
      userMessage: message,
    });

    await saveTurn(session.id, message, text);
    res.json({ sessionId: session.session_id, reply: text, requestId, latencyMs });
  } catch (err) {
    console.error('[chat]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/chat/stream', async (req, res) => {
  const { sessionId, message, provider } = req.body || {};
  if (!message) return res.status(400).json({ error: 'message required' });
  const client = pickClient(provider);

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const send = (event, data) =>
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    const session = await getOrCreateSession(sessionId, message);
    send('session', { sessionId: session.session_id });

    const history = await getHistory(session.id);

    const result = await client.stream({
      sessionId: session.id,
      history,
      userMessage: message,
      signal: controller.signal,
      onDelta: (text) => send('delta', { text }),
    });

    if (result.cancelled) {
      if (result.partial) await saveTurn(session.id, message, result.partial + ' [cancelled]');
      send('error', { error: 'cancelled' });
    } else if (result.error) {
      send('error', { error: result.error });
    } else {
      await saveTurn(session.id, message, result.text);
      send('done', { requestId: result.requestId, latencyMs: result.latencyMs });
    }
  } catch (err) {
    send('error', { error: err.message });
  } finally {
    res.end();
  }
});

// ---------- sessions ----------

app.get('/sessions', async (req, res) => {
  const { rows } = await pool.query(`
    SELECT s.session_id, s.title, s.created_at,
           COUNT(c.*) AS turns,
           MAX(c.created_at) AS last_message_at
    FROM sessions s
    LEFT JOIN conversations c ON c.session_id = s.id
    GROUP BY s.id
    ORDER BY COALESCE(MAX(c.created_at), s.created_at) DESC
    LIMIT 100
  `);
  res.json(rows);
});

app.get('/sessions/:sessionId/history', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.messages
     FROM conversations c
     JOIN sessions s ON s.id = c.session_id
     WHERE s.session_id = $1
     ORDER BY c.created_at ASC`,
    [req.params.sessionId],
  );
  res.json(rows.map((r) => r.messages));
});

// ---------- ingestion ----------

app.post('/logs', async (req, res) => {
  const log = req.body || {};
  if (!log.provider || !log.model || !log.status || !log.started_at) {
    return res.status(400).json({ error: 'missing fields' });
  }
  await redis.xAdd(STREAM, '*', { payload: JSON.stringify(log) });
  res.status(202).json({ ok: true });
});

// ---------- dashboard ----------

app.get('/dashboard/stats', async (req, res) => {
  const since = `NOW() - INTERVAL '24 hours'`;

  const overall = await pool.query(`
    SELECT COUNT(*) AS total,
           AVG(latency_ms)::int AS avg_latency_ms,
           SUM(CASE WHEN status='error' THEN 1 ELSE 0 END) AS errors,
           SUM(total_tokens)::bigint AS total_tokens
    FROM inference_logs WHERE created_at > ${since}
  `);

  const byModel = await pool.query(`
    SELECT model, COUNT(*), AVG(latency_ms)::int AS avg_latency
    FROM inference_logs WHERE created_at > ${since}
    GROUP BY model
  `);

  const timeseries = await pool.query(`
    SELECT date_trunc('minute', created_at) AS bucket, COUNT(*) AS requests
    FROM inference_logs WHERE created_at > ${since}
    GROUP BY bucket ORDER BY bucket
  `);

  const recent = await pool.query(`
    SELECT request_id, status, model, latency_ms, total_tokens, created_at
    FROM inference_logs ORDER BY created_at DESC LIMIT 20
  `);

  res.json({
    overall: overall.rows[0],
    byModel: byModel.rows,
    timeseries: timeseries.rows,
    recent: recent.rows,
  });
});

app.get('/health', (req, res) => res.json({ ok: true }));

redis.connect().then(() => {
  app.listen(port, () => {
    console.log(`app runs on http://localhost:${port}`);
  });

  if (process.env.RUN_WORKER_INLINE === 'true') {
    const { fork } = require('child_process');
    const w = fork(path.join(__dirname, 'worker.js'), { stdio: 'inherit' });
    w.on('exit', (code) => console.log('worker exited', code));
  }
});
