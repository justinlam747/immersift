import { useEffect, useRef, useState, type TextareaHTMLAttributes } from 'react';

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'defaultValue' | 'onChange'> & {
  value: string;
  onCommit: (value: string) => void;
};

/** Keep native text editing independent of React Flow's effect-driven node store. */
export default function WorkflowPromptInput({ value, onCommit, ...props }: Props) {
  const [draft, setDraft] = useState(value);
  const composing = useRef(false), pending = useRef<string | undefined>(undefined);
  const awaiting = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), commit = useRef(onCommit);
  commit.current = onCommit;
  function flush() {
    clearTimeout(timer.current);
    const text = pending.current;
    pending.current = undefined;
    if (text !== undefined) {
      awaiting.current = [...awaiting.current.slice(-15), text];
      commit.current(text);
    }
  }
  function edit(text: string) {
    setDraft(text); pending.current = text; clearTimeout(timer.current);
    if (!composing.current) timer.current = setTimeout(flush, 250);
  }
  useEffect(() => {
    // A delayed graph echo can acknowledge older text after typing has resumed.
    // Only external changes should replace the local draft.
    const acknowledged = awaiting.current.lastIndexOf(value);
    if (acknowledged >= 0) awaiting.current.splice(0, acknowledged + 1);
    else if (pending.current === undefined) setDraft(value);
  }, [value]);
  useEffect(() => () => { flush(); }, []);
  return <textarea {...props} value={draft} onChange={event => edit(event.target.value)} onBlur={flush} onCompositionStart={() => { composing.current = true; clearTimeout(timer.current); }} onCompositionEnd={event => { composing.current = false; edit(event.currentTarget.value); }} />;
}
