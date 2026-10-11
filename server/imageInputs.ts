import { readFile } from 'node:fs/promises';
import { AppError, type FileStore } from './storage';

export function validateReferenceImages(assets: { mimeType: string; size: number }[]) {
  if (assets.some(asset => !['image/png', 'image/jpeg', 'image/webp'].includes(asset.mimeType)) || assets.reduce((sum, asset) => sum + asset.size, 0) > 30_000_000)
    throw new AppError(400, 'INVALID_REFERENCE', 'Choose PNG, JPEG or WebP references totaling under 30 MB.');
}

export async function referenceImage(store: FileStore, id: string) {
  const asset = await store.requireAsset(id, 'reference');
  return { mimeType: asset.mimeType, data: (await readFile(store.file('assets', id, 'bin'))).toString('base64') };
}
