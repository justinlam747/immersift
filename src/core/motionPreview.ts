import { makeObject, type AnimationAsset, type AnimationClip, type SceneObject, type Vec3 } from './project';
import { createSceneSampler, type FrameSampler } from './sceneSampler';

/** Play a prepared asset on one isolated actor, using the editor's clip timing. */
export function createMotionPreviewSampler(animation: AnimationAsset, pose?: SceneObject['pose']) {
  const object = { ...makeObject('humanoid'), pose };
  const duration = animation.range?.duration ?? animation.duration;
  const clip: AnimationClip = {
    id: animation.id, name: animation.name, objectId: object.id, source: animation.source,
    start: 0, duration, sourceDuration: animation.duration,
    sourceStart: animation.range?.start ?? 0, sourceEnd: animation.range?.end ?? animation.duration,
    tracks: animation.tracks.map(track => ({ ...track, objectId: object.id })),
    velocityKeys: animation.velocityKeys, velocityWindow: animation.velocityWindow,
  };
  const sample = createSceneSampler({ version: 2, id: 'motion-preview', rig: 'take-one-mannequin-v1', name: animation.name,
    duration, fps: 30, objects: [object], tracks: [], clips: [clip] });
  const origin = sample(0)('model', 'position');
  return { duration, sample(time: number): FrameSampler {
    const frame = sample(Math.max(0, Math.min(duration, time)));
    return (target, channel) => {
      const value = frame(target, channel);
      // Scene placement is irrelevant here; keep the asset's actual travel.
      return target === 'model' && channel === 'position' ? value.map((axis, index) => axis - origin[index]) as Vec3 : value;
    };
  } };
}
