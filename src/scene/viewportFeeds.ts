import type { ViewPane } from './splitView';

export type ViewportFeedId = 'pov' | 'editor' | 'mapping' | 'phone' | 'video' | 'workflows' | `camera:${string}`;
export interface ViewportFeedPane extends ViewPane { id: ViewportFeedId; key?: string }

/** A mapping feed gets its own screen; the POV divider shares the remaining render area. */
export function viewportFeedPanes(width: number, height: number, feeds: readonly ViewportFeedId[], povRatio = .5): ViewportFeedPane[] {
  const ids = [...new Set(feeds)], mapping = ids.includes('mapping'), views = ids.filter(id => id !== 'mapping');
  const mappingWidth = mapping ? views.length ? width * .28 : width : 0, available = width - mappingWidth;
  const firstWidth = views.length < 2 ? available : available * Math.max(.2, Math.min(.7, povRatio));
  let x = 0;
  const panes: ViewportFeedPane[] = views.map((id, index) => {
    const paneWidth = index === 0 ? firstWidth : (available - firstWidth) / (views.length - 1);
    const pane = { id, x, y: 0, width: paneWidth, height }; x += paneWidth; return pane;
  });
  if (mapping) panes.push({ id: 'mapping', x: available, y: 0, width: mappingWidth, height });
  return panes;
}

export function toggleViewportFeed(feeds: readonly ViewportFeedId[], id: ViewportFeedId): ViewportFeedId[] {
  const next = feeds.includes(id) ? feeds.filter(feed => feed !== id) : [...feeds, id];
  return next.length ? next : ['editor'];
}
