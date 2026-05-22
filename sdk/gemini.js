const { GoogleGenerativeAI } = require('@google/generative-ai');
const { randomUUID } = require('crypto');
const { redact } = require('./redact');

const PROVIDER = 'google';
const PREVIEW_LEN = 500;

function makePreview(text) {
  if (!text) return null;
  const safe = redact(text);
  return safe.length > PREVIEW_LEN ? safe.slice(0, PREVIEW_LEN) + '…' : safe;
}

function toGeminiHistory(history) {
  return history.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));
}

function buildInputText(history, userMessage) {
  const lines = history.map((m) => `${m.role}: ${m.content}`);
  lines.push(`user: ${userMessage}`);
  return lines.join('\n');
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

class GeminiClient {
  constructor({ apiKey, model, ingestUrl }) {
    if (!apiKey) throw new Error('GEMINI_API_KEY missing');
    this.genAI = new GoogleGenerativeAI(apiKey);
    this.model = model || 'gemini-2.5-flash-lite';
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
      const model = this.genAI.getGenerativeModel({ model: this.model });
      const chat = model.startChat({ history: toGeminiHistory(history) });
      const result = await chat.sendMessage(userMessage);
      const text = result.response.text();
      const usage = result.response.usageMetadata || {};

      sendLog(this.ingestUrl, {
        ...log,
        status: 'success',
        latency_ms: Date.now() - startMs,
        prompt_tokens: usage.promptTokenCount ?? null,
        completion_tokens: usage.candidatesTokenCount ?? null,
        total_tokens: usage.totalTokenCount ?? null,
        output_preview: makePreview(text),
        completed_at: new Date().toISOString(),
      });

      return { text, requestId: log.request_id, latencyMs: Date.now() - startMs };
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
      const model = this.genAI.getGenerativeModel({ model: this.model });
      const chat = model.startChat({ history: toGeminiHistory(history) });
      const result = await chat.sendMessageStream(userMessage);

      for await (const chunk of result.stream) {
        if (signal?.aborted) throw new Error('aborted');
        const piece = chunk.text();
        if (piece) {
          fullText += piece;
          onDelta?.(piece);
        }
      }

      const final = await result.response;
      const usage = final.usageMetadata || {};
      const latencyMs = Date.now() - startMs;

      sendLog(this.ingestUrl, {
        ...log,
        status: 'success',
        latency_ms: latencyMs,
        prompt_tokens: usage.promptTokenCount ?? null,
        completion_tokens: usage.candidatesTokenCount ?? null,
        total_tokens: usage.totalTokenCount ?? null,
        output_preview: makePreview(fullText),
        completed_at: new Date().toISOString(),
        metadata: { streamed: true },
      });

      return { text: fullText, requestId: log.request_id, latencyMs };
    } catch (err) {
      const cancelled = err.message === 'aborted' || signal?.aborted;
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

module.exports = { GeminiClient };
