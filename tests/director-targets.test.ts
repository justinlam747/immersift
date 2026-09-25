import { describe, expect, it } from 'vitest';
import { CAMERA_ID, makeCamera, makeObject, makeProject } from '../src/core/project';
import { directorCharacterTarget, directorTargetContext, resolveDirectorMotionTargets } from '../src/core/directorTargets';
import type { DirectorAction, DirectorInput } from '../src/core/director';

const motion: DirectorAction = { kind: 'generate_motion', prompt: 'Dance', start: 0, duration: 2 };
function input(): DirectorInput {
  const project = makeProject();
  project.objects = [
    { ...makeObject('box'), id: 'building', name: 'Human-shaped building' },
    { ...makeObject('humanoid'), id: 'actor-2', name: 'Astronaut' },
    { ...makeObject('humanoid'), id: 'actual-human-id', name: 'Human' },
  ];
  return { project, sessionId: 'target-test', messages: [], text: 'make the human dance', context: { objectId: null, clipId: null, time: 0, placement: null } };
}

describe('Director character targeting', () => {
  it('matches Human case-insensitively to its actual ID before YOLO planning and motion approval', () => {
    const request = { ...input(), yolo: true };
    expect(directorTargetContext(request).context.objectId).toBe('actual-human-id');
    expect(resolveDirectorMotionTargets(request, [motion, { ...motion, objectId: 'human' }])).toEqual([
      { ...motion, objectId: 'actual-human-id' }, { ...motion, objectId: 'actual-human-id' },
    ]);
    expect(request.context.objectId).toBeNull();
  });
  it('keeps a selected prop or camera when human is mentioned in an unrelated action', () => {
    const request = { ...input(), yolo: true };
    request.context.objectId = 'building'; request.text = 'Rename this object Human';
    expect(directorTargetContext(request).context.objectId).toBe('building');
    request.project.camera = makeCamera(); request.context.objectId = CAMERA_ID; request.text = 'Frame the human';
    expect(directorTargetContext(request).context.objectId).toBe(CAMERA_ID);
  });
  it('respects selected characters, ignores hidden humans and props, and handles descriptive names', () => {
    const request = input();
    expect(directorCharacterTarget(request.project.objects, request.text, 'actor-2', true)?.id).toBe('actor-2');
    request.project.objects[2].name = 'Human in a red coat';
    expect(directorCharacterTarget(request.project.objects, request.text, null, true)?.id).toBe('actual-human-id');
    request.project.objects[2].hidden = true;
    expect(directorCharacterTarget(request.project.objects, request.text, null, true)?.id).toBe('actor-2');
    request.project.objects[1].hidden = true;
    expect(() => resolveDirectorMotionTargets({ ...request, yolo: true }, [motion])).toThrow('no visible rigged character');
  });
  it('asks for the picker for ambiguous normal requests and resolves YOLO ties deterministically', () => {
    const request = input(); request.text = 'Make someone dance';
    expect(() => resolveDirectorMotionTargets(request, [motion])).toThrow('Target object');
    expect(resolveDirectorMotionTargets({ ...request, yolo: true }, [motion])[0]).toMatchObject({ objectId: 'actual-human-id' });
    request.project.objects[2].name = 'Astronaut';
    expect(resolveDirectorMotionTargets({ ...request, yolo: true }, [motion])[0]).toMatchObject({ objectId: 'actor-2' });
  });
  it('preserves explicit valid targets and characters generated earlier in a plan', () => {
    const request = input();
    const generated: DirectorAction = { kind: 'generate_character', objectId: 'new-human', name: 'Human', prompt: 'A person', position: [0, 0, 0], rotation: [0, 0, 0] };
    expect(resolveDirectorMotionTargets(request, [{ ...motion, objectId: 'actor-2' }])[0]).toMatchObject({ objectId: 'actor-2' });
    expect(resolveDirectorMotionTargets(request, [generated, { ...motion, objectId: generated.objectId }])[1]).toMatchObject({ objectId: generated.objectId });
    expect(resolveDirectorMotionTargets({ ...request, yolo: true }, [{ kind: 'delete_object', objectId: 'actual-human-id' }, motion])[1]).toMatchObject({ objectId: 'actor-2' });
  });
});
