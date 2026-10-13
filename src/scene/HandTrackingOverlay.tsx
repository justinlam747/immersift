import { useEffect, useRef } from 'react';
import type { PhoneCameraController } from './phoneCamera';

const connections = [[0,1,2,3,4], [0,5,6,7,8], [5,9,10,11,12], [9,13,14,15,16], [13,17,18,19,20], [0,17]];
export default function HandTrackingOverlay({ controller }: { controller: PhoneCameraController }) {
  const canvas = useRef<HTMLCanvasElement>(null), status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    let frame = 0, lastLabel = '', frozen: ReturnType<PhoneCameraController['handDebug']> | undefined;
    const draw = () => {
      const surface = canvas.current!, ctx = surface.getContext('2d');
      let debug = controller.handDebug();
      if (debug.paused && frozen) debug = { ...frozen, paused: true }; else frozen = debug;
      const label = debug.paused ? 'Paused' : `${debug.status} · ${debug.hands.map(hand => `${hand.side}: ${hand.phase}${hand.phase === 'resting' ? '' : `, ${hand.depthSource ?? 'assumed'} depth, ±${Math.round((hand.uncertainty ?? 0) * 100)} cm`}`).join(' · ')}`;
      if (label !== lastLabel) { status.current!.textContent = label; lastLabel = label; }
      if (ctx) {
        const w = surface.width, h = surface.height; ctx.clearRect(0, 0, w, h);
        ctx.strokeStyle = '#aab1ac'; ctx.lineWidth = 1; ctx.setLineDash([3, 4]); ctx.strokeRect(1, 1, w - 2, h - 2); ctx.setLineDash([]);
        for (const hand of debug.hands) {
          if (hand.phase === 'resting') continue;
          ctx.strokeStyle = ctx.fillStyle = hand.phase === 'visible' ? '#238b60' : '#ce791e'; ctx.lineWidth = 2;
          for (const chain of connections) {
            if (!hand.landmarks.length) break;
            ctx.beginPath(); chain.forEach((index, at) => { const p = hand.landmarks[index]; if (at) ctx.lineTo(p[0] * w, p[1] * h); else ctx.moveTo(p[0] * w, p[1] * h); }); ctx.stroke();
          }
          for (const p of hand.landmarks) { ctx.beginPath(); ctx.arc(p[0] * w, p[1] * h, 2.5, 0, Math.PI * 2); ctx.fill(); }
          const x = Math.max(9, Math.min(w - 9, hand.screen[0] * w)), y = Math.max(9, Math.min(h - 9, hand.screen[1] * h));
          ctx.setLineDash(hand.phase === 'visible' ? [] : [4, 3]); ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
          const dx = Math.max(-35, Math.min(35, hand.velocity[0] * w * .12)), dy = Math.max(-35, Math.min(35, hand.velocity[1] * h * .12));
          if (Math.hypot(dx, dy) > 2) {
            ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + dx, y + dy);
            const angle = Math.atan2(dy, dx); ctx.moveTo(x + dx - 6 * Math.cos(angle - .5), y + dy - 6 * Math.sin(angle - .5));
            ctx.lineTo(x + dx, y + dy); ctx.lineTo(x + dx - 6 * Math.cos(angle + .5), y + dy - 6 * Math.sin(angle + .5)); ctx.stroke();
          }
          ctx.font = '11px sans-serif'; ctx.fillText(hand.side, Math.max(2, Math.min(w - 34, x + 12)), Math.max(12, y - 12));
        }
      }
      frame = requestAnimationFrame(draw);
    };
    draw(); return () => cancelAnimationFrame(frame);
  }, [controller]);
  return <section className="hand-tracking-overlay" aria-label="Hand tracking visualization">
    <strong>Hand tracking · phone image space</strong>
    <canvas ref={canvas} width={320} height={180} aria-label="Detected hand landmarks and predicted reach targets" />
    <div className="hand-tracking-legend"><span>● Detected</span><span>◌ Predicted / held</span></div>
    <p ref={status} aria-label="Hand tracking status">Waiting for hand detector</p>
  </section>;
}
