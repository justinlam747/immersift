import { describe, expect, it } from 'vitest';
import { decodeSensorBytes } from '../src/core/sensorEncoding';

describe('sensor byte decoding', () => {
  it('preserves all byte values, padding and full-sized sensor payloads', () => {
    for (const length of [0, 1, 2, 3, 256, 204_800, 524_288]) {
      const expected = Uint8Array.from({ length }, (_, index) => index % 256);
      const decoded = decodeSensorBytes(Buffer.from(expected).toString('base64'));
      expect(decoded).toBeInstanceOf(Uint8Array);
      expect(Buffer.from(decoded).equals(Buffer.from(expected))).toBe(true);
    }
  });

  it('retains browser base64 decoding behavior for whitespace, omitted padding and invalid input', () => {
    expect([...decodeSensorBytes(' /wA=\n')]).toEqual([255, 0]);
    expect([...decodeSensorBytes('/wA')]).toEqual([255, 0]);
    for (const invalid of ['a', '!!!!', 'AA=A', 'AA===', '\u0100']) expect(() => decodeSensorBytes(invalid)).toThrow();
  });
});
