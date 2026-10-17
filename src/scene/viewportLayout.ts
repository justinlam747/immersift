import type { ViewportFeedId, ViewportFeedPane } from './viewportFeeds';
export type ViewLayout = { kind: 'view'; key: string; view: ViewportFeedId } | { kind: 'split'; key: string; axis: 'x' | 'y'; ratio: number; first: ViewLayout; second: ViewLayout };
export interface LayoutPane extends ViewportFeedPane { key: string }
export interface LayoutDivider { key: string; axis: 'x' | 'y'; ratio: number; x: number; y: number; width: number; height: number }
export function layoutGeometry(root: ViewLayout, width = 1, height = 1) {
  const panes: LayoutPane[] = [], dividers: LayoutDivider[] = [];
  function visit(node: ViewLayout, x: number, y: number, w: number, h: number) {
    if (node.kind === 'view') { panes.push({ key: node.key, id: node.view, x, y, width: w, height: h }); return; }
    const ratio = Math.max(.2, Math.min(.8, node.ratio));
    dividers.push({ key: node.key, axis: node.axis, ratio, x, y, width: w, height: h });
    if (node.axis === 'x') { visit(node.first, x, y, w * ratio, h); visit(node.second, x + w * ratio, y, w * (1 - ratio), h); }
    else { visit(node.first, x, y, w, h * ratio); visit(node.second, x, y + h * ratio, w, h * (1 - ratio)); }
  }
  visit(root, 0, 0, width, height); return { panes, dividers };
}
export function updateLayout(root: ViewLayout, key: string, change: (node: ViewLayout) => ViewLayout): ViewLayout {
  if (root.key === key) return change(root);
  return root.kind === 'view' ? root : { ...root, first: updateLayout(root.first, key, change), second: updateLayout(root.second, key, change) };
}
export function splitLayout(root: ViewLayout, key: string, axis: 'x' | 'y', ratio: number, newKey: string): ViewLayout {
  if (layoutGeometry(root).panes.length >= 8) return root;
  return updateLayout(root, key, node => node.kind === 'split' ? node : { kind: 'split', key: `split-${newKey}`, axis, ratio: Math.max(.2, Math.min(.8, ratio)), first: node, second: { kind: 'view', key: newKey, view: node.view } });
}
export function closeLayout(root: ViewLayout, key: string): ViewLayout {
  if (root.kind === 'view') return root;
  if (root.first.key === key && root.first.kind === 'view') return root.second;
  if (root.second.key === key && root.second.kind === 'view') return root.first;
  return { ...root, first: closeLayout(root.first, key), second: closeLayout(root.second, key) };
}
export function layoutFromFeeds(feeds: readonly ViewportFeedId[]): ViewLayout {
  const views = feeds.length ? feeds : ['editor' as const];
  return views.slice(1).reduce<ViewLayout>((first, view, index) => ({ kind: 'split', key: `initial-split-${index}`, axis: 'x', ratio: (index + 1) / (index + 2), first, second: { kind: 'view', key: `initial-${index + 1}`, view } }), { kind: 'view', key: 'initial-0', view: views[0] });
}
