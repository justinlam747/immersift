import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { z } from 'zod';
import type { CharacterStage } from '../src/core/characterGeneration';
import { MAX_MODEL_BYTES } from '../src/core/modelAsset';
import { AppError } from './storage';

const API = 'https://openapi.tripo3d.ai/v3';
const taskId = z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/);
const taskSchema = z.object({
  task_id: taskId, status: z.enum(['queued', 'running', 'success', 'failed', 'cancelled']),
  progress: z.number().min(0).max(100).optional(),
  output: z.object({ model_url: z.string().url().optional(), riggable: z.boolean().optional(), rig_type: z.string().optional() }).optional(),
});
export type TripoTask = z.infer<typeof taskSchema>;
export interface TripoProvider {
  submit(stage: CharacterStage, input: string): Promise<string>;
  poll(id: string): Promise<TripoTask>;
  download(url: string): Promise<Buffer>;
}
export function tripoProvider(): TripoProvider {
  async function request(endpoint: string, body?: unknown): Promise<unknown> {
    const key = process.env.TRIPO_API_KEY;
    if (!key) throw new AppError(503, 'TRIPO_NOT_CONFIGURED', 'Add TRIPO_API_KEY to the server .env file and restart the server.');
    const response = await fetch(`${API}${endpoint}`, {
      method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(60_000), redirect: 'error',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const hint = response.status === 401 || response.status === 403 ? 'Check your Tripo API key and access.' : response.status === 402 ? 'Check your Tripo credit balance.' : response.status === 429 ? 'Tripo is busy; try again later.' : 'Check the Tripo console for the task status.';
      throw new AppError(502, 'TRIPO_REQUEST_FAILED', `Tripo returned HTTP ${response.status}. ${hint}`);
    }
    const result = z.object({ code: z.number(), data: z.unknown().optional() }).parse(await response.json());
    if (result.code !== 0) throw new AppError(502, 'TRIPO_REQUEST_FAILED', 'Tripo rejected the request. Check the API key, credits and task status in the Tripo console.');
    return result.data;
  }
  return {
    async submit(stage, input) {
      const endpoint = stage === 'generate' ? '/generation/text-to-model' : stage === 'check' ? '/animations/rig-check' : '/animations/rig';
      const body = stage === 'generate' ? {
        prompt: `One full-body humanoid character, standing in a symmetrical T-pose, arms straight out, legs separated, fingers visible. No base, props or background. Textured character: ${input}`,
        model: 'v3.1-20260211', texture: true, pbr: true, face_limit: 30000,
      } : stage === 'check' ? { input } : { input, model: 'v1.0-20240301', rig_type: 'biped', spec: 'mixamo', out_format: 'glb' };
      return z.object({ task_id: taskId }).parse(await request(endpoint, body)).task_id;
    },
    async poll(id) { return taskSchema.parse(await request(`/tasks/${encodeURIComponent(taskId.parse(id))}`)); },
    download: downloadCharacter,
  };
}

// Provider output may use Tripo's CDN or object storage. Allow public HTTPS
// downloads, never attach API credentials, and validate every redirect target.
const privateNetworks = new BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) privateNetworks.addSubnet(address, prefix);
for (const [address, prefix] of [['::', 96], ['::ffff:0:0', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) privateNetworks.addSubnet(address, prefix, 'ipv6');
export async function downloadCharacter(url: string) {
  for (let redirect = 0; redirect < 5; redirect++) {
    const target = new URL(url), host = target.hostname.replace(/^\[|\]$/g, '');
    if (target.protocol !== 'https:' || target.username || target.password || target.port && target.port !== '443') throw new AppError(502, 'INVALID_CHARACTER_URL', 'Tripo returned an unsupported download location.');
    const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
    if (!addresses.length || addresses.some(item => privateNetworks.check(item.address, item.family === 6 ? 'ipv6' : 'ipv4'))) throw new AppError(502, 'INVALID_CHARACTER_URL', 'Tripo returned a non-public download location.');
    const response = await fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(120_000) });
    if (response.status >= 300 && response.status < 400 && response.headers.get('location')) { await response.body?.cancel(); url = new URL(response.headers.get('location')!, target).href; continue; }
    if (!response.ok || !response.body) throw new AppError(502, 'CHARACTER_DOWNLOAD_FAILED', 'The generated character could not be downloaded.');
    const reader = response.body.getReader(), chunks: Buffer[] = []; let size = 0;
    try {
      while (true) { const { value, done } = await reader.read(); if (done) break; size += value.length; if (size > MAX_MODEL_BYTES) throw new AppError(502, 'CHARACTER_TOO_LARGE', 'The character exceeds the 50 MB limit.'); chunks.push(Buffer.from(value)); }
    } finally { await reader.cancel(); }
    return Buffer.concat(chunks);
  }
  throw new AppError(502, 'CHARACTER_DOWNLOAD_FAILED', 'Too many character download redirects.');
}
