import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ create: vi.fn(() => ({ request: vi.fn(), current: vi.fn(), status: vi.fn(), dispose: vi.fn() })) }));
vi.mock('../src/scene/forearmTracker', () => ({ createForearmTracker: mocks.create }));
import { acquireForearmTracker } from '../src/scene/sharedForearmTracker';

afterEach(() => vi.clearAllMocks());

describe('shared phone Pose tracking', () => {
  it('shares one lazy tracker across sidebar and split views until the final view closes', () => {
    const phone = {}, sidebar = acquireForearmTracker(phone), first = acquireForearmTracker(phone), second = acquireForearmTracker(phone);
    expect(mocks.create).not.toHaveBeenCalled();
    const tracker = sidebar.forEpoch(1);
    expect(first.forEpoch(1)).toBe(tracker); expect(second.forEpoch(1)).toBe(tracker);
    expect(mocks.create).toHaveBeenCalledOnce();
    sidebar.dispose(); sidebar.dispose(); first.dispose();
    expect(tracker.dispose).not.toHaveBeenCalled();
    expect(second.forEpoch(1)).toBe(tracker);
    second.dispose(); expect(tracker.dispose).toHaveBeenCalledOnce();
    const reopened = acquireForearmTracker(phone);
    expect(reopened.forEpoch(1)).not.toBe(tracker); reopened.dispose();
  });

  it('resets the shared observation once for a new sensor epoch and isolates other phones', () => {
    const phone = {}, first = acquireForearmTracker(phone), second = acquireForearmTracker(phone), other = acquireForearmTracker({});
    const original = first.forEpoch(3), independent = other.forEpoch(3);
    const reset = second.forEpoch(4);
    expect(original.dispose).toHaveBeenCalledOnce();
    expect(reset).not.toBe(original); expect(first.forEpoch(4)).toBe(reset);
    expect(other.forEpoch(3)).toBe(independent); expect(independent.dispose).not.toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalledTimes(3);
    first.dispose(); second.dispose(); other.dispose();
    expect(reset.dispose).toHaveBeenCalledOnce(); expect(independent.dispose).toHaveBeenCalledOnce();
  });
});
