import { afterEach, describe, expect, it, vi } from 'vitest';
import { Box3, Vector3 } from 'three';
import { modelFixture } from './fixtures/model';
import { inspectModel } from '../src/core/modelAsset';
import { makeObject, makeProject, parseProject } from '../src/core/project';
import { createProp } from '../src/scene/prop';
import { objectFromSpec } from '../src/core/proposals';
import { projectPreview } from '../src/core/projectPreview';

afterEach(() => vi.unstubAllGlobals());
describe('model props', () => {
  it('validates self-contained models and rejects truncated content and external resources', () => {
    const bytes = modelFixture(); expect(inspectModel(bytes).meshes).toHaveLength(1);
    expect(() => inspectModel(bytes.subarray(0, bytes.length - 1))).toThrow('Invalid model');
    const bad = Buffer.from(bytes); bad.writeUInt32LE(1, 4); expect(() => inspectModel(bad)).toThrow('Invalid model');
    const brokenIndices = Buffer.from(bytes), document = inspectModel(bytes), accessor = document.accessors[3];
    const start = 28 + bytes.readUInt32LE(12) + document.bufferViews[accessor.bufferView].byteOffset;
    brokenIndices.writeUInt16LE(65535, start); expect(() => inspectModel(brokenIndices)).toThrow('Invalid model');
    const replaceDocument = (update: (document: any) => void) => {
      const document = inspectModel(bytes); update(document);
      const json = Buffer.from(JSON.stringify(document)), padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 32); json.copy(padded);
      const header = Buffer.from(bytes.subarray(0, 20)), binary = bytes.subarray(20 + bytes.readUInt32LE(12));
      header.writeUInt32LE(20 + padded.length + binary.length, 8); header.writeUInt32LE(padded.length, 12); return Buffer.concat([header, padded, binary]);
    };
    expect(() => inspectModel(replaceDocument(document => { document.scenes = [{}]; }))).toThrow('Invalid model');
    expect(() => inspectModel(replaceDocument(document => { document.buffers[0].uri = 'https://example.com/external.bin'; }))).toThrow('Invalid model');
    expect(() => inspectModel(replaceDocument(document => { document.meshes[0].primitives[0].mode = 0; }))).toThrow('Invalid model');
  });
  it('preserves model identity through project, library and thumbnail contracts', () => {
    const project = makeProject(), object = { ...makeObject('box'), modelAssetId: 'mesh' }; project.objects.push(object);
    const parsed = parseProject(JSON.stringify(project)); expect(projectPreview(parsed).objects[1].modelAssetId).toBe('mesh');
    const { name, kind, dimensions, referenceAssetIds, modelAssetId } = object;
    expect(objectFromSpec({ name, kind, dimensions, referenceAssetIds, modelAssetId }, parsed).modelAssetId).toBe('mesh');
    project.objects[0].modelAssetId = 'character';
    expect(parseProject(JSON.stringify(project)).objects[0].modelAssetId).toBe('character');
    project.objects[0].modelAssetId = '../invalid'; expect(() => parseProject(JSON.stringify(project))).toThrow('Invalid object model');
  });
  it('loads independent selectable props with bottom-center pivots and exact sizes', async () => {
    vi.stubGlobal('ProgressEvent', class {});
    const fetch = vi.fn(async () => new Response(new Uint8Array(modelFixture()))); vi.stubGlobal('fetch', fetch);
    const a = createProp({ ...makeObject('box'), modelAssetId: 'independent-mesh' });
    const b = createProp({ ...makeObject('box'), modelAssetId: 'independent-mesh', dimensions: [2, 3, 4] });
    await Promise.all([a.ready, b.ready]); expect(fetch).toHaveBeenCalledTimes(1);
    expect(a.naturalSize).toEqual([2, 4, 1]); expect(a.meshes[0].userData.objectId).not.toBe(b.meshes[0].userData.objectId);
    expect(a.meshes[0].geometry).not.toBe(b.meshes[0].geometry);
    const bounds = new Box3().setFromObject(b.root); expect(bounds.min.y).toBe(0); expect(bounds.getSize(new Vector3()).toArray()).toEqual([2, 3, 4]);
    a.dispose(); expect(b.loaded).toBe(true); b.dispose();
  });
  it('surfaces failed loads and discards loads disposed before completion', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    const failed = createProp({ ...makeObject('box'), modelAssetId: 'missing' }); await expect(failed.ready).rejects.toThrow('could not be loaded'); expect(failed.loaded).toBe(false); expect(failed.error).not.toBe(''); failed.dispose();
    vi.stubGlobal('ProgressEvent', class {}); vi.stubGlobal('fetch', async () => new Response(new Uint8Array(modelFixture())));
    const stale = createProp({ ...makeObject('box'), modelAssetId: 'stale' }); stale.dispose(); await stale.ready; expect(stale.root.children).toHaveLength(0); expect(stale.loaded).toBe(false);
  });
});
