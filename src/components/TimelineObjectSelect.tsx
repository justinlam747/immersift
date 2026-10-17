import { getSceneCamera, sceneCameras } from '../core/project';
import { studio, useStudioFields } from '../core/store';

export default function TimelineObjectSelect() {
  const s = useStudioFields('project', 'objectId');
  const name = getSceneCamera(s.project, s.objectId)?.name ?? s.project.objects.find(object => object.id === s.objectId)?.name ?? 'Select object';
  return <select className="timeline-object-select" aria-label="Animated object" title={name} value={s.objectId} onChange={event => studio.selectObject(event.target.value)}>
    <button type="button"><span>{name}</span></button>
    {sceneCameras(s.project).map(camera => <option key={camera.id} value={camera.id}>{camera.name}</option>)}
    {s.project.objects.filter(object => !object.hidden).map(object => <option key={object.id} value={object.id}>{object.name}</option>)}
  </select>;
}
