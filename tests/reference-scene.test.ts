import { describe, expect, it } from 'vitest';
import { Box3, MeshStandardMaterial, PerspectiveCamera, Vector3 } from 'three';
import { makeProject, parseProject, toQuaternion, validateProject } from '../src/core/project';
import { propGeometrySchema } from '../src/core/propGeometry';
import { buildReferenceScene, REFERENCE_SHAPES, referenceSceneCamera, referenceScenePlanSchema, type ReferenceScenePlan } from '../src/core/referenceScene';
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
    expect(featured.geometry!.parts.length - bare.geometry!.parts.length).toBe(12);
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
});
