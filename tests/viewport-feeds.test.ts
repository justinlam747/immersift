import { expect, it } from 'vitest';
import { toggleViewportFeed, viewportFeedPanes } from '../src/scene/viewportFeeds';

it('gives mapping a third screen and shares all scene-camera feeds without overlaps', () => {
  const panes = viewportFeedPanes(1200, 800, ['pov', 'camera:a', 'camera:b', 'mapping'], .5);
  panes.forEach((pane, index) => expect(pane.width).toBeCloseTo([432, 216, 216, 336][index]));
  expect(panes.at(-1)!.x + panes.at(-1)!.width).toBe(1200);
  panes.slice(1).forEach((pane, index) => expect(pane.x).toBe(panes[index].x + panes[index].width));
  expect(viewportFeedPanes(900, 600, ['mapping'])[0]).toEqual({ id: 'mapping', x: 0, y: 0, width: 900, height: 600 });
});
it('supports hiding and re-enabling every screen while preserving an editor fallback', () => {
  expect(toggleViewportFeed(['pov', 'mapping'], 'pov')).toEqual(['mapping']);
  expect(toggleViewportFeed(['mapping'], 'mapping')).toEqual(['editor']);
  expect(toggleViewportFeed(['editor'], 'pov')).toEqual(['editor', 'pov']);
  expect(viewportFeedPanes(600, 400, ['pov', 'pov', 'camera:a'])).toHaveLength(2);
});
