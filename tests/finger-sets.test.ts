import { describe, expect, it } from 'vitest';
import { insertClip } from '../src/core/clips';
import { alignPhonePov, povTake } from '../src/core/phonePov';
import { makeProject, parseProject, putKey, sample } from '../src/core/project';
import { projectPreview } from '../src/core/projectPreview';
import { sceneSignature } from '../src/core/proposals';
import { staticSet } from '../src/core/sets';
import type { PhonePose } from '../src/core/phoneProtocol';

const target = 'finger.index.2.L';

describe('finger poses in reusable filming sets', () => {
  it('preserves static and recorded finger poses when saving, reloading and recalling a set', () => {
    const pose = (time: number): PhonePose => ({ type: 'pose', version: 1, seq: 1, time, tracking: 'normal', position: [0, 0, 0], quaternion: [0, 0, 0, 1] });
    const mapped = alignPhonePov(pose(1), { position: [0, 0, 0], rotation: [0, 0, 0] });
    let project = makeProject();
    project.objects[0].pose = { 'finger.thumb.1.L': [25, 0, 0] };
    project = insertClip(project, povTake([{ ...mapped(pose(1))!, joints: { [target]: [55, 0, 0] } },
      { ...mapped(pose(1.1))!, joints: { [target]: [70, 0, 0] } }]), project.objects[0].id, 0);
    const saved = staticSet(project, 'Coffee grip');
    expect(saved.tracks).toEqual([]);
    expect(saved).not.toHaveProperty('clips');
    const loaded = parseProject(JSON.stringify(saved));
    const recalled = staticSet(loaded, 'Coffee grip shot');
    expect(recalled.id).not.toBe(saved.id);
    expect(recalled.objects[0].id).not.toBe(saved.objects[0].id);
    expect(sample(recalled, target, 'rotation', 2, recalled.objects[0].id)).toEqual([55, 0, 0]);
    expect(sample(recalled, 'finger.thumb.1.L', 'rotation', 2, recalled.objects[0].id)).toEqual([25, 0, 0]);
    expect(projectPreview(recalled).poses[recalled.objects[0].id][target]).toEqual([55, 0, 0]);
    expect(projectPreview(recalled).poses[recalled.objects[0].id]['finger.index.2.R']).toEqual([0, 0, 0]);
  });

  it('includes static and animated finger changes in the scene signature', () => {
    const project = makeProject(), signature = sceneSignature(project);
    const posed = structuredClone(project); posed.objects[0].pose = { [target]: [55, 0, 0] };
    expect(sceneSignature(posed)).not.toBe(signature);
    expect(sceneSignature(putKey(project, target, 'rotation', 0, [55, 0, 0]))).not.toBe(signature);
  });
});
