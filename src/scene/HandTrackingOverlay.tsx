import { useEffect, useRef, useState } from 'react';
import { createHandSceneMap, type HandSceneSnapshot } from '../core/handSceneMap';
import { decodeSensorDepth, decodeSilhouette, type PhoneSensorFrame, type PhoneSensorVideoFrame, type SensorAnalysis } from '../core/phoneSensors';
import type { PhoneCameraController } from './phoneCamera';
import { createHandImageStream } from './handImageStream';

const connections = [[0,1,2,3,4], [0,5,6,7,8], [5,9,10,11,12], [9,13,14,15,16], [13,17,18,19,20], [0,17]];
type SignalView = 'RGB' | 'Depth' | 'SAM silhouette' | 'AR world';

function depthLayer(depth: NonNullable<PhoneSensorFrame['depth']>) {
  const canvas = document.createElement('canvas'); canvas.width = depth.width; canvas.height = depth.height;
  const context = canvas.getContext('2d')!, pixels = context.createImageData(depth.width, depth.height), values = decodeSensorDepth(depth);
  values.metres.forEach((distance, index) => {
    const usable = distance >= .15 && distance <= 6 && values.confidence[index] > 0;
    const near = Math.max(0, Math.min(1, (6 - distance) / 5.85));
    pixels.data.set(usable ? [240 * near, 70 + 130 * (1 - Math.abs(near - .5) * 2), 230 * (1 - near), values.confidence[index] === 2 ? 255 : 100] : [20, 24, 28, 255], index * 4);
  }); context.putImageData(pixels, 0, 0);
  return canvas;
}
function silhouetteLayer(frame: PhoneSensorFrame, analysis: SensorAnalysis) {
  const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = Math.max(1, Math.round(256 * frame.rgb.height / frame.rgb.width));
  const context = canvas.getContext('2d')!;
  for (const mask of analysis.masks) {
    const layer = document.createElement('canvas'); layer.width = mask.width; layer.height = mask.height;
    const maskContext = layer.getContext('2d')!, pixels = maskContext.createImageData(mask.width, mask.height);
    decodeSilhouette(mask).forEach((inside, index) => { if (inside) pixels.data.set(mask.side === 'Left' ? [30, 215, 154, 135] : [100, 150, 255, 135], index * 4); });
    maskContext.putImageData(pixels, 0, 0); context.drawImage(layer, 0, 0, canvas.width, canvas.height);
  }
  return canvas;
}
function drawLandmarks(context: CanvasRenderingContext2D, frame: PhoneSensorFrame, width: number, height: number) {
  for (const hand of frame.hands.hands) {
    context.strokeStyle = context.fillStyle = hand.side === 'Left' ? '#4be3a4' : '#80acff'; context.lineWidth = 2;
    for (const chain of connections) {
      context.beginPath(); chain.forEach((index, at) => { const point = hand.landmarks[index]; if (at) context.lineTo(point[0] * width, point[1] * height); else context.moveTo(point[0] * width, point[1] * height); }); context.stroke();
    }
    for (const point of hand.landmarks) { context.beginPath(); context.arc(point[0] * width, point[1] * height, 2.5, 0, Math.PI * 2); context.fill(); }
    const [x, y] = hand.landmarks[0]; context.font = '15px sans-serif'; context.fillText(hand.side, Math.max(2, Math.min(width - 48, x * width + 12)), Math.max(16, y * height - 12));
  }
}
function drawWorld(context: CanvasRenderingContext2D, map: HandSceneSnapshot, width: number, height: number) {
  const positions = [...map.points, ...map.path];
  if (!positions.length) { context.fillStyle = '#d5dadd'; context.font = '16px sans-serif'; context.fillText('Waiting for AR camera pose / observed depth', 16, height / 2); return; }
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const point of positions) { minX = Math.min(minX, point[0]); maxX = Math.max(maxX, point[0]); minZ = Math.min(minZ, point[2]); maxZ = Math.max(maxZ, point[2]); }
  const spanX = Math.max(.8, maxX - minX), spanZ = Math.max(.8, maxZ - minZ), scale = Math.min((width - 60) / spanX, (height - 65) / spanZ);
  const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
  const x = (value: number) => width / 2 + (value - cx) * scale, y = (value: number) => (height - 20) / 2 + (value - cz) * scale;
  context.strokeStyle = '#2a353e'; context.lineWidth = 1;
  for (let value = Math.ceil(cx - width / (2 * scale)); value <= cx + width / (2 * scale); value++) { context.beginPath(); context.moveTo(x(value), 0); context.lineTo(x(value), height); context.stroke(); }
  for (let value = Math.ceil(cz - height / (2 * scale)); value <= cz + height / (2 * scale); value++) { context.beginPath(); context.moveTo(0, y(value)); context.lineTo(width, y(value)); context.stroke(); }
  context.fillStyle = '#5d8f9d';
  for (const point of map.points) context.fillRect(x(point[0]) - 1, y(point[2]) - 1, 2, 2);
  context.strokeStyle = '#4be3a4'; context.lineWidth = 3; context.beginPath(); map.path.forEach((point, index) => { if (index) context.lineTo(x(point[0]), y(point[2])); else context.moveTo(x(point[0]), y(point[2])); }); context.stroke();
  if (map.camera) {
    const position = map.camera.position, forward = map.camera.forward, px = x(position[0]), py = y(position[2]);
    context.fillStyle = '#eeb05c'; context.beginPath(); context.arc(px, py, 5, 0, 2 * Math.PI); context.fill();
    context.strokeStyle = '#eeb05c'; context.beginPath(); context.moveTo(px, py); context.lineTo(px + forward[0] * 22, py + forward[2] * 22); context.stroke();
  }
  context.fillStyle = '#c3d1d7'; context.font = '14px sans-serif'; context.fillText('Top view · X → / −Z ↑ · grid 1 metre', 12, height - 12);
}

