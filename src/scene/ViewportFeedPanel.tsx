import { Camera, Eye, Layers, Monitor, X } from 'lucide-react';
import type { CSSProperties } from 'react';
import { viewportFeedPanes, type ViewportFeedId } from './viewportFeeds';

export default function ViewportFeeds({ feeds, cameras, onToggle, disabled, povName, onPovTarget, characters, targetId, ratio, headings = true, povTargetLocked = false }: {
  feeds: readonly ViewportFeedId[]; cameras: { id: string; name: string }[]; onToggle: (id: ViewportFeedId) => void;
  disabled: boolean; povName: string; onPovTarget: (id: string) => void; characters: { id: string; name: string }[]; targetId: string; ratio: number; headings?: boolean; povTargetLocked?: boolean;
}) {
  const choices = [{ id: 'editor' as const, name: 'Editor', icon: Monitor }, { id: 'pov' as const, name: 'Robot POV', icon: Eye },
    ...cameras.map(camera => ({ id: `camera:${camera.id}` as ViewportFeedId, name: camera.name, icon: Camera })),
    { id: 'mapping' as const, name: 'Mapping feeds', icon: Layers }];
  return <>
    <div className="viewport-feeds-toolbar" role="group" aria-label="Viewport feeds">
      {choices.map(({ id, name, icon: Icon }) => <button type="button" key={id} aria-pressed={feeds.includes(id)} aria-label={`Toggle ${id === 'mapping' ? 'Mapping' : name} feed`} disabled={disabled || id === 'pov' && !characters.length}
        onClick={() => onToggle(id)}><Icon size={13} aria-hidden="true" />{name}</button>)}
      {feeds.includes('pov') && <select aria-label="Robot POV character" value={targetId} disabled={disabled || povTargetLocked} title={povTargetLocked ? 'Controlled by the aligned phone' : undefined} onChange={event => onPovTarget(event.target.value)}>
        {characters.map(character => <option key={character.id} value={character.id}>{character.name}</option>)}
      </select>}
    </div>
    {headings && viewportFeedPanes(1, 1, feeds, ratio).map(pane => {
      const choice = choices.find(choice => choice.id === pane.id);
      if (!choice) return null;
      return <div key={pane.id} className="viewport-feed-heading" style={{
        left: `calc(var(--editor-width, 100%) * ${pane.x} + 10px)`, width: `calc(var(--editor-width, 100%) * ${pane.width} - 20px)`,
      } as CSSProperties}>
        <span>{pane.id === 'pov' ? povName : choice.name}</span>
        <button type="button" aria-label={`Hide ${pane.id === 'mapping' ? 'Mapping' : choice.name} feed`} disabled={disabled} onClick={() => onToggle(pane.id)}><X size={13} /></button>
      </div>;
    })}
  </>;
}
