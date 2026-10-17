import { describe, expect, it } from 'vitest';
import { Box3, MeshStandardMaterial, PerspectiveCamera, Vector3 } from 'three';
import { makeProject, parseProject, toQuaternion, validateProject } from '../src/core/project';
import { propGeometrySchema } from '../src/core/propGeometry';
import { buildReferenceScene, defaultReferenceAnchor, REFERENCE_SHAPES, referenceSceneCamera, referenceScenePlanSchema, type ReferenceScenePlan } from '../src/core/referenceScene';
import { createProp } from '../src/scene/prop';

const spec = (template: typeof REFERENCE_SHAPES[number] = 'building') => ({ name: `Reference ${template}`, template, dimensions: [2, 3, 1.5], position: [0, 0, 0], rotation: [0, 0, 0] });
const allTemplates = () => referenceScenePlanSchema.parse({ objects: REFERENCE_SHAPES.map(template => ({ ...spec(template), windowRows: 4, windowColumns: 4 })) });

describe('reference scene plans', () => {
  it('defaults omitted windows and rejects invalid, unbounded or arbitrary geometry', () => {
    expect(referenceScenePlanSchema.parse({ objects: [spec()] }).objects[0]).toMatchObject({ windowRows: 0, windowColumns: 0 });
    for (const objects of [[], Array(25).fill(spec()), [{ ...spec(), name: ' ' }], [{ ...spec(), template: 'unknown' }],
      [{ ...spec(), dimensions: [0, 1, 1] }], [{ ...spec(), dimensions: [1, Infinity, 1] }], [{ ...spec(), position: [51, 0, 0] }],
      [{ ...spec(), rotation: [0, 181, 0] }], [{ ...spec(), windowRows: 5 }], [{ ...spec(), windowColumns: 1.5 }], [{ ...spec(), geometry: { parts: [] } }]]) {
      expect(referenceScenePlanSchema.safeParse({ objects }).success).toBe(false);
    }
  });

  it('builds reusable deterministic templates with fresh IDs and independent transforms', () => {
    const plan = allTemplates(), first = buildReferenceScene(plan, 'source-image'), second = buildReferenceScene(plan, 'source-image');
    expect(first).toHaveLength(REFERENCE_SHAPES.length);
    expect(new Set([...first, ...second].map(object => object.id)).size).toBe(REFERENCE_SHAPES.length * 2);
    first.forEach((object, index) => {
      expect(object).toMatchObject({ kind: 'box', name: plan.objects[index].name, scale: [1, 1, 1], referenceAssetIds: ['source-image'] });
      expect(object.geometry).toEqual(second[index].geometry);
      expect(propGeometrySchema.safeParse(object.geometry).success).toBe(true);
      expect(object.geometry!.parts.length).toBeLessThanOrEqual(32);
      expect(new Set(object.geometry!.parts.map(part => part.color))).toEqual(new Set(['#b3b3b3']));
      expect(object.geometry!.lowPoly).toBe(true);
      expect(object.modelAssetId).toBeUndefined();
    });
    first[0].position[0] = 12; first[0].geometry!.parts[0].size[0] = 2;
    expect(plan.objects[0].position[0]).toBe(0); expect(second[0].geometry!.parts[0].size[0]).toBe(1);
    expect(() => buildReferenceScene(plan, '../source')).toThrow('valid source image');
  });

  it('renders every gray template with exact requested dimensions and bottom pivot', () => {
    for (const object of buildReferenceScene(allTemplates(), 'source-image')) {
      const prop = createProp(object), bounds = new Box3().setFromObject(prop.root), size = bounds.getSize(new Vector3());
      object.dimensions.forEach((value, axis) => expect(size.getComponent(axis), `${object.name} axis ${axis}`).toBeCloseTo(value));
      expect(bounds.min.y, object.name).toBeCloseTo(0);
      expect(bounds.getCenter(new Vector3()).x, object.name).toBeCloseTo(0);
      expect(bounds.getCenter(new Vector3()).z, object.name).toBeCloseTo(0);
      expect(new Set(prop.meshes.map(mesh => mesh.material)).size).toBe(1);
      for (const mesh of prop.meshes) {
        const material = mesh.material as MeshStandardMaterial;
        expect(material.color.getHexString()).toBe('b3b3b3'); expect(material.map).toBeNull(); expect(material.flatShading).toBe(true); expect(material.fog).toBe(false);
      }
      prop.dispose();
    }
  });

  it('adds windows as geometry, and distinct faceted tree silhouettes', () => {
    const bare = buildReferenceScene(referenceScenePlanSchema.parse({ objects: [spec()] }), 'source')[0];
    const featured = buildReferenceScene(referenceScenePlanSchema.parse({ objects: [{ ...spec(), windowRows: 2, windowColumns: 3 }] }), 'source')[0];
    expect(featured.geometry!.parts.length - bare.geometry!.parts.length).toBe(24);
    for (const side of [-.5, .5]) {
      expect(featured.geometry!.parts.some(part => part.position[0] === side)).toBe(true);
      expect(featured.geometry!.parts.some(part => part.position[2] === side)).toBe(true);
    }
    const treeTemplates = ['tree', 'pine', 'palm'] as const;
    const trees = buildReferenceScene(referenceScenePlanSchema.parse({ objects: treeTemplates.map(template => spec(template)) }), 'source');
    expect(new Set(trees.map(tree => JSON.stringify(tree.geometry))).size).toBe(3);
    expect(trees[1].geometry!.parts.some(part => part.shape === 'cone')).toBe(true);
    const prop = createProp(trees[0]), crown = prop.meshes[1].geometry;
    expect(crown.getAttribute('position').count).toBeLessThan(100); prop.dispose();
  });

  it('preserves the editable geometry and source reference when a project is saved', () => {
    const project = makeProject(); project.objects.push(...buildReferenceScene(allTemplates(), 'source-image'));
    expect(validateProject(project)).toEqual(project);
    const loaded = parseProject(JSON.stringify(project));
    expect(loaded.objects).toEqual(project.objects);
    loaded.objects[1].position[0] += 1;
    expect(project.objects[1].position[0]).toBe(0);
  });

  it('centers and scales large scenes as a group while retaining editable thin surfaces', () => {
    const plan = referenceScenePlanSchema.parse({ objects: [
      { ...spec(), position: [-45, 2, -30], dimensions: [8, 12, 8] },
      { ...spec('tree'), position: [45, 2, 30], dimensions: [4, 8, 4] },
      { ...spec('ground'), position: [0, 1, 0], dimensions: [20, .05, 20] },
    ] });
    const objects = buildReferenceScene(plan, 'source'), bounds = new Box3();
    for (const object of objects) {
      const base = new Vector3(...object.position), halfWidth = object.dimensions[0] / 2, halfDepth = object.dimensions[2] / 2;
      bounds.expandByPoint(base.clone().add(new Vector3(-halfWidth, 0, -halfDepth)));
      bounds.expandByPoint(base.clone().add(new Vector3(halfWidth, object.dimensions[1], halfDepth)));
    }
    const size = bounds.getSize(new Vector3()), center = bounds.getCenter(new Vector3());
    expect(Math.max(size.x, size.y, size.z)).toBeLessThanOrEqual(14.1);
    expect(center.x).toBeCloseTo(0); expect(center.z).toBeCloseTo(0); expect(bounds.min.y).toBeCloseTo(0);
    expect(objects.every(object => object.dimensions.every(value => value >= .05))).toBe(true);
    const scale = objects[0].dimensions[1] / 12;
    expect(objects[1].position[0] - objects[0].position[0]).toBeCloseTo(90 * scale);
    expect(objects[1].position[2] - objects[0].position[2]).toBeCloseTo(60 * scale);
    expect(objects[2].dimensions[1]).toBe(.05);
  });

  it('fits rotated objects within the initial camera and handles an empty scene', () => {
    const plan: ReferenceScenePlan = referenceScenePlanSchema.parse({ objects: [{ ...spec(), position: [-9, 0, -4], rotation: [0, 45, 0] }, { ...spec('tree'), position: [8, 0, 6] }] });
    const objects = buildReferenceScene(plan, 'source'), pose = referenceSceneCamera(objects);
    const camera = new PerspectiveCamera(38, 16 / 9, .05, 500);
    camera.position.fromArray(pose.position); camera.quaternion.copy(toQuaternion(pose.rotation)); camera.updateMatrixWorld(true);
    for (const object of objects) {
      for (const x of [-.5, .5]) for (const y of [0, 1]) for (const z of [-.5, .5]) {
        const point = new Vector3(x * object.dimensions[0], y * object.dimensions[1], z * object.dimensions[2]);
        point.applyQuaternion(toQuaternion(object.rotation)).add(new Vector3(...object.position)).project(camera);
        expect(Math.abs(point.x)).toBeLessThan(1); expect(Math.abs(point.y)).toBeLessThan(1); expect(Math.abs(point.z)).toBeLessThan(1);
      }
    }
    expect([...pose.position, ...pose.rotation, ...Object.values(referenceSceneCamera([])).flat()].every(Number.isFinite)).toBe(true);
  });

  it('completes a one-sided photograph around the actor, keeps the center open and covers the set with continuous ground', () => {
    const plan = referenceScenePlanSchema.parse({ layout: 'surround', objects: [
      { ...spec(), dimensions: [4, 12, 3], position: [0, .05, -1], rotation: [10, 35, 0] },
      { ...spec('tree'), position: [-1, .05, -1] },
      { ...spec('ground'), dimensions: [12, .05, 10], position: [0, 0, 0] },
    ] });
    const objects = buildReferenceScene(plan, 'city-photo'), ground = objects.at(-1)!;
    expect(objects.some(object => object.name.startsWith('Inferred'))).toBe(true);
    expect(objects).toHaveLength(6);
    const directions = new Set<number>();
    for (const object of objects.slice(0, -1)) {
      const prop = createProp(object); prop.root.position.fromArray(object.position); prop.root.quaternion.copy(toQuaternion(object.rotation));
      const bounds = new Box3().setFromObject(prop.root);
      const dx = Math.max(bounds.min.x, -bounds.max.x, 0), dz = Math.max(bounds.min.z, -bounds.max.z, 0);
      expect(Math.hypot(dx, dz)).toBeGreaterThanOrEqual(4 - 1e-6);
      expect(bounds.min.y).toBeGreaterThanOrEqual(-1e-6);
      expect(bounds.min.x).toBeGreaterThanOrEqual(-ground.dimensions[0] * ground.scale[0] / 2);
      expect(bounds.max.z).toBeLessThanOrEqual(ground.dimensions[2] * ground.scale[2] / 2);
      directions.add((Math.round(Math.atan2(object.position[0], -object.position[2]) / (Math.PI / 2)) + 4) % 4);
      prop.dispose();
    }
    expect(directions.size).toBe(4);
    expect(ground.position[1] + ground.dimensions[1]).toBeCloseTo(0);
    expect(objects[0].dimensions[1]).toBe(12);
    expect(objects.every(object => object.referenceAssetIds[0] === 'city-photo' && object.geometry!.lowPoly)).toBe(true);
    expect(parseProject(JSON.stringify({ ...makeProject(), objects })).objects).toEqual(objects);
  });

  it('anchors the complete set to a translated and rotated humanoid and starts the camera inside the set', () => {
    const plan = referenceScenePlanSchema.parse({ layout: 'surround', objects: [spec()] });
    const anchor = { position: [8, 2, -5] as [number, number, number], heading: 90, height: 1.9, radius: .5 };
    const base = buildReferenceScene(plan, 'photo'), moved = buildReferenceScene(plan, 'photo', anchor);
    moved.forEach((object, index) => {
      const expected = new Vector3(...base[index].position).applyQuaternion(toQuaternion([0, 90, 0])).add(new Vector3(...anchor.position));
      object.position.forEach((value, axis) => expect(value).toBeCloseTo(expected.getComponent(axis)));
    });
    const pose = referenceSceneCamera(moved, anchor), view = new PerspectiveCamera(38, 16 / 9, .05, 500);
    view.position.fromArray(pose.position); view.quaternion.copy(toQuaternion(pose.rotation)); view.updateMatrixWorld(true);
    const actorCenter = new Vector3(...anchor.position).add(new Vector3(0, anchor.height / 2, 0)).project(view);
    expect(actorCenter.x).toBeCloseTo(0); expect(actorCenter.y).toBeCloseTo(0);
    expect(Math.hypot(pose.position[0] - 8, pose.position[2] + 5)).toBeLessThan(4);
    const project = makeProject(); project.objects.push(...moved); expect(validateProject(project)).toBeDefined();
  });

  it('bounds completion geometry for a maximum-size plan and handles a photo with only a ground surface', () => {
    const plan = referenceScenePlanSchema.parse({ layout: 'surround', objects: Array.from({ length: 24 }, (_, index) => ({ ...spec(), name: `Building ${index}`, position: [index, 0, -10] })) });
    const objects = buildReferenceScene(plan, 'photo');
    expect(objects.length).toBeLessThanOrEqual(29);
    const project = makeProject(); project.objects.push(...objects); expect(validateProject(project)).toBeDefined();
    const ground = buildReferenceScene(referenceScenePlanSchema.parse({ layout: 'surround', objects: [spec('ground')] }), 'photo');
    expect(ground.length).toBeGreaterThan(1);
    expect(ground.at(-1)!.position[1]).toBeCloseTo(-.05);
    const roads = buildReferenceScene(referenceScenePlanSchema.parse({ layout: 'surround', objects: Array.from({ length: 24 }, () => spec('road')) }), 'photo');
    expect(roads.length).toBe(29);
    expect(validateProject({ ...makeProject(), objects: roads })).toBeDefined();
    expect(defaultReferenceAnchor().position).toEqual([0, 0, 0]);
  });
  it('frames a scaled humanoid fully while the camera stays in the clear performance area', () => {
    for (const height of [1.9, 3.8, 7.6]) {
      const anchor = { ...defaultReferenceAnchor(), height };
      const pose = referenceSceneCamera([], anchor), camera = new PerspectiveCamera(38, 16 / 9, .05, 500);
      camera.position.fromArray(pose.position); camera.quaternion.copy(toQuaternion(pose.rotation)); camera.updateMatrixWorld(true);
      for (const x of [-height * .2, height * .2]) for (const y of [0, height]) {
        const projected = new Vector3(x, y, 0).project(camera);
        expect(Math.abs(projected.x)).toBeLessThan(1); expect(Math.abs(projected.y)).toBeLessThan(1);
      }
      expect(Math.hypot(pose.position[0], pose.position[2])).toBeLessThan(Math.max(4, height * 2.5));
    }
  });
});
