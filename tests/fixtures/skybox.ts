import { deflateSync } from 'node:zlib';

export const panoramaHdr = Buffer.concat([Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 4\n'), Buffer.from(Array.from({ length: 8 }, () => [128, 64, 32, 129]).flat())]);
export function panoramaPng(width = 4, height = 2) {
  function chunk(name: string, bytes: Buffer) {
    const data = Buffer.concat([Buffer.from(name), bytes]), length = Buffer.alloc(4), checksum = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length); let crc = 0xffffffff;
    for (const byte of data) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = crc >>> 1 ^ (crc & 1 ? 0xedb88320 : 0); }
    checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0); return Buffer.concat([length, data, checksum]);
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const row = Buffer.from([0, ...Array.from({ length: width }, () => [20, 70, 220]).flat()]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}
export function panoramaExr() {
  const integer = (n: number) => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
  const float = (n: number) => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
  const attr = (name: string, type: string, data: Buffer) => Buffer.concat([Buffer.from(`${name}\0${type}\0`), integer(data.length), data]);
  const box = Buffer.concat([0, 0, 3, 1].map(integer));
  const channels = Buffer.concat([...['B', 'G', 'R'].map(name => Buffer.concat([Buffer.from(`${name}\0`), integer(2), Buffer.alloc(4), integer(1), integer(1)])), Buffer.from([0])]);
  const header = Buffer.concat([integer(20000630), integer(2), attr('channels', 'chlist', channels), attr('compression', 'compression', Buffer.from([0])), attr('dataWindow', 'box2i', box), attr('displayWindow', 'box2i', box), attr('lineOrder', 'lineOrder', Buffer.from([0])), attr('pixelAspectRatio', 'float', float(1)), attr('screenWindowCenter', 'v2f', Buffer.alloc(8)), attr('screenWindowWidth', 'float', float(1)), Buffer.from([0])]);
  const offsets = Buffer.alloc(16); offsets.writeBigUInt64LE(BigInt(header.length + 16)); offsets.writeBigUInt64LE(BigInt(header.length + 16 + 56), 8);
  const rows = [0, 1].map(y => Buffer.concat([integer(y), integer(48), ...Array.from({ length: 12 }, () => float(.5))]));
  return Buffer.concat([header, offsets, ...rows]);
}
