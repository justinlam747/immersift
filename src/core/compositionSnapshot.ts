import type { Project } from './project';

export type CompositionSnapshot = Omit<Project, 'shots' | 'workflow' | 'generation' | 'cameraTakes' | 'selectedCameraTakeId'>;

/** A reusable animation source excludes its owning sequence and workflow. */
export function compositionSnapshot(project: Project): CompositionSnapshot {
  const { shots: _shots, workflow: _workflow, generation: _generation, cameraTakes: _takes, selectedCameraTakeId: _selected, ...source } = project;
  const copy = structuredClone(source);
  copy.clips = copy.clips?.map(({ cameraTakeId: _take, ...clip }) => clip);
  return copy;
}
