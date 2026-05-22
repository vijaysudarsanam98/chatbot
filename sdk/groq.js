const { randomUUID } = require('crypto');
const { redact } = require('./redact');

const PROVIDER = 'groq';
const PREVIEW_LEN = 500;
const URL = 'https://api.groq.com/openai/v1/chat/completions';

function makePreview(text) {
  if (!text) return null;
  const safe = redact(text);
  return safe.length > PREVIEW_LEN ? safe.slice(0, PREVIEW_LEN) + '…' : safe;
}

function toMessages(history, userMessage) {
  return [
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: userMessage },
  ];
}

function buildInputText(history, userMessage) {
  return [...history.map((m) => `${m.role}: ${m.content}`), `user: ${userMessage}`].join('\n');
}

async function sendLog(ingestUrl, log) {
  if (!ingestUrl) return;
  try {
    await fetch(ingestUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(log),
    });
  } catch (err) {
    console.error('[sdk] ingest failed:', err.message);
  }
}

class GroqClient {
  constructor({ apiKey, model, ingestUrl }) {
    if (!apiKey) throw new Error('GROQ_API_KEY missing');
    this.apiKey = apiKey;
    this.model = model || 'llama-3.1-8b-instant';
    this.ingestUrl = ingestUrl;
  }

  _startLog({ sessionId, history, userMessage }) {
    return {
      request_id: randomUUID(),
      session_id: sessionId,
      provider: PROVIDER,
      model: this.model,
      started_at: new Date().toISOString(),
      input_preview: makePreview(buildInputText(history, userMessage)),
    };
  }

  async chat({ sessionId, history, userMessage }) {
    const log = this._startLog({ sessionId, history, userMessage });
    const startMs = Date.now();

    try {
      const res = await fetch(URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages: toMessages(history, userMessage),
        }),
      });
      if (!res.ok) throw new Error(`Groq ${res.status}: ${await res.text()}`);
      const data = await res.json();
      const text = data.choices?.[0]?.message?.content ?? '';
      const usage = data.usage || {};
      const latencyMs = Date.now() - startMs;

      sendLog(this.ingestUrl, {
        ...log,
        status: 'success',
        latency_ms: latencyMs,
        prompt_tokens: usage.prompt_tokens ?? null,
        completion_tokens: usage.completion_tokens ?? null,
        total_tokens: usage.total_tokens ?? null,
        output_preview: makePreview(text),
        completed_at: new Date().toISOString(),
      });

      return { text, requestId: log.request_id, latencyMs };
    } catch (err) {
      sendLog(this.ingestUrl, {
        ...log,
        status: 'error',
        error: err.message,
        latency_ms: Date.now() - startMs,
        completed_at: new Date().toISOString(),
      });
      throw err;
    }
  }

  async stream({ sessionId, history, userMessage, signal, onDelta }) {
    const log = this._startLog({ sessionId, history, userMessage });
    const startMs = Date.now();
    let fullText = '';

    try {
      const res = await fetch(URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages: toMessages(history, userMessage),
          stream: true,
        }),
        signal,
      });
      if (!res.ok) throw new Error(`Groq ${res.status}: ${await res.text()}`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let usage = {};

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const payload = line.slice(6).trim();
          if (payload === '[DONE]') continue;
          try {
            const j = JSON.parse(payload);
            const delta = j.choices?.[0]?.delta?.content;
            if (delta) { fullText += delta; onDelta?.(delta); }
            if (j.x_groq?.usage) usage = j.x_groq.usage;
            if (j.usage) usage = j.usage;
          } catch { /* ignore */ }
        }
      }

      const latencyMs = Date.now() - startMs;
      sendLog(this.ingestUrl, {
        ...log,
        status: 'success',
        latency_ms: latencyMs,
        prompt_tokens: usage.prompt_tokens ?? null,
        completion_tokens: usage.completion_tokens ?? null,
        total_tokens: usage.total_tokens ?? null,
        output_preview: makePreview(fullText),
        completed_at: new Date().toISOString(),
        metadata: { streamed: true },
      });

      return { text: fullText, requestId: log.request_id, latencyMs };
    } catch (err) {
      const cancelled = err.name === 'AbortError' || signal?.aborted;
      sendLog(this.ingestUrl, {
        ...log,
        status: cancelled ? 'cancelled' : 'error',
        error: cancelled ? null : err.message,
        latency_ms: Date.now() - startMs,
        output_preview: fullText ? makePreview(fullText) : null,
        completed_at: new Date().toISOString(),
        metadata: { streamed: true, cancelled },
      });
      return { cancelled, error: cancelled ? null : err.message, partial: fullText };
    }
  }
}

module.exports = { GroqClient };
