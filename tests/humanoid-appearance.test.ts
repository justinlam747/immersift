import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import request from 'supertest';
import { BoxGeometry, MeshStandardMaterial, SkinnedMesh, Texture, Scene } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { makeObject, makeProject, parseProject, validateProject } from '../src/core/project';
import { objectFromSpec, objectSpecSchema, sceneSignature } from '../src/core/proposals';
import { projectPreview } from '../src/core/projectPreview';
import { NEUTRAL_CLAY_COLOR, NEUTRAL_CLAY_ROUGHNESS, skinSettings } from '../src/core/humanoidAppearance';
import { createViewportShading } from '../src/scene/renderMode';
import { studio } from '../src/core/store';
import { buildMannequin } from '../src/scene/mannequin';
import { createHumanoidAppearance } from '../src/scene/humanoidAppearance';
import { createApp } from '../server/app';
import { mockProviders } from './fixtures/providers';
import { panoramaPng } from './fixtures/skybox';

async function mannequin() {
  const bytes = await readFile('public/models/humanoid.glb');
  return buildMannequin((await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')).scene);
}
describe('humanoid appearance', () => {
  it('defaults body and joints to the same neutral clay material in rendered and solid views', async () => {
    const model = await mannequin(), shading = createViewportShading(), scene = new Scene();
    scene.add(model.root);
    try {
      const colors = model.meshes.map(mesh => (mesh.material as MeshStandardMaterial).color.getHexString());
      expect(new Set(colors)).toEqual(new Set([NEUTRAL_CLAY_COLOR.slice(1)]));
      for (const mesh of model.meshes) {
        const material = mesh.material as MeshStandardMaterial;
        expect(material.roughness).toBe(NEUTRAL_CLAY_ROUGHNESS); expect(material.metalness).toBe(0);
        expect(material.map).toBeNull(); expect(material.vertexColors).toBe(false);
      }
      for (const mode of ['rendered', 'solid'] as const) shading.render(mode, scene, model.meshes, () => {
        expect(new Set(model.meshes.map(mesh => (mesh.material as MeshStandardMaterial).color.getHexString()))).toEqual(new Set(colors));
      });
    } finally { shading.dispose(); model.dispose(); }
  });
  it('keeps imported character materials and explicit color choices intact', () => {
    const texture = new Texture(), material = new MeshStandardMaterial({ color: '#123456', map: texture, roughness: .3, metalness: .4, vertexColors: true });
    const geometry = new BoxGeometry(), mesh = new SkinnedMesh(geometry, material);
    const appearance = createHumanoidAppearance([mesh], undefined, true);
    try {
      appearance.update(); expect(material.color.getHexString()).toBe('123456'); expect(material.map).toBe(texture);
      expect(material.roughness).toBe(.3); expect(material.metalness).toBe(.4); expect(material.vertexColors).toBe(true);
      appearance.update({ preset: 'mannequin', bodyColor: '#abcdef' }); expect(material.color.getHexString()).toBe('abcdef');
      appearance.update(); expect(material.color.getHexString()).toBe('123456');
    } finally { appearance.dispose(); texture.dispose(); material.dispose(); geometry.dispose(); }
  });
  it('converts retired character presets into ordinary editable colors', () => {
    for (const appearance of ['spider', { preset: 'spider' }, { preset: 'spider', bodyColor: '#abcdef' }]) {
      const project = makeProject();
      const imported = parseProject(JSON.stringify({ ...project, objects: [{ ...project.objects[0], appearance }] }));
      expect(imported.objects[0].appearance).toEqual({ preset: 'mannequin', bodyColor: typeof appearance === 'object' && appearance.bodyColor ? '#abcdef' : '#b92134', accentColor: '#16498e' });
      expect(() => projectPreview(imported)).not.toThrow();
      expect(projectPreview(JSON.parse(JSON.stringify({ ...project, objects: [{ ...project.objects[0], appearance }] }))).objects[0].appearance).toEqual(imported.objects[0].appearance);
    }
  });
  it('preserves independent appearances through history, previews, JSON and object reuse', () => {
    const project = makeProject(); project.objects.push({ ...makeObject('humanoid'), id: 'second' });
    project.objects[0].appearance = { preset: 'graphite' };
    studio.openProject(project); studio.selectObject('second');
    studio.object({ appearance: { preset: 'clay', bodyColor: '#abcdef' } });
    const changed = studio.get().project;
    expect(changed.objects[0].appearance).toEqual({ preset: 'graphite' });
    expect(parseProject(JSON.stringify(changed))).toEqual(changed);
    expect(projectPreview(changed).objects[1].appearance).toEqual(changed.objects[1].appearance);
    expect(sceneSignature(changed)).not.toBe(sceneSignature(project));
    const { id: _id, position: _position, rotation: _rotation, ...spec } = changed.objects[1];
    expect(objectFromSpec(spec, makeProject()).appearance).toEqual(spec.appearance);
    studio.undo(); expect(studio.get().project.objects[1].appearance).toBeUndefined();
    studio.redo(); expect(studio.get().project.objects[1].appearance).toEqual(spec.appearance);
    for (const appearance of [{ preset: 'unknown' }, { preset: 'clay', bodyColor: 'red' }, { preset: 'clay', textureAssetId: '../bad' }])
      expect(() => parseProject(JSON.stringify({ ...project, objects: [{ ...project.objects[0], appearance }] }))).toThrow();
    const prop = { ...makeObject('box'), appearance: { preset: 'clay' as const } };
    expect(() => validateProject({ ...makeProject(), objects: [prop] })).toThrow();
    expect(objectSpecSchema.safeParse({ name: prop.name, kind: prop.kind, dimensions: prop.dimensions, referenceAssetIds: [], appearance: prop.appearance }).success).toBe(false);
  });
  it('retains the rig and has a usable body UV atlas, with reversible color changes', async () => {
    const model = await mannequin(), other = await mannequin();
    try {
      const body = model.meshes.find(mesh => (mesh.material as MeshStandardMaterial).name === 'M_Main')!;
      const uv = body.geometry.getAttribute('uv');
      expect(new Set(Array.from(uv.array)).size).toBeGreaterThan(100);
      expect(Math.max(...Array.from(uv.array))).toBeLessThanOrEqual(1);
      const positions = Array.from(body.geometry.getAttribute('position').array), weights = Array.from(body.geometry.getAttribute('skinWeight').array);
      const original = (body.material as MeshStandardMaterial).color.getHexString();
      model.appearance.update({ preset: 'clay', bodyColor: '#ff0000' });
      expect((body.material as MeshStandardMaterial).color.getHexString()).toBe('ff0000');
      expect((other.meshes.find(mesh => (mesh.material as MeshStandardMaterial).name === 'M_Main')!.material as MeshStandardMaterial).color.getHexString()).toBe(original);
      model.appearance.update({ preset: 'graphite' }); expect((body.material as MeshStandardMaterial).color.getHexString()).toBe('444c56');
      model.appearance.update();
      expect((body.material as MeshStandardMaterial).color.getHexString()).toBe(original);
      expect((body.material as MeshStandardMaterial).vertexColors).toBe(false);
      const colors = body.geometry.getAttribute('color');
      model.appearance.update({ preset: 'graphite', bodyColor: '#ff0000' });
      expect(body.geometry.getAttribute('color')).toBe(colors);
      expect(Array.from(body.geometry.getAttribute('position').array)).toEqual(positions);
      expect(Array.from(body.geometry.getAttribute('skinWeight').array)).toEqual(weights);
    } finally { model.dispose(); other.dispose(); }
  });
  it('discards stale textures, blocks incomplete captures and disposes texture resources', async () => {
    const model = await mannequin();
    const requests = new Map<string, { resolve: (texture: Texture) => void; reject: () => void }>();
    const appearance = createHumanoidAppearance(model.meshes, id => new Promise((resolve, reject) => requests.set(id, { resolve, reject: () => reject(new Error('missing')) })));
    const first = new Texture(), latest = new Texture();
    const disposeFirst = vi.spyOn(first, 'dispose'), disposeLatest = vi.spyOn(latest, 'dispose');
    try {
      appearance.update({ preset: 'clay', textureAssetId: 'old' });
      expect(() => appearance.assertReady()).toThrow('Wait');
      const ready = appearance.ready({ preset: 'clay', textureAssetId: 'new' });
      requests.get('old')!.resolve(first); requests.get('new')!.resolve(latest); await ready;
      expect(disposeFirst).toHaveBeenCalledOnce(); expect(appearance.loaded).toBe(true); expect(latest.flipY).toBe(false);
      const body = model.meshes.find(mesh => (mesh.material as MeshStandardMaterial).name === 'M_Main')!;
      expect((body.material as MeshStandardMaterial).map).toBe(latest);
      const failure = appearance.ready({ preset: 'clay', textureAssetId: 'missing' });
      requests.get('missing')!.reject(); await expect(failure).rejects.toThrow('could not load');
      expect(appearance.loaded).toBe(false); expect(disposeLatest).toHaveBeenCalledOnce();
      await appearance.ready(); expect(appearance.loaded).toBe(true); expect((body.material as MeshStandardMaterial).map).toBeNull();
      const late = new Texture(), disposeLate = vi.spyOn(late, 'dispose');
      appearance.update({ preset: 'clay', textureAssetId: 'late' }); appearance.dispose(); requests.get('late')!.resolve(late);
      await Promise.resolve(); expect(disposeLate).toHaveBeenCalledOnce();
    } finally { appearance.dispose(); model.dispose(); }
  });
});

describe('humanoid texture storage', () => {
  let context: Awaited<ReturnType<typeof createApp>>, directory: string;
  beforeAll(async () => { directory = await mkdtemp(path.join(os.tmpdir(), 'composition-texture-')); context = await createApp({ dataDir: directory, providers: mockProviders }); });
  afterAll(async () => { if (path.resolve(directory).startsWith(path.join(os.tmpdir(), 'composition-texture-'))) await rm(directory, { recursive: true, force: true }); });
  it('decodes textures and preserves them in saved scenes and reusable characters', async () => {
    const response = await request(context.app).post('/api/assets?role=texture').set('Content-Type', 'image/png').send(panoramaPng()).expect(201);
    expect(response.body).toMatchObject({ role: 'texture', width: 4, height: 2 });
    const project = makeProject(); project.objects[0].appearance = { preset: 'clay', textureAssetId: response.body.id };
    await request(context.app).put(`/api/projects/${project.id}`).send(project).expect(200);
    expect((await request(context.app).get(`/api/projects/${project.id}`)).body.objects[0].appearance).toEqual(project.objects[0].appearance);
    const { id: _id, position: _position, rotation: _rotation, ...spec } = project.objects[0];
    const saved = await request(context.app).post('/api/objects').send(spec).expect(201);
    expect(saved.body.object.appearance).toEqual(spec.appearance);
    const reference = await request(context.app).post('/api/assets?role=reference').set('Content-Type', 'image/png').send(panoramaPng()).expect(201);
    spec.appearance = { ...skinSettings(spec.appearance), textureAssetId: reference.body.id };
    await request(context.app).post('/api/objects').send(spec).expect(400);
    project.objects[0].appearance = spec.appearance;
    await request(context.app).put(`/api/projects/${project.id}`).send(project).expect(400);
    project.objects[0].appearance.textureAssetId = 'missing';
    await request(context.app).put(`/api/projects/${project.id}`).send(project).expect(404);
  });
  it('rejects corrupt, oversized and unsupported texture uploads', async () => {
    for (const bytes of [Buffer.from('broken'), panoramaPng().subarray(0, 40), panoramaPng(4097, 1), Buffer.alloc(10_000_001)]) {
      const response = await request(context.app).post('/api/assets?role=texture').set('Content-Type', 'image/png').send(bytes).expect(400);
      expect(response.body.error.code).toBe('INVALID_TEXTURE');
    }
  });
  it('keeps storage failures distinct from invalid texture data', async () => {
    const save = vi.spyOn(context.store, 'asset').mockRejectedValueOnce(new Error('disk unavailable'));
    try {
      const response = await request(context.app).post('/api/assets?role=texture').set('Content-Type', 'image/png').send(panoramaPng()).expect(500);
      expect(response.body.error.code).not.toBe('INVALID_TEXTURE');
    } finally { save.mockRestore(); }
  });
});
