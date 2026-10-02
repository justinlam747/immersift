import { modelFixture } from './model';
import { characterFixture } from './character';
import { panoramaPng } from './skybox';
// Test-only adapter. Never imported by the application or enabled by a production environment variable.
import { readFile } from 'node:fs/promises';
import { demoProposal } from '../../src/core/proposals';
import type { Providers } from '../../server/providers';
import { AppError, FileStore } from '../../server/storage';
import { deskGeometry } from '../../src/core/propGeometry';
import { uid } from '../../src/core/project';
export const referencePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=', 'base64');
export function mockProviders(store: FileStore): Providers {
  return {
    configured: { environments: true, gemini: true, fal: true, hunyuanMotion: true, stableFast3d: true, characters: true },
    characters: {
      async prepareRig(url) { return url; },
      async submit(stage) { return `task_${stage}_${uid()}`; },
      async poll() { return { status: 'success', modelUrl: 'https://fal.media/test.glb' }; },
      async download() { return characterFixture(); },
    },
    async objectModel() { return modelFixture(true); },
    async director(input) {
      if (input.references?.length && /reference|environment/i.test(input.text)) return { kind: 'proposal', message: 'Generate an environment following the attached reference.', actions: [
        { kind: 'generate_environment', name: 'Reference environment', prompt: 'Invented workshop with open staging space', quality: 'standard' },
      ] };
      if (input.text.includes('CLARIFY_SET')) return { kind: 'message', message: 'Should this workshop be modern or rustic?' };
      if (input.text.startsWith('Build a reusable filming set.') || input.text === 'A furnished workshop with an editable workbench') return { kind: 'proposal', message: 'A workshop environment, editable workbench, and camera. Environment $1.26; procedural bench has no generation cost.', actions: [
        { kind: 'generate_environment', name: 'Workshop', prompt: 'A furnished workshop without people or a central workbench', quality: 'standard' },
        { kind: 'create_object', objectId: 'set-bench', spec: { name: 'Workbench', kind: 'box', dimensions: [2, 1, 1], referenceAssetIds: [], geometry: deskGeometry() }, position: [2, 0, 0], rotation: [0, 0, 0] },
        { kind: 'camera_pose', position: [0, 1.4, 4], rotation: [0, 0, 0] },
      ] };

      if (input.text === 'FAIL_DIRECTOR_TEST') throw new AppError(502, 'MOCK_FAILURE', 'Test director failed.');
      if (input.text === 'make the human dance' || input.text === 'Make someone dance') {
        const target = input.project.objects.find(object => object.id === input.context.objectId && !object.hidden && object.kind === 'humanoid');
        if (!target) return { kind: 'message', message: 'Choose a character in Target object, then use it for this request.' };
        return { kind: 'proposal', message: `Make ${target.name} dance for two seconds.`, actions: [{ kind: 'animate', objectId: target.id, name: 'Dance', start: 0, duration: 2,
          tracks: [{ target: 'arm.L', channel: 'rotation', keys: [{ time: 0, value: [0, 0, 0], ease: 'linear' }, { time: 2, value: [0, 0, 70], ease: 'linear' }] }] }] };
      }
      if (input.text === 'Bend the generated astronaut right elbow at one second') return { kind: 'proposal', message: 'Bend only the astronaut’s right elbow at one second, keeping the rest of the take.', actions: [
        { kind: 'pose_character', objectId: 'director-actor', time: 1, joints: [{ target: 'forearm.R', rotation: [-60, 0, 0] }] },
      ] };
      if (input.text === 'Generate a detailed helmet and a rigged astronaut, then pose the astronaut') return { kind: 'proposal', message: 'Generate a 3D helmet and a Tripo/Meshy astronaut, then raise the astronaut’s left arm.', actions: [
        { kind: 'generate_object', objectId: 'director-helmet', name: 'Generated helmet', prompt: 'An astronaut helmet', dimensions: [.6, .6, .6], position: [-1.5, 0, 0], rotation: [0, 0, 0] },
        { kind: 'generate_character', objectId: 'director-actor', name: 'Generated astronaut', prompt: 'A full body astronaut with separated limbs', position: [1.5, 0, 0], rotation: [0, 0, 0] },
        { kind: 'animate', objectId: 'director-actor', name: 'Raise left arm', start: 0, duration: 2, tracks: [{ target: 'arm.L', channel: 'rotation', keys: [{ time: 0, value: [0, 0, 0], ease: 'linear' }, { time: 2, value: [0, 0, 90], ease: 'linear' }] }] },
      ] };
      if (input.text === 'Move the generated astronaut to the left and lower its arm') return { kind: 'proposal', message: 'Move the generated astronaut to world X=-2 and replace its arm motion.', actions: [
        { kind: 'update_object', objectId: 'director-actor', position: [-2, 0, 0], rotation: [0, 30, 0], scale: [1.1, 1.1, 1.1] },
        { kind: 'animate', objectId: 'director-actor', name: 'Lower left arm', start: 0, duration: 2, replaceClipId: input.project.clips!.find(clip => clip.objectId === 'director-actor')!.id,
          tracks: [{ target: 'arm.L', channel: 'rotation', keys: [{ time: 0, value: [0, 0, 90], ease: 'linear' }, { time: 2, value: [0, 0, 0], ease: 'linear' }] }] },
      ] };
      if (/place the marker 5 units to the right of the humanoid/i.test(input.text)) return { kind: 'proposal', message: 'Place the floor marker 5 units to the right of the humanoid (world +X) at the current playhead. Apply this change?', actions: [{ kind: 'set_placement', location: { kind: 'relative', objectId: 'humanoid', offset: [5, 0, 0], time: input.context.time } }] };
      if (/camera/i.test(input.text)) return { kind: 'proposal', message: 'Place the camera facing the scene.', actions: [{ kind: 'camera_pose', position: [0, 2, 5], rotation: [0, 0, 0] }] };
      if (!input.context.placement) return { kind: 'message', message: 'Click Pick placement point, then click the floor where you want the desk.' };
      return { kind: 'proposal', message: 'Add a 1.4 m wide wooden desk with four legs at your placement marker. Apply this change?', actions: [{ kind: 'create_object', objectId: uid(), spec: { kind: 'box', name: 'Oak desk', dimensions: [1.4, .75, .7], referenceAssetIds: [], geometry: deskGeometry() }, position: input.context.placement, rotation: [0, 0, 0] }] };
    },
    async refinePrompt(_project, _target, prompt) { return { prompt: `${prompt}. Preserve the composition framing, with soft light and consistent material detail.`, intent: 'Suggested warm, tactile treatment.', qualities: { camera: 'Guide framing', distortion: 'Natural perspective', quality: 'Consistent detail', mood: 'Warm', lighting: 'Soft light', texture: 'Tactile surfaces' } }; },
    async image(prompt) { if (prompt.includes('FAIL_IMAGE_TEST')) throw new AppError(502, 'MOCK_FAILURE', 'Test image generation failed.'); return store.asset(Buffer.concat([prompt.includes('This image will become a static 3D prop') ? panoramaPng(64, 64) : referencePng, Buffer.from(prompt)]), 'image/png', 'reference'); },
    async propose(project, kind, prompt, objectId) {
      const proposal = demoProposal(project, kind, prompt, objectId); proposal.mode = 'live';
      if (proposal.content.kind === 'object') { proposal.content.object.name = 'Test oak plinth'; proposal.content.object.referenceAssetIds = [(await store.asset(referencePng, 'image/png', 'reference')).id]; }
      if (prompt === 'INVALID_TEST' && proposal.content.kind === 'movement') proposal.content.tracks[0].keys[0].value = [0, NaN, 0];
      return proposal;
    },
    async motion() { throw new AppError(501, 'MOCK_MOTION', 'Motion generation is not used by this fixture.'); },
    async submit(job) { if (job.prompt === 'FAIL_TEST') throw new AppError(502, 'MOCK_FAILURE', 'Test provider rejected the request.'); return `mock-${job.id}`; },
    async poll(job) { return { status: 'completed', output: await readFile(store.file('assets', job.guideAssetId, 'bin')) }; },
  };
}
