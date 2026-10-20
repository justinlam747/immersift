import { useEffect, useId, useRef, useState } from 'react';
import { Activity, X } from 'lucide-react';
import type { MotionApplyScope } from '../core/store';

export default function MotionReplacementDialog({ scope, returnFocus, onDecision }: { scope: MotionApplyScope; returnFocus: HTMLElement | null; onDecision: (replace: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null), cancel = useRef<HTMLButtonElement>(null), titleId = useId(), descriptionId = useId();
  const [pending, setPending] = useState(false);
  function decide(replace: boolean) { if (!pending) { setPending(true); onDecision(replace); } }
  useEffect(() => {
    const element = dialog.current!, previous = returnFocus ?? document.activeElement as HTMLElement | null;
    element.showModal(); cancel.current?.focus();
    return () => {
      element.close();
      // React Flow enables node actions in a follow-up commit after the alert closes.
      requestAnimationFrame(() => { if (previous?.isConnected) previous.focus(); });
    };
  }, [returnFocus]);
  return <dialog ref={dialog} className="modal project-dialog" role="alertdialog" aria-labelledby={titleId} aria-describedby={descriptionId} onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); decide(false); }}>
    <button type="button" className="modal-close icon-button" aria-label="Close replacement alert" disabled={pending} onClick={() => decide(false)}><X size={20} /></button>
    <span className="modal-symbol"><Activity size={23} aria-hidden="true" /></span>
    <h2 id={titleId}>Replace current motion?</h2>
    <p id={descriptionId}>This will replace the selected humanoid’s animation {scope === 'shot' ? 'in this shot' : 'across the whole scene'}. You can undo this change.</p>
    <div className="dialog-actions"><button ref={cancel} type="button" className="button secondary" disabled={pending} onClick={() => decide(false)}>Cancel</button><button type="button" className="button primary" disabled={pending} onClick={() => decide(true)}>{pending ? 'Replacing…' : 'Replace motion'}</button></div>
  </dialog>;
}
