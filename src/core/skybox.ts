export const MAX_SKYBOX_BYTES = 50_000_000;
export interface Skybox {
  assetId: string; name: string; rotation: number; brightness: number; lighting: boolean; showFloor: boolean;
}
export type SkyboxFormat = 'png' | 'jpeg' | 'hdr' | 'exr';
export function skyboxDimensions(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || height < 1 || width !== height * 2 || width > 8192 || height > 4096)
    throw new Error('Use a 2:1 panorama no larger than 8192 × 4096 pixels.');
  return { width, height };
}
// Inspect dimensions before allocating decoded pixels, including floating-point formats.
export function inspectSkybox(bytes: Uint8Array): { format: SkyboxFormat; mimeType: string; width: number; height: number } {
  if (!bytes.length || bytes.length > MAX_SKYBOX_BYTES) throw new Error('Skyboxes must be non-empty and under 50 MB.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (start: number, end: number) => new TextDecoder().decode(bytes.subarray(start, end));
  const result = (format: SkyboxFormat, width: number, height: number) => ({ format, mimeType: `image/${format === 'hdr' ? 'vnd.radiance' : format === 'exr' ? 'x-exr' : format}`, ...skyboxDimensions(width, height) });
  if (bytes.length >= 24 && bytes.slice(0, 8).every((value, i) => value === [137, 80, 78, 71, 13, 10, 26, 10][i]) && text(12, 16) === 'IHDR')
    return result('png', view.getUint32(16), view.getUint32(20));
  if (bytes[0] === 255 && bytes[1] === 216) {
    let offset = 2;
    while (offset + 4 < bytes.length) {
      if (bytes[offset++] !== 255) break;
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (marker === 218 || marker === 217) break;
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if ([192, 193, 194].includes(marker) && length >= 8) return result('jpeg', view.getUint16(offset + 5), view.getUint16(offset + 3));
      offset += length;
    }
  }
  if (/^#\?(RADIANCE|RGBE)\n/.test(text(0, 16))) {
    // HDRLoader tolerates truncated streams, so check scanline completeness first.
    const headerEnd = bytes.findIndex((value, i) => value === 10 && i > 0 && bytes[i - 1] === 10);
    const resolutionEnd = bytes.indexOf(10, headerEnd + 1);
    const match = headerEnd >= 0 && resolutionEnd >= 0 ? text(headerEnd + 1, resolutionEnd).match(/^-Y (\d+) \+X (\d+)$/) : null;
    if (match) {
      const metadata = result('hdr', Number(match[2]), Number(match[1]));
      let offset = resolutionEnd + 1;
      const truncated = () => { throw new Error('The HDR panorama has incomplete pixel data.'); };
      if (metadata.width < 8 || metadata.width > 32767 || bytes[offset] !== 2 || bytes[offset + 1] !== 2 || bytes[offset + 2] & 128) {
        if (bytes.length - offset < metadata.width * metadata.height * 4) truncated();
      } else {
        for (let row = 0; row < metadata.height; row++) {
          if (offset + 4 > bytes.length || bytes[offset] !== 2 || bytes[offset + 1] !== 2 || (bytes[offset + 2] << 8 | bytes[offset + 3]) !== metadata.width) truncated();
          offset += 4;
          for (let channel = 0; channel < 4; channel++) {
            let pixels = 0;
            while (pixels < metadata.width) {
              const code = bytes[offset++], count = code > 128 ? code - 128 : code;
              if (!count || pixels + count > metadata.width || offset + (code > 128 ? 1 : count) > bytes.length) truncated();
              offset += code > 128 ? 1 : count; pixels += count;
            }
          }
        }
      }
      return metadata;
    }
  }
  if (bytes.length >= 8 && view.getUint32(0, true) === 20000630) {
    let offset = 8;
    const string = () => { const start = offset; while (offset < bytes.length && bytes[offset]) offset++; if (offset >= bytes.length) throw new Error('Invalid EXR header.'); return text(start, offset++); };
    while (offset < bytes.length && bytes[offset]) {
      const name = string(), type = string();
      if (offset + 4 > bytes.length) break;
      const size = view.getUint32(offset, true); offset += 4;
      if (offset + size > bytes.length) break;
      if (name === 'dataWindow' && type === 'box2i' && size === 16)
        return result('exr', view.getInt32(offset + 8, true) - view.getInt32(offset, true) + 1, view.getInt32(offset + 12, true) - view.getInt32(offset + 4, true) + 1);
      offset += size;
    }
  }
  throw new Error('Choose a valid HDR, EXR, JPG, or PNG panorama.');
}
