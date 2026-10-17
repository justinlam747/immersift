import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../server/app';
import { mockWorlds } from '../fixtures/environment';
import { mockProviders } from '../fixtures/providers';
import { referenceCity } from '../fixtures/referenceScene';
import { PhoneRelay } from '../../server/phoneRelay';
import type { Response } from 'express';
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'composition-browser-test-'));
const phone = new PhoneRelay(); await phone.listen(Number(process.env.TEST_PHONE_PORT || 3004), '127.0.0.1');
const phoneRoutes = phone.routes.bind(phone);
phone.routes = app => {
  const streams = new Map<string, Set<Response>>();
  app.get('/api/phone/:id/events', (req, res, next) => {
    const viewers = streams.get(req.params.id) ?? new Set<Response>(); streams.set(req.params.id, viewers);
    viewers.add(res); req.on('close', () => { viewers.delete(res); if (!viewers.size) streams.delete(req.params.id); }); next();
  });
  // Drop only desktop SSE, leaving the paired native socket alive for recovery tests.
  app.post('/api/test/phone/:id/interrupt-stream', (req, res) => {
    streams.get(req.params.id)?.forEach(stream => stream.end()); res.sendStatus(204);
  });
  phoneRoutes(app);
};
const { app } = await createApp({ dataDir, providers: mockProviders, worlds: mockWorlds(), phone, referenceScenePlanner: async () => structuredClone(referenceCity) });
app.listen(Number(process.env.TEST_API_PORT || 3002), '127.0.0.1', () => console.log('TEST ONLY studio server (mock providers, no paid calls)'));
