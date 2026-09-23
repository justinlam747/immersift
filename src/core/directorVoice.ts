import type { DirectorMessage } from './director';

export type VoiceStatus = 'off' | 'connecting' | 'listening' | 'speaking' | 'reconnecting';
export interface VoiceEvent { type: string; [key: string]: unknown }
export class DirectorVoice {
  private socket?: WebSocket;
  private audio?: AudioContext;
  private stream?: MediaStream;
  private source?: MediaStreamAudioSourceNode;
  private worklet?: AudioWorkletNode;
  private stopped = false;
  private ready = false;
  private inputLocked = false;
  private microphoneMuted = false;
  private playback = new Set<AudioBufferSourceNode>();
  private playbackEnd = 0;
  private turnComplete = true;
  constructor(private onEvent: (event: VoiceEvent) => void, private status: (status: VoiceStatus) => void, private error: (message: string) => void) {}
  async start(initial: { sessionId: string; messages: DirectorMessage[]; context: string; image?: string; demo?: boolean }) {
    this.status('connecting');
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) throw new Error('Voice needs Chrome or Edge on localhost or HTTPS. You can still type.');
      this.audio = new AudioContext(); await this.audio.resume();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (this.stopped) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream;
      this.updateMicrophone();
      stream.getAudioTracks().forEach(track => track.addEventListener('ended', () => { if (!this.stopped) this.fail('The microphone disconnected. Reconnect it or continue typing.'); }));
      await this.audio.audioWorklet.addModule('/director-audio.js');
      if (this.stopped) return;
      this.worklet = new AudioWorkletNode(this.audio, 'director-microphone');
      this.source = this.audio.createMediaStreamSource(stream); this.source.connect(this.worklet); this.worklet.connect(this.audio.destination);
      const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/director/live`); this.socket = socket;
      socket.onopen = () => { if (!this.stopped) socket.send(JSON.stringify({ type: 'start', ...initial })); };
      this.worklet.port.onmessage = ({ data }) => {
        if (!this.ready || this.stopped || this.inputLocked || this.microphoneMuted || socket.readyState !== WebSocket.OPEN) return;
        if (socket.bufferedAmount > 128000) { this.fail('Voice connection is too slow. Restart the microphone or continue typing.'); return; }
        if (data.type === 'audio') socket.send(data.bytes);
        else if (data.type === 'activity') {
          if (data.active) this.onEvent({ type: 'speech-start' });
          socket.send(JSON.stringify(data));
        }
      };
      socket.onmessage = event => {
        if (this.stopped) return;
        try {
          const message = JSON.parse(event.data) as VoiceEvent;
          if (message.type === 'ready') { this.ready = true; this.status(this.playback.size || !this.turnComplete ? 'speaking' : 'listening'); }
          else if (message.type === 'reconnecting') {
            // A transport reset may omit turn-complete. Drain the received audio before unlocking input.
            this.ready = false; this.turnComplete = true; this.status(this.playback.size ? 'speaking' : 'reconnecting');
          }
          else if (message.type === 'error') this.fail(String(message.message));
          if (message.type === 'audio') this.playAudio(String(message.data), String(message.mimeType));
          else if (message.type === 'turn-complete') { this.turnComplete = true; this.finishPlayback(); }
          else if (message.type === 'interrupted') this.clearPlayback();
          this.onEvent(message);
        } catch { this.fail('Voice returned an unreadable response. Continue typing or reconnect.'); }
      };
      socket.onerror = () => this.fail('Could not connect voice. Check the server and try again.');
      socket.onclose = () => { if (!this.stopped) this.fail('Voice disconnected. Your conversation is kept; reconnect or type.'); };
    } catch (error) {
      if (!this.stopped) this.fail(error instanceof DOMException && error.name === 'NotAllowedError' ? 'Microphone access was denied. Allow it in your browser, or continue typing.' : error instanceof Error ? error.message : 'Could not start the microphone.');
    }
  }
  send(message: unknown) { if (this.ready && this.socket?.readyState === WebSocket.OPEN) { this.socket.send(JSON.stringify(message)); return true; } return false; }
  setInputLocked(locked: boolean) { if (this.inputLocked === locked) return; this.inputLocked = locked; this.updateMicrophone(); }
  setMicrophoneMuted(muted: boolean) { if (this.microphoneMuted === muted) return; this.microphoneMuted = muted; this.updateMicrophone(); }
  private updateMicrophone() {
    const enabled = !this.inputLocked && !this.microphoneMuted;
    this.stream?.getAudioTracks().forEach(track => { track.enabled = enabled; });
    if (!enabled) {
      this.send({ type: 'activity', active: false });
      this.send({ type: 'audio-end' });
    }
  }
  private playAudio(data: string, mimeType: string) {
    const audio = this.audio;
    if (!audio || !/^audio\/pcm(?:;rate=24000)?$/.test(mimeType)) throw new Error('Invalid voice audio.');
    const bytes = atob(data);
    if (!bytes.length || bytes.length % 2 || bytes.length > 24000 * 2 * 30 || this.playbackEnd - audio.currentTime > 60) throw new Error('Invalid voice audio.');
    const buffer = audio.createBuffer(1, bytes.length / 2, 24000), samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) {
      const value = bytes.charCodeAt(i * 2) | bytes.charCodeAt(i * 2 + 1) << 8;
      samples[i] = (value >= 32768 ? value - 65536 : value) / 32768;
    }
    const source = audio.createBufferSource(); source.buffer = buffer; source.connect(audio.destination);
    const start = Math.max(audio.currentTime + 0.02, this.playbackEnd);
    this.playbackEnd = start + buffer.duration; this.playback.add(source); this.turnComplete = false;
    source.onended = () => { source.disconnect(); this.playback.delete(source); this.finishPlayback(); };
    this.status('speaking'); source.start(start);
  }
  private finishPlayback() {
    if (this.turnComplete && !this.playback.size && !this.stopped) this.status(this.ready ? 'listening' : 'reconnecting');
  }
  private clearPlayback() {
    for (const source of this.playback) { source.onended = null; source.stop(); source.disconnect(); }
    this.playback.clear(); this.playbackEnd = 0; this.turnComplete = true; this.finishPlayback();
  }
  private fail(message: string) { if (this.stopped) return; this.error(message); this.stop(); }
  stop() {
    if (this.stopped) return; this.stopped = true; this.ready = false; this.inputLocked = false;
    this.clearPlayback();
    this.stream?.getTracks().forEach(track => track.stop()); this.worklet?.disconnect(); this.source?.disconnect();
    if (this.worklet) this.worklet.port.onmessage = null;
    void this.audio?.close().catch(() => {}); this.socket?.close(); this.status('off');
  }
}
