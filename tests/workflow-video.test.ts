import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, open, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ffmpeg from 'ffmpeg-static';
import request from 'supertest';
import { createApp } from '../server/app';
import { mockProviders, referencePng } from './fixtures/providers';
import type { Asset } from '../src/core/api';

const execute = promisify(execFile);
describe('workflow video assembly', () => {
  let context: Awaited<ReturnType<typeof createApp>>, directory: string;
  let first: Asset, second: Asset, firstBytes: Buffer, secondBytes: Buffer;
  beforeAll(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'immersift-workflow-video-'));
    context = await createApp({ dataDir: directory, providers: mockProviders });
    const red = path.join(directory, 'red.mp4'), blue = path.join(directory, 'blue.mp4');
    await execute(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x48:r=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', red], { timeout: 30000, windowsHide: true });
    await execute(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=48x64:r=30',
      '-t', '3', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', blue], { timeout: 30000, windowsHide: true });
    firstBytes = await readFile(red); secondBytes = await readFile(blue);
    // Provider outputs do not necessarily have duration or dimensions stored.
    first = await context.store.asset(firstBytes, 'video/mp4', 'guide');
    second = await context.store.asset(secondBytes, 'video/mp4', 'output');
  }, 30000);
  afterAll(async () => {
    const resolved = path.resolve(directory);
    if (resolved.startsWith(path.join(os.tmpdir(), 'immersift-workflow-video-'))) await rm(resolved, { recursive: true, force: true });
  });
  const assemble = (assetIds: string[], settings: Record<string, unknown> = {}) => request(context.app).post('/api/workflow/assemble')
    .send({ assetIds, fps: 24, aspectRatio: '9:16', ...settings });
  const pixel = async (id: string, time: number) => {
    const { stdout } = await execute(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-ss', String(time), '-i', context.store.file('assets', id, 'bin'),
      '-vf', 'crop=2:2:iw/2:ih/2', '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { encoding: 'buffer', timeout: 10000, windowsHide: true });
    return [...stdout.subarray(0, 3)];
  };
  it('joins actual video in the requested order, normalizes framing and FPS, and retains source assets', async () => {
    const result = await assemble([second.id, first.id]).expect(201);
    expect(result.body).toMatchObject({ role: 'output', mimeType: 'video/mp4', duration: 5, width: 720, height: 1280 });
    const early = await pixel(result.body.id, .5), late = await pixel(result.body.id, 3.5);
    expect(early[2]).toBeGreaterThan(200); expect(early[0]).toBeLessThan(20);
    expect(late[0]).toBeGreaterThan(200); expect(late[2]).toBeLessThan(20);
    let probe = '';
    try { await execute(ffmpeg!, ['-hide_banner', '-i', context.store.file('assets', result.body.id, 'bin')], { windowsHide: true, timeout: 10000 }); }
    catch (error) { probe = String((error as { stderr?: string }).stderr ?? ''); }
    expect(probe).toMatch(/720x1280[^\r\n]*24 fps/); expect(probe).not.toContain('Audio:');
    const download = await request(context.app).get(`/api/assets/${result.body.id}/file?download=1`).expect(200);
    expect(download.headers['content-disposition']).toContain('attachment');
    expect(download.body.toString('ascii', 4, 8)).toBe('ftyp');
    expect(await readFile(context.store.file('assets', first.id, 'bin'))).toEqual(firstBytes);
    expect(await readFile(context.store.file('assets', second.id, 'bin'))).toEqual(secondBytes);
    expect(await readdir(path.join(directory, 'tmp'))).toEqual([]);
  }, 30000);
  it('allows a single clip and intentional repeated clips', async () => {
    const single = await assemble([first.id], { fps: 30, aspectRatio: '16:9' }).expect(201);
    expect(single.body).toMatchObject({ duration: 2, width: 1280, height: 720 });
    const repeated = await assemble([first.id, first.id]).expect(201);
    expect(repeated.body.duration).toBe(4);
  }, 30000);
  it('trims generated padding and exports a decodable WebM with the selected quality', async () => {
    const trimmed = await assemble([second.id], { trimDurations: [1], format: 'webm', quality: 'standard' }).expect(201);
    expect(trimmed.body).toMatchObject({ mimeType: 'video/webm', duration: 1, width: 720, height: 1280 });
    const frame = await pixel(trimmed.body.id, .5);
    expect(frame[2]).toBeGreaterThan(200);
    const rejoined = await assemble([trimmed.body.id, first.id], { format: 'mp4' }).expect(201);
    expect(rejoined.body.duration).toBeCloseTo(3, 2);
    await assemble([first.id], { trimDurations: [3] }).expect(400);
    await assemble([first.id, second.id], { trimDurations: [1] }).expect(400);
  }, 30000);
  it.each([24, 30] as const)('keeps one-frame guides usable when assembling at %i FPS', async fps => {
    const guide = await request(context.app).post(`/api/assets?role=guide&duration=${1 / 30}&fps=${fps}&aspectRatio=16%3A9`)
      .set('Content-Type', 'video/mp4').send(firstBytes).expect(201);
    const result = await assemble([guide.body.id], { fps, aspectRatio: '16:9' }).expect(201);
    expect(result.body.duration).toBeCloseTo(1 / fps, 6);
    expect(result.body.duration).toBeGreaterThanOrEqual(1 / 30);
  }, 30000);
  it('rejects malformed requests, arbitrary locations, and unsupported render settings', async () => {
    for (const assetIds of [[], Array(17).fill(first.id), ['../outside'], ['https://example.com/input.mp4']]) await assemble(assetIds).expect(400);
    await assemble([first.id], { fps: 60 }).expect(400);
    await assemble([first.id], { aspectRatio: '1:1' }).expect(400);
    await assemble([first.id], { outputPath: 'outside.mp4' }).expect(400);
    await request(context.app).post('/api/workflow/assemble').set('Origin', 'https://untrusted.example').send({}).expect(403);
  });
  it('rejects missing assets, wrong asset roles, and corrupt MP4 bytes without saving outputs', async () => {
    await assemble(['missing']).expect(404);
    const image = await context.store.asset(referencePng, 'image/png', 'reference');
    await assemble([image.id]).expect(400);
    const disguised = await context.store.asset(firstBytes, 'video/mp4', 'scene-video');
    await assemble([disguised.id]).expect(400);
    const broken = await context.store.asset(Buffer.from('invalid video bytes'), 'video/mp4', 'output');
    const count = (await context.store.list<Asset>('assets')).length;
    const failed = await assemble([first.id, broken.id]).expect(400);
    expect(failed.body.error.code).toBe('INVALID_WORKFLOW_VIDEO');
    expect((await context.store.list('assets')).length).toBe(count);
    expect(await readdir(path.join(directory, 'tmp'))).toEqual([]);
  });
  it('enforces real file sizes and aggregate duration instead of trusting asset metadata', async () => {
    const longPath = path.join(directory, 'long.mp4');
    await execute(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=16x16:r=1',
      '-t', '31', '-an', '-c:v', 'libx264', longPath], { timeout: 30000, windowsHide: true });
    const long = await context.store.asset(await readFile(longPath), 'video/mp4', 'output', { duration: 1 });
    const tooLong = await assemble([long.id, long.id]).expect(400);
    expect(tooLong.body.error.code).toBe('WORKFLOW_VIDEO_DURATION');
    // A sparse file checks the disk-size guard without allocating a large fixture.
    const large = await context.store.asset(Buffer.from('oversized source'), 'video/mp4', 'output');
    const file = await open(context.store.file('assets', large.id, 'bin'), 'r+');
    try { await file.truncate(100_000_001); } finally { await file.close(); }
    const tooLarge = await assemble([large.id]).expect(400);
    expect(tooLarge.body.error.code).toBe('WORKFLOW_VIDEO_SIZE');
    expect(await readdir(path.join(directory, 'tmp'))).toEqual([]);
  }, 30000);
  it('accepts an exact 60-second join across fractional frame durations', async () => {
    const boundaryPath = path.join(directory, 'boundary.mp4');
    await execute(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=16x16:r=30',
      '-frames:v', '1799', '-an', '-c:v', 'libx264', boundaryPath], { timeout: 30000, windowsHide: true });
    const nearlyFull = await context.store.asset(await readFile(boundaryPath), 'video/mp4', 'output');
    const frame = await request(context.app).post(`/api/assets?role=guide&duration=${1 / 30}&fps=30&aspectRatio=16%3A9`)
      .set('Content-Type', 'video/mp4').send(firstBytes).expect(201);
    const result = await assemble([nearlyFull.id, frame.body.id], { fps: 30, aspectRatio: '16:9' }).expect(201);
    expect(result.body.duration).toBe(60);
  }, 30000);
  it('bounds concurrent assemblies and frees the slot after failure', async () => {
    // Both requests start together; one owns the encoder slot before any disk reads.
    const [left, right] = await Promise.all([assemble([second.id]), assemble([first.id])]);
    expect([left.status, right.status].sort()).toEqual([201, 409]);
    expect([left, right].find(result => result.status === 409)!.body.error.code).toBe('WORKFLOW_VIDEO_BUSY');
    await assemble(['missing']).expect(404);
    await assemble([first.id]).expect(201);
  }, 30000);
});
