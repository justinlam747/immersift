import { api } from './api';
import { makeProject, parseProject } from './project';
import { MAX_SCENE_FILE_BYTES, MAX_SCENE_JSON_BYTES, importedScene, sceneFileName } from './sceneFile';
import { studio } from './store';

// Finish saving before replacing the browser's one recovery draft.
export async function saveCurrentProject() {
  let project;
  do {
    studio.persistNow();
    project = studio.projectDocument();
    await api.saveProject(project);
  } while (studio.get().project.id === project.id && studio.projectDocument() !== project);
  studio.patch({ status: 'Project saved with all object and asset references.' });
}

export async function createProject(name: string) {
  if (studio.getDraft()) await saveCurrentProject();
  const project = { ...makeProject(), name: name.trim().slice(0, 120) || 'Untitled take' };
  await api.saveProject(project);
  studio.openProject(project);
}

export async function openSavedProject(id: string) {
  if (studio.getDraft()) await saveCurrentProject();
  studio.openProject(await api.project(id));
}

export async function importProject(raw: string) {
  const project = importedScene(parseProject(raw));
  if (studio.getDraft()) await saveCurrentProject();
  await api.saveProject(project);
  studio.openProject(project);
}

export async function openSceneFile(file: File) {
  if (file.size > MAX_SCENE_FILE_BYTES) throw new Error('Scene packages must be 1 GB or smaller.');
  if (file.name.toLowerCase().endsWith('.json')) {
    if (file.size > MAX_SCENE_JSON_BYTES) throw new Error('JSON scene files must be 64 MB or smaller.');
    await importProject(await file.text());
  } else {
    if (studio.getDraft()) await saveCurrentProject();
    const project = await api.importSceneFile(file);
    studio.openProject(project);
  }
  studio.patch({ status: 'Scene file opened as a new project.' });
}

export async function saveSceneFile() {
  studio.persistNow();
  const project = studio.projectDocument();
  const blob = await api.exportSceneFile(project);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = sceneFileName(project.name);
  document.body.append(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  studio.patch({ status: 'Scene package downloaded with its images, models and media.' });
}

export async function deleteSavedProject(id: string) {
  await api.deleteProject(id);
  studio.forgetProject(id);
}
