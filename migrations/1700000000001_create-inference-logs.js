exports.up = (pgm) => {
  pgm.createTable('inference_logs', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    session_id: {
      type: 'uuid',
      references: '"sessions"(id)',
      onDelete: 'SET NULL',
    },
    request_id: { type: 'text' },
    provider: { type: 'text', notNull: true },
    model: { type: 'text', notNull: true },
    status: { type: 'text', notNull: true },
    error: { type: 'text' },
    latency_ms: { type: 'integer' },
    prompt_tokens: { type: 'integer' },
    completion_tokens: { type: 'integer' },
    total_tokens: { type: 'integer' },
    input_preview: { type: 'text' },
    output_preview: { type: 'text' },
    metadata: { type: 'jsonb', notNull: true, default: '{}' },
    started_at: { type: 'timestamptz', notNull: true },
    completed_at: { type: 'timestamptz' },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });

  pgm.createIndex('inference_logs', 'session_id');
  pgm.createIndex('inference_logs', 'created_at');
  pgm.createIndex('inference_logs', ['provider', 'model']);
};

exports.down = (pgm) => {
  pgm.dropTable('inference_logs');
};
