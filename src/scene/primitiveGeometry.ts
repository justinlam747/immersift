import { BoxGeometry, ConeGeometry, CylinderGeometry, SphereGeometry, type BufferGeometry } from 'three';
import type { PropGeometry } from '../core/propGeometry';

type Shape = PropGeometry['parts'][number]['shape'];
// A pool belongs to one owned scene/renderer. Sharing across preview/export
// contexts would retain their renderer-specific geometry disposal listeners.
export function createPrimitiveGeometryPool() {
  const shared = new Map<string, { geometry: BufferGeometry; users: number }>();
  return { acquire(shape: Shape, lowPoly: boolean, deformable: boolean) {
    const key = `${shape}:${lowPoly}`;
    const create = () => shape === 'box' ? new BoxGeometry(1, 1, 1)
      : shape === 'sphere' ? new SphereGeometry(.5, deformable ? 32 : lowPoly ? 6 : 24, deformable ? 24 : lowPoly ? 4 : 16)
      : shape === 'cone' ? new ConeGeometry(.5, 1, lowPoly ? 8 : 24)
      : new CylinderGeometry(.5, .5, 1, lowPoly ? 8 : 24);
    // Deformation writes vertex positions, so squishy props must own their data.
    const entry = deformable ? { geometry: create(), users: 0 } : shared.get(key) ?? { geometry: create(), users: 0 };
    if (!deformable) shared.set(key, entry);
    entry.users++;
    let released = false;
    return { geometry: entry.geometry, release() {
      if (released) return;
      released = true;
      if (--entry.users === 0) { if (!deformable) shared.delete(key); entry.geometry.dispose(); }
    } };
  } };
}
