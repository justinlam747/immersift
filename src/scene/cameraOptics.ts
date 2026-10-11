import * as THREE from 'three';
import type { CameraLens } from '../core/cameraOptics';

export const BASE_CAMERA_EXPOSURE = 1.1;

export function applyCameraLens(camera: THREE.PerspectiveCamera, lens?: CameraLens, legacyFov = 38) {
  if (lens) { camera.filmGauge = 35; camera.setFocalLength(lens.focalLength); }
  else { camera.fov = legacyFov; camera.updateProjectionMatrix(); }
}

// Thin-lens circle of confusion, expressed as a fraction of image width.
// Distances in the scene are metres; focal length and film gauge are millimetres.
export function lensBlurScale(lens: CameraLens, filmWidth = 35) {
  const focal = lens.focalLength / 1000;
  return focal * focal / (2 * lens.aperture * (lens.focusDistance - focal) * (filmWidth / 1000));
}

export function splatLensSettings(lens?: CameraLens) {
  if (!lens) return { focalDistance: 0, apertureAngle: 0 };
  const focal = lens.focalLength / 1000;
  return { focalDistance: lens.focusDistance, apertureAngle: 2 * Math.atan(focal / (2 * lens.aperture * (lens.focusDistance - focal))) };
}

const vertexShader = /* glsl */`
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
const fragmentShader = /* glsl */`
  #include <common>
  #include <packing>
  varying vec2 vUv;
  uniform sampler2D colorImage;
  uniform sampler2D depthImage;
  uniform float nearClip;
  uniform float farClip;
  uniform float focusDistance;
  uniform float blurScale;
  uniform vec2 imageSize;
  void main() {
    float depth = texture2D(depthImage, vUv).r;
    // Splats use Spark's own depth-of-field projection. They do not write mesh
    // depth, so empty depth pixels pass through without applying blur twice.
    float distanceToCamera = -perspectiveDepthToViewZ(depth, nearClip, farClip);
    float radius = depth >= 0.999999 ? 0.0 : min(blurScale * abs(1.0 - focusDistance / distanceToCamera), 32.0 / imageSize.x);
    vec4 color = texture2D(colorImage, vUv);
    if (radius > 0.25 / imageSize.x) {
      float total = 1.0;
      for (int i = 0; i < 24; i++) {
        float index = float(i) + 0.5;
        float angle = index * 2.39996323;
        vec2 offset = vec2(cos(angle), sin(angle) * imageSize.x / imageSize.y) * sqrt(index / 24.0) * radius;
        color += texture2D(colorImage, clamp(vUv + offset, vec2(0.0), vec2(1.0)));
        total += 1.0;
      }
      color /= total;
    }
    gl_FragColor = color;
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// One framebuffer per camera keeps independent phone, film and monitor views
// from resizing the same GPU allocation every frame. All callers draw through
// the same pass, including the owned guide-export scene.
export function createCameraOpticsRenderer(renderer: THREE.WebGLRenderer) {
  const images = new Map<THREE.Camera, THREE.WebGLRenderTarget>();
  const material = new THREE.ShaderMaterial({ vertexShader, fragmentShader, depthTest: false, depthWrite: false, uniforms: {
    colorImage: { value: null }, depthImage: { value: null }, nearClip: { value: .05 }, farClip: { value: 60 },
    focusDistance: { value: 3 }, blurScale: { value: 0 }, imageSize: { value: new THREE.Vector2() },
  } });
  const scene = new THREE.Scene(), screen = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  scene.add(screen);
  const screenCamera = new THREE.Camera();
  function release(camera: THREE.Camera) { images.get(camera)?.dispose(); images.delete(camera); }
  return {
    render(camera: THREE.PerspectiveCamera, lens: CameraLens | undefined, draw: () => void) {
      const exposure = renderer.toneMappingExposure;
      renderer.toneMappingExposure = BASE_CAMERA_EXPOSURE * 2 ** (lens?.exposure ?? 0);
      if (!lens) { try { draw(); } finally { renderer.toneMappingExposure = exposure; } return; }
      const target = renderer.getRenderTarget(), viewport = renderer.getViewport(new THREE.Vector4());
      const scissor = renderer.getScissor(new THREE.Vector4()), scissorTest = renderer.getScissorTest(), autoClear = renderer.autoClear;
      const ratio = target ? 1 : renderer.getPixelRatio();
      const width = Math.max(1, Math.round(viewport.z * ratio)), height = Math.max(1, Math.round(viewport.w * ratio));
      let image = images.get(camera);
      if (!image) {
        image = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, depthBuffer: true });
        image.depthTexture = new THREE.DepthTexture(width, height, THREE.UnsignedIntType);
        images.set(camera, image);
      } else if (image.width !== width || image.height !== height) image.setSize(width, height);
      try {
        renderer.setRenderTarget(image); renderer.setScissorTest(false); renderer.autoClear = true;
        draw();
        material.uniforms.colorImage.value = image.texture; material.uniforms.depthImage.value = image.depthTexture;
        material.uniforms.nearClip.value = camera.near; material.uniforms.farClip.value = camera.far;
        material.uniforms.focusDistance.value = lens.focusDistance;
        material.uniforms.blurScale.value = lensBlurScale(lens, camera.getFilmWidth());
        material.uniforms.imageSize.value.set(width, height);
        renderer.setRenderTarget(target); renderer.setViewport(viewport); renderer.setScissor(scissor); renderer.setScissorTest(scissorTest);
        renderer.autoClear = false; renderer.render(scene, screenCamera);
      } finally {
        renderer.setRenderTarget(target); renderer.setViewport(viewport); renderer.setScissor(scissor); renderer.setScissorTest(scissorTest);
        renderer.autoClear = autoClear; renderer.toneMappingExposure = exposure;
      }
    },
    release,
    dispose() { images.forEach(image => image.dispose()); images.clear(); screen.geometry.dispose(); material.dispose(); },
  };
}
