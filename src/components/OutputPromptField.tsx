import { useEffect, useRef, useState, type ReactNode } from 'react';
import { LoaderCircle, Sparkles } from 'lucide-react';
import { api } from '../core/api';
import type { PromptTarget } from '../core/outputPrompts';
import { studio, useStudioFields } from '../core/store';
import ProgressStatus from './ProgressStatus';
import './prompt-design.css';

export default function OutputPromptField({ target, title, value, onChange, configured, disabled, optimizeDisabled = false, context = '', children, onBusyChange }: {
  target: PromptTarget; title: ReactNode; value: string; onChange: (value: string) => void;
  configured: boolean; disabled: boolean; optimizeDisabled?: boolean; context?: string; children?: ReactNode; onBusyChange?: (busy: boolean) => void;
}) {
  const s = useStudioFields('project'), [optimizedPrompt, setOptimizedPrompt] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const original = useRef('');
  const name = target === 'video' ? 'video direction' : 'visual baseline';
  const optimizeLabel = `${optimizedPrompt ? 'Reoptimize' : 'Optimize'} ${name} prompt`;
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false); }, [busy, onBusyChange]);
  useEffect(() => {
    request.current?.abort(); request.current = null; setBusy(false); setOptimizedPrompt(''); setError('');
    return () => { request.current?.abort(); request.current = null; };
  }, [s.project.id, s.project.generation?.guideAssetId]);
  async function optimize() {
    if (disabled || optimizeDisabled || !configured || request.current) return;
    const reoptimize = !!optimizedPrompt;
    const prompt = reoptimize ? original.current : (value.trim() || context.trim());
    if (!prompt) return;
    original.current = prompt;
    const controller = new AbortController(); request.current = controller; setBusy(true); setError('');
    try {
      const result = await api.refinePrompt(studio.get().project, target, prompt, reoptimize ? value : undefined, controller.signal);
      if (!controller.signal.aborted) { onChange(result.prompt); setOptimizedPrompt(result.prompt); }
    } catch (cause) { if (!controller.signal.aborted) setError((cause as Error).message); }
    finally { if (request.current === controller) { request.current = null; setBusy(false); } }
  }
  return <div className="output-prompt-field">
    <div className="output-section-title"><div>{title}</div><button className="output-prompt-optimize prompt-icon-action" aria-label={optimizeLabel} title={busy ? 'Optimizing prompt…' : optimizeLabel} aria-busy={busy} disabled={disabled || optimizeDisabled || busy || !configured || !(value.trim() || context.trim())} onClick={() => void optimize()}>{busy ? <LoaderCircle size={16} className="prompt-action-spinner" aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}</button></div>
    {children}
    <label className="sr-only" htmlFor={`output-${target}-prompt`}>{target === 'video' ? 'Video instructions' : 'Image prompt'}</label>
    <div className="output-prompt-input">
      <textarea id={`output-${target}-prompt`} rows={7} maxLength={4000} value={value} disabled={disabled || busy} onChange={event => onChange(event.target.value)} placeholder={target === 'video' ? 'Describe the video and visual style you have in mind…' : 'Describe a character, setting or style…'} />
    </div>
    {!configured && <p className="output-note">Connect Gemini on the server to optimize prompts.</p>}
    {busy && <ProgressStatus label="Optimizing direction…" />}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </div>;
}
