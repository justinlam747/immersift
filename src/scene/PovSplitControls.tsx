import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { Camera, Columns2, GripVertical, Smartphone, X } from 'lucide-react';
import { MIN_POV_RATIO, MAX_POV_RATIO, clampPovRatio } from './splitView';
import './povSplit.css';

export interface PovSplitControlsProps {
  open: boolean;
  ratio: number;
  onRatioChange: (ratio: number) => void;
  onOpen: () => void;
  onClose: () => void;
  disabled: boolean;
  cameraName?: string;
  povPaused?: boolean;
  cameraReadOnly?: boolean;
}

export default function PovSplitControls({
  open, ratio, onRatioChange, onOpen, onClose, disabled, cameraName, povPaused, cameraReadOnly,
}: PovSplitControlsProps) {
  const dragging = useRef<number | null>(null);
  const povPercent = Math.round(clampPovRatio(ratio) * 1000) / 10;
  const changeFromPointer = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.closest('.pov-split-controls')?.getBoundingClientRect();
    if (bounds?.width) onRatioChange(clampPovRatio((event.clientX - bounds.left) / bounds.width));
  };
  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (dragging.current !== event.pointerId) return;
    dragging.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const resizeByKey = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (disabled) return;
    const next = event.key === 'ArrowLeft' ? ratio - .025
      : event.key === 'ArrowRight' ? ratio + .025
      : event.key === 'Home' ? MIN_POV_RATIO
      : event.key === 'End' ? MAX_POV_RATIO
      : event.key === 'Enter' ? .5 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    onRatioChange(clampPovRatio(next));
  };

  if (!open) return <div className="pov-split-controls"><button type="button" className="pov-split-open" aria-label="Open split view" title="Open split view" disabled={disabled}
    onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
    onClick={event => { event.stopPropagation(); onOpen(); }}>
    <Columns2 size={16} aria-hidden="true" /><span>Split view</span>
  </button></div>;

  return <div className="pov-split-controls">
    <div className="pov-split-pane pov-split-pov-pane" role="region" aria-label="Character POV pane">
      <div className="pov-split-header">
        <Smartphone size={14} aria-hidden="true" />
        <span>Character POV · Phone{povPaused && <span className="pov-split-status"> · Paused</span>}</span>
      </div>
    </div>
    <div className="pov-split-pane pov-split-camera-pane" role="region" aria-label="Camera pane">
      <div className="pov-split-header pov-split-camera-header">
        <Camera size={14} aria-hidden="true" />
        <span className="pov-split-camera-name">{cameraName ?? 'Camera'}{cameraReadOnly && <small>Phone controlled</small>}</span>
        <button type="button" className="pov-split-close" aria-label="Close split view" title="Close split view" disabled={disabled}
          onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
          onClick={event => { event.stopPropagation(); onClose(); }}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
    <div className="pov-split-divider" role="separator" aria-label="Resize POV and camera views" aria-orientation="vertical"
      aria-valuemin={MIN_POV_RATIO * 100} aria-valuemax={MAX_POV_RATIO * 100} aria-valuenow={povPercent}
      aria-valuetext={`${povPercent}% POV, ${Math.round((100 - povPercent) * 10) / 10}% camera`}
      aria-disabled={disabled || undefined} tabIndex={disabled ? -1 : 0}
      title="Drag to resize; use Left and Right arrows, or Enter to center"
      onPointerDown={event => {
        event.stopPropagation();
        if (disabled || event.button !== 0 || dragging.current !== null) return;
        event.preventDefault();
        event.currentTarget.focus();
        dragging.current = event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
        changeFromPointer(event);
      }}
      onPointerMove={event => {
        event.stopPropagation();
        if (!disabled && dragging.current === event.pointerId) changeFromPointer(event);
      }}
      onPointerUp={finishDrag} onPointerCancel={finishDrag}
      onLostPointerCapture={event => { if (dragging.current === event.pointerId) dragging.current = null; }}
      onKeyDown={resizeByKey}
      onDoubleClick={event => { event.stopPropagation(); if (!disabled) onRatioChange(.5); }}>
      <span className="pov-split-grip"><GripVertical size={16} aria-hidden="true" /></span>
    </div>
  </div>;
}
