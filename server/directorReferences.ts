import type { DirectorAction, DirectorInput } from '../src/core/director';
import { validateEnvironmentInput } from '../src/core/environment';
import { AppError, type FileStore } from './storage';

export async function validateDirectorReferences(store: FileStore, input: DirectorInput) {
  const assets = await Promise.all((input.references ?? []).map(ref => store.requireAsset(ref.assetId, 'reference')));
  if (new Set(input.references?.map(ref => ref.assetId)).size !== assets.length) throw new AppError(400, 'DUPLICATE_REFERENCE', 'Attach each reference image once.');
  if (assets.some(asset => !['image/png', 'image/jpeg', 'image/webp'].includes(asset.mimeType)) || assets.reduce((sum, asset) => sum + asset.size, 0) > 30_000_000) {
    throw new AppError(400, 'INVALID_REFERENCE', 'Choose PNG, JPEG or WebP references totaling under 30 MB.');
  }
}

export function routeDirectorReferences(input: DirectorInput, actions: DirectorAction[]): DirectorAction[] {
  const refs = input.references ?? [];
  const available = new Set([...refs.map(ref => ref.assetId), ...input.project.objects.flatMap(object => object.referenceAssetIds), input.project.environment?.provenance.sourceAssetId].filter(Boolean));
  // Only these complete requests mean no additional visual changes. Otherwise
  // preserve the user's words instead of a model-authored scene description.
  const request = input.text.trim().replace(/^(?:can|could|would) you\s+/i, '').replace(/^please\s+/i, '').replace(/[,\s]+please[.!?]*$/i, '').replace(/[.!?]+$/, '').trim();
  const imageOnly = /^(?:(?:create|generate|build|make)(?: an?| the)? (?:environment|world|set)(?: from| using| following| matching)(?: the| this)? reference(?: image)?|(?:follow|use|match)(?: the| this)? reference(?: image)?)(?: exactly| faithfully| as[ -]is)?(?: for (?:the|this) environment)?$/i.test(request);
  const hasEnvironment = actions.some(action => action.kind === 'generate_environment');
  const referenceDirected = /\b(?:reference|image|photo|picture|attached|this)\b/i.test(input.text);
  const routed = actions.map(action => {
    if (action.kind !== 'generate_environment' && action.kind !== 'generate_object') return action;
    if (action.sourceAssetId && !available.has(action.sourceAssetId)) throw new AppError(400, 'UNKNOWN_REFERENCE', 'The proposed reference was not attached to this request or present in this scene.');
    const needsReference = action.kind === 'generate_environment' || !hasEnvironment && referenceDirected;
    const sourceAssetId = action.sourceAssetId ?? (refs.length === 1 && needsReference ? refs[0].assetId : undefined);
    if (!sourceAssetId && refs.length > 1 && needsReference) throw new AppError(400, 'REFERENCE_AMBIGUOUS', 'Which reference should this task use? Name the image in your request.');
    if (action.kind === 'generate_environment') {
      const next = { ...action, ...(sourceAssetId ? { sourceAssetId, referenceMode: 'follow' as const, prompt: imageOnly ? '' : input.text } : {}), quality: input.environmentQuality ?? action.quality };
      validateEnvironmentInput(next);
      return next;
    }
    return { ...action, ...(sourceAssetId ? { sourceAssetId } : {}) };
  });
  // A pure reference-following request is not authorization to redesign the set.
  return imageOnly && routed.some(action => action.kind === 'generate_environment' && action.sourceAssetId)
    ? routed.filter(action => action.kind === 'generate_environment') : routed;
}
