import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { studio, useStudio, useStudioFields, type EditorState } from '../../../src/core/store';
import { shallowEqual } from '../../../src/core/selectorSnapshot';

export function createStoreRenderHarness() {
  const element = document.createElement('div'); document.body.append(element);
  const root = createRoot(element);
  const renders = { panel: 0, clock: 0, dynamic: 0 };
  let switchField: (field: 'mode' | 'channel') => void;
  function Panel() {
    const value = useStudioFields('project', 'playing'); renders.panel++;
    return <span data-testid="selected-project">{value.project.name}:{String(value.playing)}</span>;
  }
  function Clock() {
    const time = useStudio(state => state.time); renders.clock++;
    return <span data-testid="selected-time">{time}</span>;
  }
  function DynamicSelector() {
    const [field, setField] = useState<'mode' | 'channel'>('mode'); switchField = setField;
    const value = useStudio(state => ({ value: state[field] }), shallowEqual); renders.dynamic++;
    return <span data-testid="dynamic-selector">{value.value}</span>;
  }
  flushSync(() => root.render(<><Panel /><Clock /><DynamicSelector /></>));
  return {
    renders,
    patch: (value: Partial<EditorState>) => flushSync(() => studio.patch(value)),
    selectField: (field: 'mode' | 'channel') => flushSync(() => switchField(field)),
    dispose: () => { flushSync(() => root.unmount()); element.remove(); },
  };
}
