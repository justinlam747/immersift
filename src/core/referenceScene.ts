import { z } from 'zod';
import { Box3, MathUtils, PerspectiveCamera, Vector3 } from 'three';
import { fromQuaternion, HUMANOID_DIMENSIONS, objectPosition, toQuaternion, uid, validId, type SceneObject, type ShotCamera, type Vec3 } from './project';
import type { PropGeometry } from './propGeometry';

export const REFERENCE_SHAPES = ['building', 'tower', 'tree', 'pine', 'palm', 'bush', 'road', 'ground', 'car', 'streetlight', 'bench', 'rock'] as const;
const vector = (min: number, max: number) => z.tuple([z.number().finite().min(min).max(max), z.number().finite().min(min).max(max), z.number().finite().min(min).max(max)]);
export const referenceScenePlanSchema = z.object({ layout: z.literal('surround').optional(), objects: z.array(z.object({
  name: z.string().trim().min(1).max(120), template: z.enum(REFERENCE_SHAPES),
  dimensions: vector(.05, 20), position: vector(-50, 50), rotation: vector(-180, 180),
  windowRows: z.number().int().min(0).max(4).default(0), windowColumns: z.number().int().min(0).max(4).default(0),
}).strict()).min(1).max(24) }).strict();
export type ReferenceScenePlan = z.infer<typeof referenceScenePlanSchema>;
export type ReferenceSceneAnchor = { position: Vec3; heading: number; height: number; radius: number };
export const defaultReferenceAnchor = (): ReferenceSceneAnchor => ({ position: [0, 0, 0], heading: 0, height: HUMANOID_DIMENSIONS[1], radius: .5 });
const performanceClearance = (anchor: ReferenceSceneAnchor) => Math.max(4, anchor.radius + 1.5, anchor.height * 2.5);

// All reference features share one flat gray material. The renderer normalizes
// each template to the requested dimensions with its bottom at the object pivot.
const GRAY = '#b3b3b3';
type Part = PropGeometry['parts'][number];
const part = (shape: Part['shape'], position: Vec3, size: Vec3, rotation: Vec3 = [0, 0, 0]): Part => ({ shape, position, size, rotation, color: GRAY });
const box = (position: Vec3, size: Vec3, rotation?: Vec3) => part('box', position, size, rotation);
const crown = (position: Vec3, size: Vec3, rotation: Vec3 = [0, 15, 0]) => part('sphere', position, size, rotation);

function windows(rows: number, columns: number, height: number): Part[] {
  const parts: Part[] = [];
  // All four facades must read from an orbiting camera. Share a bounded window
  // budget across them, leaving room for the building/tower silhouette parts.
  const count = Math.min(7, rows * columns);
  for (let cell = 0; cell < count; cell++) {
    const index = count === 1 ? 0 : Math.round(cell * (rows * columns - 1) / (count - 1));
    const row = Math.floor(index / columns), column = index % columns;
    const y = .12 + (row + .5) / rows * (height - .2);
    const x = -.36 + (column + .5) / columns * .72;
    const width = Math.min(.16, .5 / columns), windowHeight = Math.min(.12, .4 / rows);
    for (const side of [-.5, .5]) {
      parts.push(box([x, y, side], [width, windowHeight, .025]));
      parts.push(box([side, y, x], [.025, windowHeight, width]));
    }
  }
  return parts;
}

function templateGeometry(object: ReferenceScenePlan['objects'][number]): PropGeometry {
  let parts: Part[];
  switch (object.template) {
    case 'building': parts = [box([0, .43, 0], [1, .86, 1]), box([0, .93, 0], [1.06, .14, 1.06]), ...windows(object.windowRows, object.windowColumns, .86)]; break;
    case 'tower': parts = [box([0, .375, 0], [1, .75, 1]), box([0, .8, 0], [.72, .1, .72]), box([0, .89, 0], [.48, .08, .48]), part('cone', [0, .965, 0], [.22, .15, .22]), ...windows(object.windowRows, object.windowColumns, .75)]; break;
    case 'tree': parts = [part('cylinder', [0, .28, 0], [.14, .56, .14]), crown([0, .74, 0], [.85, .52, .85]), crown([-.2, .58, .05], [.58, .47, .6]), crown([.21, .61, -.04], [.57, .5, .61])]; break;
    case 'pine': parts = [part('cylinder', [0, .2, 0], [.12, .4, .12]), part('cone', [0, .43, 0], [1, .5, 1]), part('cone', [0, .64, 0], [.78, .5, .78]), part('cone', [0, .83, 0], [.5, .42, .5])]; break;
    case 'palm': parts = [part('cylinder', [0, .4, 0], [.09, .8, .09]), crown([0, .82, 0], [.18, .14, .18]), ...Array.from({ length: 6 }, (_, index) => {
      const angle = index * Math.PI / 3;
      return part('cone', [.25 * Math.cos(angle), .85, -.25 * Math.sin(angle) || 0], [.17, .65, .07], [0, index * 60, -76]);
    })]; break;
    case 'bush': parts = [crown([0, .3, 0], [.75, .6, .75]), crown([-.25, .23, .08], [.58, .46, .65]), crown([.25, .24, -.06], [.6, .48, .62])]; break;
    case 'road': parts = [box([0, .5, 0], [1, 1, 1]), box([-.47, .95, 0], [.06, .1, 1]), box([.47, .95, 0], [.06, .1, 1])]; break;
    case 'ground': parts = [box([0, .5, 0], [1, 1, 1])]; break;
    case 'car': parts = [box([0, .3, 0], [.8, .3, 1]), box([0, .58, -.05], [.67, .3, .54]), ...[-.4, .4].flatMap(x => [-.3, .3].map(z => part('cylinder', [x, .13, z], [.26, .13, .26], [0, 0, 90])))]; break;
    case 'streetlight': parts = [part('cylinder', [0, .45, 0], [.07, .9, .07]), box([.2, .91, 0], [.46, .05, .06]), box([.38, .87, 0], [.23, .06, .15]), part('cylinder', [0, .035, 0], [.2, .07, .2])]; break;
    case 'bench': parts = [box([0, .42, 0], [1, .09, .5]), box([0, .69, -.22], [1, .46, .08], [-8, 0, 0]), ...[-.36, .36].flatMap(x => [-.16, .16].map(z => box([x, .2, z], [.08, .4, .08])))]; break;
    case 'rock': parts = [crown([0, .4, 0], [1, .8, .86], [9, 21, 7])]; break;
  }
  return { parts, lowPoly: true };
}

