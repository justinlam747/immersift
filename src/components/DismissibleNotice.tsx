import { useState } from 'react';
import { X } from 'lucide-react';

export default function DismissibleNotice({ message, className, role = 'status' }: { message: string; className: string; role?: 'status' | 'alert' }) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (dismissed === message) return null;
  return <div className={`${className} dismissible-notice`} role={role}><span>{message}</span><button type="button" className="icon-button" aria-label="Dismiss notice" onClick={() => setDismissed(message)}><X size={14} /></button></div>;
}
