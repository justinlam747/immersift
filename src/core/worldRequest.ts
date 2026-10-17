import { environmentCost, environmentSourceIds, type EnvironmentRequest } from './environment';

/** Shared by the visible request preview and the server's actual provider submission. */
export function compileWorldRequest<T>(input: EnvironmentRequest, content: T[]) {
  const guidance = input.prompt.trim() ? { text_prompt: input.prompt } : {};
  const world_prompt = content.length > 1
    ? { type: 'multi-image' as const, ...guidance, ...(content.length > 4 ? { reconstruct_images: true } : {}), multi_image_prompt: content.map(image => ({ content: image })) }
    : content.length ? { type: 'image' as const, ...guidance, image_prompt: content[0] }
      : { type: 'text' as const, text_prompt: input.prompt };
  return { display_name: input.name.slice(0, 64), model: environmentCost(input.quality).model, world_prompt };
}
export function worldRequestPreview(input: EnvironmentRequest) {
  return compileWorldRequest(input, environmentSourceIds(input).map(assetId => ({ source: 'data_base64', assetId })));
}
