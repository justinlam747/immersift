import { imageSize } from 'image-size';
import { MAX_TEXTURE_BYTES, textureDimensions } from '../src/core/humanoidAppearance';
import { imageMime } from './media';
import { decodeRasterImage } from './rasterImage';
import { AppError, type FileStore } from './storage';

export async function saveHumanoidTexture(store: FileStore, bytes: Buffer) {
  try {
    if (bytes.length > MAX_TEXTURE_BYTES) throw new Error('Use a texture under 10 MB.');
    const mimeType = imageMime(bytes), { width, height } = imageSize(bytes);
    textureDimensions(width, height);
    await decodeRasterImage(bytes);
    return store.asset(bytes, mimeType, 'texture', { width, height });
  } catch (error) { throw new AppError(400, 'INVALID_TEXTURE', error instanceof Error ? error.message : 'Use a PNG, JPEG or WebP texture.'); }
}
