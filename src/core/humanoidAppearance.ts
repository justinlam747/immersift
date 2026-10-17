import { z } from 'zod';

const color = z.string().regex(/^#[\da-f]{6}$/i);
export const humanoidSkinSchema = z.object({
  preset: z.enum(['mannequin', 'graphite', 'clay']),
  bodyColor: color.optional(), accentColor: color.optional(),
  textureAssetId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/).optional(),
}).strict();
function normalizeLegacyAppearance(value: unknown) {
  if (value === 'spider') return { preset: 'mannequin', bodyColor: '#b92134', accentColor: '#16498e' };
  if (value && typeof value === 'object' && 'preset' in value && value.preset === 'spider') return { ...value, preset: 'mannequin', bodyColor: 'bodyColor' in value ? value.bodyColor : '#b92134', accentColor: 'accentColor' in value ? value.accentColor : '#16498e' };
  return value;
}
export const humanoidAppearanceSchema = z.preprocess(normalizeLegacyAppearance, humanoidSkinSchema);
export type HumanoidSkin = z.infer<typeof humanoidSkinSchema>;
export type HumanoidAppearance = z.infer<typeof humanoidAppearanceSchema>;
export const NEUTRAL_CLAY_COLOR = '#c7c5bf';
export const NEUTRAL_CLAY_ROUGHNESS = .85;
export const HUMANOID_PRESETS = [
  { id: 'mannequin', name: 'Mannequin', body: NEUTRAL_CLAY_COLOR, accent: NEUTRAL_CLAY_COLOR },
  { id: 'graphite', name: 'Graphite', body: '#444c56', accent: '#a3b8c2' },
  { id: 'clay', name: 'Clay', body: '#cb987e', accent: '#785442' },
] as const;
export const skinSettings = (appearance?: HumanoidAppearance): HumanoidSkin => normalizeLegacyAppearance(appearance ?? { preset: 'mannequin' }) as HumanoidSkin;
export function skinColors(skin: HumanoidSkin) {
  const preset = HUMANOID_PRESETS.find(item => item.id === skin.preset)!;
  return { body: skin.bodyColor ?? preset.body, accent: skin.accentColor ?? preset.accent };
}
export const MAX_TEXTURE_BYTES = 10_000_000;
export function textureDimensions(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 4096 || height > 4096) throw new Error('Use a texture no larger than 4096 pixels on either side.');
}
