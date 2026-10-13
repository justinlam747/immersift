import { sampleHumanoidPose, CAMERA_ID, cameraLensAt, sample, uid, validateProject, type Project } from './project';
export interface SavedSet { id: string; name: string; createdAt: string; project: Project }

export function staticSet(project: Project, name: string): Project {
  return validateProject({ version: 2, id: uid(), rig: project.rig, name, duration: project.duration, fps: project.fps,
    environment: project.environment ? structuredClone(project.environment) : undefined,
    skybox: project.skybox ? structuredClone(project.skybox) : undefined,
    sceneTheme: project.sceneTheme ? structuredClone(project.sceneTheme) : undefined,
    characterLighting: project.characterLighting ? structuredClone(project.characterLighting) : undefined,
    objects: project.objects.map(object => ({ ...structuredClone(object), id: uid(),
      ...(object.kind === 'humanoid' ? { pose: sampleHumanoidPose(project, 0, object.id) } : {}),
      globalPosition: undefined, position: sample(project, 'model', 'position', 0, object.id), rotation: sample(project, 'model', 'rotation', 0, object.id), scale: sample(project, 'model', 'scale', 0, object.id) })),
    tracks: [], ...(project.camera ? { camera: { position: sample(project, 'model', 'position', 0, CAMERA_ID), rotation: sample(project, 'model', 'rotation', 0, CAMERA_ID),
      ...(cameraLensAt(project, 0, CAMERA_ID) ? { lens: cameraLensAt(project, 0, CAMERA_ID) } : {}) } } : {}),
    ...(project.cameras?.length ? { cameras: project.cameras.map(camera => ({ ...camera, id: uid(),
      position: sample(project, 'model', 'position', 0, camera.id), rotation: sample(project, 'model', 'rotation', 0, camera.id),
      ...(cameraLensAt(project, 0, camera.id) ? { lens: cameraLensAt(project, 0, camera.id) } : {}) })) } : {}),
  });
}
