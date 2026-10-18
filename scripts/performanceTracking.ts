// Synthetic performance workload; measurements are separate from whole-app FPS.
import { mkdirSync, writeFileSync } from 'node:fs';
import { decodeSensorBytes } from '../src/core/sensorEncoding';
import { createHandImageStream, type HandImageSource } from '../src/scene/handImageStream';
import { acquireHandImageStream } from '../src/scene/sharedHandImageStream';

const previousDecode = (base64: string) => Uint8Array.from(atob(base64), character => character.charCodeAt(0));
const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
let sink = 0;
function measure(decode: typeof decodeSensorBytes, input: string) {
  for (let iteration = 0; iteration < 5; iteration++) decode(input);
  const samples: number[] = [];
  for (let trial = 0; trial < 5; trial++) {
    const started = performance.now();
    for (let iteration = 0; iteration < 40; iteration++) sink += decode(input).length;
    samples.push((performance.now() - started) / 40);
  }
  return median(samples);
}
const byteDecode = [81_920, 204_800, 307_200].map(bytes => {
  const input = Buffer.from(Uint8Array.from({ length: bytes }, (_, index) => index % 256)).toString('base64');
  const beforeMs = measure(previousDecode, input), afterMs = measure(decodeSensorBytes, input);
  return { bytes, beforeMs, afterMs, speedup: beforeMs / afterMs };
});

const images: FakeImage[] = [];
class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  src = '';
  constructor() { images.push(this); }
}
Object.assign(globalThis, { Image: FakeImage });
const source = (seq: number): HandImageSource => ({ key: `1:${seq}:${seq / 30}`, seq, time: seq / 30,
  rgb: { width: 640, height: 360, jpeg: 'Synthetic request; pixel decoding is not timed' } });
function frames(streams: ReturnType<typeof createHandImageStream>[]) {
  const started = images.length;
  for (let seq = 1; seq <= 30; seq++) {
    const offset = images.length;
    streams.forEach(stream => stream.request(source(seq)));
    images.slice(offset).forEach(image => image.onload?.());
  }
  return images.length - started;
}
const privateStreams = Array.from({ length: 4 }, createHandImageStream);
const beforeDecodes = frames(privateStreams);
privateStreams.forEach(stream => stream.reset());
const phone = {}, users = Array.from({ length: 4 }, () => acquireHandImageStream(phone));
const afterDecodes = frames(users.map(user => user.forEpoch(1)));
users.forEach(user => user.dispose());
const result = {
  runtime: process.version, platform: `${process.platform}/${process.arch}`,
  byteDecode: { method: '5 warmups; median of 5 trials of 40 iterations; synthetic binary payloads', results: byteDecode },
  liveRGB: { method: 'Deterministic Image-construction counts, 30 source frames and 4 consumers. No pixel decode timing.',
    sourceFrames: 30, consumers: 4, beforeDecodes, afterDecodes, reductionPercent: (beforeDecodes - afterDecodes) / beforeDecodes * 100 },
  caveat: 'Node byte conversion microbenchmarks and synthetic request counts, not browser end-to-end tracking latency.',
  sink,
};
mkdirSync('test-results-performance', { recursive: true });
writeFileSync('test-results-performance/tracking.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
