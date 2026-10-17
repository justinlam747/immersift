import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Plus, X } from 'lucide-react';
import { WORKFLOW_NODE_LABELS, type WorkflowNodeType } from '../core/workflow';

const groups = [
  { label: 'Scene', types: ['reference', 'object', 'character'] },
  { label: 'Motion', types: ['text-to-motion', 'video-to-motion'] },
  { label: 'Video', types: ['reference-render', 'ai-generation'] },
  { label: 'Output', types: ['video-output', 'output'] },
] as const satisfies readonly { label: string; types: readonly WorkflowNodeType[] }[];

export default function WorkflowNodeCategories({ disabled, onAdd, recording }: {
  disabled: boolean; onAdd: (type: WorkflowNodeType) => void; recording: ReactNode;
}) {
  const [active, setActive] = useState<string>();
  const [placement, setPlacement] = useState({ left: 0, top: 0, inline: false });
  const categories = useRef<HTMLDivElement>(null), flyout = useRef<HTMLElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), focusNext = useRef(false);
  const id = useId(), group = groups.find(group => group.label === active);
  const host = categories.current?.closest<HTMLElement>('.workflow-context-menu');
  function space() {
    const root = categories.current!.closest<HTMLElement>('.workflow-context-menu')!;
    const bounds = root.parentElement!.getBoundingClientRect(), menu = root.getBoundingClientRect();
    return { bounds, menu, right: menu.right + 264 <= bounds.right - 8, left: menu.left - 264 >= bounds.left + 8 };
  }
  const trigger = () => categories.current?.querySelector<HTMLButtonElement>(`button[data-category="${active}"]`);
  const cancelClose = () => clearTimeout(closeTimer.current);
  const focusAction = () => flyout.current?.querySelector<HTMLElement>('.workflow-flyout-actions :is(button, input):not(:disabled)')?.focus();
  function close() { const button = trigger(); cancelClose(); setActive(undefined); requestAnimationFrame(() => button?.focus()); }
  function open(label: string, focus = false) {
    cancelClose(); focusNext.current = focus; setActive(label);
    if (focus && label === active) { focusAction(); focusNext.current = false; }
  }
  function leave(event: PointerEvent) {
    if (event.pointerType === 'touch') return;
    const next = event.relatedTarget;
    if (next instanceof Node && (categories.current?.contains(next) || flyout.current?.contains(next))) return;
    cancelClose(); closeTimer.current = setTimeout(() => setActive(undefined), 180);
  }
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  useLayoutEffect(() => {
    if (!active || !host || !flyout.current) return;
    function align() {
      const { bounds, menu, right, left } = space();
      const row = trigger()?.getBoundingClientRect(), popup = flyout.current!.getBoundingClientRect();
      if (!row) return;
      const inline = !right && !left;
      setPlacement({ inline, left: right ? menu.width + 4 : -264,
        top: Math.max(bounds.top + 8, Math.min(row.top, bounds.bottom - 8 - popup.height)) - menu.top });
    }
    align();
    if (focusNext.current) {
      focusAction();
      focusNext.current = false;
    }
    const observer = new ResizeObserver(align);
    observer.observe(host.parentElement!); observer.observe(flyout.current);
    const content = host.querySelector('.workflow-menu-content');
    const hide = () => setActive(undefined);
    content?.addEventListener('scroll', hide);
    return () => { observer.disconnect(); content?.removeEventListener('scroll', hide); };
  }, [active, host]);
  function categoryKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === 'ArrowRight') { event.preventDefault(); open(groups[index].label, true); }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? groups.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + groups.length) % groups.length;
    categories.current?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
  }
  function flyoutKey(event: KeyboardEvent) {
    const input = event.target instanceof HTMLInputElement;
    if (event.key === 'Escape' || event.key === 'ArrowLeft' && !input) {
      event.preventDefault(); event.stopPropagation(); close(); return;
    }
    if (input || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const options = [...flyout.current!.querySelectorAll<HTMLButtonElement>('.workflow-flyout-actions button:not(:disabled)')];
    const index = options.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
    options[next]?.focus();
  }
  return <div ref={categories} className="workflow-node-choices" role="group" aria-label="Node categories" onPointerLeave={leave}>
    {groups.map((group, index) => <button key={group.label} type="button" className="workflow-category" data-category={group.label}
      aria-expanded={active === group.label} aria-controls={active === group.label ? id : undefined}
      onPointerEnter={event => { if (event.pointerType === 'mouse') { const { right, left } = space(); if (right || left) open(group.label); } }}
      onFocus={() => { if (active) open(group.label); }} onClick={event => open(group.label, event.detail === 0)} onKeyDown={event => categoryKey(event, index)}>
      <span>{group.label}</span><ChevronRight size={15} />
    </button>)}
    {group && host && createPortal(<section ref={flyout} id={id} className={`workflow-node-flyout${placement.inline ? ' is-inline' : ''}`} aria-label={`${group.label} nodes`}
      style={placement.inline ? undefined : { left: placement.left, top: placement.top }} onPointerEnter={cancelClose} onPointerLeave={leave} onKeyDown={flyoutKey}>
      <header>{placement.inline ? <button type="button" className="workflow-flyout-back" aria-label="Back to node categories" onClick={close}><ChevronLeft size={15} />{group.label}</button>
        : <><h3>{group.label}</h3><button type="button" className="icon-button" aria-label={`Close ${group.label} nodes`} onClick={close}><X size={15} /></button></>}</header>
      <div className="workflow-flyout-actions">
        {group.label === 'Motion' && recording}
        {group.types.map(type => <button type="button" key={type} className="button secondary" disabled={disabled} onClick={() => onAdd(type)}><Plus size={14} />{WORKFLOW_NODE_LABELS[type]}</button>)}
      </div>
    </section>, host)}
  </div>;
}
