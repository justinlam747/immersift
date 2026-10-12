import { describe, expect, it, vi } from 'vitest';
import { Bone, BoxGeometry, Color, DoubleSide, Mesh, MeshBasicMaterial, MeshStandardMaterial, Scene, Skeleton, SkinnedMesh, Texture } from 'three';
import { createViewportShading } from '../src/scene/renderMode';
import { createSelectionHighlighter } from '../src/scene/selectionHighlight';

describe('viewport shading', () => {
  it('draws neutral solid content while retaining material groups, skinning, morphs and helpers', () => {
    const shading = createViewportShading(), scene = new Scene();
    const texture = new Texture(), environment = new Texture(), background = new Texture();
    const first = new MeshStandardMaterial({ color: '#a23344', map: texture, envMap: environment, metalness: 1 });
    const second = new MeshStandardMaterial({ color: '#22aa88', transparent: true, opacity: .3 });
    const geometry = new BoxGeometry();
    geometry.morphAttributes.position = [geometry.getAttribute('position').clone()];
    const mesh = new SkinnedMesh(geometry, [first, second]);
    const bone = new Bone(); mesh.add(bone); mesh.bind(new Skeleton([bone])); mesh.updateMorphTargets();
    mesh.morphTargetInfluences![0] = .4;
    const helper = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ color: '#ff0000' }));
    const helperMaterial = helper.material;
    scene.add(mesh, helper); scene.background = background; scene.environment = environment;
    const original = mesh.material, skeleton = mesh.skeleton;
    shading.render('solid', scene, [mesh], () => {
      expect(Array.isArray(mesh.material)).toBe(true);
      const materials = mesh.material as MeshStandardMaterial[];
      expect(materials).toHaveLength(2);
      expect(materials.every(material => material instanceof MeshStandardMaterial && material.map === null && material.envMap === null)).toBe(true);
      expect(materials[0].color.equals(materials[1].color)).toBe(true);
      expect(materials[0].metalness).toBe(0);
      expect(materials.every(material => material.opacity === 1 && !material.transparent)).toBe(true);
      expect(mesh.skeleton).toBe(skeleton);
      expect(mesh.geometry).toBe(geometry);
      expect(mesh.morphTargetInfluences).toEqual([.4]);
      expect(helper.material).toBe(helperMaterial);
      expect(scene.background).toBeInstanceOf(Color);
      expect(scene.environment).toBeNull();
    });
    expect(mesh.material).toBe(original);
    expect(first.map).toBe(texture); expect(first.envMap).toBe(environment); expect(first.metalness).toBe(1);
    expect(second.opacity).toBe(.3); expect(second.transparent).toBe(true);
    expect(scene.background).toBe(background); expect(scene.environment).toBe(environment);
    shading.dispose();
  });

  it('draws only explicit content in wireframe and keeps the floor and hidden objects intact', () => {
    const shading = createViewportShading(), scene = new Scene();
    const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    const floor = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    const hidden = new Mesh(new BoxGeometry(), new MeshStandardMaterial()); hidden.visible = false;
    scene.add(mesh, floor, hidden);
    const original = mesh.material, floorMaterial = floor.material, hiddenMaterial = hidden.material;
    shading.render('wireframe', scene, [mesh, hidden, mesh], () => {
      expect(mesh.material).toBeInstanceOf(MeshBasicMaterial);
      expect((mesh.material as unknown as MeshBasicMaterial).wireframe).toBe(true);
      expect(mesh.material.side).toBe(DoubleSide);
      expect(floor.material).toBe(floorMaterial);
      expect(hidden.visible).toBe(false);
    });
    expect(mesh.material).toBe(original); expect(hidden.material).toBe(hiddenMaterial);
    shading.dispose();
  });

  it('restores scene and materials after a failed draw, including an existing scene override', () => {
    const shading = createViewportShading(), scene = new Scene();
    const background = new Color('#332211'), environment = new Texture(), override = new MeshBasicMaterial();
    const original = [new MeshStandardMaterial(), new MeshStandardMaterial()];
    const mesh = new Mesh(new BoxGeometry(), original);
    scene.background = background; scene.environment = environment; scene.overrideMaterial = override;
    expect(() => shading.render('solid', scene, [mesh], () => {
      expect(scene.overrideMaterial).toBeNull();
      throw new Error('Drawing failed');
    })).toThrow('Drawing failed');
    expect(mesh.material).toBe(original);
    expect(scene.background).toBe(background); expect(scene.environment).toBe(environment); expect(scene.overrideMaterial).toBe(override);
    shading.dispose();
  });

  it('passes through rendered mode without inspecting content or changing the scene', () => {
    const shading = createViewportShading(), scene = new Scene();
    const background = new Texture(), environment = new Texture(), override = new MeshBasicMaterial();
    scene.background = background; scene.environment = environment; scene.overrideMaterial = override;
    const content: Iterable<Mesh> = { [Symbol.iterator]() { throw new Error('Rendered content must not be inspected'); } };
    const draw = vi.fn(() => {
      expect(scene.background).toBe(background); expect(scene.environment).toBe(environment); expect(scene.overrideMaterial).toBe(override);
    });
    shading.render('rendered', scene, content, draw);
    expect(draw).toHaveBeenCalledOnce();
    shading.dispose();
  });

  it('removes authored glow while retaining the existing joint selection shader in solid mode', () => {
    const shading = createViewportShading(), scene = new Scene();
    const propMaterial = new MeshStandardMaterial({ emissive: '#372315' });
    const prop = new Mesh(new BoxGeometry(), propMaterial);
    const skinMaterial = new MeshStandardMaterial();
    const character = new SkinnedMesh(new BoxGeometry(), skinMaterial);
    createSelectionHighlighter([character], () => undefined);
    const shaderCallback = skinMaterial.onBeforeCompile;
    shading.render('solid', scene, [prop, character], () => {
      expect((prop.material as MeshStandardMaterial).emissive.getHex()).toBe(0);
      expect(character.material.onBeforeCompile).toBe(shaderCallback);
      expect(character.material.customProgramCacheKey()).toBe('composition-part-highlight-v1');
    });
    expect(character.material).toBe(skinMaterial);
    expect(propMaterial.emissive.getHex()).toBe(0x372315);
    propMaterial.emissive.set('#99cc00');
    shading.render('solid', scene, [prop], () => expect((prop.material as MeshStandardMaterial).emissive.getHex()).toBe(0));
    shading.dispose();
  });

  it('restores nested draws and disposes owned shading materials without disposing originals', () => {
    const shading = createViewportShading(), scene = new Scene();
    const original = new MeshStandardMaterial(), mesh = new Mesh(new BoxGeometry(), original);
    const originalDispose = vi.spyOn(original, 'dispose');
    let solidDispose: ReturnType<typeof vi.spyOn>, wireframeDispose: ReturnType<typeof vi.spyOn>;
    const background = new Texture(); scene.background = background;
    shading.render('solid', scene, [mesh], () => {
      const solid = mesh.material, solidBackground = scene.background;
      solidDispose = vi.spyOn(solid, 'dispose');
      shading.render('wireframe', scene, [mesh], () => {
        expect(mesh.material).not.toBe(solid);
        wireframeDispose = vi.spyOn(mesh.material, 'dispose');
      });
      expect(mesh.material).toBe(solid); expect(scene.background).toBe(solidBackground);
    });
    expect(mesh.material).toBe(original); expect(scene.background).toBe(background);
    shading.dispose();
    expect(solidDispose!).toHaveBeenCalledOnce(); expect(wireframeDispose!).toHaveBeenCalledOnce();
    expect(originalDispose).not.toHaveBeenCalled();
  });

  it('releases removed assets immediately while keeping live shading and authored materials independent', () => {
    const shading = createViewportShading(), scene = new Scene();
    const removedSource = new MeshStandardMaterial(), liveSource = new MeshStandardMaterial();
    const removed = new Mesh(new BoxGeometry(), removedSource), live = new Mesh(new BoxGeometry(), liveSource);
    const removedDispose = vi.spyOn(removedSource, 'dispose'), liveDispose = vi.spyOn(liveSource, 'dispose');
    const removedReplacements: ReturnType<typeof vi.spyOn>[] = [], liveReplacements: ReturnType<typeof vi.spyOn>[] = [];
    for (const mode of ['solid', 'wireframe'] as const) shading.render(mode, scene, [removed, live], () => {
      removedReplacements.push(vi.spyOn(removed.material, 'dispose'));
      liveReplacements.push(vi.spyOn(live.material, 'dispose'));
    });
    removedSource.dispose();
    expect(removedReplacements.every(dispose => dispose.mock.calls.length === 1)).toBe(true);
    expect(liveReplacements.every(dispose => dispose.mock.calls.length === 0)).toBe(true);
    expect(removedDispose).toHaveBeenCalledOnce(); expect(liveDispose).not.toHaveBeenCalled();
    shading.dispose(); shading.dispose();
    expect(removedReplacements.every(dispose => dispose.mock.calls.length === 1)).toBe(true);
    expect(liveReplacements.every(dispose => dispose.mock.calls.length === 1)).toBe(true);
    expect(liveDispose).not.toHaveBeenCalled();
    liveSource.dispose();
    expect(liveReplacements.every(dispose => dispose.mock.calls.length === 1)).toBe(true);
  });
});
