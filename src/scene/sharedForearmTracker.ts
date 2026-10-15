import { createForearmTracker, type ForearmTracker } from './forearmTracker';

type SharedTracker = { users: number; epoch?: number; tracker?: ForearmTracker };
const trackers = new WeakMap<object, SharedTracker>();

/** Sidebar and split views of one phone reuse one Pose model and inference stream. */
export function acquireForearmTracker(owner: object) {
  const shared = trackers.get(owner) ?? { users: 0 };
  trackers.set(owner, shared); shared.users++;
  let released = false;
  return {
    forEpoch(epoch: number): ForearmTracker {
      if (released) throw new Error('This tracking view was closed.');
      if (!shared.tracker || shared.epoch !== epoch) {
        shared.tracker?.dispose(); shared.tracker = createForearmTracker(); shared.epoch = epoch;
      }
      return shared.tracker;
    },
    dispose() {
      if (released) return;
      released = true;
      if (--shared.users === 0) { shared.tracker?.dispose(); trackers.delete(owner); }
    },
  };
}
