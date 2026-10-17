import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createApp } from '../server/app';
import { mockProviders } from './fixtures/providers';

it('allows a full-minute guide sized above 50 MB while keeping image uploads bounded', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'composition-guide-limit-'));
  try {
    const { app } = await createApp({ dataDir, providers: mockProviders });
    const bytes = Buffer.alloc(53 * 1024 * 1024);
    // An invalid duration reaches guide validation only after the larger body is accepted.
    const guide = await request(app).post('/api/assets?role=guide&duration=61').set('Content-Type', 'video/webm').send(bytes);
    expect(guide.status).toBe(400); expect(guide.body.error.code).toBe('INVALID_DURATION');
    const image = await request(app).post('/api/assets?role=reference').set('Content-Type', 'image/png').send(bytes);
    expect(image.status).toBe(413); expect(image.body.error.code).toBe('TOO_LARGE');
  } finally { await rm(dataDir, { recursive: true, force: true }); }
}, 15000);
