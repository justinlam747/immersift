import { Matrix4, Vector3 } from 'three';
import { MAX_COMPOSITION_DURATION } from './composition';
import { clipAt, clipSourceTime, makeObject, sample, toQuaternion, uid, type AnimationAsset, type Project, type SceneObject, type Vec3 } from './project';

export interface SquishyBallConfig { stiffness: number; damping: number; radius: number; maxSquash: number }
/** Point is a surface direction on a unit sphere centered inside the prop. Amount is normalized dent depth. */
export interface SquishPose { point: Vec3; amount: number }
export interface SquishState extends SquishPose { velocity: number }
export interface SquishSample extends SquishPose { time: number }
export interface SquishDeformation { samples: SquishSample[] }

export const defaultSquishyBall: SquishyBallConfig = { stiffness: 90, damping: 14, radius: .85, maxSquash: .65 };
export const restSquish = (): SquishState => ({ point: [0, 0, 1], amount: 0, velocity: 0 });
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const validPoint = (point: unknown): point is Vec3 => Array.isArray(point) && point.length === 3 && point.every(value => typeof value === 'number' && Number.isFinite(value)) && Math.hypot(...point) > .5 && Math.hypot(...point) <= 1.0001;

export function validateSquishyBall(value: SquishyBallConfig): void {
  if (!value || !Number.isFinite(value.stiffness) || value.stiffness < 10 || value.stiffness > 200 ||
    !Number.isFinite(value.damping) || value.damping < 2 || value.damping > 40 ||
    !Number.isFinite(value.radius) || value.radius < .2 || value.radius > 2 ||
    !Number.isFinite(value.maxSquash) || value.maxSquash < .05 || value.maxSquash > .8) throw new Error('Invalid squishy ball settings.');
}

export function validateSquishDeformation(value: SquishDeformation, duration: number, requireFrameTimes = true): void {
  if (!value || !Array.isArray(value.samples) || !value.samples.length || value.samples.length > MAX_COMPOSITION_DURATION * 30 + 1) throw new Error('Invalid squish deformation.');
  let previous = -1;
  for (const sample of [...value.samples].sort((a, b) => (a?.time ?? 0) - (b?.time ?? 0))) {
    if (!sample || !Number.isFinite(sample.time) || sample.time < 0 || sample.time > duration + 1e-8 || sample.time <= previous ||
      (requireFrameTimes && Math.abs(sample.time * 30 - Math.round(sample.time * 30)) > .0001) || !validPoint(sample.point) ||
      !Number.isFinite(sample.amount) || sample.amount < 0 || sample.amount > .8) throw new Error('Invalid squish sample.');
    previous = sample.time;
  }
  value.samples.sort((a, b) => a.time - b.time);
}

export function makeSquishyBall(position: Vec3 = [0, 1, 0]): SceneObject {
  return { ...makeObject('box'), name: 'Squishy ball', dimensions: [.7, .7, .7], position: [...position],
    geometry: { parts: [{ shape: 'sphere', position: [0, .5, 0], size: [1, 1, 1], rotation: [0, 0, 0], color: '#ee8157' }] },
    squishy: { ...defaultSquishyBall } };
}

/** One palm contact, measured in normalized ball space. A small palm radius allows contact at the visible surface. */
export function stepSquish(previous: SquishState, contact: Vec3 | undefined, delta: number, config = defaultSquishyBall): SquishState {
  const state = Number.isFinite(previous.amount) && Number.isFinite(previous.velocity) && validPoint(previous.point)
    ? { point: [...previous.point] as Vec3, amount: clamp(previous.amount, 0, config.maxSquash), velocity: previous.velocity } : restSquish();
  const distance = contact?.length === 3 && contact.every(Number.isFinite) ? Math.hypot(...contact) : Infinity;
  const target = clamp(1.2 - distance, 0, config.maxSquash);
  if (target > 0 && contact && distance > 1e-6) state.point = contact.map(value => value / distance) as Vec3;
  const elapsed = Number.isFinite(delta) ? clamp(delta, 0, .1) : 0;
  const steps = Math.max(1, Math.ceil(elapsed * 120)), dt = elapsed / steps;
  for (let index = 0; index < steps; index++) {
    state.velocity += ((target - state.amount) * config.stiffness - state.velocity * config.damping) * dt;
    const next = state.amount + state.velocity * dt;
    state.amount = clamp(next, 0, config.maxSquash);
    if (next !== state.amount) state.velocity = 0;
  }
  if (!target && state.amount < .0001 && Math.abs(state.velocity) < .001) return { ...state, amount: 0, velocity: 0 };
  return state;
}

