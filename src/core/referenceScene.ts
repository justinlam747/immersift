import { z } from 'zod';
import { Box3, MathUtils, PerspectiveCamera, Vector3 } from 'three';
import { fromQuaternion, objectPosition, toQuaternion, uid, validId, type SceneObject, type ShotCamera, type Vec3 } from './project';
import type { PropGeometry } from './propGeometry';

export const REFERENCE_SHAPES = ['building', 'tower', 'tree', 'pine', 'palm', 'bush', 'road', 'ground', 'car', 'streetlight', 'bench', 'rock'] as const;
const vector = (min: number, max: number) => z.tuple([z.number().finite().min(min).max(max), z.number().finite().min(min).max(max), z.number().finite().min(min).max(max)]);
export const referenceScenePlanSchema = z.object({ objects: z.array(z.object({
  name: z.string().trim().min(1).max(120), template: z.enum(REFERENCE_SHAPES),
  dimensions: vector(.05, 20), position: vector(-50, 50), rotation: vector(-180, 180),
  windowRows: z.number().int().min(0).max(4).default(0), windowColumns: z.number().int().min(0).max(4).default(0),
}).strict()).min(1).max(24) }).strict();
export type ReferenceScenePlan = z.infer<typeof referenceScenePlanSchema>;

// All reference features share one flat gray material. The renderer normalizes
// each template to the requested dimensions with its bottom at the object pivot.
const GRAY = '#b3b3b3';
type Part = PropGeometry['parts'][number];
const part = (shape: Part['shape'], position: Vec3, size: Vec3, rotation: Vec3 = [0, 0, 0]): Part => ({ shape, position, size, rotation, color: GRAY });
const box = (position: Vec3, size: Vec3, rotation?: Vec3) => part('box', position, size, rotation);
const crown = (position: Vec3, size: Vec3, rotation: Vec3 = [0, 15, 0]) => part('sphere', position, size, rotation);

function windows(rows: number, columns: number, height: number): Part[] {
  const parts: Part[] = [];
  for (let row = 0; row < rows; row++) {
    const y = .12 + (row + .5) / rows * (height - .2);
    for (let column = 0; column < columns; column++) {
      const x = -.36 + (column + .5) / columns * .72;
      parts.push(box([x, y, .5], [Math.min(.16, .5 / columns), Math.min(.12, .4 / rows), .025]));
    }
    // Keep a second visible facade without exceeding the 32-part prop budget.
    const sideColumns = Math.min(columns, 3);
    for (let column = 0; column < sideColumns; column++) {
      const z = -.36 + (column + .5) / sideColumns * .72;
      parts.push(box([.5, y, z], [.025, Math.min(.12, .4 / rows), Math.min(.16, .5 / sideColumns)]));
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

export function buildReferenceScene(plan: ReferenceScenePlan, sourceAssetId: string): SceneObject[] {
  if (!validId(sourceAssetId)) throw new Error('A reference scene needs a valid source image.');
  const objects: SceneObject[] = referenceScenePlanSchema.parse(plan).objects.map(object => ({
    id: uid(), kind: 'box', name: object.name, dimensions: [...object.dimensions],
    position: [...object.position], rotation: [...object.rotation], scale: [1, 1, 1],
    referenceAssetIds: [sourceAssetId], geometry: templateGeometry(object),
  }));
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

export function referenceSceneCamera(objects: SceneObject[]): ShotCamera {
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