export default function HandTrackingOverlay({ controller, docked = false, active = true }: { controller: PhoneCameraController; docked?: boolean; active?: boolean }) {
  const [view, setView] = useState<SignalView>('RGB');
  const viewRef = useRef<SignalView>('RGB'); viewRef.current = view;
  const canvas = useRef<HTMLCanvasElement>(null), status = useRef<HTMLParagraphElement>(null), sensorStatus = useRef<HTMLParagraphElement>(null), stages = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (!active) return;
    let animation = 0, frozen: ReturnType<PhoneCameraController['handDebug']> | undefined;
    const rgb = createHandImageStream(), sam = createHandImageStream(), map = createHandSceneMap();
    let session = '', depthKey = '', maskKey = '', decodedKey = '', previewTimes: number[] = [];
    let depth: HTMLCanvasElement | undefined, masks: HTMLCanvasElement | undefined;
    let depthSource: (Pick<PhoneSensorVideoFrame, 'seq' | 'time' | 'rgb' | 'depth'> & { frame?: PhoneSensorFrame }) | undefined;
    let lastLabel = '', lastSensor = '', lastStages = '';
    const draw = () => {
      let debug = controller.handDebug();
      if (debug.paused && frozen) debug = { ...frozen, sensors: debug.sensors, sensorEpoch: debug.sensorEpoch, paused: true }; else frozen = debug;
      const state = controller.get(), nextSession = (state.pairing?.id ?? 'waiting') + ':' + debug.sensorEpoch;
      if (nextSession !== session) { session = nextSession; map.reset(); rgb.reset(); sam.reset(); depth = masks = undefined; depthSource = undefined; depthKey = maskKey = decodedKey = ''; previewTimes = []; }
      const label = debug.paused ? 'Paused' : debug.status + ' · ' + debug.hands.map(hand => hand.side + ': ' + hand.phase + (hand.phase === 'resting' ? '' : ', ' + (hand.depthSource ?? 'assumed') + ' depth' + (hand.uncertainty === undefined ? '' : ', ±' + Math.round(hand.uncertainty * 100) + ' cm'))).join(' · ');
      if (label !== lastLabel) { status.current!.textContent = label; lastLabel = label; }
      const { frame, video, analysis } = debug.sensors, analysisFrame = debug.sensors.analysisFrame ?? frame;
      const matched = analysis && analysisFrame && analysis.seq === analysisFrame.seq && analysis.time === analysisFrame.time ? analysis : undefined;
      const captureKey = (prefix: string, capture: { seq: number; time: number }) => prefix + ':' + capture.seq + ':' + capture.time;
      rgb.request(video ? { key: captureKey('video', video), seq: video.seq, time: video.time, rgb: video.rgb } : frame ? { key: captureKey('frame', frame), seq: frame.seq, time: frame.time, rgb: frame.rgb, frame } : undefined);
      if (viewRef.current === 'SAM silhouette') sam.request(matched && analysisFrame ? { key: captureKey('mask', analysisFrame), seq: analysisFrame.seq, time: analysisFrame.time, rgb: analysisFrame.rgb, frame: analysisFrame, analysis: matched } : undefined);
      const displayed = rgb.current();
      if (displayed && displayed.source.key !== decodedKey) {
        decodedKey = displayed.source.key; const timestamp = displayed.source.time;
        if (timestamp > (previewTimes.at(-1) ?? -Infinity)) { previewTimes.push(timestamp); previewTimes = previewTimes.filter(time => time >= timestamp - 1).slice(-60); }
      }
      const fps = previewTimes.length > 3 && previewTimes.at(-1)! > previewTimes[0] ? Math.round((previewTimes.length - 1) / (previewTimes.at(-1)! - previewTimes[0])) : undefined;
      const depthCapture: Pick<PhoneSensorVideoFrame, 'seq' | 'time' | 'rgb' | 'depth'> & { frame?: PhoneSensorFrame } | undefined = video?.depth ? video : frame?.depth ? { ...frame, frame } : undefined;
      if (depthCapture?.depth && (!depthSource || depthCapture.time >= depthSource.time)) depthSource = depthCapture;
      const worldCapture = video?.camera ? { source: 'video' as const, seq: video.seq, time: video.time, camera: video.camera, depth: video.depth }
        : frame ? { source: 'hands' as const, seq: frame.seq, time: frame.time, camera: frame.hands, depth: frame.depth } : undefined;
      if (worldCapture) map.observe(worldCapture);
      const capture = video ?? frame;
      const sensorLabel = capture ? 'Capture ' + capture.seq + ' · ' + Math.round((video ? debug.sensors.videoAgeMs : debug.sensors.frameAgeMs) ?? 0) + ' ms at desktop · '
        + ((video?.depth ?? frame?.depth) ? 'RGB + depth map' : 'RGB; depth unavailable') + (fps ? ' · RGB preview ' + fps + ' fps' : '')
        + ' · SAM ' + (matched ? Math.round(matched.inferenceMs) + ' ms inference · capture ' + matched.seq + ', ' + Math.round(debug.sensors.analysisFrameAgeMs ?? debug.sensors.frameAgeMs ?? 0) + ' ms ago' : debug.sensors.segmentation.state)
        : 'RGB / depth waiting · ' + debug.sensors.segmentation.message;
      if (sensorLabel !== lastSensor) { sensorStatus.current!.textContent = sensorLabel; lastSensor = sensorLabel; }
      const stageText = ['prediction', 'rgb', 'depth', 'silhouette'].map(name => debug.hands.filter(hand => hand.phase !== 'resting').map(hand => {
        if (state.handInput === 'mediapipe') return hand.side + ': ' + (name === 'prediction' ? 'Kalman wrist + display smoothing' : name === 'rgb' ? 'MediaPipe palm geometry; estimated reach' : 'Disabled · RGB-only capture');
        const stage = hand.fusion?.stages.find(stage => stage.name === name);
        const age = hand.fusion && (hand.fusion.captureAge ?? 0) > .01 ? ' [capture ' + hand.fusion.seq + ', ' + Math.round((hand.fusion.captureAge ?? 0) * 1000) + ' ms ago]' : '';
        return hand.side + ': ' + (stage ? stage.status + ' — ' + stage.detail + age : name === 'prediction' ? hand.phase + '; bounded motion estimate' : name === 'rgb' ? 'MediaPipe landmark bearing' : name === 'depth' ? (hand.depthSource ?? 'assumed') + ' range' : 'waiting for matched SAM mask');
      }).join(' · ') || 'Waiting for a hand');
      if (stageText.join('\n') !== lastStages) { stages.current!.querySelectorAll('span').forEach((element, index) => { element.textContent = stageText[index]; }); lastStages = stageText.join('\n'); }
      const surface = canvas.current!, ctx = surface.getContext('2d'), selected = viewRef.current;
      const samImage = sam.current();
      const aspect = selected === 'SAM silhouette' ? samImage?.source.rgb : selected === 'Depth' ? depthSource?.rgb : displayed?.source.rgb;
      const height = selected === 'AR world' ? 360 : aspect ? Math.max(1, Math.round(surface.width * aspect.height / aspect.width)) : 360;
      if (surface.height !== height) surface.height = height;
      if (ctx) {
        const w = surface.width, h = surface.height; ctx.fillStyle = '#161b20'; ctx.fillRect(0, 0, w, h);
        let waiting = '';
        if (selected === 'AR world') drawWorld(ctx, map.snapshot(), w, h);
        else if (selected === 'Depth') {
          const nextDepthKey = depthSource ? captureKey('depth', depthSource) : '';
          if (depthSource?.depth && depthKey !== nextDepthKey) { depthKey = nextDepthKey; depth = depthLayer(depthSource.depth); }
          if (depth?.width) { ctx.imageSmoothingEnabled = false; ctx.drawImage(depth, 0, 0, w, h); ctx.imageSmoothingEnabled = true; if (depthSource?.frame) drawLandmarks(ctx, depthSource.frame, w, h); if (!depthCapture) waiting = 'Last depth map · waiting for a new capture'; }
          else waiting = 'Waiting for a synchronized depth map';
        } else if (selected === 'SAM silhouette') {
          if (samImage) {
            ctx.drawImage(samImage.image, 0, 0, w, h);
            const source = samImage.source;
            if (maskKey !== source.key) { maskKey = source.key; masks = source.frame && source.analysis ? silhouetteLayer(source.frame, source.analysis) : undefined; }
            if (masks) ctx.drawImage(masks, 0, 0, w, h);
            if (source.frame) drawLandmarks(ctx, source.frame, w, h);
            if (!matched) waiting = 'Last matched SAM capture · waiting for new analysis';
          } else waiting = 'Waiting for an exact-capture SAM silhouette';
        } else if (displayed) {
          ctx.drawImage(displayed.image, 0, 0, w, h);
          // Independent RGB preview carries no landmark observation. Legacy captures can show their own landmarks.
          if (displayed.source.frame) drawLandmarks(ctx, displayed.source.frame, w, h);
          if (!capture) waiting = 'Last RGB frame · waiting for phone video';
        } else waiting = 'Waiting for phone RGB stream';
        if (waiting) { ctx.fillStyle = '#d5dadd'; ctx.font = '15px sans-serif'; ctx.fillText(waiting, 12, h - 12); }
      }
      animation = requestAnimationFrame(draw);
    };
    draw(); return () => { cancelAnimationFrame(animation); rgb.reset(); sam.reset(); };
  }, [controller, active]);
  return <section className={'hand-tracking-overlay' + (docked ? ' mapping-feed-content' : '')} aria-label="Hand tracking visualization">
    <strong>{view === 'AR world' ? 'AR world · camera path + observed depth' : 'Hand tracking · phone image space'}</strong>
    <div className="hand-signal-views" role="group" aria-label="Hand sensor view">{(['RGB', 'Depth', 'SAM silhouette', 'AR world'] as const).map(option => <button key={option} type="button" aria-pressed={view === option} onClick={() => setView(option)}>{option}</button>)}</div>
    <canvas ref={canvas} width={640} height={360} aria-label="Phone RGB, mapped depth and SAM hand silhouette" />
    <div className="hand-tracking-legend"><span>● Detected</span><span>◌ Predicted / held</span></div>
    {view === 'AR world' && <p>Visible high-confidence depth surfaces and the ARKit camera path. X/Z in metres.</p>}
    <p ref={sensorStatus} aria-label="Hand sensor status">Waiting for phone RGB and depth</p>
    <ol ref={stages} className="hand-fusion-stages" aria-label="Hand fusion stages"><li><b>Predict</b><span /></li><li><b>RGB correction</b><span /></li><li><b>Depth correction</b><span /></li><li><b>SAM validation</b><span /></li></ol>
    <p ref={status} aria-label="Hand tracking status">Waiting for hand detector</p>
  </section>;
}
