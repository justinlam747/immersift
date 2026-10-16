export const IMAGE_PROVIDERS = [{ id: 'gemini', name: 'Google Gemini' }, { id: 'flux', name: 'fal · FLUX.2' }] as const;
export type ImageProvider = typeof IMAGE_PROVIDERS[number]['id'];
