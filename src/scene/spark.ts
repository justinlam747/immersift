// Ordinary scenes and their thumbnails do not need the splat renderer. Share one
// pending import across views, and allow a failed download to be retried.
let pending: Promise<typeof import('@sparkjsdev/spark')> | undefined;

export function loadSpark() {
  return pending ??= import('@sparkjsdev/spark').catch(reason => {
    pending = undefined;
    throw reason;
  });
}
