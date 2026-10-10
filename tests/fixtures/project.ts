import { HUMANOID_ID, makeObject, putKey, type Project, type Vec3 } from '../../src/core/project';

export function seedIdle(project: Project): Project {
  const hasPrimaryObject = project.objects.some(o => o.id === HUMANOID_ID && o.kind === 'humanoid');
  if (!hasPrimaryObject && project.objects.length >= 32) throw new Error('The scene is full. Delete a box before adding the humanoid.');
  let next = { ...structuredClone(project), name: project.name === 'Untitled take' ? 'A moment, held' : project.name };
  if (!hasPrimaryObject) next.objects.push(makeObject('humanoid'));
  next.objects = next.objects.map(o => o.id === HUMANOID_ID ? { ...o, hidden: false } : o);
  next.tracks = next.tracks.filter(t => t.objectId !== HUMANOID_ID || t.target === 'model');
  if (next.clips) next.clips = next.clips.filter(clip => clip.objectId !== HUMANOID_ID);
  const poses: Record<string, Vec3[]> = {
    spine: [[0, 0, -2], [2, 0, 0], [0, 0, 2], [-1, 0, 0], [0, 0, -2]],
    chest: [[0, -2, 1], [-2, 0, 0], [0, 2, -1], [1, 0, 0], [0, -2, 1]],
    head: [[-2, -5, 0], [1, 0, 2], [0, 6, 0], [-1, 0, -1], [-2, -5, 0]],
    'arm.L': [[0, 0, 12], [3, 0, 14], [0, 0, 12], [-3, 0, 10], [0, 0, 12]],
    'arm.R': [[0, 0, -12], [-3, 0, -10], [0, 0, -12], [3, 0, -14], [0, 0, -12]],
    'forearm.L': [[-8, 0, 0], [-12, 0, 0], [-8, 0, 0], [-5, 0, 0], [-8, 0, 0]],
    'forearm.R': [[-8, 0, 0], [-5, 0, 0], [-8, 0, 0], [-12, 0, 0], [-8, 0, 0]],
  };
  for (const [target, values] of Object.entries(poses)) {
    for (let i = 0; i < values.length; i++) next = putKey(next, target, 'rotation', project.duration * i / 4, values[i]);
  }
  return next;
}
