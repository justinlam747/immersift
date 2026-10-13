import * as THREE from 'three';
import { sample, type Project } from '../core/project';
import { sceneSignature } from '../core/proposals';
import { surfaceProbeSnapshotSchema, type SurfaceProbe, type SurfaceProbeSnapshot } from '../core/surfaceProbes';

export interface SurfaceProbeEnvironment {
  isReady(): boolean;
  probe(ray: THREE.Raycaster): SurfaceProbe['hit'];
}

/** Read-only scene evidence. Grid rays sample NDC x/y -0.6, 0, 0.6, rather than the edges of the frame. */
export function captureSurfaceProbes(project: Project, time: number, camera: THREE.Camera, environment: SurfaceProbeEnvironment, selectedId?: string): SurfaceProbeSnapshot | undefined {
  if (!environment.isReady() || !(camera instanceof THREE.PerspectiveCamera || camera instanceof THREE.OrthographicCamera)) return undefined;
  camera.updateWorldMatrix(true, false);
  const probes: SurfaceProbe[] = [], ray = new THREE.Raycaster();
  ray.near = .001; ray.far = 1000;
  function capture(id: string, label: string) {
    probes.push({ id, label, origin: ray.ray.origin.toArray(), direction: ray.ray.direction.toArray(), hit: environment.probe(ray) });
  }
  for (const [row, y] of [['top', .6], ['middle', 0], ['bottom', -.6]] as const) {
    for (const [column, x] of [['left', -.6], ['center', 0], ['right', .6]] as const) {
      ray.setFromCamera(new THREE.Vector2(x, y), camera);
      capture(`view_${row}_${column}`, `${row} ${column} camera ray (NDC ${x}, ${y})`);
    }
  }
  const selected = project.objects.find(object => object.id === selectedId && !object.hidden);
  if (selected) {
    const position = sample(project, 'model', 'position', time, selected.id);
    ray.set(new THREE.Vector3(...position).add(new THREE.Vector3(0, .1, 0)), new THREE.Vector3(0, -1, 0));
    capture('selected_down', `Downward from 0.1 m above ${selected.name}'s sampled root`);
  }
  const snapshot = surfaceProbeSnapshotSchema.safeParse({ projectId: project.id, signature: sceneSignature(project), time, probes });
  return snapshot.success ? snapshot.data : undefined;
}
