import { BONES, HUMANOID_ID, makeProject, type AnimationAsset, type Project, type Vec3 } from '../../src/core/project';
import { insertClip } from '../../src/core/clips';
function motion(id: string, name: string, duration: number, frames: [number, Vec3][]): AnimationAsset {
 return { id, name, kind: 'humanoid', source: 'ai', duration, tracks: [
  { objectId: HUMANOID_ID, target: 'model', channel: 'position', keys: frames.map(([time,value],i) => ({id: id + '-position-' + i,time,value,ease:'smooth'})) },
  ...BONES.map(bone => ({objectId:HUMANOID_ID,target:bone.id,channel:'rotation' as const,keys:frames.map(([time],i) => ({id:id+'-'+bone.id.replace('.', '_')+'-'+i,time,value:bone.rest,ease:'smooth' as const}))}))
 ] };
}
export const sampleAnimations = [
 motion('drop-test', 'Drop to floor', 2, [[0,[-2,3.2,0]],[.7,[-2,1.6,0]],[1,[-2,0,0]],[2,[-2,0,0]]]),
 motion('turn-test', 'Turn', 1.5, [[0,[-2,0,0]],[1.5,[-2,0,0]]]),
 motion('jump-test', 'Jump and land', 5.5, [[0,[-2,0,0]],[1.5,[-.7,1.6,0]],[4,[3,0,0]],[5.5,[3,0,0]]]),
];
export function sampleSequence(project: Project = makeProject()): Project {
 let next: Project = {...project, duration:10, camera:{position:[.5,2.8,8.8] as Vec3,rotation:[0,0,0] as Vec3}};
 let start = 0;
 for (const asset of sampleAnimations) { next = insertClip(next, asset, HUMANOID_ID, start); start += asset.duration; }
 return next;
}
