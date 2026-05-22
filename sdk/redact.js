const PATTERNS = [
  { re: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, tag: '[EMAIL]' },
  { re: /\b(?:\+?\d{1,3}[\s-]?)?\(?\d{3}\)?[\s-]?\d{3}[\s-]?\d{4}\b/g, tag: '[PHONE]' },
  { re: /\b(?:\d[ -]*?){13,16}\b/g, tag: '[CARD]' },
  { re: /\b\d{3}-\d{2}-\d{4}\b/g, tag: '[SSN]' },
  { re: /\b(sk-|AIza|ghp_)[A-Za-z0-9_-]{20,}\b/g, tag: '[API_KEY]' },
];

function redact(text) {
  if (!text || typeof text !== 'string') return text;
  let out = text;
  for (const { re, tag } of PATTERNS) out = out.replace(re, tag);
  return out;
}

module.exports = { redact };
