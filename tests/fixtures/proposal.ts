import { HUMANOID_ID, sample, uid, type Project } from '../../src/core/project';
import { sceneSignature, type Proposal, type ProposalKind, type ProposalContent } from '../../src/core/proposals';

export function sampleProposal(project: Project, kind: ProposalKind, prompt: string, objectId: string): Proposal {
  let content: ProposalContent;
  if (kind === 'object') content = { kind, object: { name: 'Test plinth', kind: 'box', dimensions: [.8, 1, .8], referenceAssetIds: [] } };
  else if (kind === 'composition') content = { kind, placements: project.objects.filter(o => !o.hidden).map((o, i) => ({ objectId: o.id, position: [(i - (project.objects.length - 1) / 2) * 1.6, 0, 0], rotation: [0, 0, 0] })) };
  else {
    const object = project.objects.find(o => o.id === objectId && !o.hidden);
    if (!object) throw new Error('Add or select an object first.');
    const start = sample(project, 'model', 'position', 0, object.id);
    const times = [0, Math.round(project.duration * 15) / 30, project.duration];
    content = { kind, tracks: [{ objectId, target: 'model', channel: 'position', keys: times.map((time, i) => ({ time, ease: 'smooth', value: [start[0] + (i === 1 ? 1 : 0), start[1], start[2]] })) }] };
    if (object.id === HUMANOID_ID) content.tracks.push({ objectId, target: 'head', channel: 'rotation', keys: times.map((time, i) => ({ time, ease: 'smooth', value: [i === 1 ? 15 : 0, 0, 0] })) });
  }
  return { id: uid(), mode: 'live', baseSignature: sceneSignature(project), prompt, content };
}
