import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acquireHandImageStream } from '../src/scene/sharedHandImageStream';
import type { HandImageSource } from '../src/scene/handImageStream';

const images: FakeImage[] = [];
class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  src = '';
  constructor() { images.push(this); }
}
const source = (seq: number): HandImageSource => ({ key: `1:${seq}:${seq / 30}`, seq, time: seq / 30,
  rgb: { width: 640, height: 360, jpeg: 'JPEG' } });
beforeEach(() => { images.length = 0; vi.stubGlobal('Image', FakeImage); });
afterEach(() => vi.unstubAllGlobals());

describe('shared live phone RGB', () => {
  it('decodes each capture once across body processing, sidebar and split feeds', () => {
    const phone = {}, users = Array.from({ length: 4 }, () => acquireHandImageStream(phone));
    expect(images).toHaveLength(0);
    for (let seq = 1; seq <= 30; seq++) {
      for (const user of users) user.forEpoch(1).request(source(seq));
      expect(images).toHaveLength(seq);
      images.at(-1)!.onload!();
      const first = users[0].forEpoch(1).current();
      expect(first!.source).toEqual(source(seq));
      for (const user of users) expect(user.forEpoch(1).current()).toBe(first);
    }
    expect(images).toHaveLength(30); // Four private streams would create 120 images.
    users.forEach(user => user.dispose());
  });

  it('keeps the last complete capture and the shared decode alive when a feed closes', () => {
    const phone = {}, capture = acquireHandImageStream(phone), sidebar = acquireHandImageStream(phone);
    const stream = capture.forEpoch(1);
    stream.request(source(1)); images[0].onload!(); const first = stream.current();
    sidebar.forEpoch(1).request(source(2));
    capture.dispose(); capture.dispose();
    expect(sidebar.forEpoch(1).current()).toBe(first);
    images[1].onload!(); expect(sidebar.forEpoch(1).current()!.source.seq).toBe(2);
    sidebar.dispose(); expect(stream.current()).toBeUndefined();
    expect(() => capture.forEpoch(1)).toThrow('closed');
    const reopened = acquireHandImageStream(phone);
    expect(reopened.forEpoch(1).current()).toBeUndefined(); reopened.dispose();
  });

  it('clears an epoch once for all users and ignores an old decode completing afterward', () => {
    const phone = {}, capture = acquireHandImageStream(phone), feed = acquireHandImageStream(phone);
    const old = capture.forEpoch(1); old.request(source(100)); const late = images[0].onload!;
    const current = feed.forEpoch(2);
    expect(current).not.toBe(old); expect(capture.forEpoch(2)).toBe(current);
    late(); expect(old.current()).toBeUndefined(); expect(current.current()).toBeUndefined();
    current.request(source(1)); images[1].onload!();
    expect(capture.forEpoch(2).current()!.source.seq).toBe(1);
    capture.dispose(); feed.dispose();
  });

  it('isolates controllers and detaches in-flight callbacks when the final user closes', () => {
    const first = acquireHandImageStream({}), second = acquireHandImageStream({});
    const stream = first.forEpoch(1); stream.request(source(1)); const late = images[0].onload!;
    second.forEpoch(1).request(source(1));
    expect(images).toHaveLength(2);
    first.dispose(); expect(images[0].onload).toBeNull(); expect(images[0].onerror).toBeNull();
    late(); expect(stream.current()).toBeUndefined();
    images[1].onload!(); expect(second.forEpoch(1).current()!.source.seq).toBe(1);
    second.dispose();
  });
});