function referenceObjects(plan: ReferenceScenePlan, sourceAssetId: string): SceneObject[] {
  if (!validId(sourceAssetId)) throw new Error('A reference scene needs a valid source image.');
  return referenceScenePlanSchema.parse(plan).objects.map(object => ({
    id: uid(), kind: 'box', name: object.name, dimensions: [...object.dimensions],
    position: [...object.position], rotation: [...object.rotation], scale: [1, 1, 1],
    referenceAssetIds: [sourceAssetId], geometry: templateGeometry(object),
  }));
}

export function buildReferenceScene(plan: ReferenceScenePlan, sourceAssetId: string, anchor = defaultReferenceAnchor()): SceneObject[] {
  if (plan.layout === 'surround') return buildSurroundingScene(plan, sourceAssetId, anchor);
  const objects = referenceObjects(plan, sourceAssetId);
  const originalBounds = referenceBounds(objects), size = originalBounds.getSize(new Vector3());
  const factor = Math.min(1, 14 / Math.max(size.x, size.y, size.z));
  for (const object of objects) {
    object.position = object.position.map(value => value * factor) as Vec3;
    object.dimensions = object.dimensions.map(value => Math.max(.05, value * factor)) as Vec3;
  }
  // Photo scale is arbitrary. Keep a compact, centered blockout in the editor
  // while preserving relative spacing, and keep thin surfaces editable at .05m.
  const bounds = referenceBounds(objects), center = bounds.getCenter(new Vector3());
  for (const object of objects) object.position = [object.position[0] - center.x, object.position[1] - bounds.min.y, object.position[2] - center.z];
  return objects;
}

