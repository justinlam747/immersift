import { describe, expect, it } from 'vitest';
import { guideFrameTiming } from '../src/scene/guideFrames';
import { preparedMotion } from '../src/core/preparedMotion';
import { validateAnimation } from '../src/core/clips';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ffmpeg from 'ffmpeg-static';
import request from 'supertest';
import { createApp } from '../server/app';
import { mockProviders } from './fixtures/providers';

describe('MVP reference timing and optional motion', () => {
  it('uses timestamp sampling at both supported frame rates and clamps the last frame', () => {
    expect(guideFrameTiming(24, 5, 24)).toMatchObject({ time: 1, timestamp: 1_000_000 });
    expect(guideFrameTiming(30, 5, 30)).toMatchObject({ time: 1, timestamp: 1_000_000 });
    expect(guideFrameTiming(120, 5.02, 24)).toMatchObject({ time: 5, timestamp: 5_000_000, duration: 20_000 });
  });
  it('creates reusable canonical humanoid animation from bundled clips without a provider', () => {
    const motion = validateAnimation(preparedMotion('walk', 5));
    expect(motion.source).toBe('prepared'); expect(motion.tracks.length).toBe(17);
    expect(motion.tracks.every(track => track.keys.at(-1)!.time === 5)).toBe(true);
    expect(motion.tracks[0].keys[0].value).not.toEqual(motion.tracks[0].keys[15].value);
  });
  it('encodes an uploaded reference as a real portrait 720p MP4 at 24 FPS with its duration preserved', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'immersift-mvp-render-'));
    try {
      const execute = promisify(execFile), fixture = path.join(directory, 'source.mp4');
      await execute(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x48:rate=30',
        '-t', '2', '-an', '-c:v', 'libx264', fixture], { windowsHide: true, timeout: 30000 });
      const { app, store } = await createApp({ dataDir: directory, providers: mockProviders });
      const result = await request(app).post('/api/assets?role=guide&duration=2&fps=24&aspectRatio=9%3A16')
        .set('Content-Type', 'video/mp4').send(await readFile(fixture)).expect(201);
      expect(result.body).toMatchObject({ mimeType: 'video/mp4', role: 'guide', duration: 2, width: 720, height: 1280 });
      let probe = '';
      try { await execute(ffmpeg!, ['-hide_banner', '-i', store.file('assets', result.body.id, 'bin')], { windowsHide: true, timeout: 10000 }); }
      catch (error) { probe = String((error as { stderr?: string }).stderr ?? ''); }
      expect(probe).toMatch(/720x1280[^\r\n]*24 fps/);
      expect(probe).toContain('Duration: 00:00:02.00');
      const fullHd = await request(app).post('/api/assets?role=guide&duration=2&fps=24&aspectRatio=9%3A16&resolution=1080p')
        .set('Content-Type', 'video/mp4').send(await readFile(fixture)).expect(201);
      expect(fullHd.body).toMatchObject({ width: 1080, height: 1920, duration: 2 });
      let fullHdProbe = '';
      try { await execute(ffmpeg!, ['-hide_banner', '-i', store.file('assets', fullHd.body.id, 'bin')], { windowsHide: true, timeout: 10000 }); }
      catch (error) { fullHdProbe = String((error as { stderr?: string }).stderr ?? ''); }
      expect(fullHdProbe).toMatch(/1080x1920[^\r\n]*24 fps/);
      await request(app).post('/api/assets?role=guide&duration=2&resolution=4k')
        .set('Content-Type', 'video/mp4').send(await readFile(fixture)).expect(400);
      const bytes = await readFile(store.file('assets', result.body.id, 'bin'));
      expect(bytes.toString('ascii', 4, 8)).toBe('ftyp');
      await request(app).post('/api/assets?role=guide&duration=2&fps=25&aspectRatio=9%3A16')
        .set('Content-Type', 'video/mp4').send(await readFile(fixture)).expect(400);
    } finally { const resolved = path.resolve(directory); if (resolved.startsWith(path.join(os.tmpdir(), 'immersift-mvp-render-'))) await rm(resolved, { recursive: true, force: true }); }
  }, 30000);
});
