import { hasTarget, HUMANOID_ID, type SceneObject } from './project';
import type { DirectorAction, DirectorInput } from './director';

const words = (value: string) => value.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const humanNames = new Set(['human', 'humanoid', 'person', 'character', 'mannequin', 'actor', 'man', 'woman']);
type CharacterTarget = Pick<SceneObject, 'id' | 'name' | 'kind' | 'hidden'>;

export function directorCharacterTarget(objects: readonly CharacterTarget[], text: string, selectedId: string | null, automatic: boolean): CharacterTarget | undefined {
  const candidates = objects.filter(object => object.kind === 'humanoid' && !object.hidden);
  const selected = candidates.find(object => object.id === selectedId);
  if (selected) return selected;
  const request = ` ${words(text)} `;
  const ranked = candidates.map(object => {
    const name = words(object.name), tokens = name.split(' ');
    const score = name && request.includes(` ${name} `) ? 100 + name.length
      : tokens.some(token => humanNames.has(token) && request.includes(` ${token} `)) ? 50
      : tokens.some(token => humanNames.has(token)) ? 10 : 0;
    return { object, score };
  }).sort((a, b) => b.score - a.score);
  if (automatic || candidates.length === 1 || ranked[0]?.score >= 50 && ranked[0].score > (ranked[1]?.score ?? -1)) return ranked[0]?.object;
}

export function directorTargetContext(input: DirectorInput): DirectorInput {
  if (!input.yolo) return input;
  if (input.context.objectId && hasTarget(input.project, input.context.objectId)) return input;
  const text = words(input.text);
  if (!text.split(' ').some(word => humanNames.has(word)) && !input.project.objects.some(object => object.kind === 'humanoid' && ` ${text} `.includes(` ${words(object.name)} `))) return input;
  const target = directorCharacterTarget(input.project.objects, input.text, input.context.objectId, true);
  return target && target.id !== input.context.objectId ? { ...input, context: { ...input.context, objectId: target.id, jointId: undefined, clipId: null } } : input;
}

// Bind model-omitted or name-shaped targets before approval, never during execution.
export function resolveDirectorMotionTargets(input: DirectorInput, actions: DirectorAction[]): DirectorAction[] {
  const characters: CharacterTarget[] = [...input.project.objects];
  return actions.map(action => {
    if (action.kind === 'generate_character' || action.kind === 'create_object' && action.spec.kind === 'humanoid') {
      characters.push({ id: action.objectId, name: action.kind === 'generate_character' ? action.name : action.spec.name, kind: 'humanoid' });
    } else if (action.kind === 'update_object' && action.name) {
      const index = characters.findIndex(object => object.id === action.objectId);
      if (index >= 0) characters[index] = { ...characters[index], name: action.name };
    } else if (action.kind === 'delete_object') {
      const index = characters.findIndex(object => object.id === action.objectId); if (index >= 0) characters.splice(index, 1);
    }
    if (action.kind !== 'generate_motion') return action;
    if (action.objectId && characters.some(object => object.id === action.objectId && object.kind === 'humanoid' && !object.hidden)) return action;
    const clipTarget = action.replaceClipId ? input.project.clips?.find(clip => clip.id === action.replaceClipId)?.objectId : undefined;
    const target = directorCharacterTarget(characters, input.text, clipTarget ?? input.context.objectId, !!input.yolo);
    if (!target) throw new Error(characters.some(object => object.kind === 'humanoid' && !object.hidden)
      ? 'Choose a character in Target object, then use it for this request.'
      : 'This scene has no visible rigged character. Add a rigged human before generating body motion.');
    // Keep the legacy default shape for existing primary-character requests.
    return target.id === HUMANOID_ID && !action.objectId ? action : { ...action, objectId: target.id };
  });
}
