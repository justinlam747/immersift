import type { ShotCamera } from '../core/project';

interface CameraDraft {
  projectId: string;
  pose: ShotCamera;
  time: number;
}

function copyPose(pose: ShotCamera): ShotCamera {
  return { position: [...pose.position], rotation: [...pose.rotation] };
}

/** Hold desktop camera edits while playback or a phone take owns the timeline. */
export function createDesktopCameraDrafts() {
  const drafts = new Map<string, CameraDraft>();
  return {
    get size() { return drafts.size; },
    stage(projectId: string, cameraId: string, pose: ShotCamera, time: number) {
      const previous = drafts.get(cameraId);
      drafts.set(cameraId, { projectId, pose: copyPose(pose), time: previous?.projectId === projectId ? previous.time : time });
    },
    pose(projectId: string, cameraId: string): ShotCamera | undefined {
      const draft = drafts.get(cameraId);
      return draft?.projectId === projectId ? copyPose(draft.pose) : undefined;
    },
    flush(projectId: string, validCameraIds: readonly string[], recording: boolean, commit: (cameraId: string, pose: ShotCamera, time: number) => void) {
      const allowed = new Set(validCameraIds);
      for (const [cameraId, draft] of [...drafts]) {
        if (draft.projectId !== projectId || !allowed.has(cameraId)) { drafts.delete(cameraId); continue; }
        if (recording) continue;
        drafts.delete(cameraId);
        commit(cameraId, copyPose(draft.pose), draft.time);
      }
    },
    clear() { drafts.clear(); },
  };
}