/** Includes animated position, rotation, non-uniform scale and the object's global offset. */
export function worldToSquishPoint(project: Project, time: number, objectId: string, world: Vec3): Vec3 | undefined {
  const object = project.objects.find(value => value.id === objectId && value.squishy && !value.hidden);
  if (!object || !world.every(Number.isFinite)) return undefined;
  const matrix = new Matrix4().compose(new Vector3(...sample(project, 'model', 'position', time, objectId)),
    toQuaternion(sample(project, 'model', 'rotation', time, objectId)), new Vector3(...sample(project, 'model', 'scale', time, objectId)));
  const local = new Vector3(...world).applyMatrix4(matrix.invert());
  return [local.x / object.dimensions[0] * 2, local.y / object.dimensions[1] * 2 - 1, local.z / object.dimensions[2] * 2];
}

export function sampleSquish(project: Project, time: number, objectId: string): SquishPose | undefined {
  if (!project.objects.some(object => object.id === objectId && object.squishy)) return undefined;
  const clip = clipAt(project, time, objectId), samples = clip?.deformation?.samples;
  if (!clip || !samples?.length) return undefined;
  return sampleSquishSamples(samples, clipSourceTime(clip, time));
}

function sampleSquishSamples(samples: SquishSample[], sourceTime: number): SquishPose {
  if (sourceTime <= samples[0].time) return { point: [...samples[0].point], amount: samples[0].amount };
  const last = samples[samples.length - 1];
  if (sourceTime >= last.time) return { point: [...last.point], amount: last.amount };
  let low = 1, high = samples.length - 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (samples[middle].time <= sourceTime) low = middle + 1;
    else high = middle;
  }
  const a = samples[low - 1], b = samples[low], progress = (sourceTime - a.time) / (b.time - a.time);
  const direction = new Vector3(...a.point).lerp(new Vector3(...b.point), progress);
  // Opposite contacts can cancel while interpolating; keep a finite surface direction.
  if (direction.lengthSq() < 1e-8) direction.fromArray(b.point);
  return { point: direction.normalize().toArray() as Vec3, amount: a.amount + (b.amount - a.amount) * progress };
}

export function makeSquishAnimation(object: SceneObject, duration: number, samples: SquishSample[], anchor?: { position: Vec3; rotation: Vec3; scale: Vec3 }): AnimationAsset {
  if (!object.squishy) throw new Error('Select a squishy ball to record deformation.');
  const deformation = { samples: structuredClone(samples) };
  validateSquishDeformation(deformation, duration, false);
  const frames = Math.round(duration * 30);
  if (!Number.isFinite(duration) || duration < 1 / 30 || duration > MAX_COMPOSITION_DURATION || Math.abs(duration * 30 - frames) > .0001) throw new Error('Invalid squish recording duration.');
  deformation.samples = Array.from({ length: frames + 1 }, (_, frame) => ({ time: frame / 30, ...sampleSquishSamples(deformation.samples, frame / 30) }));
  return { id: uid(), name: 'Squishy ball capture', kind: 'box', source: 'edited', duration,
    tracks: anchor ? (['position', 'rotation', 'scale'] as const).map(channel => ({ objectId: object.id, target: 'model', channel,
      keys: [{ id: uid(), time: 0, value: [...anchor[channel]], ease: 'linear' }] })) : [], deformation };
}
