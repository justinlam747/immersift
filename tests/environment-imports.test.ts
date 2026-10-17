import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import request from 'supertest';
import { createApp } from '../server/app';
import { inspectEnvironmentImport, importEnvironment } from '../server/environmentImports';
import { FileStore } from '../server/storage';
import { MAX_ENVIRONMENT_IMPORT_BYTES, MAX_ENVIRONMENT_SPLATS } from '../src/core/environment';
import { makeProject } from '../src/core/project';
import { gaussianPlyFields, gaussianPlyFixture, importedSpzFixture, rawSplatFixture } from './fixtures/environmentImport';
import { mockWorlds } from './fixtures/environment';
import { mockProviders } from './fixtures/providers';

const dirs: string[] = [];
async function store() { const dir = await mkdtemp(path.join(os.tmpdir(), 'environment-import-')); dirs.push(dir); const store = new FileStore(dir); await store.init(); return store; }
afterEach(async () => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const formats = [
  ['spz', importedSpzFixture, 'application/x-spz'],
  ['ply', gaussianPlyFixture, 'application/x-ply'],
  ['splat', rawSplatFixture, 'application/x-splat'],
] as const;

describe('local environment imports', () => {
  it.each(formats)('imports %s offline, preserves the file and saves/reopens the environment', async (format, fixture, mimeType) => {
    const fs = await store(), worlds = mockWorlds();
    const providerCalls = Object.keys(worlds).map(key => vi.spyOn(worlds, key as keyof typeof worlds));
    const fetch = vi.fn(() => { throw new Error('Network is unavailable'); }); vi.stubGlobal('fetch', fetch); vi.stubEnv('WORLDLABS_API_KEY', '');
    const { app } = await createApp({ dataDir: fs.root, providers: mockProviders, worlds }), bytes = fixture();
    const response = await request(app).post(`/api/environment-imports?filename=${encodeURIComponent(`Studio.${format.toUpperCase()}`)}`).set('Content-Type', 'application/octet-stream').send(bytes).expect(201);
    const environment = response.body;
    expect(environment).toMatchObject({ format, name: 'Studio', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, metricScale: 1, groundOffset: 0,
      provenance: { name: 'Studio', prompt: '', quality: 'standard', model: 'worldlabs-import', source: 'imported', filename: `Studio.${format}` } });
    expect(environment.provenance.worldId).toBeUndefined();
    expect(await fs.requireAsset(environment.assetId, 'environment')).toMatchObject({ mimeType, size: bytes.length });
    expect(await readFile(fs.file('assets', environment.assetId, 'bin'))).toEqual(bytes);
    expect(await fs.list('projects')).toEqual([]); expect(await fs.list('environments')).toEqual([]);
    const project = { ...makeProject(), environment };
    await request(app).put(`/api/projects/${project.id}`).send(project).expect(200);
    const reopened = await createApp({ dataDir: fs.root, providers: mockProviders, worlds });
    expect((await request(reopened.app).get(`/api/projects/${project.id}`).expect(200)).body.environment).toEqual(environment);
    const file = await request(reopened.app).get(`/api/assets/${environment.assetId}/file?download=1`).expect(200);
    expect(file.headers['content-type']).toContain(mimeType); expect(file.headers['content-disposition']).toMatch(new RegExp(`\\.${format}"$`));
    expect(fetch).not.toHaveBeenCalled(); providerCalls.forEach(spy => expect(spy).not.toHaveBeenCalled());
  });

  it('keeps one content-addressed SPZ asset and gives existing generated files the correct download extension', async () => {
    const fs = await store(), bytes = importedSpzFixture(), generated = await fs.asset(bytes, 'application/octet-stream', 'environment');
    const environment = await importEnvironment(fs, bytes, 'Same world.spz');
    expect(environment.assetId).toBe(generated.id); expect(await fs.list('assets')).toHaveLength(1);
    expect((await fs.requireAsset(environment.assetId)).mimeType).toBe('application/x-spz');
  });

  it('uses bounded, sanitized basename metadata', () => {
    const imported = inspectEnvironmentImport(rawSplatFixture(1), `C:\\export\\${'A'.repeat(300)}\u0000.SPLAT`);
    expect(imported.name).toHaveLength(120); expect(imported.filename).toHaveLength(246);
    expect(imported.filename).not.toContain('\\'); expect(imported.filename).not.toContain('\u0000');
    expect(inspectEnvironmentImport(rawSplatFixture(1), '.splat').name).toBe('Imported environment');
  });

  it.each([
    [Buffer.alloc(0), 'world.spz'], [Buffer.from('not a splat'), 'world.spz'],
    [rawSplatFixture(1), 'world.zip'], [importedSpzFixture(), 'world.ply'], [gaussianPlyFixture(), 'world.spz'],
    [importedSpzFixture({ flags: 0x80 }), 'world.spz'],
    [rawSplatFixture(1), undefined], [rawSplatFixture(1), ['world.splat']],
  ])('rejects an empty, misnamed or unsupported file before storing it', async (bytes, filename) => {
    const fs = await store(); await expect(importEnvironment(fs, bytes as Buffer, filename)).rejects.toMatchObject({ status: 400, code: 'INVALID_ENVIRONMENT_IMPORT' });
    expect(await fs.list('assets')).toEqual([]);
  });

  it('rejects SPZ truncation, corrupt gzip, incompatible headers and mismatched counts', () => {
    const original = importedSpzFixture(), data = gunzipSync(original);
    const cases = [original.subarray(0, -4), gzipSync(data.subarray(0, -1)), gzipSync(Buffer.concat([data, Buffer.alloc(1)])),
      importedSpzFixture({ count: 2, payloadCount: 1 }), importedSpzFixture({ count: 0 }), importedSpzFixture({ version: 4 }),
      importedSpzFixture({ shDegree: 4 }), importedSpzFixture({ fractionalBits: 32 }), importedSpzFixture({ flags: 2 })];
    const corrupted = Buffer.from(original); corrupted[corrupted.length - 8] ^= 1; cases.push(corrupted);
    for (const bytes of cases) expect(() => inspectEnvironmentImport(bytes, 'world.spz')).toThrow();
    expect(inspectEnvironmentImport(importedSpzFixture({ version: 3, shDegree: 3 }), 'world.spz').format).toBe('spz');
    expect(inspectEnvironmentImport(importedSpzFixture({ flags: 1 }), 'world.spz').format).toBe('spz');
    for (const flags of [0x80, 0x81]) expect(() => inspectEnvironmentImport(importedSpzFixture({ flags }), 'world.spz')).toThrow('level-of-detail files are not supported');
  });

  it('rejects meshes, ordinary point clouds and unsupported PLY encodings', () => {
    const pointCloud = gaussianPlyFixture({ fields: ['x', 'y', 'z', 'red', 'green', 'blue'], count: 1 });
    const mesh = Buffer.from('ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n');
    const duplicate = Buffer.from(gaussianPlyFixture({ count: 1 }).toString('latin1').replace('property float x\n', 'property float x\nproperty float x\n'), 'latin1');
    for (const bytes of [pointCloud, mesh, duplicate, gaussianPlyFixture({ fields: gaussianPlyFields.filter(field => field !== 'opacity'), count: 1 }),
      gaussianPlyFixture({ format: 'ascii', count: 1 }), gaussianPlyFixture({ format: 'binary_big_endian', count: 1 }),
      gaussianPlyFixture({ fields: [...gaussianPlyFields, 'f_rest_0'], count: 1 })]) expect(() => inspectEnvironmentImport(bytes, 'world.ply')).toThrow();
  });

  it('rejects corrupt or truncated Gaussian PLY vertices', () => {
    const valid = gaussianPlyFixture({ count: 1 });
    for (const bytes of [valid.subarray(0, -1), Buffer.concat([valid, Buffer.alloc(1)]),
      gaussianPlyFixture({ count: 2, payloadCount: 1 }), gaussianPlyFixture({ count: 1, values: { x: NaN } }),
      gaussianPlyFixture({ count: 1, values: { f_dc_0: Infinity } }), gaussianPlyFixture({ count: 1, values: { scale_1: 1000 } }),
      gaussianPlyFixture({ count: 1, values: { scale_1: -1000 } }), gaussianPlyFixture({ count: 1, values: { rot_0: 0 } }),
      gaussianPlyFixture({ count: 1, values: { rot_0: 1e30 } })]) expect(() => inspectEnvironmentImport(bytes, 'world.ply')).toThrow();
  });

  it('rejects invalid raw .splat records', () => {
    const nan = rawSplatFixture(1); nan.writeFloatLE(NaN, 0);
    const negativeScale = rawSplatFixture(1); negativeScale.writeFloatLE(-1, 12);
    const zeroScale = rawSplatFixture(1); zeroScale.writeFloatLE(0, 16);
    const rotation = rawSplatFixture(1); rotation.fill(128, 28, 32);
    for (const bytes of [nan, negativeScale, zeroScale, rotation, rawSplatFixture(1).subarray(0, -1)]) expect(() => inspectEnvironmentImport(bytes, 'world.splat')).toThrow();
  });

  it('checks splat counts and upload bytes before accepting the file', () => {
    expect(() => inspectEnvironmentImport(importedSpzFixture({ count: MAX_ENVIRONMENT_SPLATS + 1, payloadCount: 0 }), 'world.spz')).toThrow('2 million');
    expect(() => inspectEnvironmentImport(gaussianPlyFixture({ count: MAX_ENVIRONMENT_SPLATS + 1, payloadCount: 0 }), 'world.ply')).toThrow('2 million');
    expect(() => inspectEnvironmentImport({ length: MAX_ENVIRONMENT_IMPORT_BYTES + 1 } as Buffer, 'world.splat')).toThrow('512 MB');
    expect(() => inspectEnvironmentImport(rawSplatFixture(MAX_ENVIRONMENT_SPLATS + 1), 'world.splat')).toThrow('2 million');
    expect(inspectEnvironmentImport(rawSplatFixture(MAX_ENVIRONMENT_SPLATS), 'world.splat').format).toBe('splat');
  });

  it('reports binary upload and size-limit errors through the API', async () => {
    const fs = await store(), { app } = await createApp({ dataDir: fs.root, providers: mockProviders, worlds: mockWorlds() });
    await request(app).post('/api/environment-imports?filename=world.splat').send({ wrong: 'body' }).expect(400);
    const invalid = await request(app).post('/api/environment-imports?filename=world.splat').set('Content-Type', 'application/octet-stream').send(Buffer.from('truncated')).expect(400);
    expect(invalid.body.error.code).toBe('INVALID_ENVIRONMENT_IMPORT');
    const oversized = await request(app).post('/api/environment-imports?filename=world.splat').set('Content-Type', 'application/octet-stream')
      .set('Content-Length', String(MAX_ENVIRONMENT_IMPORT_BYTES + 1)).send(Buffer.from('small')).expect(413);
    expect(oversized.body.error.code).toBe('TOO_LARGE'); expect(await fs.list('assets')).toEqual([]);
  });
});
