import path from 'node:path';
import { createApp } from '../server/app';
import { Environments } from '../server/environments';
import { PhoneRelay } from '../server/phoneRelay';
import { mockWorlds } from '../tests/fixtures/environment';
import { mockProviders } from '../tests/fixtures/providers';

// Benchmark-only server: isolated storage and fixtures, with no paid provider calls.
const dataDir = process.env.PERF_DATA_DIR;
if (!dataDir || !path.isAbsolute(dataDir)) throw new Error('The benchmark parent must provide an absolute PERF_DATA_DIR.');
const phone = new PhoneRelay(); await phone.listen(Number(process.env.TEST_PHONE_PORT), '127.0.0.1');
const worlds = mockWorlds(), { app, store } = await createApp({ dataDir, providers: mockProviders, worlds, phone });
const environments = new Environments(store, worlds);
await environments.create('performance-environment', 'performance-project', { name: 'Synthetic Gaussian wall', prompt: 'Blue wall fixture', quality: 'draft' });
const job = await environments.refresh('performance-environment');
if (job.status !== 'completed' || !job.environment) throw new Error(job.error || 'Could not prepare the Gaussian benchmark fixture.');
app.get('/__performance/environment', (_req, res) => res.json({ environment: job.environment, splats: 357 }));
app.listen(Number(process.env.TEST_API_PORT), '127.0.0.1', () => console.log('Benchmark-only studio server (isolated mock providers)'));
