import { afterEach, describe, expect, it, vi } from 'vitest';
import { directorProviderSchema, parseDirectorResponse } from '../server/directorSchema';
import { liveProviders } from '../server/providers';
import { FileStore } from '../server/storage';
import { makeProject } from '../src/core/project';
import { directorResponseSchema } from '../src/core/director';

describe('Gemini director provider', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  it('puts the action discriminator first for Gemini structured decoding', () => {
    const schema = directorProviderSchema as any;
    const actions = schema.oneOf.find((branch: any) => branch.properties.actions).properties.actions.items.oneOf;
    expect(actions.some((action: any) => action.properties.kind.enum.includes('generate_environment'))).toBe(true);
    for (const action of actions) expect(Object.keys(action.properties)[0]).toBe('kind');
  });
  it('uses a compact provider schema while keeping application bounds strict', async () => {
    expect(JSON.stringify(directorProviderSchema)).toContain('create_object');
    for (const kind of ['generate_object', 'generate_character', 'pose_character']) expect(JSON.stringify(directorProviderSchema)).toContain(kind);
    expect(JSON.stringify(directorProviderSchema)).not.toContain('"const"');
    expect(directorResponseSchema.safeParse({ kind: 'proposal', message: 'Bad', actions: [{ kind: 'retime_clip', clipId: 'clip', start: 61, duration: 2 }] }).success).toBe(false);
    expect(directorResponseSchema.safeParse({ kind: 'proposal', message: 'Retimed', actions: [{ kind: 'retime_clip', clipId: 'clip', start: 20, duration: 2 }] }).success).toBe(true);
    vi.stubEnv('GEMINI_API_KEY', 'test');
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ kind: 'message', message: 'Pick a point on the floor.' }) }] } }] }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await liveProviders(new FileStore('unused')).director({ sessionId: 'test', project: makeProject(), messages: [{ role: 'user', text: 'A desk' }], text: 'Put it here', image: 'data:image/jpeg;base64,YQ==', context: { time: 0, objectId: null, clipId: null, placement: null } });
    expect(result.kind).toBe('message');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.generationConfig.responseJsonSchema).toEqual(directorProviderSchema);
    expect(body.contents[0].parts).toContainEqual({ inlineData: { mimeType: 'image/jpeg', data: 'YQ==' } });
    expect(JSON.stringify(body)).toContain('ANY visible humanoid');
    expect(JSON.stringify(body)).toContain('Tripo H3.1');
  });
  it('sends Gemini-compatible numeric vectors and still rejects invalid application vectors', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test');
    const proposal = { kind: 'proposal', message: 'Move the camera.', actions: [{ kind: 'camera_pose', position: [1, 2, 3], rotation: [0, 90, 0] }] };
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(proposal) }] } }] }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await liveProviders(new FileStore('unused')).director({ sessionId: 'test', project: makeProject(), messages: [], text: 'Move the camera', context: { time: 0, objectId: null, clipId: null, placement: null } })).toEqual(proposal);
    const schema = JSON.parse(fetchMock.mock.calls[0][1].body).generationConfig.responseJsonSchema;
    expect(JSON.stringify(schema)).not.toContain('prefixItems');
    expect(JSON.stringify(schema)).not.toContain('"items":false');
    const camera = schema.oneOf[1].properties.actions.items.oneOf.find((action: any) => action.properties.kind.enum.includes('camera_pose'));
    expect(camera.properties.position).toEqual({ type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 });
    expect(camera.properties.rotation).toEqual(camera.properties.position);
    for (const position of [[1, 2], [1, 2, 3, 4], [10001, 0, 0]]) {
      expect(() => parseDirectorResponse(JSON.stringify({ ...proposal, actions: [{ ...proposal.actions[0], position }] }))).toThrow();
    }
    expect(() => parseDirectorResponse(JSON.stringify({ ...proposal, actions: [{ kind: 'set_placement', location: { kind: 'absolute', position: [1, 1, 3] } }] }))).toThrow();
  });
  it.each([
    [400, 'request format'],
    [403, 'key and model access'],
    [429, 'rate limit or quota'],
    [503, 'temporarily unavailable'],
  ])('explains HTTP %i without suggesting an unrelated cause', async (status, explanation) => {
    vi.stubEnv('GEMINI_API_KEY', 'test');
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: Number(status) }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(liveProviders(new FileStore('unused')).director({ sessionId: 'test', project: makeProject(), messages: [], text: 'Hello', context: { time: 0, objectId: null, clipId: null, placement: null } })).rejects.toMatchObject({ code: 'DIRECTOR_PROVIDER_FAILED', message: expect.stringContaining(explanation) });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('rejects incomplete or structurally invalid output without a scene mutation', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{}' }] } }] })));
    await expect(liveProviders(new FileStore('unused')).director({ sessionId: 'test', project: makeProject(), messages: [], text: 'A desk', context: { time: 0, objectId: null, clipId: null, placement: null } })).rejects.toMatchObject({ code: 'INVALID_DIRECTOR_RESPONSE' });
  });
  it('normalizes provider hex spelling without accepting arbitrary CSS or action aliases', () => {
    const value = { kind: 'proposal', message: 'Update desk', actions: [{ kind: 'update_object', objectId: 'desk', geometry: { parts: [{ shape: 'box', position: [0, .5, 0], size: [1, 1, 1], rotation: [0, 0, 0], color: '8B5A2B' }] } }] };
    const result = parseDirectorResponse(JSON.stringify(value));
    expect(result.kind === 'proposal' && result.actions[0].kind === 'update_object' && result.actions[0].geometry?.parts[0].color).toBe('#8B5A2B');
    value.actions[0].geometry.parts[0].color = 'url(evil)'; expect(() => parseDirectorResponse(JSON.stringify(value))).toThrow();
    value.actions[0].kind = 'add_object'; expect(() => parseDirectorResponse(JSON.stringify(value))).toThrow();
  });
});
