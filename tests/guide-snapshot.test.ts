import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Group, PerspectiveCamera, Quaternion, Vector4, type Scene, type WebGLRenderTarget } from 'three';
import { CAMERA_ID, makeCamera, makeObject, makeProject, putKey, toQuaternion, type Project } from '../src/core/project';
import { studio } from '../src/core/store';
import { renderGuideSnapshot, sampleGuideScene, type GuideSceneObjects } from '../src/scene/guideScene';
import { appendShot, createShotSequence, replaceShotComposition, trimShot } from '../src/core/shots';

const fakes = vi.hoisted(() => ({ renders: [] as { position: number[]; camera: number[] }[], dispose: vi.fn(), lost: vi.fn(), encoderDispose: vi.fn(), finish: vi.fn(async () => new Blob(['frames'], { type: 'video/webm' })), ready: vi.fn(async () => {}), prepare: vi.fn(async () => {}) }));
vi.mock('three', async importOriginal => {
  const actual = await importOriginal<typeof import('three')>();
  return { ...actual, WebGLRenderer: class {
    domElement = { width: 1280, height: 720 }; shadowMap = {};
    toneMappingExposure = 1.1; autoClear = true; viewport = new Vector4(0, 0, 1280, 720); scissor = new Vector4(); scissorTest = false; target: WebGLRenderTarget | null = null;
    setPixelRatio() {} getPixelRatio() { return 1; } setSize() {}
    setViewport(x: number | Vector4, y?: number, width?: number, height?: number) { if (x instanceof Vector4) this.viewport.copy(x); else this.viewport.set(x, y!, width!, height!); }
    getViewport(value: Vector4) { return value.copy(this.viewport); }
    getScissor(value: Vector4) { return value.copy(this.scissor); } setScissor(value: Vector4) { this.scissor.copy(value); }
    getScissorTest() { return this.scissorTest; } setScissorTest(value: boolean) { this.scissorTest = value; }
    getRenderTarget() { return this.target; } setRenderTarget(value: WebGLRenderTarget | null) { this.target = value; }
    render() {} dispose = fakes.dispose; forceContextLoss = fakes.lost;
  } };
});
vi.mock('../src/scene/skybox', () => ({ createSkyboxController: () => ({ ready: async () => {}, dispose: () => {} }) }));
vi.mock('../src/scene/environment', () => ({ createEnvironmentController: (scene: Scene) => ({
  ready: fakes.ready, prepare: fakes.prepare, dispose: async () => {},
  render: (_: unknown, camera: PerspectiveCamera) => { fakes.renders.push({ position: scene.children.find(child => child.type === 'Group' && child.visible)?.position.toArray() ?? [], camera: camera.position.toArray() }); },
}) }));
vi.mock('../src/scene/guideEncoder', () => ({ createGuideEncoder: async () => ({ add: async () => {}, finish: fakes.finish, dispose: fakes.encoderDispose }) }));

beforeEach(() => { vi.clearAllMocks(); fakes.renders.length = 0; fakes.ready.mockImplementation(async () => {}); });
afterEach(() => vi.unstubAllGlobals());

