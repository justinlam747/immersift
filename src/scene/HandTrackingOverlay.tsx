import { useEffect, useRef, useState } from 'react';
import { decodeSensorDepth, decodeSilhouette, type PhoneSensorFrame, type SensorAnalysis } from '../core/phoneSensors';
import type { PhoneCameraController } from './phoneCamera';

const connections = [[0,1,2,3,4], [0,5,6,7,8], [5,9,10,11,12], [9,13,14,15,16], [13,17,18,19,20], [0,17]];
type SignalView = 'RGB' | 'Depth' | 'SAM silhouette';

function sensorLayers(frame: PhoneSensorFrame, analysis?: SensorAnalysis, previous?: { depth: HTMLCanvasElement }) {
  const depth = previous?.depth ?? document.createElement('canvas'), silhouette = document.createElement('canvas');
  if (!previous && frame.depth) {
    depth.width = frame.depth.width; depth.height = frame.depth.height;
    const context = depth.getContext('2d')!, pixels = context.createImageData(depth.width, depth.height), values = decodeSensorDepth(frame.depth);
    values.metres.forEach((distance, index) => {
      const usable = distance >= .15 && distance <= 2 && values.confidence[index] > 0;
      const near = Math.max(0, Math.min(1, (2 - distance) / 1.85));
      pixels.data.set(usable ? [240 * near, 70 + 130 * (1 - Math.abs(near - .5) * 2), 230 * (1 - near), 255] : [20, 24, 28, 255], index * 4);
    }); context.putImageData(pixels, 0, 0);
  } else if (!previous) depth.width = 0;
  silhouette.width = 0;
  if (analysis?.masks.length) {
    silhouette.width = 256; silhouette.height = Math.max(1, Math.round(256 * frame.rgb.height / frame.rgb.width));
    const context = silhouette.getContext('2d')!;
    for (const mask of analysis.masks) {
      const layer = document.createElement('canvas'); layer.width = mask.width; layer.height = mask.height;
      const maskContext = layer.getContext('2d')!, pixels = maskContext.createImageData(mask.width, mask.height);
      decodeSilhouette(mask).forEach((inside, index) => { if (inside) pixels.data.set(mask.side === 'Left' ? [30, 215, 154, 135] : [100, 150, 255, 135], index * 4); });
      maskContext.putImageData(pixels, 0, 0); context.drawImage(layer, 0, 0, silhouette.width, silhouette.height);
    }
  }
  return { depth, silhouette };
}

