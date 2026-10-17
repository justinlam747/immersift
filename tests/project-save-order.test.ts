import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeProject, type Project } from '../src/core/project';

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());
const response = (project: Project) => new Response(JSON.stringify(project), { status: 200, headers: { 'Content-Type': 'application/json' } });

describe('project save ordering', () => {
  it('keeps late edits after a held metadata save and allows another project to save independently', async () => {
    const source = { ...makeProject(), name: 'Older metadata save' }, other = { ...makeProject(), name: 'Other project' }, saved = new Map<string, Project>();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const project = JSON.parse(init.body as string) as Project;
      if (project.name === 'Older metadata save') await held;
      saved.set(project.id, project); return response(project);
    });
    vi.stubGlobal('fetch', fetch);
    const { api } = await import('../src/core/api');
    const metadata = api.saveProject(source);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const edited = api.saveProject({ ...source, name: 'Scene edited before navigation' });
    await api.saveProject(other);
    expect(fetch).toHaveBeenCalledTimes(2); expect(saved.get(source.id)).toBeUndefined(); expect(saved.get(other.id)!.name).toBe('Other project');
    release(); await Promise.all([metadata, edited]);
    expect(saved.get(source.id)!.name).toBe('Scene edited before navigation'); expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('allows a later save to succeed after the preceding save fails', async () => {
    const project = makeProject();
    const fetch = vi.fn().mockRejectedValueOnce(new Error('Connection lost')).mockImplementation(async (_url: string, init: RequestInit) => response(JSON.parse(init.body as string)));
    vi.stubGlobal('fetch', fetch);
    const { api } = await import('../src/core/api');
    const failed = api.saveProject(project), retry = api.saveProject({ ...project, name: 'Retry edits' });
    await expect(failed).rejects.toThrow('Connection lost'); await expect(retry).resolves.toMatchObject({ name: 'Retry edits' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('captures a queued save at invocation even if its caller later mutates the object', async () => {
    const project = { ...makeProject(), name: 'First save' };
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const fetch = vi.fn().mockImplementationOnce(async () => { await held; return response(project); }).mockImplementation(async (_url: string, init: RequestInit) => response(JSON.parse(init.body as string)));
    vi.stubGlobal('fetch', fetch);
    const { api } = await import('../src/core/api');
    const first = api.saveProject(project), queuedProject = { ...project, name: 'Queued scene' }, queued = api.saveProject(queuedProject);
    queuedProject.name = 'Future edit'; release(); await first;
    await expect(queued).resolves.toMatchObject({ name: 'Queued scene' });
  });
});
