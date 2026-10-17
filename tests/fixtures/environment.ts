import { gzipSync } from 'node:zlib';
import type { WorldProvider } from '../../server/environments';
import { modelFixture } from './model';

// A blue Gaussian wall in raw OpenCV coordinates, viewed from the origin.
export function splatFixture() {
  const count = 21 * 17, data = Buffer.alloc(16 + count * 19);
  data.writeUInt32LE(0x5053474e, 0); data.writeUInt32LE(2, 4); data.writeUInt32LE(count, 8); data[13] = 12;
  for (let i = 0; i < count; i++) {
    const position = [(i % 21 - 10) * .65, (Math.floor(i / 21) - 8) * .65, 5];
    position.forEach((value, axis) => data.writeIntLE(Math.round(value * 4096), 16 + i * 9 + axis * 3, 3));
    data[16 + count * 9 + i] = 255;
    data.set([40, 70, 240], 16 + count * 10 + i * 3);
    data.set([150, 150, 150], 16 + count * 13 + i * 3);
    data.set([128, 128, 128], 16 + count * 16 + i * 3);
  }
  return gzipSync(data);
}
export function mockWorlds(): WorldProvider {
  return { async submit() { return 'world-operation'; },
    async poll() { return { done: true, response: { world_id: 'workshop-world', assets: { splats: { spz_urls: { '500k': 'https://worldlabs.ai/test.spz' } } } } }; },
    async exportMesh() { return { operation_id: 'mesh-operation', done: false }; },
    async pollMesh() { return { operation_id: 'mesh-operation', done: true, response: { asset_type: 'mesh', format: 'glb', mesh_variant: 'textured', url: 'https://worldlabs.ai/test.glb' } }; },
    async download(url) { return url.endsWith('.glb') ? modelFixture() : splatFixture(); },
  };
}
