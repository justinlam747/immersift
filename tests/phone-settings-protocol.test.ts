import { describe, expect, it } from 'vitest';
import { phoneMessageSchema, phoneStateSchema } from '../src/core/phoneProtocol';
import { defaultLocomotionSettings } from '../src/core/phoneWalk';

describe('phone settings protocol', () => {
  it('correlates optional mode requests and rejects IDs without a valid mode', () => {
    const modeRequestId = '09d2bf88-f795-4632-b14b-a1d53209d1cf';
    expect(phoneMessageSchema.parse({ type: 'settings', mode: 'pov', modeRequestId })).toMatchObject({ mode: 'pov', modeRequestId });
    expect(phoneStateSchema.parse({ aligned: false, recording: false, mode: 'camera', modeRequestId, message: 'No character available.' })).toMatchObject({ modeRequestId });
    for (const patch of [{ modeRequestId }, { modeRequestId, translationScale: 1 }, { mode: 'pov', modeRequestId: 'invalid' }]) {
      expect(phoneMessageSchema.safeParse({ type: 'settings', ...patch }).success).toBe(false);
    }
    expect(phoneStateSchema.safeParse({ aligned: false, recording: false, modeRequestId: 'invalid' }).success).toBe(false);
  });
  it('accepts independent partial settings with the existing desktop ranges', () => {
    for (const patch of [
      { mode: 'camera' }, { mode: 'pov' },
      { horizontalAssist: false }, { recordingOptions: { intervalFrames: 30 } }, { recordingOptions: { ease: 'ease-out' } },
      { preview: { mode: 'jpeg' } }, { preview: { quality: 'high', fps: 60 } }, { handTracking: true }, { trackedHand: 'Right' }, { trackedHand: 'Both' },
      { handFilter: 'kalman' }, { handFilter: 'one-euro' },
      { handReachScale: 1 }, { handReachScale: 1.5 }, { handReachScale: 2 },
      { handMount: 'head' }, { handMount: 'tripod' }, { handCameraOffset: [.25, -.2, 1] }, { handCameraYaw: Math.PI },
      { locomotion: { stride: 1.4 } }, { locomotion: { playback: { walk: .25 } } },
    ]) expect(phoneMessageSchema.safeParse({ type: 'settings', ...patch }).success).toBe(true);
  });
  it('rejects empty, unknown and out-of-range settings instead of silently stripping them', () => {
    for (const patch of [
      { mode: 'secondary' }, { mode: 'orbit' }, { mode: null },
      {}, { horizontalAssist: undefined }, { unknown: 1 }, { horizontalAssist: 'on' }, { recordingOptions: {} },
      { recordingOptions: { intervalFrames: undefined } }, { recordingOptions: { intervalFrames: 0 } },
      { recordingOptions: { intervalFrames: 31 } }, { recordingOptions: { ease: 'cubic' } }, { recordingOptions: { extra: true } },
      { preview: {} }, { preview: { mode: 'video' } }, { preview: { quality: 'ultra' } }, { preview: { fps: 120 } },
      { preview: { extra: true } }, { handTracking: 1 }, { trackedHand: 'Neither' }, { locomotion: {} },
      { handFilter: 'euro' }, { handFilter: null }, { handFilter: 1 },
      { handReachScale: .99 }, { handReachScale: 2.01 }, { handReachScale: NaN }, { handReachScale: Infinity }, { handReachScale: -Infinity },
      { handReachScale: '1.5' }, { handReachScale: null }, { handReachScale: true },
      { handMount: 'desk' }, { handCameraOffset: [0, 0] }, { handCameraOffset: [0, 4, 0] }, { handCameraOffset: [NaN, 0, 0] }, { handCameraYaw: Math.PI + .01 },
      { locomotion: { stride: .3 } }, { locomotion: { idleThreshold: .6 } }, { locomotion: { jogThreshold: 4.1 } },
      { locomotion: { runThreshold: Infinity } }, { locomotion: { playback: {} } },
      { locomotion: { playback: { run: 2.1 } } }, { locomotion: { playback: { fly: 1 } } }, { locomotion: { extra: true } },
    ]) expect(phoneMessageSchema.safeParse({ type: 'settings', ...patch }).success).toBe(false);
  });
  it('validates reach amplification within mixed settings patches', () => {
    expect(phoneMessageSchema.safeParse({ type: 'settings', handReachScale: 1.75, handTracking: true, handFilter: 'one-euro' }).success).toBe(true);
    expect(phoneMessageSchema.safeParse({ type: 'settings', handReachScale: 2.1, handTracking: true }).success).toBe(false);
    expect(phoneMessageSchema.safeParse({ type: 'settings', handReachScale: 1.5, handTracking: 'on' }).success).toBe(false);
    expect(phoneMessageSchema.safeParse({ type: 'settings', handReachScale: undefined }).success).toBe(false);
  });
  it('keeps reach amplification optional in echoed state and rejects invalid supplied values', () => {
    const state = { aligned: true, recording: false };
    expect(phoneStateSchema.parse(state)).toEqual(state);
    for (const handReachScale of [1, 1.5, 2]) expect(phoneStateSchema.safeParse({ ...state, handReachScale }).success).toBe(true);
    for (const handReachScale of [.99, 2.01, NaN, Infinity, -Infinity, '1.5', null, true]) {
      expect(phoneStateSchema.safeParse({ ...state, handReachScale }).success).toBe(false);
    }
  });
  it('validates the complete echoed state including ordered walking thresholds', () => {
    const state = { aligned: true, recording: false, horizontalAssist: true, handTracking: true, trackedHand: 'Both', handMount: 'tripod', handCameraOffset: [.1, -.15, .8], handCameraYaw: Math.PI,
      recordingOptions: { intervalFrames: 6, ease: 'smooth' }, preview: { mode: 'webrtc', quality: 'standard', fps: 30 },
      locomotion: defaultLocomotionSettings };
    expect(phoneStateSchema.safeParse(state).success).toBe(true);
    expect(phoneStateSchema.safeParse({ ...state, handFilter: 'one-euro' }).success).toBe(true);
    expect(phoneStateSchema.safeParse({ ...state, handFilter: 'euro' }).success).toBe(false);
    expect(phoneStateSchema.safeParse({ ...state, locomotion: { ...defaultLocomotionSettings, jogThreshold: .3, idleThreshold: .4 } }).success).toBe(false);
    expect(phoneStateSchema.safeParse({ ...state, preview: { ...state.preview, extra: true } }).success).toBe(false);
  });
});
