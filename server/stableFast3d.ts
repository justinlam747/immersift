import { trackedFetch } from './apiUsage';
import { readFile } from 'node:fs/promises';
import { imageSize } from 'image-size';
import { inspectModel, MAX_MODEL_BYTES } from '../src/core/modelAsset';
import { AppError, type FileStore } from './storage';
import { imageMime } from './media';

export async function objectSource(store: FileStore, id: string) {
  await store.requireAsset(id, 'reference');
  const bytes = await readFile(store.file('assets', id, 'bin'));
  try {
    const mimeType = imageMime(bytes), { width, height } = imageSize(bytes);
    if (bytes.length > 30_000_000 || width < 64 || height < 64 || width * height > 4_194_304) throw new Error();
    return { bytes, mimeType };
  } catch { throw new AppError(400, 'INVALID_OBJECT_IMAGE', 'Use a PNG, JPEG or WebP under 30 MB, at least 64 pixels per side and at most 4,194,304 pixels total.'); }
}

export async function stableFast3d(store: FileStore, sourceAssetId: string) {
  const key = process.env.STABILITY_API_KEY;
  if (!key) throw new AppError(503, 'STABILITY_NOT_CONFIGURED', 'Configure STABILITY_API_KEY on the server to generate 3D objects.');
  const { bytes, mimeType } = await objectSource(store, sourceAssetId), body = new FormData();
  body.append('image', new Blob([new Uint8Array(bytes)], { type: mimeType }), `object.${mimeType.split('/')[1]}`);
  // Omit tuning fields to use the hosted model's documented defaults.
  const response = await trackedFetch('https://api.stability.ai/v2beta/3d/stable-fast-3d', {
    method: 'POST', headers: { Authorization: `Bearer ${key}` }, body, signal: AbortSignal.timeout(180_000), redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel();
    const reason = response.status === 401 ? 'Check the Stability API key.' : response.status === 402 ? 'Check your Stability credit balance.' : response.status === 403 ? 'Stability declined this image.' : response.status === 429 ? 'Stability is busy. Try again later.' : 'Stability could not generate this object.';
    throw new AppError(502, 'STABILITY_REQUEST_FAILED', `${reason} (HTTP ${response.status})`);
  }
  if (!response.body) throw new AppError(502, 'INVALID_MODEL', 'Stability returned no model.');
  const reader = response.body.getReader(), chunks: Buffer[] = []; let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      length += value.length;
      if (length > MAX_MODEL_BYTES) throw new AppError(502, 'MODEL_TOO_LARGE', 'Stability returned a model larger than 50 MB.');
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel(); }
  const output = Buffer.concat(chunks);
  try { inspectModel(output); } catch { throw new AppError(502, 'INVALID_MODEL', 'Stability returned an invalid or unsupported model.'); }
  return output;
}
