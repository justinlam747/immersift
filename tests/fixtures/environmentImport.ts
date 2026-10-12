import { gzipSync } from 'node:zlib';

export const gaussianPlyFields = ['x', 'y', 'z', 'nx', 'ny', 'nz', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
const SH_C0 = .28209479177387814;
const color = [40, 70, 240];
function center(index: number) { return [(index % 21 - 10) * .65, (Math.floor(index / 21) - 8) * .65, 5]; }

export function gaussianPlyFixture(options: { count?: number; payloadCount?: number; fields?: string[]; format?: string; values?: Record<string, number> } = {}) {
  const count = options.count ?? 21 * 17, payloadCount = options.payloadCount ?? count, fields = options.fields ?? gaussianPlyFields;
  const header = Buffer.from(`ply\nformat ${options.format ?? 'binary_little_endian'} 1.0\ncomment World Labs Gaussian test wall\nelement vertex ${count}\n${fields.map(field => `property float ${field}\n`).join('')}end_header\n`);
  const data = Buffer.alloc(payloadCount * fields.length * 4);
  for (let i = 0; i < payloadCount; i++) {
    const position = center(i), values: Record<string, number> = { x: position[0], y: position[1], z: position[2], nx: 0, ny: 0, nz: 0,
      f_dc_0: (color[0] / 255 - .5) / SH_C0, f_dc_1: (color[1] / 255 - .5) / SH_C0, f_dc_2: (color[2] / 255 - .5) / SH_C0,
      opacity: 5, scale_0: Math.log(.22), scale_1: Math.log(.22), scale_2: Math.log(.22), rot_0: 1, rot_1: 0, rot_2: 0, rot_3: 0, ...options.values };
    fields.forEach((field, property) => data.writeFloatLE(values[field] ?? 0, (i * fields.length + property) * 4));
  }
  return Buffer.concat([header, data]);
}

export function rawSplatFixture(count = 21 * 17) {
  const data = Buffer.alloc(count * 32);
  for (let i = 0; i < count; i++) {
    [...center(i), .22, .22, .22].forEach((value, axis) => data.writeFloatLE(value, i * 32 + axis * 4));
    data.set([...color, 255, 255, 128, 128, 128], i * 32 + 24);
  }
  return data;
}

export function importedSpzFixture(options: { count?: number; payloadCount?: number; version?: number; shDegree?: number; flags?: number; fractionalBits?: number } = {}) {
  const count = options.count ?? 21 * 17, payloadCount = options.payloadCount ?? count, version = options.version ?? 2, shDegree = options.shDegree ?? 0;
  const fractionalBits = options.fractionalBits ?? 12, flags = options.flags ?? 0;
  const shBytes = [0, 9, 24, 45][shDegree] ?? 0, quaternionBytes = version >= 3 ? 4 : 3;
  const data = Buffer.alloc(16 + payloadCount * (16 + quaternionBytes + shBytes + ((flags & 0x80) ? 6 : 0)));
  data.writeUInt32LE(0x5053474e, 0); data.writeUInt32LE(version, 4); data.writeUInt32LE(count, 8);
  data[12] = shDegree; data[13] = fractionalBits; data[14] = flags;
  for (let i = 0; i < payloadCount; i++) {
    center(i).forEach((value, axis) => data.writeIntLE(Math.round(value * 4096), 16 + i * 9 + axis * 3, 3));
    data[16 + payloadCount * 9 + i] = 255;
    data.set(color, 16 + payloadCount * 10 + i * 3);
    data.set([150, 150, 150], 16 + payloadCount * 13 + i * 3);
    if (version < 3) data.set([128, 128, 128], 16 + payloadCount * 16 + i * 3);
    // Version 3's zero word encodes a valid smallest-three identity quaternion.
  }
  return gzipSync(data);
}
