import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { z } from 'zod';
import { createFalClient, ApiError } from '@fal-ai/client';
import type { CharacterStage } from '../src/core/characterGeneration';
import { MAX_MODEL_BYTES } from '../src/core/modelAsset';
import { prepareMeshyCharacter, prepareTripoCharacter } from './characterModels';
import { AppError } from './storage';

export const CHARACTER_MODELS = { generate: 'tripo3d/h3.1/text-to-3d', rig: 'fal-ai/meshy/rigging' } as const;
const taskId = z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/);
const file = z.object({ url: z.string().url() }).nullish();
const generation = z.object({ model_mesh: file, model_urls: z.object({ glb: file, pbr_model: file }).optional() });
const rigged = z.object({ rigged_character_glb: file });
export interface CharacterTask {
  status: 'queued' | 'running' | 'success' | 'failed';
  modelUrl?: string;
}
export interface CharacterProvider {
  prepareRig(modelUrl: string): Promise<string>;
  submit(stage: CharacterStage, input: string): Promise<string>;
  poll(stage: CharacterStage, id: string): Promise<CharacterTask>;
  download(url: string): Promise<Buffer>;
}
export function falCharacterProvider(): CharacterProvider {
  const fal = createFalClient({ credentials: process.env.FAL_KEY, retry: { maxRetries: 0 }, fetch: (input, init) => fetch(input, { ...init, redirect: 'error', signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000) }) });
  const configured = () => { if (!process.env.FAL_KEY) throw new AppError(503, 'FAL_NOT_CONFIGURED', 'Add FAL_KEY to the server .env file and restart the server.'); };
  return {
    async prepareRig(modelUrl) {
      configured();
      const bytes = prepareTripoCharacter(await downloadCharacter(modelUrl));
      return fal.storage.upload(new File([new Uint8Array(bytes)], 'character.glb', { type: 'model/gltf-binary' }));
    },
    async submit(stage, input) {
      configured();
      const body = stage === 'generate' ? {
        prompt: `One full-body humanoid character, standing in a symmetrical T-pose, arms straight out, legs separated, fingers visible. No base, props or background. Textured character: ${input}`,
        texture: true, pbr: true, face_limit: 30000, texture_quality: 'standard', geometry_quality: 'standard', quad: false,
      } : { model_url: z.string().url().parse(input), height_meters: 1.7, enable_animation: false };
      // The SDK's queue.submit overrides client retry settings. A paid POST must
      // be sent exactly once; an uncertain response requires manual recovery.
      const response = await fetch(`https://queue.fal.run/${CHARACTER_MODELS[stage]}`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
        headers: { Authorization: `Key ${process.env.FAL_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new AppError(502, 'CHARACTER_SUBMISSION_FAILED', `fal returned HTTP ${response.status}. Check your fal key, balance and request history before generating again.`);
      }
      return z.object({ request_id: taskId }).parse(await response.json()).request_id;
    },
    async poll(stage, id) {
      configured(); taskId.parse(id);
      const model = CHARACTER_MODELS[stage];
      try {
        const status = await fal.queue.status(model, { requestId: id, logs: false });
        if (status.status !== 'COMPLETED') return { status: status.status === 'IN_QUEUE' ? 'queued' : 'running' };
        const result = await fal.queue.result(model, { requestId: id });
        const output = stage === 'generate' ? generation.parse(result.data) : undefined;
        const modelUrl = output ? (output.model_urls?.glb ?? output.model_urls?.pbr_model ?? output.model_mesh)?.url : rigged.parse(result.data).rigged_character_glb?.url;
        if (!modelUrl) throw new AppError(502, 'NO_CHARACTER_MODEL', `fal returned no ${stage === 'rig' ? 'rigged ' : ''}GLB character.`);
        return { status: 'success', modelUrl };
      } catch (error) {
        if (error instanceof ApiError && error.status === 422) return { status: 'failed' };
        throw error;
      }
    },
    download: async url => prepareMeshyCharacter(await downloadCharacter(url)),
  };
}

// Provider output may use fal's CDN or object storage. Allow public HTTPS
// downloads, never attach API credentials, and validate every redirect target.
const privateNetworks = new BlockList(), privateIPv6 = new BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) privateNetworks.addSubnet(address, prefix);
for (const [address, prefix] of [['::', 96], ['::ffff:0:0', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) privateIPv6.addSubnet(address, prefix, 'ipv6');
export async function downloadCharacter(url: string) {
  for (let redirect = 0; redirect < 5; redirect++) {
    const target = new URL(url), host = target.hostname.replace(/^\[|\]$/g, '');
    if (target.protocol !== 'https:' || target.username || target.password || target.port && target.port !== '443') throw new AppError(502, 'INVALID_CHARACTER_URL', 'fal returned an unsupported download location.');
    const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
    if (!addresses.length || addresses.some(item => item.family === 6 ? privateIPv6.check(item.address, 'ipv6') : privateNetworks.check(item.address, 'ipv4'))) throw new AppError(502, 'INVALID_CHARACTER_URL', 'fal returned a non-public download location.');
    const response = await fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(120_000) });
    if (response.status >= 300 && response.status < 400 && response.headers.get('location')) { await response.body?.cancel(); url = new URL(response.headers.get('location')!, target).href; continue; }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new AppError(502, 'CHARACTER_DOWNLOAD_FAILED', 'The generated character could not be downloaded.');
    }
    const reader = response.body.getReader(), chunks: Buffer[] = []; let size = 0;
    try {
      while (true) { const { value, done } = await reader.read(); if (done) break; size += value.length; if (size > MAX_MODEL_BYTES) throw new AppError(502, 'CHARACTER_TOO_LARGE', 'The character exceeds the 50 MB limit.'); chunks.push(Buffer.from(value)); }
    } finally { await reader.cancel(); }
    return Buffer.concat(chunks);
  }
  throw new AppError(502, 'CHARACTER_DOWNLOAD_FAILED', 'Too many character download redirects.');
}
