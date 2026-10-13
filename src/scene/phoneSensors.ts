import { phoneSensorFrameSchema, sensorAnalysisSchema, SENSOR_FRAME_MAX_AGE_MS, type PhoneSensorSnapshot, type PerceptionStatus } from '../core/phoneSensors';

/** The large sensor channel never queues behind pose packets or overlaps requests. */
export class PhoneSensors {
  private request?: AbortController;
  private generation = 0;
  private receivedAt = -Infinity;
  private value: PhoneSensorSnapshot = { segmentation: { state: 'unavailable', message: 'Waiting for phone RGB and depth' } };
  private delivered = new Set<string>();
  constructor(private observe: (snapshot: PhoneSensorSnapshot) => boolean | void) {}

  async poll(id: string) {
    if (this.request) return;
    const request = new AbortController(), generation = this.generation;
    this.request = request;
    const timeout = setTimeout(() => request.abort(), 1000);
    try {
      const response = await fetch(`/api/phone/${id}/sensors`, { signal: request.signal });
      if (!response.ok) throw new Error('Phone sensor stream unavailable');
      const body = await response.json();
      if (generation !== this.generation || request.signal.aborted) return;
      const states: PerceptionStatus['state'][] = ['disabled', 'starting', 'ready', 'busy', 'unavailable', 'error'];
      if (!body || !states.includes(body.segmentation?.state) || typeof body.segmentation.message !== 'string') throw new Error('Invalid sensor status');
      const segmentation: PerceptionStatus = { state: body.segmentation.state, message: body.segmentation.message.slice(0, 500),
        ...(typeof body.segmentation.device === 'string' ? { device: body.segmentation.device.slice(0, 120) } : {}) };
      const frame = body.frame === undefined ? undefined : phoneSensorFrameSchema.parse(body.frame);
      const analysis = body.analysis === undefined ? undefined : sensorAnalysisSchema.parse(body.analysis);
      if (analysis && (!frame || frame.seq !== analysis.seq || frame.time !== analysis.time)) throw new Error('Segmentation capture does not match RGB');
      const frameAgeMs = typeof body.frameAgeMs === 'number' && Number.isFinite(body.frameAgeMs) ? Math.max(0, body.frameAgeMs) : 0;
      this.receivedAt = performance.now();
      this.value = { segmentation, ...(frame && frameAgeMs < SENSOR_FRAME_MAX_AGE_MS ? { frame, analysis, frameAgeMs } : {}) };
      const capture = frame ? `${frame.seq}:${frame.time}:${analysis ? 'mask' : 'raw'}` : '';
      if (this.value.frame && !this.delivered.has(capture)) {
        // Independent sockets can deliver the image before its small landmark packet.
        if (this.observe(this.value) !== false) {
          this.delivered.add(capture);
          if (this.delivered.size > 24) this.delivered.delete(this.delivered.values().next().value!);
        }
      }
    } catch (error) {
      if (generation === this.generation) this.value = { segmentation: { state: 'unavailable', message: (error as Error).message } };
    } finally {
      clearTimeout(timeout);
      if (this.request === request) this.request = undefined;
    }
  }

  snapshot(): PhoneSensorSnapshot {
    const age = (this.value.frameAgeMs ?? 0) + Math.max(0, performance.now() - this.receivedAt);
    if (!this.value.frame || age >= SENSOR_FRAME_MAX_AGE_MS) return { segmentation: this.value.segmentation };
    return { ...this.value, frameAgeMs: age };
  }

  reset() {
    this.generation++; this.request?.abort(); this.request = undefined; this.delivered.clear(); this.receivedAt = -Infinity;
    this.value = { segmentation: { state: 'unavailable', message: 'Waiting for phone RGB and depth' } };
  }
}
