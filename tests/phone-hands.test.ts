import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { createHandPredictor, phoneHandsSchema, type PhoneHands } from '../src/core/phoneHands';
import { elbowTarget } from '../src/scene/handIk';
import { phoneMessageSchema, phoneStateSchema } from '../src/core/phoneProtocol';

function packet(seq: number, y = .5): PhoneHands {
  return { type: 'hands', version: 1, seq, time: seq / 15, status: 'tracking', intrinsics: [1, 1, .5, .5],
    cameraPosition: [0, 0, 0], cameraQuaternion: [0, 0, 0, 1],
    hands: [{ side: 'Left', confidence: .95, landmarks: Array.from({ length: 21 }, () => [.4, y, 0]) }] };
}
describe('POV hands', () => {
  it('accepts bounded detector packets without changing existing camera messages', () => {
    expect(phoneMessageSchema.safeParse(packet(1)).success).toBe(true);
    expect(phoneStateSchema.safeParse({ aligned: true, recording: false, handTracking: true }).success).toBe(true);
    const extended = packet(1); extended.hands[0].worldLandmarks = Array.from({ length: 21 }, () => [0, 0, 0]);
    expect(phoneMessageSchema.safeParse(extended).success).toBe(true);
    for (const depth of [.15, .6, 2]) expect(phoneMessageSchema.safeParse({ ...extended, hands: [{ ...extended.hands[0], depth }] }).success).toBe(true);
    for (const depth of [0, .14, 2.01, NaN, Infinity, '0.6']) expect(phoneMessageSchema.safeParse({ ...extended, hands: [{ ...extended.hands[0], depth }] }).success).toBe(false);
    for (const points of [[], Array.from({ length: 21 }, () => [NaN, 0, 0]), Array.from({ length: 21 }, () => [2, 0, 0])]) {
      expect(phoneMessageSchema.safeParse({ ...extended, hands: [{ ...extended.hands[0], worldLandmarks: points }] }).success).toBe(false);
    }
    for (const invalid of [{ ...packet(1), hands: [...packet(1).hands, ...packet(1).hands] },
      { ...packet(1), hands: [{ ...packet(1).hands[0], landmarks: [] }] },
      { ...packet(1), intrinsics: [0, 1, .5, .5] }, { ...packet(1), cameraQuaternion: [0, 0, 0, 8] }]) {
      expect(phoneHandsSchema.safeParse(invalid).success).toBe(false);
    }
  });
  it('raises the target as a visible wrist moves upward and keeps sides independent', () => {
    const predictor = createHandPredictor(); predictor.ingest(packet(1, .8), 0);
    const low = predictor.sample(.05)[0]; predictor.ingest(packet(2, .2), .07);
    const high = predictor.sample(.17)[0];
    expect(high.target[1]).toBeGreaterThan(low.target[1]); expect(high.phase).toBe('visible');
    expect(predictor.sample(.17)[1].weight).toBe(0);
    expect(predictor.ingest(packet(1), .2)).toBe(false);
  });
  it('suppresses small wrist jitter more strongly than deliberate movement', () => {
    const fraction = (step: number) => {
      const predictor = createHandPredictor(); predictor.ingest(packet(1), 0); predictor.sample(.06);
      const changed = packet(2, .5 - step); predictor.ingest(changed, .067);
      return predictor.sample(.08)[0].target[1] / (.45 * step / Math.sqrt(1 + .1 ** 2 + step ** 2));
    };
    expect(fraction(.15)).toBeGreaterThan(fraction(.002) + .15);
  });
  it('unprojects independent measured camera-plane depths without shortening off-center reach', () => {
    const predictor = createHandPredictor(), p = packet(1);
    p.hands = [
      { ...p.hands[0], depth: .8, landmarks: Array.from({ length: 21 }, () => [.8, .2, 0]) },
      { ...p.hands[0], side: 'Right', depth: .35, landmarks: Array.from({ length: 21 }, () => [.3, .7, 0]) },
    ];
    predictor.ingest(p, 0);
    const [left, right] = predictor.sample(.1);
    expect(left.target[0]).toBeCloseTo(.24); expect(left.target[1]).toBeCloseTo(.24); expect(left.target[2]).toBeCloseTo(-.8);
    expect(right.target[0]).toBeCloseTo(-.07); expect(right.target[1]).toBeCloseTo(-.07); expect(right.target[2]).toBeCloseTo(-.35);
    predictor.ingest({ ...p, seq: 2, time: 2 / 15, hands: [p.hands[1]] }, .13);
    expect(predictor.sample(.2).map(hand => hand.phase)).toEqual(['holding', 'visible']);
  });
  it('continues an upward edge exit briefly, holds, and returns without new detector packets', () => {
    const predictor = createHandPredictor(); predictor.ingest(packet(1, .18), 0); predictor.sample(.01);
    predictor.ingest(packet(2, .05), .067); const seen = predictor.sample(.08)[0];
    predictor.ingest({ ...packet(3), hands: [] }, .134);
    const predicted = predictor.sample(.17)[0];
    expect(predicted.phase).toBe('predicting'); expect(predicted.target[1]).toBeGreaterThan(seen.target[1]);
    expect(predictor.sample(.6)[0].phase).toBe('holding');
    expect(predictor.sample(1)[0].phase).toBe('returning');
    expect(predictor.sample(1.5)[0]).toMatchObject({ phase: 'resting', weight: 0 });
  });
  it('does not extrapolate occlusion in the middle or amplify a stale reacquisition', () => {
    const predictor = createHandPredictor(); predictor.ingest(packet(1, .7), 0); predictor.sample(.03);
    predictor.ingest(packet(2, .5), .067); predictor.sample(.1);
    predictor.ingest({ ...packet(3), hands: [] }, .134);
    expect(predictor.sample(.17)[0].phase).toBe('holding');
    predictor.ingest(packet(30, .05), 2); predictor.sample(2.05);
    predictor.ingest({ ...packet(31), hands: [] }, 2.1);
    expect(predictor.sample(2.12)[0].phase).toBe('holding');
  });
  it('compensates camera rotation when estimating hand velocity', () => {
    const predictor = createHandPredictor(), first = packet(1, .1); predictor.ingest(first, 0); predictor.sample(.03);
    const q = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -.1);
    const physical = new Vector3(-.045, .18, -.45).applyQuaternion(q.clone().invert());
    const next = packet(2); next.cameraQuaternion = q.toArray();
    next.hands[0].landmarks = Array.from({ length: 21 }, () => [.5 + physical.x / -physical.z, .5 - physical.y / -physical.z, 0]);
    predictor.ingest(next, .067); predictor.sample(.08); predictor.ingest({ ...packet(3), hands: [] }, .134);
    expect(predictor.sample(.17)[0].phase).toBe('holding');
  });
  it('uses continuous correction when a predicted hand is seen again', () => {
    const predictor = createHandPredictor(); predictor.ingest(packet(1, .15), 0); predictor.sample(.03);
    predictor.ingest(packet(2, .05), .067); predictor.ingest({ ...packet(3), hands: [] }, .134);
    const predicted = predictor.sample(.17)[0]; predictor.ingest(packet(4, .6), .2);
    const corrected = predictor.sample(.21)[0];
    expect(corrected.phase).toBe('visible');
    expect(Math.abs(corrected.target[1] - predicted.target[1])).toBeLessThan(.12);
    predictor.reset(); expect(predictor.sample(1)[0].weight).toBe(0);
  });
  it('returns continuously through the rest boundary without snapping residual reach', () => {
    const predictor = createHandPredictor(); predictor.ingest(packet(1), 0);
    const weights: number[] = [];
    for (let frame = 0; frame <= 90; frame++) weights.push(predictor.sample(frame / 60)[0].weight);
    expect(weights[78]).toBe(0);
    for (let frame = 65; frame < weights.length; frame++) expect(Math.abs(weights[frame] - weights[frame - 1])).toBeLessThan(.06);
  });
  it('keeps the elbow and wrist within a reachable two-bone chain', () => {
    for (const target of [new Vector3(0, 10, 0), new Vector3(0, -.5, .2), new Vector3(0, 0, 0)]) {
      const result = elbowTarget(new Vector3(), target, .3, .26, new Vector3(.5, -1, 0));
      expect(result.elbow.length()).toBeCloseTo(.3);
      expect(result.elbow.distanceTo(result.wrist)).toBeCloseTo(.26);
      expect(result.wrist.length()).toBeLessThan(.56);
    }
  });
});
