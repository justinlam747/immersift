import * as THREE from 'three';
import { defaultCharacterLighting, type CharacterLighting, type SceneTheme } from '../core/sceneTheme';

const baselineLighting = defaultCharacterLighting();

// A theme is a screen-space appearance transform. Splat positions, covariance,
// mesh vertices, skinning, collider data and object transforms are untouched.
export function hasSceneTheme(theme?: SceneTheme) {
  return !!theme && theme.strength > 0 && (theme.exposure !== 0 || theme.contrast !== 1 || theme.saturation !== 1
    || theme.temperature !== 0 || theme.tint !== 0 || theme.grain !== 0 || theme.posterize !== 0 || theme.outline !== 0);
}

export function sceneThemeUniforms() {
  return {
    themeStrength: { value: 0 }, themeContrast: { value: 1 }, themeSaturation: { value: 1 },
    themeTemperature: { value: 0 }, themeTint: { value: 0 }, themeGrain: { value: 0 },
    themePosterize: { value: 0 }, themeOutline: { value: 0 },
  };
}

export function updateSceneThemeUniforms(uniforms: ReturnType<typeof sceneThemeUniforms>, theme?: SceneTheme) {
  uniforms.themeStrength.value = theme?.strength ?? 0;
  uniforms.themeContrast.value = theme?.contrast ?? 1;
  uniforms.themeSaturation.value = theme?.saturation ?? 1;
  uniforms.themeTemperature.value = theme?.temperature ?? 0;
  uniforms.themeTint.value = theme?.tint ?? 0;
  uniforms.themeGrain.value = theme?.grain ?? 0;
  uniforms.themePosterize.value = theme?.posterize ?? 0;
  uniforms.themeOutline.value = theme?.outline ?? 0;
}

export const sceneThemeShaderDeclarations = /* glsl */`
  uniform float themeStrength;
  uniform float themeContrast;
  uniform float themeSaturation;
  uniform float themeTemperature;
  uniform float themeTint;
  uniform float themeGrain;
  uniform float themePosterize;
  uniform float themeOutline;
  float themeLuma(vec3 color) { return dot(color, vec3(0.2126, 0.7152, 0.0722)); }
  float themeNoise(vec2 pixel) { return fract(sin(dot(pixel, vec2(12.9898, 78.233))) * 43758.5453); }
`;

// Runs once on the combined, tone-mapped image. Color boundaries provide an
// outline approximation for both splats and meshes; they are not mesh outlines
// or a reconstruction of splat normals. Noise is fixed per output pixel so an
// unchanged view cannot flicker during capture or deterministic guide export.
export const sceneThemeShaderTransform = /* glsl */`
  if (themeStrength > 0.0) {
    vec3 original = gl_FragColor.rgb;
    vec3 graded = original * vec3(1.0 + themeTemperature * 0.16 + themeTint * 0.05,
      1.0 - themeTint * 0.12, 1.0 - themeTemperature * 0.16 + themeTint * 0.05);
    graded = mix(vec3(themeLuma(graded)), graded, themeSaturation);
    graded = clamp((graded - 0.5) * themeContrast + 0.5, 0.0, 1.0);
    if (themePosterize > 0.0) {
      float levels = mix(24.0, 5.0, themePosterize);
      graded = mix(graded, floor(graded * (levels - 1.0) + 0.5) / (levels - 1.0), themePosterize);
    }
    if (themeOutline > 0.0) {
      vec2 pixel = 1.0 / imageSize;
      float center = themeLuma(texture2D(colorImage, vUv).rgb);
      float edge = max(abs(center - themeLuma(texture2D(colorImage, clamp(vUv + vec2(pixel.x, 0.0), vec2(0.0), vec2(1.0))).rgb)),
        abs(center - themeLuma(texture2D(colorImage, clamp(vUv + vec2(0.0, pixel.y), vec2(0.0), vec2(1.0))).rgb)));
      graded *= 1.0 - themeOutline * smoothstep(0.05, 0.28, edge) * 0.8;
    }
    if (themeGrain > 0.0) graded += (themeNoise(floor(vUv * imageSize)) - 0.5) * themeGrain;
    gl_FragColor.rgb = mix(original, clamp(graded, 0.0, 1.0), themeStrength);
  }
`;

export type SceneLights = { ambient: THREE.HemisphereLight; key: THREE.DirectionalLight; rim: THREE.DirectionalLight };

// All rendering surfaces use the same baseline and canonical matching values.
// The splat's baked lighting is unchanged; only the mesh lighting is adjusted.
export function applyCharacterLighting(lights: SceneLights, lighting: CharacterLighting = baselineLighting) {
  lights.ambient.color.set(lighting.ambientColor); lights.ambient.groundColor.set(lighting.groundColor);
  lights.ambient.intensity = lighting.ambientIntensity;
  lights.key.color.set(lighting.keyColor); lights.key.intensity = lighting.keyIntensity; lights.key.position.fromArray(lighting.keyPosition);
  lights.rim.color.set(lighting.rimColor); lights.rim.intensity = lighting.rimIntensity; lights.rim.position.fromArray(lighting.rimPosition);
}
