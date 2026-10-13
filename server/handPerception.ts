import {
  SENSOR_FRAME_MAX_AGE_MS, sensorAnalysisSchema,
  type PerceptionStatus, type PhoneSensorFrame, type SensorAnalysis,
} from '../src/core/phoneSensors';

interface Options {
  url?: string; timeoutMs?: number; retryMs?: number; maxAgeMs?: number;
  fetch?: typeof fetch; now?: () => number;
}

async function boundedBody(response: Response, maxBytes = 800_000): Promise<string> {
  if (Number(response.headers.get('content-length')) > maxBytes) throw new Error('SAM worker response exceeds the mask budget.');
  if (!response.body) throw new Error('SAM worker returned an empty response.');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let size = 0, text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('SAM worker response exceeds the mask budget.');
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally { await reader.cancel(); }
}

/** One inference in flight and one replaceable pending capture; never accumulates camera frames. */
export class HandPerception {
  private readonly url: string;
  private readonly request: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly retryMs: number;
  private readonly maxAgeMs: number;
  private pending?: { frame: PhoneSensorFrame; receivedAt: number };
  private active?: AbortController;
  private closed = false;
  private lastSeq = -1;
  private lastTime = -1;
  private retryAt = 0;
  private ready = false;
  private analysis?: SensorAnalysis;
  private analysisReceivedAt = 0;
  private status: PerceptionStatus;

  constructor(options: Options = {}) {
    this.url = (options.url ?? process.env.SAM2_WORKER_URL ?? 'http://127.0.0.1:8767').replace(/\/$/, '');
    this.request = options.fetch ?? fetch;
    this.now = options.now ?? (() => performance.now());
    this.timeoutMs = options.timeoutMs ?? 1200;
    this.retryMs = options.retryMs ?? 5000;
    this.maxAgeMs = options.maxAgeMs ?? SENSOR_FRAME_MAX_AGE_MS;
    const disabled = process.env.SAM2_DISABLED === '1';
    this.status = disabled
      ? { state: 'disabled', message: 'SAM segmentation is disabled.' }
      : { state: 'starting', message: 'Waiting for RGB frames and the desktop SAM worker.' };
  }

  submit(frame: PhoneSensorFrame): void {
    if (this.closed || this.status.state === 'disabled' || frame.seq <= this.lastSeq || frame.time <= this.lastTime) return;
    this.lastSeq = frame.seq; this.lastTime = frame.time;
    this.pending = { frame, receivedAt: this.now() };
    if (!this.active && this.now() >= this.retryAt) void this.run();
  }

  snapshot(): { analysis?: SensorAnalysis; segmentation: PerceptionStatus } {
    const analysis = this.analysis && this.now() - this.analysisReceivedAt <= this.maxAgeMs ? this.analysis : undefined;
    return { ...(analysis ? { analysis } : {}), segmentation: { ...this.status } };
  }

  close(): void {
    this.closed = true; this.pending = undefined; this.analysis = undefined;
    this.active?.abort();
  }

  private async run(): Promise<void> {
    if (this.closed || this.active || !this.pending) return;
    const controller = new AbortController(); this.active = controller;
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      if (!this.ready) {
        this.status = { state: 'starting', message: 'Connecting to the desktop SAM worker.' };
        const response = await this.request(`${this.url}/health`, { signal: controller.signal });
        const health = JSON.parse(await boundedBody(response, 4096)) as { state?: string; model?: string; device?: string; message?: string };
        if (!response.ok || health.state !== 'ready' || health.model !== 'sam2.1-tiny')
          throw new Error(typeof health.message === 'string' ? health.message.slice(0, 180) : 'SAM2.1 Tiny is not loaded.');
        this.ready = true;
        this.status = { state: 'ready', message: 'SAM2.1 Tiny is ready.', device: String(health.device ?? 'unknown').slice(0, 80) };
      }
      // Health may take time: use the newest pending capture rather than an older first frame.
      const capture = this.pending; this.pending = undefined;
      if (!capture || this.now() - capture.receivedAt > this.maxAgeMs) return;
      this.status = { ...this.status, state: 'busy', message: 'Segmenting the current hand RGB capture.' };
      const { frame } = capture;
      const response = await this.request(`${this.url}/segment`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ seq: frame.seq, time: frame.time, rgb: frame.rgb, hands: frame.hands.hands }),
      });
      if (!response.ok) throw new Error(`SAM worker returned HTTP ${response.status}.`);
      // The worker is local, but malformed/oversized model output still cannot enter the tracker.
      const raw = await boundedBody(response);
      const parsed = sensorAnalysisSchema.safeParse(JSON.parse(raw));
      if (!parsed.success || parsed.data.seq !== frame.seq || parsed.data.time !== frame.time
        || parsed.data.masks.some(mask => !frame.hands.hands.some(hand => hand.side === mask.side)))
        throw new Error('SAM masks do not match their RGB capture.');
      if (!this.closed && this.now() - capture.receivedAt <= this.maxAgeMs) {
        this.analysis = parsed.data;
        // Expiry follows capture receipt, not inference completion, so a slow mask never becomes fresh.
        this.analysisReceivedAt = capture.receivedAt;
      }
      this.status = { ...this.status, state: 'ready', message: 'SAM hand silhouettes are measured from RGB.' };
    } catch (error) {
      if (!this.closed) {
        this.ready = false; this.analysis = undefined; this.retryAt = this.now() + this.retryMs;
        this.status = { state: 'unavailable', message: controller.signal.aborted
          ? 'SAM worker timed out; RGB/depth tracking continues without silhouettes.'
          : `SAM unavailable: ${error instanceof Error ? error.message.slice(0, 150) : 'worker connection failed'}` };
      }
    } finally {
      clearTimeout(timer); this.active = undefined;
      if (!this.closed && this.pending && this.now() >= this.retryAt) void this.run();
    }
  }
}
