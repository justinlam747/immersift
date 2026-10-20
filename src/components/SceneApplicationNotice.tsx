import { useEffect } from 'react';
import { Check, X } from 'lucide-react';
import { saveCurrentProject } from '../core/projectSession';
import { studio, useStudioFields } from '../core/store';

export default function SceneApplicationNotice({ active }: { active: boolean }) {
  const { sceneApplication: notice } = useStudioFields('sceneApplication', 'project', 'phoneControl', 'exporting', 'preview', 'playing', 'editingShotId', 'undoCount');
  useEffect(() => {
    if (!notice) return;
    if (!active) { studio.dismissSceneApplication(notice.id); return; }
    const timer = setTimeout(() => studio.dismissSceneApplication(notice.id), Math.max(0, notice.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [notice, active]);

  if (!active || !notice || notice.expiresAt <= Date.now()) return null;
  function undo() {
    if (!notice || !studio.undoSceneApplication(notice.id)) return;
    const projectId = studio.get().project.id;
    void saveCurrentProject().catch(error => {
      if (studio.get().project.id === projectId) studio.patch({ status: `Could not save the undone change. ${error instanceof Error ? error.message : String(error)}` });
    });
  }
  return <aside className="scene-application-notice" role="status" aria-label="Scene application notification" aria-live="polite" aria-atomic="true">
    <Check size={16} className="scene-application-check" aria-hidden="true" />
    <span>Applied to the scene</span>
    <button type="button" className="scene-application-undo" disabled={!studio.canUndoSceneApplication(notice.id)} onClick={undo}>Undo</button>
    <button type="button" className="icon-button" aria-label="Dismiss scene application notification" onClick={() => studio.dismissSceneApplication(notice.id)}><X size={14} aria-hidden="true" /></button>
  </aside>;
}
