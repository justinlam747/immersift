import { afterEach, describe, expect, it } from 'vitest';
import { studio } from '../src/core/store';
import { makeProject, parseProject, putKey, validateProject } from '../src/core/project';
import { projectPreview } from '../src/core/projectPreview';
import { staticSet } from '../src/core/sets';
import { sceneSignature } from '../src/core/proposals';
import { applyDirectorActions } from '../src/core/director';
import { defaultCharacterLighting, makeSceneTheme } from '../src/core/sceneTheme';

afterEach(() => studio.patch({ exporting: false, phoneControl: false, preview: null }));
describe('canonical scene look commands', () => {
  it('round trips themes and lighting in saved scenes and sampled previews without altering motion or assets', () => {
    const source = putKey(makeProject(), 'model', 'position', 1, [2, 0, 1]);
    source.objects[0].modelAssetId = 'original-character';
    const theme = makeSceneTheme('gritty_realistic', .6), lighting = { ...defaultCharacterLighting(), keyColor: '#92a4cc', keyIntensity: 1.8 };
    const changed = applyDirectorActions(source, [{ kind: 'set_scene_theme', theme }, { kind: 'set_character_lighting', lighting }]);
    expect(changed.objects).toEqual(source.objects); expect(changed.tracks).toEqual(source.tracks);
    expect(changed.environment).toEqual(source.environment);
    expect(changed.camera).toEqual(source.camera);
    const saved = parseProject(JSON.stringify(changed));
    expect(saved.sceneTheme).toEqual(theme); expect(saved.characterLighting).toEqual(lighting);
    expect(projectPreview(saved, 1)).toMatchObject({ sceneTheme: theme, characterLighting: lighting });
    expect(staticSet(saved, 'Reusable look')).toMatchObject({ sceneTheme: theme, characterLighting: lighting });
    expect(source.sceneTheme).toBeUndefined(); expect(source.characterLighting).toBeUndefined();
    expect(sceneSignature(changed)).not.toBe(sceneSignature(source));
  });

  it('keeps old scenes valid and rejects arbitrary shader code and out-of-range look settings', () => {
    const source = makeProject();
    expect(validateProject(source)).toEqual(source);
    expect(() => validateProject({ ...source, sceneTheme: { ...makeSceneTheme(), shader: 'void main(){}' } })).toThrow();
    expect(() => validateProject({ ...source, sceneTheme: { ...makeSceneTheme(), exposure: 10 } })).toThrow();
    expect(() => validateProject({ ...source, characterLighting: { ...defaultCharacterLighting(), keyIntensity: Infinity } })).toThrow();
  });

  it('uses one atomic Undo step for manual theme and lighting edits, resets, and restores through Redo', () => {
    const source = putKey(makeProject(), 'model', 'position', 1, [1, 0, 3]); studio.openProject(source);
    const actions = [{ kind: 'set_scene_theme' as const, theme: makeSceneTheme('cartoon') },
      { kind: 'set_character_lighting' as const, lighting: { ...defaultCharacterLighting(), ambientIntensity: .8 } }];
    studio.applySceneLook(actions); const changed = studio.get().project;
    expect(studio.get().undoCount).toBe(1);
    studio.undo(); expect(studio.get().project).toEqual(source);
    studio.redo(); expect(studio.get().project).toEqual(changed);
    studio.applySceneLook([{ kind: 'set_scene_theme', theme: null }, { kind: 'set_character_lighting', lighting: null }]);
    expect(studio.get().project).toEqual(source);
    studio.undo(); expect(studio.get().project).toEqual(changed);
  });

  it('blocks edits during export, phone control and preview and avoids creating a no-op Undo step', () => {
    const source = makeProject(); studio.openProject(source);
    studio.applySceneLook([{ kind: 'set_scene_theme', theme: null }]); expect(studio.get().undoCount).toBe(0);
    for (const patch of [{ exporting: true }, { phoneControl: true }, { preview: source }]) {
      studio.patch({ exporting: false, phoneControl: false, preview: null, ...patch });
      expect(() => studio.applySceneLook([{ kind: 'set_scene_theme', theme: makeSceneTheme('cartoon') }])).toThrow(/Finish/);
      expect(studio.get().project).toEqual(source);
    }
  });
});
