import { phoneSensorFrameSchema, phoneSensorVideoSchema, sensorAnalysisSchema, SENSOR_FRAME_MAX_AGE_MS, type PhoneSensorSnapshot, type PerceptionStatus } from '../core/phoneSensors';

/** The large sensor channel never queues behind pose packets or overlaps requests. */
export class PhoneSensors {
  private request?: AbortController;
  private generation = 0;
  private receivedAt = -Infinity;
  private value: PhoneSensorSnapshot = { segmentation: { state: 'unavailable', message: 'Waiting for phone RGB and depth' } };
  private delivered = new Set<string>();
  private frameOrder = { seq: -1, time: -1 };
  private videoOrder = { seq: -1, time: -1 };
  constructor(private observe: (snapshot: PhoneSensorSnapshot) => boolean | void) {}
  get captureEpoch() { return this.generation; }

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
      const incoming = body.frame === undefined ? undefined : phoneSensorFrameSchema.parse(body.frame);
      const matched = body.analysisFrame === undefined ? incoming : phoneSensorFrameSchema.parse(body.analysisFrame);
      const incomingVideo = body.video === undefined ? undefined : phoneSensorVideoSchema.parse(body.video);
      const analysis = body.analysis === undefined ? undefined : sensorAnalysisSchema.parse(body.analysis);
      if ((body.analysisFrame && !analysis) || (analysis && (!matched || matched.seq !== analysis.seq || matched.time !== analysis.time)))
        throw new Error('Segmentation capture does not match RGB');
      const age = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
      const previous = this.snapshot();
      const ordered = (capture: { seq: number; time: number }, last: { seq: number; time: number }) =>
        (capture.seq > last.seq && capture.time > last.time) || (capture.seq === last.seq && capture.time === last.time);
      const frame = incoming && ordered(incoming, this.frameOrder) ? incoming : previous.frame;
      const video = incomingVideo && ordered(incomingVideo, this.videoOrder) ? incomingVideo : previous.video;
      const frameAgeMs = frame === incoming ? age(body.frameAgeMs) : previous.frameAgeMs ?? Infinity;
      const videoAgeMs = video === incomingVideo ? age(body.videoAgeMs) : previous.videoAgeMs ?? Infinity;
      const analysisFrameAgeMs = age(body.analysisFrameAgeMs ?? body.frameAgeMs);
      if (frame) this.frameOrder = { seq: frame.seq, time: frame.time };
      if (video) this.videoOrder = { seq: video.seq, time: video.time };
      this.receivedAt = performance.now();
      this.value = { segmentation,
        ...(frame && frameAgeMs < SENSOR_FRAME_MAX_AGE_MS ? { frame, frameAgeMs } : {}),
        ...(video && videoAgeMs < SENSOR_FRAME_MAX_AGE_MS ? { video, videoAgeMs } : {}),
        ...(analysis && matched && analysisFrameAgeMs < SENSOR_FRAME_MAX_AGE_MS
          ? { analysis, analysisFrameAgeMs, ...(matched !== frame ? { analysisFrame: matched } : {}) } : {}) };
      const capture = frame ? `${frame.seq}:${frame.time}:raw` : '';
      const maskCapture = analysis ? `${analysis.seq}:${analysis.time}:mask` : '';
      if (this.value.frame && !this.delivered.has(capture)) {
        // Independent sockets can deliver the image before its small landmark packet.
        if (this.observe({ ...this.value, analysis: undefined, analysisFrame: undefined }) !== false) {
          this.delivered.add(capture);
        }
      }
      if (this.value.analysis && !this.delivered.has(maskCapture) && this.observe(this.value) !== false) this.delivered.add(maskCapture);
      while (this.delivered.size > 24) this.delivered.delete(this.delivered.values().next().value!);
    } catch (error) {
      if (generation === this.generation) this.value = { ...this.value, segmentation: { state: 'unavailable', message: (error as Error).message } };
    } finally {
      clearTimeout(timeout);
      if (this.request === request) this.request = undefined;
    }
  }

  snapshot(): PhoneSensorSnapshot {
    const elapsed = Math.max(0, performance.now() - this.receivedAt);
    const frameAgeMs = (this.value.frameAgeMs ?? 0) + elapsed;
    const videoAgeMs = (this.value.videoAgeMs ?? 0) + elapsed;
    const analysisFrameAgeMs = (this.value.analysisFrameAgeMs ?? this.value.frameAgeMs ?? 0) + elapsed;
    return { segmentation: this.value.segmentation,
      ...(this.value.frame && frameAgeMs < SENSOR_FRAME_MAX_AGE_MS ? { frame: this.value.frame, frameAgeMs } : {}),
      ...(this.value.video && videoAgeMs < SENSOR_FRAME_MAX_AGE_MS ? { video: this.value.video, videoAgeMs } : {}),
      ...(this.value.analysis && analysisFrameAgeMs < SENSOR_FRAME_MAX_AGE_MS
        ? { analysis: this.value.analysis, analysisFrame: this.value.analysisFrame, analysisFrameAgeMs } : {}) };
  }

  reset() {
    this.generation++; this.request?.abort(); this.request = undefined; this.delivered.clear(); this.receivedAt = -Infinity;
    this.frameOrder = { seq: -1, time: -1 }; this.videoOrder = { seq: -1, time: -1 };
    this.value = { segmentation: { state: 'unavailable', message: 'Waiting for phone RGB and depth' } };
  }
}
