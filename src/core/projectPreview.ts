import { skinSettings } from './humanoidAppearance';
import { sampleHumanoidPose, CAMERA_ID, cameraLensAt, sample, type Project, type SceneObject, type SceneCamera, type ShotCamera, type Vec3 } from './project';

export interface ProjectPreview {
  sceneTheme?: Project['sceneTheme'];
  characterLighting?: Project['characterLighting'];
  environment?: Project['environment'];
  skybox?: Project['skybox'];
  objects: Pick<SceneObject, 'id' | 'kind' | 'dimensions' | 'position' | 'rotation' | 'scale' | 'appearance' | 'geometry' | 'modelAssetId'>[];
  poses: Record<string, Record<string, Vec3>>;
  camera?: ShotCamera;
  cameras?: SceneCamera[];
}

// A small first-frame snapshot keeps full animation tracks out of the project list.
export function projectPreview(project: Project, time = 0): ProjectPreview {
  return {
    ...(project.sceneTheme ? { sceneTheme: project.sceneTheme } : {}),
    ...(project.characterLighting ? { characterLighting: project.characterLighting } : {}),
    ...(project.environment ? { environment: project.environment } : {}),
    ...(project.skybox ? { skybox: project.skybox } : {}),
    objects: project.objects.filter(object => !object.hidden).map(object => ({
      id: object.id, kind: object.kind, dimensions: object.dimensions, appearance: object.appearance ? skinSettings(object.appearance) : undefined, geometry: object.geometry,
      ...(object.modelAssetId ? { modelAssetId: object.modelAssetId } : {}),
      position: sample(project, 'model', 'position', time, object.id),
      rotation: sample(project, 'model', 'rotation', time, object.id),
      scale: sample(project, 'model', 'scale', time, object.id),
    })),
    poses: Object.fromEntries(project.objects.filter(object => object.kind === 'humanoid' && !object.hidden)
      .map(object => [object.id, sampleHumanoidPose(project, time, object.id)])),
    ...(project.camera ? { camera: {
      position: sample(project, 'model', 'position', time, CAMERA_ID),
      rotation: sample(project, 'model', 'rotation', time, CAMERA_ID),
      ...(cameraLensAt(project, time, CAMERA_ID) ? { lens: cameraLensAt(project, time, CAMERA_ID) } : {}),
    } } : {}),
    ...(project.cameras?.length ? { cameras: project.cameras.map(camera => ({ ...camera,
      position: sample(project, 'model', 'position', time, camera.id),
      rotation: sample(project, 'model', 'rotation', time, camera.id),
      ...(cameraLensAt(project, time, camera.id) ? { lens: cameraLensAt(project, time, camera.id) } : {}),
    })) } : {}),
  };
}
