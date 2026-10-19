import type { Project } from './project';

// An isolated precomp is editable, but saving it must retain the whole edit.
const documents = new WeakMap<Project, { resolve: () => Project; value?: Project }>();
export function bindProjectDocument(draft: Project, resolve: () => Project) { if (!documents.has(draft)) documents.set(draft, { resolve }); }
export function projectDocument(project: Project): Project {
  const document = documents.get(project);
  if (!document) return project;
  return document.value ??= document.resolve();
}
