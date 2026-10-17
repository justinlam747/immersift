import type { SceneObject, Vec3 } from '../core/project';

export default function ObjectFields({ object, onChange }: {
  object: SceneObject;
  onChange: (patch: Partial<Pick<SceneObject, 'name' | 'dimensions'>>) => void;
}) {
  return <>
    <label className="field-label">Name<input aria-label="Object name" key={`${object.id}:${object.name}`} defaultValue={object.name} maxLength={120} onBlur={event => {
      const name = event.target.value.trim();
      if (name && name !== object.name) onChange({ name });
      else event.target.value = object.name;
    }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></label>
    <div className="dimension-fields">{['Width', 'Height', 'Depth'].map((label, axis) => <label key={label}>{label}<input aria-label={label} key={`${object.id}:${object.dimensions.join(',')}`} type="number" defaultValue={object.dimensions[axis]} min="0.05" max="20" step="0.05" onBlur={event => {
      const value = Number(event.target.value);
      if (event.target.value.trim() && Number.isFinite(value) && value >= .05 && value <= 20) {
        const dimensions = [...object.dimensions] as Vec3; dimensions[axis] = value;
        if (value !== object.dimensions[axis]) onChange({ dimensions });
      } else event.target.value = String(object.dimensions[axis]);
    }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /><small>m</small></label>)}</div>
  </>;
}