function buildSurroundingScene(plan: ReferenceScenePlan, sourceAssetId: string, anchor: ReferenceSceneAnchor): SceneObject[] {
  const parsed = referenceScenePlanSchema.parse(plan);
  const surface = parsed.objects.filter(object => object.template === 'ground');
  const groundTop = surface.length ? Math.max(...surface.map(object => object.position[1] + object.dimensions[1])) : 0;
  const specs = parsed.objects.filter(object => object.template !== 'ground');
  const objects = specs.length ? referenceObjects({ objects: specs }, sourceAssetId) : [];
  if (!specs.some(object => object.template !== 'road')) objects.push(...referenceObjects({ objects: [{ name: 'Inferred terrain', template: 'rock', dimensions: [8, 3, 6], position: [0, 0, -10], rotation: [0, 0, 0], windowRows: 0, windowColumns: 0 }] }, sourceAssetId));
  const clearance = performanceClearance(anchor);
  const occupied = new Set<number>();
  const quadrant = (x: number, z: number) => (Math.round(Math.atan2(x, -z) / (Math.PI / 2)) + 4) % 4;
  const obstacles: SceneObject[] = [];
  for (const [index, object] of objects.entries()) {
    if (specs[index]?.template === 'road') {
      object.rotation = [0, object.rotation[1], 0]; object.position[1] = -object.dimensions[1] + .002;
      continue;
    }
    object.position[1] = Math.max(0, object.position[1] - groundTop);
    object.position[1] -= Math.min(0, referenceBounds([object]).min.y);
    const radius = clearance + footprintRadius(object);
    const distance = Math.hypot(object.position[0], object.position[2]);
    if (distance < radius) {
      const angle = distance > 1e-6 ? Math.atan2(object.position[0], -object.position[2]) : index * Math.PI / 2;
      object.position[0] = Math.sin(angle) * radius; object.position[2] = -Math.cos(angle) * radius;
    }
    occupied.add(quadrant(object.position[0], object.position[2])); obstacles.push(object);
  }
  // A single photo may describe only the forward view. Complete missing sides
  // with explicitly named approximations of its reusable features, not a model
  // reconstruction or another image-generation request. At most four copies.
  const backdrops = [...obstacles].sort((a, b) => b.dimensions[1] * Math.max(b.dimensions[0], b.dimensions[2]) - a.dimensions[1] * Math.max(a.dimensions[0], a.dimensions[2]));
  let completion = 0;
  for (let side = 0; side < 4 && backdrops.length; side++) {
    if (occupied.has(side)) continue;
    const source = backdrops[completion++ % backdrops.length], copy = structuredClone(source);
    copy.id = uid(); copy.name = `Inferred ${['forward', 'right', 'rear', 'left'][side]} · ${source.name}`.slice(0, 120);
    copy.rotation = fromQuaternion(toQuaternion([0, side * 90, 0]).multiply(toQuaternion(copy.rotation)));
    const radius = Math.max(10, clearance + 3) + footprintRadius(copy);
    const angle = side * Math.PI / 2;
    copy.position = [Math.sin(angle) * radius, source.position[1], -Math.cos(angle) * radius];
    objects.push(copy);
  }
  const bounds = referenceBounds(objects);
  const halfWidth = Math.max(12, Math.abs(bounds.min.x) + 3, Math.abs(bounds.max.x) + 3, clearance + 3);
  const halfDepth = Math.max(12, Math.abs(bounds.min.z) + 3, Math.abs(bounds.max.z) + 3, clearance + 3);
  if (halfWidth > 100 || halfDepth > 100) throw new Error('This surrounding set is too large for the editor. Reduce the humanoid scale and try again.');
  const floor = referenceObjects({ objects: [{ name: surface[0]?.name ?? 'Reference ground', template: 'ground', dimensions: [20, .05, 20], position: [0, -.05, 0], rotation: [0, 0, 0], windowRows: 0, windowColumns: 0 }] }, sourceAssetId)[0];
  floor.scale = [halfWidth / 10, 1, halfDepth / 10]; objects.push(floor);
  const heading = toQuaternion([0, anchor.heading, 0]);
  for (const object of objects) {
    object.position = new Vector3(...object.position).applyQuaternion(heading).add(new Vector3(...anchor.position)).toArray() as Vec3;
    object.rotation = fromQuaternion(heading.clone().multiply(toQuaternion(object.rotation))).map(value => value || 0) as Vec3;
  }
  return objects;
}

function footprintRadius(object: SceneObject) {
  const bounds = referenceBounds([object]);
  return Math.hypot(Math.max(Math.abs(bounds.min.x - object.position[0]), Math.abs(bounds.max.x - object.position[0])),
    Math.max(Math.abs(bounds.min.z - object.position[2]), Math.abs(bounds.max.z - object.position[2])));
}

function referenceBounds(objects: SceneObject[]): Box3 {
  const bounds = new Box3();
  for (const object of objects) {
    const rotation = toQuaternion(object.rotation), position = new Vector3(...objectPosition(object));
    for (const x of [-.5, .5]) for (const y of [0, 1]) for (const z of [-.5, .5]) {
      const corner = new Vector3(x * object.dimensions[0], y * object.dimensions[1], z * object.dimensions[2]);
      corner.multiply(new Vector3(...object.scale)).applyQuaternion(rotation).add(position); bounds.expandByPoint(corner);
    }
  }
  return bounds;
}

export function referenceSceneCamera(objects: SceneObject[], anchor?: ReferenceSceneAnchor): ShotCamera {
  if (anchor) {
    const height = Math.max(.5, anchor.height), origin = new Vector3(...anchor.position);
    const camera = new PerspectiveCamera(38, 16 / 9, .05, 500);
    const distance = Math.min(height * 2, performanceClearance(anchor) * .8);
    camera.position.copy(origin).add(new Vector3(0, height * .85, distance).applyQuaternion(toQuaternion([0, anchor.heading, 0])));
    camera.lookAt(origin.clone().add(new Vector3(0, height * .5, 0)));
    return { position: camera.position.toArray() as Vec3, rotation: fromQuaternion(camera.quaternion).map(value => value || 0) as Vec3 };
  }
  const bounds = referenceBounds(objects);
  if (bounds.isEmpty()) bounds.set(new Vector3(-.5, 0, -.5), new Vector3(.5, 1, .5));
  const center = bounds.getCenter(new Vector3()), radius = Math.max(.5, bounds.getSize(new Vector3()).length() / 2);
  // Match the editor's 38-degree, 16:9 shot camera. A sphere fit also covers
  // objects whose rotation makes their axis-aligned bounds wider than expected.
  const camera = new PerspectiveCamera(38, 16 / 9, .05, 500);
  const distance = radius / Math.sin(MathUtils.degToRad(camera.fov / 2)) * 1.12;
  camera.position.copy(center).add(new Vector3(0, .45, 1).normalize().multiplyScalar(distance));
  camera.lookAt(center);
  return { position: camera.position.toArray() as Vec3, rotation: fromQuaternion(camera.quaternion) };
}