export default function HandTrackingOverlay({ controller }: { controller: PhoneCameraController }) {
  const [view, setView] = useState<SignalView>('RGB');
  const canvas = useRef<HTMLCanvasElement>(null), status = useRef<HTMLParagraphElement>(null), sensorStatus = useRef<HTMLParagraphElement>(null), stages = useRef<HTMLOListElement>(null);
  useEffect(() => {
    let animation = 0, disposed = false, frozen: ReturnType<PhoneCameraController['handDebug']> | undefined;
    let key = '', maskKey = '', image: HTMLImageElement | undefined, ready = false, layers: ReturnType<typeof sensorLayers> | undefined;
    let lastLabel = '', lastSensor = '', lastStages = '';
    const draw = () => {
      let debug = controller.handDebug();
      if (debug.paused && frozen) debug = { ...frozen, paused: true }; else frozen = debug;
      const label = debug.paused ? 'Paused' : debug.status + ' · ' + debug.hands.map(hand => hand.side + ': ' + hand.phase + (hand.phase === 'resting' ? '' : ', ' + (hand.depthSource ?? 'assumed') + ' depth, ±' + Math.round((hand.uncertainty ?? 0) * 100) + ' cm')).join(' · ');
      if (label !== lastLabel) { status.current!.textContent = label; lastLabel = label; }
      const capture = debug.sensors.frame, analysis = debug.sensors.analysis;
      const sensorLabel = capture ? 'Capture ' + capture.seq + ' · ' + Math.round(debug.sensors.frameAgeMs ?? 0) + ' ms at desktop · ' + (capture.depth ? 'RGB + depth map' : 'RGB; depth unavailable') + ' · SAM ' + (analysis ? Math.round(analysis.inferenceMs) + ' ms inference' : debug.sensors.segmentation.state) : 'RGB / depth waiting · ' + debug.sensors.segmentation.message;
      if (sensorLabel !== lastSensor) { sensorStatus.current!.textContent = sensorLabel; lastSensor = sensorLabel; }
      const stageText = ['prediction', 'rgb', 'depth', 'silhouette'].map(name => debug.hands.filter(hand => hand.phase !== 'resting').map(hand => {
        const stage = hand.fusion?.stages.find(stage => stage.name === name);
        const captureLabel = hand.fusion && (hand.fusion.captureAge ?? 0) > .01 ? ' [capture ' + hand.fusion.seq + ', ' + Math.round((hand.fusion.captureAge ?? 0) * 1000) + ' ms ago]' : '';
        return hand.side + ': ' + (stage ? stage.status + ' — ' + stage.detail + captureLabel : name === 'prediction' ? hand.phase + '; bounded motion estimate' : name === 'rgb' ? 'MediaPipe landmark bearing' : name === 'depth' ? (hand.depthSource ?? 'assumed') + ' range' : 'waiting for matched SAM mask');
      }).join(' · ') || 'Waiting for a hand');
      if (stageText.join('\n') !== lastStages) { stages.current!.querySelectorAll('span').forEach((element, index) => { element.textContent = stageText[index]; }); lastStages = stageText.join('\n'); }
      const captureKey = capture ? capture.seq + ':' + capture.time : '';
      if (key !== captureKey) {
        key = captureKey; image = undefined; ready = false; layers = capture ? sensorLayers(capture) : undefined;
        if (capture) { const next = new Image(); image = next; next.onload = () => { if (!disposed && image === next) ready = true; }; next.src = 'data:image/jpeg;base64,' + capture.rgb.jpeg; }
      }
      const analysisKey = captureKey + ':' + (analysis ? 'sam' : 'raw');
      if (maskKey !== analysisKey) { maskKey = analysisKey; layers = capture ? sensorLayers(capture, analysis, layers) : undefined; }
      const surface = canvas.current!, ctx = surface.getContext('2d');
      const height = capture ? Math.round(320 * capture.rgb.height / capture.rgb.width) : 180;
      if (surface.height !== height) surface.height = height;
      if (ctx) {
        const w = surface.width, h = surface.height; ctx.fillStyle = '#161b20'; ctx.fillRect(0, 0, w, h);
        if (view === 'Depth' && layers?.depth.width) { ctx.imageSmoothingEnabled = false; ctx.drawImage(layers.depth, 0, 0, w, h); ctx.imageSmoothingEnabled = true; }
        else if (view !== 'Depth' && ready && image) ctx.drawImage(image, 0, 0, w, h);
        if (view === 'SAM silhouette' && layers?.silhouette.width) ctx.drawImage(layers.silhouette, 0, 0, w, h);
        ctx.strokeStyle = '#aab1ac'; ctx.lineWidth = 1; ctx.setLineDash([3, 4]); ctx.strokeRect(1, 1, w - 2, h - 2); ctx.setLineDash([]);
        // Align image overlays to this capture, never to a newer skeleton.
        const hands = capture ? capture.hands.hands.map(hand => ({ ...hand, phase: 'visible' as const, screen: hand.landmarks[0].slice(0, 2), velocity: [0, 0] })) : debug.hands;
        for (const hand of hands) {
          if (hand.phase === 'resting') continue;
          ctx.strokeStyle = ctx.fillStyle = hand.phase === 'visible' ? '#4be3a4' : '#eaaa51'; ctx.lineWidth = 2;
          for (const chain of connections) { if (!hand.landmarks.length) break; ctx.beginPath(); chain.forEach((index, at) => { const point = hand.landmarks[index]; if (at) ctx.lineTo(point[0] * w, point[1] * h); else ctx.moveTo(point[0] * w, point[1] * h); }); ctx.stroke(); }
          for (const point of hand.landmarks) { ctx.beginPath(); ctx.arc(point[0] * w, point[1] * h, 2.5, 0, Math.PI * 2); ctx.fill(); }
          const x = Math.max(9, Math.min(w - 9, hand.screen[0] * w)), y = Math.max(9, Math.min(h - 9, hand.screen[1] * h));
          ctx.setLineDash(hand.phase === 'visible' ? [] : [4, 3]); ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
          const dx = Math.max(-35, Math.min(35, hand.velocity[0] * w * .12)), dy = Math.max(-35, Math.min(35, hand.velocity[1] * h * .12));
          if (Math.hypot(dx, dy) > 2) { ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + dx, y + dy); ctx.stroke(); }
          ctx.font = '11px sans-serif'; ctx.fillText(hand.side, Math.max(2, Math.min(w - 34, x + 12)), Math.max(12, y - 12));
        }
        if (!capture || view === 'Depth' && !layers?.depth.width || view === 'SAM silhouette' && !layers?.silhouette.width) { ctx.fillStyle = '#d5dadd'; ctx.font = '11px sans-serif'; ctx.fillText(!capture ? 'Waiting for phone RGB / depth stream' : view === 'Depth' ? 'No depth map on this capture' : 'No SAM mask on this capture', 10, h - 10); }
      }
      animation = requestAnimationFrame(draw);
    };
    draw(); return () => { disposed = true; cancelAnimationFrame(animation); if (image) image.onload = null; };
  }, [controller, view]);
  return <section className="hand-tracking-overlay" aria-label="Hand tracking visualization">
    <strong>Hand tracking · phone image space</strong>
    <div className="hand-signal-views" role="group" aria-label="Hand sensor view">{(['RGB', 'Depth', 'SAM silhouette'] as const).map(option => <button key={option} type="button" aria-pressed={view === option} onClick={() => setView(option)}>{option}</button>)}</div>
    <canvas ref={canvas} width={320} height={180} aria-label="Phone RGB, mapped depth and SAM hand silhouette" />
    <div className="hand-tracking-legend"><span>● Detected</span><span>◌ Predicted / held</span></div>
    <p ref={sensorStatus} aria-label="Hand sensor status">Waiting for phone RGB and depth</p>
    <ol ref={stages} className="hand-fusion-stages" aria-label="Hand fusion stages"><li><b>Predict</b><span /></li><li><b>RGB correction</b><span /></li><li><b>Depth correction</b><span /></li><li><b>SAM validation</b><span /></li></ol>
    <p ref={status} aria-label="Hand tracking status">Waiting for hand detector</p>
  </section>;
}
