export function shallowEqual<T extends object>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  const keys = Object.keys(a) as (keyof T)[];
  return keys.length === Object.keys(b).length && keys.every(key => Object.prototype.hasOwnProperty.call(b, key) && Object.is(a[key], b[key]));
}

/** React requires stable snapshot identities, including selectors that return new objects. */
export function selectorSnapshot<S, T>(getState: () => S, select: (state: S) => T, equal: (a: T, b: T) => boolean = Object.is,
  committed: () => { value: T } | undefined = () => undefined): () => T {
  let initialized = false, previousState: S, selection: T;
  return () => {
    const state = getState();
    if (initialized && Object.is(previousState, state)) return selection;
    const next = select(state);
    const previous = initialized ? { value: selection } : committed();
    selection = previous && equal(previous.value, next) ? previous.value : next;
    previousState = state; initialized = true;
    return selection;
  };
}
