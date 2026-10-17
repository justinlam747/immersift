import { describe, expect, it, vi } from 'vitest';
import { Box3, Vector3 } from 'three';
import { makeObject, makeProject, parseProject, validateProject } from '../src/core/project';
import { deskGeometry, propGeometrySchema } from '../src/core/propGeometry';
import { createProp } from '../src/scene/prop';
import { objectFromSpec, sceneSignature } from '../src/core/proposals';
import { projectPreview } from '../src/core/projectPreview';
import { makeSquishyBall } from '../src/core/squishyBall';
import { createPrimitiveGeometryPool } from '../src/scene/primitiveGeometry';

describe('composite props', () => {
  it('shares rigid geometry until its last owner closes without sharing selection materials', () => {
    const pool = createPrimitiveGeometryPool();
    const a = createProp({ ...makeObject('box'), geometry: deskGeometry() }, pool);
    const b = createProp({ ...makeObject('box'), geometry: deskGeometry() }, pool);
    const geometry = a.meshes[0].geometry, disposed = vi.fn(); geometry.addEventListener('dispose', disposed);
    expect(a.meshes.every(mesh => mesh.geometry === geometry)).toBe(true);
    expect(b.meshes.every(mesh => mesh.geometry === geometry)).toBe(true);
    expect(a.meshes[0].material).not.toBe(b.meshes[0].material);
    const before = (b.meshes[0].material as import('three').MeshStandardMaterial).emissive.clone();
    a.highlight(true);
    expect((b.meshes[0].material as import('three').MeshStandardMaterial).emissive.equals(before)).toBe(true);
    a.dispose(); a.dispose(); expect(disposed).not.toHaveBeenCalled();
    b.dispose(); expect(disposed).toHaveBeenCalledTimes(1);
    const c = createProp(makeObject('box')); expect(c.meshes[0].geometry).not.toBe(geometry); c.dispose();
  });
  it('releases an independent preview or export scope while the editor geometry stays alive', () => {
    const editor = createProp(makeObject('box'), createPrimitiveGeometryPool());
    const preview = createProp(makeObject('box'), createPrimitiveGeometryPool());
    expect(preview.meshes[0].geometry).not.toBe(editor.meshes[0].geometry);
    const closed = vi.fn(), alive = vi.fn();
    preview.meshes[0].geometry.addEventListener('dispose', closed); editor.meshes[0].geometry.addEventListener('dispose', alive);
    preview.dispose(); expect(closed).toHaveBeenCalledTimes(1); expect(alive).not.toHaveBeenCalled();
    editor.dispose(); expect(alive).toHaveBeenCalledTimes(1);
  });
  it('keeps deformable vertex data private', () => {
    const a = createProp(makeSquishyBall()), b = createProp(makeSquishyBall());
    const before = Array.from(b.meshes[0].geometry.getAttribute('position').array);
    expect(a.meshes[0].geometry).not.toBe(b.meshes[0].geometry);
    a.deform({ point: [0, 0, 1], amount: .5 });
    expect(Array.from(b.meshes[0].geometry.getAttribute('position').array)).toEqual(before);
    expect(Array.from(a.meshes[0].geometry.getAttribute('position').array)).not.toEqual(before);
    a.dispose(); b.dispose();
  });
  it('renders a desk with selectable parts, exact dimensions and a bottom pivot', () => {
    const object = { ...makeObject('box'), dimensions: [1.4, .75, .7] as [number, number, number], geometry: deskGeometry() };
    const prop = createProp(object);
    expect(prop.meshes).toHaveLength(5);
    expect(prop.meshes.every(mesh => mesh.userData.objectId === object.id)).toBe(true);
    const bounds = new Box3().setFromObject(prop.root), size = bounds.getSize(new Vector3());
    object.dimensions.forEach((value, axis) => expect(size.getComponent(axis)).toBeCloseTo(value));
    expect(bounds.min.y).toBeCloseTo(0);
    prop.resize([2, 1, 1]);
    expect(new Box3().setFromObject(prop.root).max.y).toBeCloseTo(1);
    prop.dispose();
  });
  it('preserves geometry through project, library and thumbnail contracts', () => {
    const project = makeProject(), object = { ...makeObject('box'), geometry: deskGeometry() };
    const before = sceneSignature(project); project.objects.push(object);
    const parsed = parseProject(JSON.stringify(project));
    expect(parsed.objects[1].geometry).toEqual(object.geometry);
    expect(projectPreview(parsed).objects[1].geometry).toEqual(object.geometry);
    const copy = objectFromSpec({ name: object.name, kind: object.kind, dimensions: object.dimensions, referenceAssetIds: [], geometry: object.geometry }, project);
    expect(copy.geometry).toEqual(object.geometry);
    expect(sceneSignature(parsed)).not.toBe(before);
  });
  it('rejects invalid or oversized geometry and geometry on a humanoid', () => {
    expect(propGeometrySchema.safeParse({ parts: Array(33).fill(deskGeometry().parts[0]) }).success).toBe(false);
    const geometry = deskGeometry(); geometry.parts[0].size[0] = NaN;
    expect(propGeometrySchema.safeParse(geometry).success).toBe(false);
    const project = makeProject(); project.objects[0].geometry = deskGeometry();
    expect(() => validateProject(project)).toThrow('Invalid prop geometry');
  });
  it('keeps legacy boxes intact', () => {
    const prop = createProp(makeObject('box'));
    expect(prop.meshes).toHaveLength(1); expect(prop.root.children).toHaveLength(1); prop.dispose();
  });
});
