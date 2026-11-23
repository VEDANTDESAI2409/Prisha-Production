import assert from 'node:assert/strict';
import test from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app';
import { mongoConnection } from '../src/db/mongo/connection';

test('HTTP adapters enforce authentication and app creation/health do not connect to MongoDB', async () => {
  assert.equal(mongoConnection.isConnected(), false);
  const app = createApp();

  const protectedRoute = await request(app).get('/api/orders');
  assert.equal(protectedRoute.status, 401);
  assert.deepEqual(protectedRoute.body, { error: 'Authentication required' });

  const health = await request(app).get('/api/system/health');
  assert.equal(health.status, 503);
  assert.equal(health.body.database.ok, false);
  assert.equal(mongoConnection.isConnected(), false);
});
