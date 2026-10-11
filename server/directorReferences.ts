import type { DirectorAction, DirectorInput } from '../src/core/director';
import { environmentSourceIds, validateEnvironmentInput } from '../src/core/environment';
import { AppError, type FileStore } from './storage';
import { validateReferenceImages } from './imageInputs';

export async function validateDirectorReferences(store: FileStore, input: DirectorInput) {
  const assets = await Promise.all((input.references ?? []).map(ref => store.requireAsset(ref.assetId, 'reference')));
  if (new Set(input.references?.map(ref => ref.assetId)).size !== assets.length) throw new AppError(400, 'DUPLICATE_REFERENCE', 'Attach each reference image once.');
  validateReferenceImages(assets);
}

export function routeDirectorReferences(input: DirectorInput, actions: DirectorAction[]): DirectorAction[] {
  const refs = input.references ?? [];
  const available = new Set([...refs.map(ref => ref.assetId), ...input.project.objects.flatMap(object => object.referenceAssetIds),
    ...(input.project.environment ? environmentSourceIds(input.project.environment.provenance) : [])]);
  // Only these complete requests mean no additional visual changes. Otherwise
  // preserve the user's words instead of a model-authored scene description.
  const request = input.text.trim().replace(/^(?:can|could|would) you\s+/i, '').replace(/^please\s+/i, '').replace(/[,\s]+please[.!?]*$/i, '').replace(/[.!?]+$/, '').trim();
  const imageOnly = /^(?:(?:create|generate|build|make)(?: an?| the)? (?:environment|world|set)(?: from| using| following| matching)(?: the| this| these)? (?:references?(?: images?)?|images?|photos?)|(?:follow|use|match)(?: the| this| these)? (?:references?(?: images?)?|images?|photos?))(?: exactly| faithfully| as[ -]is)?(?: for (?:the|this) environment)?$/i.test(request);
  const hasEnvironment = actions.some(action => action.kind === 'generate_environment');
  const referenceDirected = /\b(?:references?|images?|photos?|pictures?|attached|this|these)\b/i.test(input.text);
  const routed = actions.map((action): DirectorAction => {
    if (action.kind !== 'generate_environment' && action.kind !== 'generate_object') return action;
    if (action.kind === 'generate_environment') {
      if (action.sourceAssetId && action.sourceAssetIds) throw new AppError(400, 'INVALID_REFERENCE', 'Choose a single reference or a reference image list, not both.');
      const selected = environmentSourceIds(action);
      if (selected.some(id => !available.has(id))) throw new AppError(400, 'UNKNOWN_REFERENCE', 'The proposed reference was not attached to this request or present in this scene.');
      const sources = imageOnly && refs.length > 1
        ? refs.map(ref => ref.assetId) : selected.length ? selected : refs.map(ref => ref.assetId);
      const { sourceAssetId: _single, sourceAssetIds: _multiple, ...base } = action;
      const next = { ...base, ...(sources.length ? { ...(sources.length === 1 ? { sourceAssetId: sources[0] } : { sourceAssetIds: sources }), referenceMode: 'follow' as const, prompt: imageOnly ? '' : input.text } : {}), quality: input.environmentQuality ?? action.quality };
      validateEnvironmentInput(next);
      return next;
    }
    if (action.sourceAssetId && !available.has(action.sourceAssetId)) throw new AppError(400, 'UNKNOWN_REFERENCE', 'The proposed reference was not attached to this request or present in this scene.');
    const needsReference = !hasEnvironment && referenceDirected;
    const sourceAssetId = action.sourceAssetId ?? (refs.length === 1 && needsReference ? refs[0].assetId : undefined);
    if (!sourceAssetId && refs.length > 1 && needsReference) throw new AppError(400, 'REFERENCE_AMBIGUOUS', 'Which reference should this task use? Name the image in your request.');
    return { ...action, ...(sourceAssetId ? { sourceAssetId } : {}) };
  });
  // A pure reference-following request is not authorization to redesign the set.
  return imageOnly && routed.some(action => action.kind === 'generate_environment' && environmentSourceIds(action).length)
    ? routed.filter(action => action.kind === 'generate_environment') : routed;
}
