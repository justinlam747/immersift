import { CAMERA_ID, HUMANOID_ID, clipTimelineTime, isSceneCamera, makeCamera, makeObject, makeProject, snapTime, uid, validateProject, type AnimationAsset, type AnimationClip, type Project, type Track } from './project';
import { MAX_COMPOSITION_DURATION } from './composition';
import { makeSquishyBall, validateSquishDeformation } from './squishyBall';

export function clipProject(project: Project, clip: AnimationClip): Project {
  return { ...project, clips: undefined, velocities: undefined, tracks: clip.tracks, duration: Math.max(2, clip.sourceDuration) };
}
export function clipPreview(project: Project, id: string | null): Project {
  const selected = project.clips?.find(clip => clip.id === id);
  return selected ? { ...project, clips: project.clips?.filter(clip => clip.objectId !== selected.objectId || clip.id === selected.id) } : project;
}
export function replaceClipTracks(project: Project, id: string, tracks: Track[]): Project {
  return { ...project, clips: project.clips?.map(clip => clip.id === id ? { ...clip, tracks } : clip) };
}
function copyTracks(tracks: Track[], objectId: string) {
  return structuredClone(tracks).map(track => ({ ...track, objectId, keys: track.keys.map(key => ({ ...key, id: uid() })) }));
}
export function validateAnimation(input: unknown): AnimationAsset {
  const asset = structuredClone(input) as AnimationAsset;
  if (!asset || !['humanoid', 'box', 'camera'].includes(asset.kind)) throw new Error('Unsupported animation type.');
  const object = asset.deformation !== undefined ? makeSquishyBall() : makeObject(asset.kind === 'box' ? 'box' : 'humanoid');
  if (asset.deformation !== undefined) {
    if (asset.kind !== 'box') throw new Error('Squish deformation belongs to prop animations.');
    validateSquishDeformation(asset.deformation, asset.duration);
  }
  object.id = asset.kind === 'box' ? 'animation_object' : HUMANOID_ID;
  const objectId = asset.kind === 'camera' ? CAMERA_ID : object.id;
  if (!Array.isArray(asset.tracks)) throw new Error('Invalid animation tracks.');
  const tracks = asset.tracks.map(track => ({ ...track, objectId }));
  if (asset.lens !== undefined && asset.kind !== 'camera') throw new Error('Lens settings belong to camera animations.');
  validateProject({ ...makeProject(), duration: Math.max(2, asset.range?.duration ?? asset.duration), objects: [object], camera: asset.kind === 'camera' ? makeCamera() : undefined,
    clips: [{ ...asset, objectId, start: 0, sourceDuration: asset.duration, sourceStart: asset.range?.start ?? 0, sourceEnd: asset.range?.end ?? asset.duration, duration: asset.range?.duration ?? asset.duration, tracks }] });
  return { ...asset, tracks };
}
export function animationFromTracks(project: Project, objectId: string, name: string, source: AnimationAsset['source'], tracks = project.tracks): AnimationAsset {
  const kind = isSceneCamera(project, objectId) ? 'camera' : project.objects.find(o => o.id === objectId)?.kind;
  if (!kind) throw new Error('Select an object first.');
  const velocity = project.velocities?.find(track => track.objectId === objectId);
  return validateAnimation({ id: uid(), name: name.trim().slice(0, 120) || 'Untitled animation', kind, source, duration: project.duration,
    tracks: copyTracks(tracks.filter(track => track.objectId === objectId), objectId), velocityKeys: velocity?.keys,
    ...(velocity?.duration ? { velocityWindow: { start: 0, end: velocity.duration, from: 0, to: velocity.duration } } : {}) });
}
export function animationFromClip(project: Project, clip: AnimationClip): AnimationAsset {
  // Preserve the source window, so saving a split never reconstructs its interpolation.
  return validateAnimation({ ...animationFromTracks({ ...project, duration: clip.sourceDuration, velocities: undefined }, clip.objectId, clip.name, clip.source, clip.tracks),
    range: { start: clip.sourceStart, end: clip.sourceEnd, duration: clip.duration }, velocityKeys: clip.velocityKeys, velocityWindow: clip.velocityWindow,
    ...(clip.lens ? { lens: clip.lens } : {}), ...(clip.deformation ? { deformation: structuredClone(clip.deformation) } : {}) });
}
// Wrap an object's raw (unblocked) keyframes into blocks around [gapStart, gapEnd), so a new clip can take that time without losing them.
export function saveUnblockedKeyframes(project: Project, objectId: string, gapStart: number, gapEnd: number): Project {
  const tracks = project.tracks.filter(t => t.objectId === objectId && t.keys.length);
  if (!tracks.length) return project;
  const asset = animationFromTracks(project, objectId, 'Saved keyframes', 'edited');
  let next: Project = { ...project, tracks: project.tracks.filter(t => t.objectId !== objectId) };
  // Once an existing block begins, sampling holds its final pose between blocks;
  // raw keys are no longer active. Do not revive them or overlap existing blocks.
  const rawEnd = Math.min(asset.duration, ...(project.clips ?? []).filter(clip => clip.objectId === objectId).map(clip => clip.start));
  for (const [start, end] of [[0, Math.min(gapStart, rawEnd)], [gapEnd, rawEnd]] as [number, number][]) {
    // A key outside this interval can still supply a held/interpolated value here.
    if (end - start >= 1 / 30 - 1e-8)
      next = insertClip(next, { ...asset, range: { start, end, duration: end - start } }, objectId, start);
  }
  return next;
}
export function insertClip(project: Project, input: AnimationAsset, objectId: string, start: number): Project {
  const asset = validateAnimation(input), kind = isSceneCamera(project, objectId) ? 'camera' : project.objects.find(o => o.id === objectId)?.kind;
  if (kind !== asset.kind) throw new Error(`Select a ${asset.kind === 'humanoid' ? 'character' : asset.kind} for this animation.`);
  const at = snapTime(start, MAX_COMPOSITION_DURATION);
  const clip: AnimationClip = { id: uid(), name: asset.name, source: asset.source, objectId, start: at, duration: asset.range?.duration ?? asset.duration,
    sourceDuration: asset.duration, sourceStart: asset.range?.start ?? 0, sourceEnd: asset.range?.end ?? asset.duration, tracks: copyTracks(asset.tracks, objectId),
    ...(asset.lens ? { lens: { ...asset.lens } } : {}),
    ...(asset.deformation ? { deformation: structuredClone(asset.deformation) } : {}),
    ...(asset.velocityKeys ? { velocityKeys: asset.velocityKeys.map(key => ({ ...key, id: uid() })) } : {}), ...(asset.velocityWindow ? { velocityWindow: asset.velocityWindow } : {}) };
  const duration = Math.max(project.duration, Math.ceil(at + clip.duration));
  if (duration > MAX_COMPOSITION_DURATION) throw new Error('This scene supports 60 seconds. Shorten or remove a block to make room.');
  return validateProject({ ...project, duration, velocities: project.velocities?.map(track => ({ ...track, duration: track.duration ?? project.duration })), clips: [...project.clips ?? [], clip] });
}
export function transformClip(project: Project, id: string, start: number, duration: number): Project {
  const at = snapTime(start, project.duration), length = Math.max(1 / 30, Math.round(duration * 30) / 30);
  return validateProject({ ...project, clips: project.clips?.map(clip => clip.id === id ? { ...clip, start: at, duration: length } : clip) });
}
export function splitClip(project: Project, id: string, time: number): Project {
  const clip = project.clips?.find(value => value.id === id), at = snapTime(time, project.duration);
  if (!clip || at < clip.start + 1 / 30 - 1e-8 || at > clip.start + clip.duration - 1 / 30 + 1e-8) throw new Error('Place the playhead inside the block to split it.');
  const sourceCut = clipTimelineTime(clip, at);
  const left = { ...clip, duration: at - clip.start, sourceEnd: sourceCut };
  const right = { ...clip, id: uid(), start: at, duration: clip.start + clip.duration - at, sourceStart: sourceCut, tracks: copyTracks(clip.tracks, clip.objectId) };
  return validateProject({ ...project, clips: project.clips!.flatMap(value => value.id === id ? [left, right] : [value]) });
}
