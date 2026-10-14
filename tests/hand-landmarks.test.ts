import { describe, expect, it } from 'vitest';
import { selectHandLandmarks } from '../src/scene/handLandmarks';
import type { PhoneSensorFrame } from '../src/core/phoneSensors';
import { reachHandPacket } from './fixtures/reachHands';

describe('live camera landmark pairing', () => {
  it('uses exact captured landmarks without replacing the live RGB image', () => {
    const captured = reachHandPacket(8, 1), latest = reachHandPacket(9, 1.05);
    const frame: PhoneSensorFrame = { type: 'sensor-frame', version: 1, seq: 8, time: 1, hands: captured,
      rgb: { width: 160, height: 90, jpeg: 'JPEG' } };
    expect(selectHandLandmarks({ time: 1, frame }, latest)).toEqual({ packet: captured });
  });

  it('labels independent RGB captures as approximate and rejects offsets above 80 ms', () => {
    const packet = reachHandPacket(3, 1);
    expect(selectHandLandmarks({ time: 1 }, packet)).toEqual({ packet });
    expect(selectHandLandmarks({ time: 1.05 }, packet)).toEqual({ packet, approximateAgeMs: 50 });
    expect(selectHandLandmarks({ time: .92 }, packet)).toEqual({ packet, approximateAgeMs: 80 });
    expect(selectHandLandmarks({ time: 1.081 }, packet)).toBeUndefined();
  });

  it('clears expired and missing observations even while the last RGB image stays displayed', () => {
    const captured = reachHandPacket(8, 1);
    const frame: PhoneSensorFrame = { type: 'sensor-frame', version: 1, seq: 8, time: 1, hands: captured,
      rgb: { width: 160, height: 90, jpeg: 'JPEG' } };
    expect(selectHandLandmarks({ time: 1, frame }, undefined)).toBeUndefined();
    expect(selectHandLandmarks({ time: 1, frame }, { ...captured, hands: [] })).toBeUndefined();
    expect(selectHandLandmarks({ time: 1, frame }, reachHandPacket(9, 1.1))).toBeUndefined();
  });
});
