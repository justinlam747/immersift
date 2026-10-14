import { expect, it } from 'vitest';
import { closeLayout, layoutGeometry, splitLayout, updateLayout, type ViewLayout } from '../src/scene/viewportLayout';

it('tiles four independent panes across the entire composition and closes without holes', () => {
  let tree: ViewLayout = { kind: 'view', key: 'a', view: 'editor' };
  tree = splitLayout(tree, 'a', 'x', .5, 'b');
  tree = splitLayout(tree, 'a', 'y', .5, 'c');
  tree = splitLayout(tree, 'b', 'y', .5, 'd');
  tree = updateLayout(tree, 'c', node => node.kind === 'view' ? { ...node, view: 'pov' } : node);
  const { panes, dividers } = layoutGeometry(tree, 1200, 800);
  expect(panes).toHaveLength(4); expect(dividers).toHaveLength(3);
  expect(panes.map(pane => [pane.x, pane.y, pane.width, pane.height])).toEqual([[0, 0, 600, 400], [0, 400, 600, 400], [600, 0, 600, 400], [600, 400, 600, 400]]);
  expect(panes.find(pane => pane.key === 'c')!.id).toBe('pov');
  const merged = layoutGeometry(closeLayout(tree, 'c'), 1200, 800).panes;
  expect(merged).toHaveLength(3); expect(merged[0].height).toBe(800);
  expect(merged.reduce((area, pane) => area + pane.width * pane.height, 0)).toBe(1200 * 800);
});

it('limits divisions and clamps divider movement so every view stays usable', () => {
  let tree: ViewLayout = { kind: 'view', key: 'a', view: 'editor' };
  for (let index = 0; index < 12; index++) tree = splitLayout(tree, 'a', 'x', 2, `b-${index}`);
  expect(layoutGeometry(tree).panes).toHaveLength(8);
  expect(layoutGeometry(tree).dividers.every(divider => divider.ratio === .8)).toBe(true);
});
