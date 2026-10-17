import { sampleHumanoidPose, sample, uid, validateProject, type Project } from './project';
import { cameraPoseAt } from './cameraPose';
export interface SavedSet { id: string; name: string; createdAt: string; project: Project }

export function staticSet(project: Project, name: string): Project {
  const objectIds = new Map(project.objects.map(object => [object.id, uid()]));
  const lockFor = (camera: NonNullable<Project['camera']>) => camera.cameraLock ? { cameraLock: { ...structuredClone(camera.cameraLock), targetId: objectIds.get(camera.cameraLock.targetId)! } } : {};
  return validateProject({ version: 2, id: uid(), rig: project.rig, name, duration: project.duration, fps: project.fps,
    environment: project.environment ? structuredClone(project.environment) : undefined,
    skybox: project.skybox ? structuredClone(project.skybox) : undefined,
    sceneTheme: project.sceneTheme ? structuredClone(project.sceneTheme) : undefined,
    characterLighting: project.characterLighting ? structuredClone(project.characterLighting) : undefined,
    objects: project.objects.map(object => ({ ...structuredClone(object), id: objectIds.get(object.id)!,
      ...(object.kind === 'humanoid' ? { pose: sampleHumanoidPose(project, 0, object.id) } : {}),
      globalPosition: undefined, position: sample(project, 'model', 'position', 0, object.id), rotation: sample(project, 'model', 'rotation', 0, object.id), scale: sample(project, 'model', 'scale', 0, object.id) })),
    tracks: [], ...(project.camera ? { camera: { ...cameraPoseAt(project, 0)!, ...lockFor(project.camera) } } : {}),
    ...(project.cameras?.length ? { cameras: project.cameras.map(camera => ({ id: uid(), name: camera.name,
      ...cameraPoseAt(project, 0, camera.id)!, ...lockFor(camera) })) } : {}),
  });
}
