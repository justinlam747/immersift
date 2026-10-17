import { z } from 'zod';

export const sceneThemePresetSchema = z.enum(['neutral', 'gritty_realistic', 'cartoon']);
export type SceneThemePreset = z.infer<typeof sceneThemePresetSchema>;
export const sceneThemeSchema = z.object({
  preset: sceneThemePresetSchema,
  strength: z.number().finite().min(0).max(1),
  exposure: z.number().finite().min(-2).max(2),
  contrast: z.number().finite().min(.25).max(2),
  saturation: z.number().finite().min(0).max(2),
  temperature: z.number().finite().min(-1).max(1),
  tint: z.number().finite().min(-1).max(1),
  grain: z.number().finite().min(0).max(.12),
  posterize: z.number().finite().min(0).max(1),
  outline: z.number().finite().min(0).max(1),
}).strict();
export type SceneTheme = z.infer<typeof sceneThemeSchema>;
export function makeSceneTheme(preset: SceneThemePreset = 'neutral', strength = 1): SceneTheme {
  const base: SceneTheme = { preset, strength, exposure: 0, contrast: 1, saturation: 1, temperature: 0, tint: 0, grain: 0, posterize: 0, outline: 0 };
  return preset === 'gritty_realistic' ? { ...base, exposure: -.15, contrast: 1.18, saturation: .78, temperature: -.12, grain: .025 }
    : preset === 'cartoon' ? { ...base, contrast: 1.08, saturation: 1.15, posterize: .75, outline: .35 } : base;
}
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const position = z.tuple([z.number().finite().min(-100).max(100), z.number().finite().min(-100).max(100), z.number().finite().min(-100).max(100)]);
export const characterLightingSchema = z.object({
  ambientColor: color, groundColor: color, ambientIntensity: z.number().finite().min(0).max(6),
  keyColor: color, keyIntensity: z.number().finite().min(0).max(10), keyPosition: position,
  rimColor: color, rimIntensity: z.number().finite().min(0).max(6), rimPosition: position,
}).strict();
export type CharacterLighting = z.infer<typeof characterLightingSchema>;
export function defaultCharacterLighting(): CharacterLighting {
  return { ambientColor: '#ffffff', groundColor: '#b5b2a9', ambientIntensity: 2.1,
    keyColor: '#fff2db', keyIntensity: 3.4, keyPosition: [3, 6, 4],
    rimColor: '#b0c7ba', rimIntensity: 2, rimPosition: [-3, 3, -3] };
}
