import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';

describe('foundation endpoints', () => {
  it('returns the exact health contract', async () => {
    const response = await request(app).get('/api/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('reports unavailable database and disabled Redis readiness without a database connection', async () => {
    const response = await request(app).get('/api/ready');
    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      database: 'unavailable',
      redis: 'disabled',
      redisLatencyMs: null,
      pubsub: 'disabled',
    });
  });

  it('returns a JSON not-found response', async () => {
    const response = await request(app).get('/api/unknown');
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: 'Not found' });
  });
});
