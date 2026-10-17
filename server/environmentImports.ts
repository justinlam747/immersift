import { MAX_ENVIRONMENT_IMPORT_BYTES, MAX_ENVIRONMENT_SPLATS, environmentSchema, type Environment } from '../src/core/environment';
import { inspectSpz } from './environments';
import { AppError, type FileStore } from './storage';

export type EnvironmentImportFormat = Exclude<NonNullable<Environment['format']>, 'glb'>;
const mimeTypes: Record<EnvironmentImportFormat, string> = { spz: 'application/x-spz', ply: 'application/x-ply', splat: 'application/x-splat' };
const gaussianFields = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];

function invalid(message: string): never { throw new AppError(400, 'INVALID_ENVIRONMENT_IMPORT', message); }
function checkCount(count: number) {
  if (!Number.isSafeInteger(count) || count < 1) invalid('The environment must contain at least one Gaussian splat.');
  if (count > MAX_ENVIRONMENT_SPLATS) invalid('Environment exceeds the 2 million splat limit.');
}

function inspectImportedSpz(bytes: Buffer) {
  let data: Buffer;
  try { data = inspectSpz(bytes); }
  catch (error) {
    if (error instanceof AppError && error.code === 'ENVIRONMENT_SPLAT_LIMIT') invalid(error.message);
    invalid('Invalid or truncated SPZ file. Export a complete World Labs SPZ file.');
  }
  const version = data.readUInt32LE(4), count = data.readUInt32LE(8), degree = data[12], fractionalBits = data[13], flags = data[14];
  checkCount(count);
  if (![2, 3].includes(version)) invalid('Unsupported SPZ version. Export an SPZ version 2 or 3 file.');
  if (flags & 0x80) invalid('SPZ level-of-detail files are not supported. Export a standard World Labs SPZ or Gaussian PLY file.');
  if (degree > 3 || fractionalBits > 24 || (flags & ~1) !== 0 || data[15] !== 0) invalid('Invalid SPZ header.');
  const shBytes = [0, 9, 24, 45][degree], recordBytes = 16 + (version === 3 ? 4 : 3) + shBytes;
  const expected = 16 + count * recordBytes;
  if (data.length !== expected) invalid('Invalid or truncated SPZ payload. Its splat count does not match the file.');
}

type PlyProperty = { name: string; offset: number; type: string; rotation?: boolean; scale?: boolean; read: (bytes: Buffer, offset: number) => number };
const plyTypes: Record<string, { size: number; read: PlyProperty['read'] }> = {
  char: { size: 1, read: (bytes, offset) => bytes.readInt8(offset) / 255 },
  uchar: { size: 1, read: (bytes, offset) => bytes.readUInt8(offset) / 255 },
  short: { size: 2, read: (bytes, offset) => bytes.readInt16LE(offset) },
  ushort: { size: 2, read: (bytes, offset) => bytes.readUInt16LE(offset) },
  int: { size: 4, read: (bytes, offset) => bytes.readInt32LE(offset) },
  uint: { size: 4, read: (bytes, offset) => bytes.readUInt32LE(offset) },
  float: { size: 4, read: (bytes, offset) => bytes.readFloatLE(offset) },
  double: { size: 8, read: (bytes, offset) => Math.fround(bytes.readDoubleLE(offset)) },
};

