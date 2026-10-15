import { afterEach, expect, it } from 'vitest';
import { makeProject } from '../src/core/project';
import { studio } from '../src/core/store';

afterEach(() => studio.patch({ workflowPlaybackDuration: undefined, playing: false, loop: true }));

it('uses the workflow video duration for seek, play, loop and stop without editing the composition', () => {
  studio.openProject({ ...makeProject(), duration: 5 });
  const project = studio.get().project;
  studio.patch({ workflowPlaybackDuration: 12, loop: false });
  studio.seek(8);
  expect(studio.get().time).toBe(8);
  studio.togglePlay(); studio.tick(.1);
  expect(studio.get()).toMatchObject({ playing: true, time: 8.1 });
  studio.seek(12); studio.togglePlay();
  expect(studio.get()).toMatchObject({ playing: true, time: 0 });
  studio.seek(11.95); studio.togglePlay(); studio.tick(.1);
  expect(studio.get()).toMatchObject({ playing: false, time: 12 });
  studio.patch({ loop: true }); studio.seek(11.95); studio.togglePlay(); studio.tick(.1);
  expect(studio.get().time).toBeLessThan(.1);
  expect(studio.get().playing).toBe(true);
  expect(studio.get().project).toBe(project);
  studio.patch({ workflowPlaybackDuration: undefined }); studio.seek(8);
  expect(studio.get().time).toBe(5);
});
