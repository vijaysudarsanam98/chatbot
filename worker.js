require('dotenv').config();
const pool = require('./db');
const { redis, STREAM } = require('./redis');
const { redact } = require('./sdk/redact');

async function saveLog(log) {
  await pool.query(
    `INSERT INTO inference_logs (
      session_id, request_id, provider, model, status, error,
      latency_ms, prompt_tokens, completion_tokens, total_tokens,
      input_preview, output_preview, metadata, started_at, completed_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [
      log.session_id || null,
      log.request_id || null,
      log.provider,
      log.model,
      log.status,
      log.error ? redact(log.error) : null,
      log.latency_ms ?? null,
      log.prompt_tokens ?? null,
      log.completion_tokens ?? null,
      log.total_tokens ?? null,
      log.input_preview ? redact(log.input_preview) : null,
      log.output_preview ? redact(log.output_preview) : null,
      log.metadata || {},
      log.started_at,
      log.completed_at || null,
    ],
  );
}

async function main() {
  await redis.connect();
  console.log('worker started, reading from', STREAM);

  let lastId = '$';
  while (true) {
    const result = await redis.xRead(
      { key: STREAM, id: lastId },
      { BLOCK: 5000, COUNT: 50 },
    );
    if (!result) continue;

    for (const entry of result[0].messages) {
      try {
        const log = JSON.parse(entry.message.payload);
        await saveLog(log);
        console.log('saved log', entry.id, log.status);
      } catch (err) {
        console.error('worker error:', err.message);
      }
      lastId = entry.id;
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
