import { createHandImageStream } from './handImageStream';

type ImageStream = ReturnType<typeof createHandImageStream>;
type SharedImages = { users: number; epoch?: number; stream?: ImageStream };
const images = new WeakMap<object, SharedImages>();

/** Capture and every visible feed of one phone reuse the same complete RGB decode. */
export function acquireHandImageStream(owner: object) {
  const shared = images.get(owner) ?? { users: 0 };
  images.set(owner, shared); shared.users++;
  let released = false;
  return {
    forEpoch(epoch: number): ImageStream {
      if (released) throw new Error('This phone image view was closed.');
      if (!shared.stream || shared.epoch !== epoch) {
        shared.stream?.reset(); shared.stream = createHandImageStream(); shared.epoch = epoch;
      }
      return shared.stream;
    },
    dispose() {
      if (released) return;
      released = true;
      if (--shared.users === 0) { shared.stream?.reset(); images.delete(owner); }
    },
  };
}
