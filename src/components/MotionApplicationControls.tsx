import { projectDocument } from '../core/projectDocument';
import { shotAt } from '../core/shots';
import { studio, useStudio, useStudioFields, type MotionApplyScope } from '../core/store';

export default function MotionApplicationControls({ disabled }: { disabled: boolean }) {
  const { project, motionApplyScope } = useStudioFields('project', 'motionApplyScope');
  const currentShotId = useStudio(state => state.editingShotId ?? shotAt(state.project, state.time)?.shot.id);
  const shots = projectDocument(project).shots;
  const current = shots?.find(shot => shot.id === currentShotId);
  const scope = shots?.length ? motionApplyScope : 'scene';
  return <>
    <label className="field-label">Apply to<select aria-label="Motion application scope" value={scope} disabled={disabled} onChange={event => studio.setMotionApplyScope(event.target.value as MotionApplyScope)}>
      <option value="scene">Whole scene</option>
      <option value="shot" disabled={!shots?.length}>This shot</option>
    </select></label>
    <p className="workflow-node-note">{scope === 'shot' ? `This shot: ${current?.name ?? 'Open a shot to choose its motion'}.` : 'One performance across all shots, following the scene timeline.'}</p>
  </>;
}
