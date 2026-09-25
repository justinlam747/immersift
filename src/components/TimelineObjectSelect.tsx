import { CAMERA_ID } from '../core/project';
import { studio, useStudio } from '../core/store';

export default function TimelineObjectSelect() {
  const s = useStudio();
  const name = s.objectId === CAMERA_ID ? 'Camera' : s.project.objects.find(object => object.id === s.objectId)?.name ?? 'Select object';
  return <select className="timeline-object-select" aria-label="Animated object" title={name} value={s.objectId} onChange={event => studio.selectObject(event.target.value)}>
    <button type="button"><span>{name}</span></button>
    {s.project.camera && <option value={CAMERA_ID}>Camera</option>}
    {s.project.objects.filter(object => !object.hidden).map(object => <option key={object.id} value={object.id}>{object.name}</option>)}
  </select>;
}
