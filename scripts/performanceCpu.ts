// Synthetic performance workload; measurements are separate from whole-app FPS.
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { Bone, Group, Quaternion } from 'three';
import { makeProject, sample, toQuaternion, validateProject, type Track, type Vec3 } from '../src/core/project';
import { createSceneSampler } from '../src/core/sceneSampler';
import { createJointAdapter } from '../src/scene/rigAdapter';

// Run with: npx tsx scripts/performanceCpu.ts
// Generic sample() retains the original route interpolation and allocation path.
// These are warmed CPU microbenchmarks, not renderer/FPS or network claims.
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const rounds = 7;
let sink = 0;
function measure(work: () => void) { const start = performance.now(); work(); return performance.now() - start; }
const results: Record<string, unknown>[] = [];
for (const [points, iterations] of [[64, 10000], [1024, 2000], [4096, 500]]) {
  const project = makeProject();
  const path: Vec3[] = Array.from({ length: points }, (_, index) => [Math.sin(index / 13) * 40, index * 2, Math.cos(index / 17) * 25]);
  const track: Track = { objectId: project.objects[0].id, target: 'head', channel: 'rotation', keys: [
    { id: 'first', time: 0, value: path[0], ease: 'linear' },
    { id: 'last', time: 4, value: path.at(-1)!, ease: 'linear', rotationPath: path },
  ] };
  project.tracks = [track];
  validateProject(project);
  const compileStart = performance.now(), scene = createSceneSampler(project), compileMs = performance.now() - compileStart;
  const legacy = () => { for (let index = 0; index < iterations; index++) sink += sample(project, 'head', 'rotation', ((index * 7919) % 3999 + .5) / 1000)[0]; };
  const optimized = () => { for (let index = 0; index < iterations; index++) sink += scene(((index * 7919) % 3999 + .5) / 1000)('head', 'rotation')[0]; };
  legacy(); optimized();
  const before: number[] = [], after: number[] = [];
  for (let round = 0; round < rounds; round++) {
    if (round % 2) { after.push(measure(optimized)); before.push(measure(legacy)); }
    else { before.push(measure(legacy)); after.push(measure(optimized)); }
  }
  const baselineMs = median(before), optimizedMs = median(after);
  results.push({ name: 'rotation-route', points, iterations, rounds, compileMs, baselineMs, optimizedMs,
    baselineUsPerSample: baselineMs * 1000 / iterations, optimizedUsPerSample: optimizedMs * 1000 / iterations,
    speedup: baselineMs / optimizedMs, reductionPercent: (1 - optimizedMs / baselineMs) * 100, before, after });
}
function legacyAdapter(bone: Bone, rest: Vec3) {
  const restLocal = bone.quaternion.clone().normalize(), restFrame = bone.getWorldQuaternion(new Quaternion()).normalize();
  const frameInverse = restFrame.clone().invert(), editorInverse = toQuaternion(rest).invert();
  return { apply(value: Vec3) { const delta = toQuaternion(value).multiply(editorInverse); bone.quaternion.copy(restLocal).multiply(frameInverse).multiply(delta).multiply(restFrame).normalize(); } };
}
const group = new Group(); group.rotation.set(.4, .8, -.2);
const oldBone = new Bone(), newBone = new Bone(); oldBone.rotation.set(-.7, .5, 1.1); newBone.rotation.copy(oldBone.rotation); group.add(oldBone, newBone); group.updateMatrixWorld(true);
const oldAdapter = legacyAdapter(oldBone, [0, 0, 12]), newAdapter = createJointAdapter(newBone, [0, 0, 12]);
const values: Vec3[] = Array.from({ length: 240 }, (_, index) => [Math.sin(index / 13) * 40, index * 2, Math.cos(index / 17) * 25]);
const iterations = 500000;
const legacy = () => { for (let index = 0; index < iterations; index++) oldAdapter.apply(values[index % values.length]); sink += oldBone.quaternion.x; };
const optimized = () => { for (let index = 0; index < iterations; index++) newAdapter.apply(values[index % values.length]); sink += newBone.quaternion.x; };
legacy(); optimized();
const before: number[] = [], after: number[] = [];
for (let round = 0; round < rounds; round++) {
  if (round % 2) { after.push(measure(optimized)); before.push(measure(legacy)); }
  else { before.push(measure(legacy)); after.push(measure(optimized)); }
}
const baselineMs = median(before), optimizedMs = median(after);
results.push({ name: 'joint-adapter-apply', iterations, rounds, baselineMs, optimizedMs,
  baselineUsPerSample: baselineMs * 1000 / iterations, optimizedUsPerSample: optimizedMs * 1000 / iterations,
  speedup: baselineMs / optimizedMs, reductionPercent: (1 - optimizedMs / baselineMs) * 100, before, after });
const output = { node: process.version, cpu: os.cpus()[0]?.model, date: new Date().toISOString(), scope: 'warm single-process CPU microbenchmarks; no renderer/FPS guarantee', sink, results };
mkdirSync('test-results-performance', { recursive: true });
writeFileSync('test-results-performance/cpu.json', JSON.stringify(output, null, 2));
console.log(JSON.stringify(output, null, 2));
