/** Dependency-free image/map decoding shared by validation, fusion and the inspector. */
export function decodeSensorBytes(base64: string): Uint8Array {
  const decoded = atob(base64), bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index);
  return bytes;
}

export function decodeSensorDepth(depth: { width: number; height: number; metres: string; confidence: string }) {
  const pixels = depth.width * depth.height, bytes = decodeSensorBytes(depth.metres), confidence = decodeSensorBytes(depth.confidence);
  if (!Number.isInteger(depth.width) || !Number.isInteger(depth.height) || depth.width < 1 || depth.width > 320
    || depth.height < 1 || depth.height > 240 || bytes.length !== pixels * 4 || confidence.length !== pixels)
    throw new Error('Depth dimensions disagree with samples');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), metres = new Float32Array(pixels);
  for (let index = 0; index < pixels; index++) metres[index] = view.getFloat32(index * 4, true);
  return { metres, confidence };
}

export function decodeSilhouette(mask: { width: number; height: number; runs: number[] }): Uint8Array {
  const count = mask.width * mask.height;
  if (!Number.isInteger(mask.width) || !Number.isInteger(mask.height) || mask.width < 1 || mask.width > 256
    || mask.height < 1 || mask.height > 256 || !mask.runs.length
    || mask.runs.some((run, index) => !Number.isInteger(run) || run < 0 || index > 0 && run === 0)
    || mask.runs.reduce((total, run) => total + run, 0) !== count) throw new Error('Mask runs do not match dimensions');
  const pixels = new Uint8Array(count); let offset = 0;
  mask.runs.forEach((length, index) => { if (index % 2) pixels.fill(1, offset, offset + length); offset += length; });
  return pixels;
}
