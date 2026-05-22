const { createClient } = require('redis');

const redis = createClient({ url: process.env.REDIS_URL || 'redis://localhost:6379' });
redis.on('error', (e) => console.error('redis error:', e.message));

const STREAM = 'inference_logs';

module.exports = { redis, STREAM };
