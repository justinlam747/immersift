import { afterEach, expect, it, vi } from 'vitest';
import { inspectModel } from '../src/core/modelAsset';
import { loadModel, disposeModel } from '../src/scene/modelAsset';
import { modelFixture } from './fixtures/model';
import { MAX_ENVIRONMENT_MESH_BYTES } from '../src/core/environment';

afterEach(() => vi.unstubAllGlobals());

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