function inspectGaussianPly(bytes: Buffer) {
  // Match Spark's bounded, little-endian PLY decoder. Mesh and RGB point clouds
  // also use .ply, so the Gaussian fields must be present before accepting it.
  const headerLimit = 65_536, terminator = Buffer.from('end_header\n');
  const headerEnd = bytes.subarray(0, headerLimit).indexOf(terminator);
  if (headerEnd < 0) invalid('Invalid PLY header. Use a binary little-endian Gaussian PLY with LF line endings.');
  const header = bytes.subarray(0, headerEnd).toString('latin1');
  if (!header.startsWith('ply\n') || /[^\x09\x0a\x0d\x20-\x7e]/.test(header)) invalid('Invalid Gaussian PLY header.');
  let count = 0, stride = 0, format = false, vertex = false;
  const properties: PlyProperty[] = [];
  for (const rawLine of header.split('\n').slice(1)) {
    const line = rawLine.trim(); if (!line) continue;
    const fields = line.split(/\s+/);
    if (fields[0] === 'comment' || fields[0] === 'obj_info') continue;
    if (fields[0] === 'format') {
      if (format || vertex || fields.length !== 3 || fields[1] !== 'binary_little_endian' || fields[2] !== '1.0')
        invalid('Unsupported PLY format. Export a binary little-endian Gaussian PLY (version 1.0).');
      format = true;
    } else if (fields[0] === 'element') {
      if (!format || vertex || fields.length !== 3 || fields[1] !== 'vertex' || !/^\d+$/.test(fields[2]))
        invalid('Import a Gaussian splat PLY, rather than a mesh or point cloud.');
      count = Number(fields[2]); checkCount(count); vertex = true;
    } else if (fields[0] === 'property') {
      const type = plyTypes[fields[1]];
      if (!vertex || fields.length !== 3 || !type || properties.some(property => property.name === fields[2])) invalid('Invalid or unsupported Gaussian PLY property.');
      properties.push({ name: fields[2], offset: stride, type: fields[1], read: type.read,
        rotation: /^rot_[0-3]$/.test(fields[2]), scale: /^scale_[0-2]$/.test(fields[2]) }); stride += type.size;
    } else invalid('Invalid or unsupported Gaussian PLY header.');
  }
  if (!format || !vertex || gaussianFields.some(name => !properties.some(property => property.name === name && ['float', 'double'].includes(property.type))))
    invalid('Import a Gaussian splat PLY with position, scale, rotation, color and opacity fields.');
  if (['red', 'green', 'blue'].every(name => properties.some(property => property.name === name)))
    invalid('This PLY uses point-cloud color fields. Export a Gaussian splat PLY.');
  const rest = properties.filter(property => property.name.startsWith('f_rest_'));
  if (![0, 9, 24, 45].includes(rest.length) || rest.some((_, i) => !properties.some(property => property.name === `f_rest_${i}`)))
    invalid('Invalid Gaussian PLY spherical harmonics fields.');
  const payloadStart = headerEnd + terminator.length;
  if (bytes.length !== payloadStart + count * stride) invalid('Invalid or truncated PLY payload. Its vertex count does not match the file.');
  for (let i = 0; i < count; i++) {
    const base = payloadStart + i * stride;
    let rotationMagnitude = 0;
    for (const property of properties) {
      const value = property.read(bytes, base + property.offset);
      if (!Number.isFinite(value)) invalid('The Gaussian PLY contains non-finite vertex values.');
      if (property.rotation) rotationMagnitude += Math.fround(value * value);
      if (property.scale) {
        const scale = Math.fround(Math.exp(value));
        if (!Number.isFinite(scale) || scale <= 0) invalid('The Gaussian PLY contains an invalid splat scale.');
      }
    }
    if (!Number.isFinite(Math.fround(rotationMagnitude)) || rotationMagnitude <= 0) invalid('The Gaussian PLY contains an invalid splat rotation.');
  }
}

function inspectRawSplat(bytes: Buffer) {
  if (bytes.length % 32 !== 0) invalid('Invalid or truncated .splat file. Each Gaussian record must contain 32 bytes.');
  checkCount(bytes.length / 32);
  for (let base = 0; base < bytes.length; base += 32) {
    for (let axis = 0; axis < 6; axis++) {
      const value = bytes.readFloatLE(base + axis * 4);
      if (!Number.isFinite(value) || (axis >= 3 && value <= 0)) invalid('The .splat file contains an invalid position or scale.');
    }
    if (bytes.readUInt32LE(base + 28) === 0x80808080) invalid('The .splat file contains an invalid rotation.');
  }
}

export function inspectEnvironmentImport(bytes: Buffer, filename: unknown): { format: EnvironmentImportFormat; filename: string; name: string } {
  if (!bytes.length) invalid('Choose a World Labs SPZ, Gaussian PLY or .splat file.');
  if (bytes.length > MAX_ENVIRONMENT_IMPORT_BYTES) throw new AppError(413, 'TOO_LARGE', 'Environment imports must be 512 MB or smaller.');
  if (typeof filename !== 'string' || filename.length > 1024) invalid('Provide the original filename for this environment import.');
  const basename = filename.split(/[\\/]/).pop()!.replace(/[\x00-\x1f\x7f]/g, '').trim();
  const extension = basename.match(/\.([^.]+)$/)?.[1].toLowerCase() ?? '';
  if (!['spz', 'ply', 'splat'].includes(extension)) invalid('Supported environment files are .spz, Gaussian .ply and .splat.');
  const format = extension as EnvironmentImportFormat, stem = basename.slice(0, -(extension.length + 1)).trim();
  const name = (stem || 'Imported environment').slice(0, 120), cleanFilename = `${(stem || 'Imported environment').slice(0, 240)}.${format}`;
  if (format === 'spz') inspectImportedSpz(bytes);
  else if (format === 'ply') inspectGaussianPly(bytes);
  else inspectRawSplat(bytes);
  return { format, filename: cleanFilename, name };
}

export async function importEnvironment(store: FileStore, bytes: Buffer, filename: unknown): Promise<Environment> {
  const imported = inspectEnvironmentImport(bytes, filename), mimeType = mimeTypes[imported.format];
  const asset = await store.asset(bytes, mimeType, 'environment');
  // An identical generated SPZ may already be stored with a generic MIME type.
  if (asset.mimeType !== mimeType) await store.put('assets', asset.id, { ...asset, mimeType });
  return environmentSchema.parse({ assetId: asset.id, format: imported.format, name: imported.name,
    position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, metricScale: 1, groundOffset: 0,
    provenance: { name: imported.name, prompt: '', quality: 'standard', model: 'worldlabs-import', source: 'imported', filename: imported.filename } });
}