describe('owned guide snapshots', () => {
  it('renders the requested block duration while retaining a valid full scene snapshot', async () => {
    vi.stubGlobal('VideoFrame', class { close() {} });
    const source = { ...makeProject(), objects: [] };
    const result = await renderGuideSnapshot(source, new PerspectiveCamera(), { duration: .1, fps: 30 });
    expect(result.project.duration).toBe(source.duration);
    expect(fakes.renders).toHaveLength(3);
    await expect(renderGuideSnapshot(source, new PerspectiveCamera(), { duration: 0 })).rejects.toThrow('render duration');
  });
  it('captures source and Orbit framing before loading and leaves the live editor playing at its playhead', async () => {
    vi.stubGlobal('VideoFrame', class { close() {} });
    const source = { ...makeProject(), duration: .1, objects: [makeObject('box')] };
    const fallback = new PerspectiveCamera(38, 2, .05, 60); fallback.position.set(3, 2, 5);
    studio.patch({ project: source, time: .05, playing: true, exporting: false });
    const exportWork = renderGuideSnapshot(source, fallback);
    source.objects[0].position[0] = 99; source.duration = 12; fallback.position.set(50, 50, 50);
    const result = await exportWork;
    expect(result.project.duration).toBe(.1); expect(result.project.objects[0].position[0]).toBe(1.5);
    expect(fakes.renders).toHaveLength(3); expect(fakes.renders.every(frame => frame.camera.join() === '3,2,5')).toBe(true);
    expect(fakes.renders.every(frame => frame.position.join() === '1.5,0,0')).toBe(true);
    expect(studio.get()).toMatchObject({ time: .05, playing: true, exporting: false });
    expect(studio.get().project).toBe(source); expect(fakes.encoderDispose).toHaveBeenCalledOnce(); expect(fakes.dispose).toHaveBeenCalledOnce(); expect(fakes.lost).toHaveBeenCalledOnce();
  });

  it('samples rig poses, dimensions, animation and film-camera motion using independent scene objects', () => {
    let project: Project = { ...makeProject(), camera: makeCamera() };
    project.objects[0].dimensions = [1.4, 3.8, .8];
    project = putKey(putKey(project, 'model', 'position', 0, [0, 0, 0], 'linear'), 'model', 'position', 2, [2, 0, 0], 'linear');
    project = putKey(putKey(project, 'head', 'rotation', 0, [0, 0, 0], 'linear'), 'head', 'rotation', 2, [0, 90, 0], 'linear');
    project = putKey(putKey(project, 'model', 'position', 0, [0, 1, 5], 'linear', undefined, CAMERA_ID), 'model', 'position', 2, [0, 1, 3], 'linear', undefined, CAMERA_ID);
    const root = new Group(), setJointPose = vi.fn(), camera = new PerspectiveCamera();
    const objects = { models: new Map([[project.objects[0].id, { root, bones: new Map([['head', {}]]), setJointPose, setHipsOffset: vi.fn() }]]), props: new Map() } as unknown as GuideSceneObjects;
    const original = structuredClone(project);
    sampleGuideScene(project, 1, objects, camera);
    expect(root.position.toArray()).toEqual([1, 0, 0]); expect(root.scale.toArray()).toEqual([2, 2, 2]);
    expect(setJointPose).toHaveBeenCalledWith('head', [0, 45, 0]); expect(camera.position.toArray()).toEqual([0, 1, 4]);
    expect(camera.quaternion.angleTo(toQuaternion(project.camera!.rotation))).toBeCloseTo(0);
    expect(project).toEqual(original);
    sampleGuideScene(project, 1, objects, camera); expect(root.scale.toArray()).toEqual([2, 2, 2]);
    expect(root.quaternion.angleTo(new Quaternion())).toBeCloseTo(0);
  });

  it('releases the independent renderer immediately when loading is canceled and does not encode', async () => {
    fakes.ready.mockImplementation(() => new Promise(() => {}));
    const source: Project = { ...makeProject(), objects: [], environment: { assetId: 'env', name: 'Environment', metricScale: 1, groundOffset: 0, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1,
      provenance: { name: 'Environment', prompt: 'Studio', quality: 'draft', worldId: 'world', model: 'marble-1.0-draft' } } };
    const controller = new AbortController(), work = renderGuideSnapshot(source, new PerspectiveCamera(), { signal: controller.signal });
    const rejected = expect(work).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort(); await rejected;
    expect(fakes.finish).not.toHaveBeenCalled(); expect(fakes.dispose).toHaveBeenCalledOnce(); expect(fakes.lost).toHaveBeenCalledOnce();
  });

  it('exports camera and character hard cuts using each trimmed shot source window', async () => {
    vi.stubGlobal('VideoFrame', class { close() {} });
    let source: Project = { ...makeProject(), objects: [makeObject('box')], camera: makeCamera() };
    source = putKey(putKey(source, 'model', 'position', 0, [0, 0, 0], 'linear', undefined, source.objects[0].id), 'model', 'position', 5, [5, 0, 0], 'linear', undefined, source.objects[0].id);
    source = putKey(putKey(source, 'model', 'position', 0, [0, 1, 5], 'linear', undefined, CAMERA_ID), 'model', 'position', 5, [5, 1, 5], 'linear', undefined, CAMERA_ID);
    source = createShotSequence(source);
    source = trimShot(source, source.shots![0].id, 1, 1.1);
    source = appendShot(source);
    const second = source.shots![1];
    const composition = structuredClone(second.composition);
    composition.tracks = [];
    composition.camera!.position = [40, 2, 8]; composition.objects[0].position = [20, 0, 0];
    source = replaceShotComposition(source, second.id, composition);
    source = trimShot(source, second.id, 2, 2.1);
    await renderGuideSnapshot(source, new PerspectiveCamera(), { fps: 30 });
    expect(fakes.renders).toHaveLength(6);
    expect(fakes.renders[0].position[0]).toBeCloseTo(1);
    expect(fakes.renders[2].position[0]).toBeCloseTo(1 + 2 / 30);
    expect(fakes.renders[2].camera[0]).toBeCloseTo(1 + 2 / 30);
    expect(fakes.renders[3]).toEqual({ position: [20, 0, 0], camera: [40, 2, 8] });
    expect(fakes.renders.at(-1)).toEqual({ position: [20, 0, 0], camera: [40, 2, 8] });
  });

  it('prepares objects found only in a later precomp and hides the outgoing shot objects', async () => {
    vi.stubGlobal('VideoFrame', class { close() {} });
    let source = createShotSequence({ ...makeProject(), objects: [makeObject('box')], camera: makeCamera() });
    source = trimShot(source, source.shots![0].id, 0, .1);
    source = appendShot(source);
    const second = source.shots![1], composition = structuredClone(second.composition);
    composition.objects = [{ ...makeObject('box'), id: 'second-prop', position: [9, 0, 0] }];
    source = replaceShotComposition(source, second.id, composition);
    source = trimShot(source, second.id, 0, .1);
    await renderGuideSnapshot(source, new PerspectiveCamera(), { fps: 30 });
    expect(fakes.renders.slice(0, 3).every(frame => frame.position[0] === 1.5)).toBe(true);
    expect(fakes.renders.slice(3).map(frame => frame.position)).toEqual([[9, 0, 0], [9, 0, 0], [9, 0, 0]]);
  });
});
