import { describe, expect, it, vi } from 'vitest';
import type { ShotCamera } from '../src/core/project';
import { createDesktopCameraDrafts } from '../src/scene/desktopCameraDrafts';

const starting: ShotCamera = { position: [1, 2, 3], rotation: [0, 20, 0] };
const moved: ShotCamera = { position: [4, 2, 3], rotation: [5, 30, 0] };

describe('desktop camera drafts during phone recording', () => {
  it('shows the latest pose without changing the project, then saves once after recording ends', () => {
    const drafts = createDesktopCameraDrafts(), commit = vi.fn();
    drafts.stage('scene', 'camera', starting, 1);
    drafts.flush('scene', ['camera'], true, commit);
    drafts.stage('scene', 'camera', moved, 1.5);
    drafts.flush('scene', ['camera'], true, commit);
    expect(commit).not.toHaveBeenCalled();
    expect(drafts.pose('scene', 'camera')).toEqual(moved);

    drafts.flush('scene', ['camera'], false, commit);
    expect(commit).toHaveBeenCalledExactlyOnceWith('camera', moved, 1);
    expect(drafts.pose('scene', 'camera')).toBeUndefined();
    drafts.flush('scene', ['camera'], false, commit);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it('keeps the original playhead time for each camera while the phone advances the timeline', () => {
    const drafts = createDesktopCameraDrafts(), commit = vi.fn();
    drafts.stage('scene', 'wide', starting, 1.2);
    drafts.stage('scene', 'close', starting, 2.4);
    drafts.stage('scene', 'wide', moved, 3.6);
    drafts.stage('scene', 'close', moved, 4.8);
    drafts.flush('scene', ['wide', 'close'], false, commit);
    expect(commit.mock.calls).toEqual([['wide', moved, 1.2], ['close', moved, 2.4]]);
  });

  it('discards cameras removed or acquired by a phone even while recording continues', () => {
    const drafts = createDesktopCameraDrafts(), commit = vi.fn();
    for (const id of ['desktop', 'removed', 'phone-controlled']) drafts.stage('scene', id, moved, 2);
    drafts.flush('scene', ['desktop'], true, commit);
    expect(drafts.pose('scene', 'removed')).toBeUndefined();
    expect(drafts.pose('scene', 'phone-controlled')).toBeUndefined();
    expect(drafts.pose('scene', 'desktop')).toEqual(moved);
    drafts.flush('scene', ['desktop', 'removed', 'phone-controlled'], false, commit);
    expect(commit).toHaveBeenCalledExactlyOnceWith('desktop', moved, 2);
  });

  it('never applies an old scene draft to a different project', () => {
    const drafts = createDesktopCameraDrafts(), commit = vi.fn();
    drafts.stage('old-scene', 'camera', starting, 1);
    expect(drafts.pose('new-scene', 'camera')).toBeUndefined();
    drafts.flush('new-scene', ['camera'], true, commit);
    expect(drafts.pose('old-scene', 'camera')).toBeUndefined();
    drafts.stage('new-scene', 'camera', moved, 4);
    drafts.flush('new-scene', ['camera'], false, commit);
    expect(commit).toHaveBeenCalledExactlyOnceWith('camera', moved, 4);
  });

  it('owns staged pose arrays and clears pending edits when requested', () => {
    const drafts = createDesktopCameraDrafts(), commit = vi.fn();
    const input: ShotCamera = { position: [...starting.position], rotation: [...starting.rotation] };
    drafts.stage('scene', 'camera', input, 1);
    input.position[0] = 100; input.rotation[1] = 100;
    const displayed = drafts.pose('scene', 'camera')!;
    expect(displayed).toEqual(starting);
    displayed.position[0] = 200;
    drafts.flush('scene', ['camera'], false, commit);
    expect(commit).toHaveBeenCalledExactlyOnceWith('camera', starting, 1);

    drafts.stage('scene', 'camera', moved, 2);
    drafts.clear();
    drafts.flush('scene', ['camera'], false, commit);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(drafts.pose('scene', 'camera')).toBeUndefined();
  });
});
