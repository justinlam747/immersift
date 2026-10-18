// Synthetic performance workload; measurements are separate from whole-app FPS.
import { performance } from 'node:perf_hooks';
import { mkdirSync, writeFileSync } from 'node:fs';
import { makeProject, makeObject, motionSceneTime, validateProject, type Project, type Track } from '../src/core/project';
import { prepareTimelineKeyframes } from '../src/core/timelineKeyframes';

const objectCount = 16, keysPerTrack = 120;
const targets = ['model', 'head', 'chest', 'hips', 'spine', 'neck'];
const objects = Array.from({ length: objectCount }, (_, i) => ({ ...makeObject('humanoid'), id: `object-${i}` }));
const tracks: Track[] = objects.flatMap(object => targets.map(target => ({ objectId: object.id, target, channel: target === 'model' ? 'position' as const : 'rotation' as const,
  keys: Array.from({ length: keysPerTrack }, (_, i) => ({ id: `${object.id}-${target}-${i}`, time: i / 30, value: [0, i * 6, 0], ease: 'linear' as const })) })));
const project: Project = { ...makeProject(), duration: 4, objects, tracks, velocities: objects.map(object => ({ objectId: object.id,
  keys: [{ id: 'slow', time: 0, speed: .5 }, { id: 'fast', time: 4, speed: 2 }] })) };
validateProject(project);
const options = { active: true, objectId: objects[0].id, lanes: [{ target: 'model', channel: 'position' as const }, { target: 'head', channel: 'rotation' as const }], selected: 'model', channel: 'position' as const };
let checksum = 0;
function legacy() {
  const result = project.tracks.map(track => ({ ...track, keys: track.keys.map(key => ({ ...key, time: motionSceneTime(project, key.time, track.objectId) })) }));
  checksum += result[0].keys[1].time;
}
function optimized(active = true) {
  const result = prepareTimelineKeyframes(project, { ...options, active });
  checksum += result.tracks[0]?.keys[1].time ?? 0;
}
function medianTime(run: () => void) {
  run();
  const times = Array.from({ length: 7 }, () => { const before = performance.now(); run(); return performance.now() - before; }).sort((a, b) => a - b);
  return Number(times[Math.floor(times.length / 2)].toFixed(3));
}
const result = { workload: { objectCount, tracks: tracks.length, keysPerTrack, totalKeys: tracks.length * keysPerTrack, retimed: true },
  eager: { convertedKeys: tracks.length * keysPerTrack, medianMs: medianTime(legacy) },
  visible: { convertedKeys: prepareTimelineKeyframes(project, options).tracks.reduce((sum, track) => sum + track.keys.length, 0), medianMs: medianTime(() => optimized()) },
  collapsedOrBlockOrVideo: { convertedKeys: 0, medianMs: medianTime(() => optimized(false)) }, checksum };
mkdirSync('test-results-performance', { recursive: true });
writeFileSync('test-results-performance/timeline.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
