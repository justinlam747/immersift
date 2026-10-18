import { useState, type ReactNode } from 'react';
import { ChevronDown, SlidersHorizontal } from 'lucide-react';

export function WorkflowNodeSettingsDisclosure({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <details className="workflow-node-settings" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><SlidersHorizontal size={14} aria-hidden="true" /><span>Settings</span><ChevronDown size={14} aria-hidden="true" /></summary>
    {open && <div className="workflow-node-settings-body">{children}</div>}
  </details>;
}

export function WorkflowEmptyPreview({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return <div className="workflow-preview-placeholder workflow-node-preview-empty">{icon}<span>{children}</span></div>;
}
