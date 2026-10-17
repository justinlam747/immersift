import { afterEach, expect, it, vi } from 'vitest';
import { inspectModel } from '../src/core/modelAsset';
import { loadModel, disposeModel, MODEL_CACHE_BYTES } from '../src/scene/modelAsset';
import { modelFixture } from './fixtures/model';
import { MAX_ENVIRONMENT_MESH_BYTES } from '../src/core/environment';

afterEach(() => vi.unstubAllGlobals());

function paddedModel(binaryBytes: number) {
  const original = modelFixture(), jsonLength = original.readUInt32LE(12), binaryStart = 28 + jsonLength;
  const document = JSON.parse(original.subarray(20, 20 + jsonLength).toString());
  document.buffers[0].byteLength = binaryBytes;
  const json = Buffer.from(JSON.stringify(document)), padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 32); json.copy(padded);
  const bytes = Buffer.alloc(28 + padded.length + binaryBytes);
  original.copy(bytes, 0, 0, 20); bytes.writeUInt32LE(bytes.length, 8); bytes.writeUInt32LE(padded.length, 12); padded.copy(bytes, 20);
  bytes.writeUInt32LE(binaryBytes, 20 + padded.length); bytes.writeUInt32LE(0x004e4942, 24 + padded.length); original.copy(bytes, 28 + padded.length, binaryStart);
  return bytes;
}

it('evicts encoded models by combined bytes and skips oversized cache entries while sharing in-flight loads', async () => {
  vi.stubGlobal('ProgressEvent', class {});
  const medium = paddedModel(MODEL_CACHE_BYTES / 2), large = paddedModel(MODEL_CACHE_BYTES + 4);
  const fetch = vi.fn(async (url: string) => new Response(new Uint8Array(url.includes('oversized-cache') ? large : medium)));
  vi.stubGlobal('fetch', fetch);
  for (const id of ['cache-a', 'cache-b', 'cache-b', 'cache-a']) disposeModel(await loadModel(id));
  expect(fetch).toHaveBeenCalledTimes(3); // b was reused; a was evicted by the byte budget.
  const [a, b] = await Promise.all([loadModel('oversized-cache'), loadModel('oversized-cache')]);
  expect(fetch).toHaveBeenCalledTimes(4); disposeModel(a); disposeModel(b);
  disposeModel(await loadModel('oversized-cache'));
  expect(fetch).toHaveBeenCalledTimes(5);
});

it('enforces the configured model limit without loosening the self-contained GLB checks', () => {
  const bytes = modelFixture();
  expect(inspectModel(bytes, false, bytes.length).meshes).toHaveLength(1);
  expect(() => inspectModel(bytes, false, bytes.length - 1)).toThrow('Invalid model');
  expect(() => inspectModel(bytes.subarray(0, bytes.length - 1), false, bytes.length * 2)).toThrow('Invalid model');
});

it('does not reuse a download validated with a larger byte allowance for a stricter model load', async () => {
  vi.stubGlobal('ProgressEvent', class {});
  const bytes = modelFixture(), fetch = vi.fn(async () => new Response(new Uint8Array(bytes)));
  vi.stubGlobal('fetch', fetch);
  const asset = 'model-with-different-limits';
  const mesh = await loadModel(asset, false, bytes.length);
  await expect(loadModel(asset, false, bytes.length - 1)).rejects.toThrow('The model is too large.');
  expect(fetch).toHaveBeenCalledTimes(2);
  disposeModel(mesh);
});

it('shares in-flight environment downloads without retaining large-allowance buffers after loading', async () => {
  vi.stubGlobal('ProgressEvent', class {});
  const bytes = modelFixture(), fetch = vi.fn(async () => new Response(new Uint8Array(bytes)));
  vi.stubGlobal('fetch', fetch);
  const [a, b] = await Promise.all([loadModel('transient-environment', false, MAX_ENVIRONMENT_MESH_BYTES), loadModel('transient-environment', false, MAX_ENVIRONMENT_MESH_BYTES)]);
  expect(fetch).toHaveBeenCalledTimes(1); expect(a).not.toBe(b);
  disposeModel(a); disposeModel(b);
  const reopened = await loadModel('transient-environment', false, MAX_ENVIRONMENT_MESH_BYTES);
  expect(fetch).toHaveBeenCalledTimes(2); disposeModel(reopened);
});
