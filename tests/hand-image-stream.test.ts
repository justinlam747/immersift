import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHandImageStream, type HandImageSource } from '../src/scene/handImageStream';

const images: FakeImage[] = [];
class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  src = '';
  constructor() { images.push(this); }
}
const source = (seq: number, time = seq / 30): HandImageSource => ({ key: 'rgb:' + seq, seq, time,
  rgb: { width: 640, height: 480, jpeg: 'JPEG' } });
beforeEach(() => { images.length = 0; vi.stubGlobal('Image', FakeImage); });
afterEach(() => vi.unstubAllGlobals());

describe('smooth phone image decode buffer', () => {
  it('keeps the last complete image visible while the next RGB capture is decoding', () => {
    const stream = createHandImageStream(); stream.request(source(1)); expect(stream.current()).toBeUndefined();
    images[0].onload!(); const first = stream.current(); expect(first!.source.seq).toBe(1);
    stream.request(source(2)); expect(stream.current()).toBe(first);
    images[1].onload!(); expect(stream.current()!.source.seq).toBe(2);
  });

  it('bounds concurrent decoding and skips intermediate captures instead of accumulating a queue', () => {
    const stream = createHandImageStream(); stream.request(source(1)); stream.request(source(2)); stream.request(source(3));
    expect(images).toHaveLength(1); images[0].onload!();
    stream.request(source(3)); expect(images).toHaveLength(2); expect(stream.current()!.source.seq).toBe(1);
    images[1].onload!(); expect(stream.current()!.source.seq).toBe(3);
    stream.request(source(2)); expect(images).toHaveLength(2);
  });

  it('holds the previous image after a failed decode without repeatedly retrying the same capture', () => {
    const stream = createHandImageStream(); stream.request(source(1)); images[0].onload!();
    stream.request(source(2)); images[1].onerror!(); stream.request(source(2));
    expect(images).toHaveLength(2); expect(stream.current()!.source.seq).toBe(1);
    stream.request(source(3)); images[2].onload!(); expect(stream.current()!.source.seq).toBe(3);
  });

  it('discards a late image from the prior session and permits a new session to restart its capture clock', () => {
    const stream = createHandImageStream(); stream.request(source(100)); const late = images[0].onload!;
    stream.reset(); late(); expect(stream.current()).toBeUndefined();
    stream.request(source(1)); images[1].onload!(); expect(stream.current()!.source.seq).toBe(1);
  });
});
