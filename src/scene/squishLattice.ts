import { BufferGeometry, Matrix4, Vector3 } from 'three';
import type { SquishPose } from '../core/squishyBall';

const basis = (value: number) => { const t = Math.max(0, Math.min(1, (value + 1) / 2)); return [(1 - t) ** 2, 2 * t * (1 - t), t ** 2]; };

// A 3 x 3 x 3 control cage. Weights are cached in the undeformed unit volume,
// so applying or seeking a pose never feeds distorted vertices back into it.
export function createSquishLattice(geometry: BufferGeometry, toUnit: Matrix4, radius: number) {
  const positions = geometry.getAttribute('position'), normals = geometry.getAttribute('normal');
  const rest = new Float32Array(positions.count * 3), restNormals = new Float32Array(normals.count * 3);
  const unit = new Float32Array(positions.count * 3), weights = new Float32Array(positions.count * 27);
  const displacement = new Float32Array(81), fromUnit = toUnit.clone().invert(), vertex = new Vector3();
  for (let index = 0; index < positions.count; index++) {
    vertex.fromBufferAttribute(positions, index).toArray(rest, index * 3);
    vertex.fromBufferAttribute(normals, index).toArray(restNormals, index * 3);
    vertex.fromBufferAttribute(positions, index).applyMatrix4(toUnit); vertex.toArray(unit, index * 3);
    const x = basis(vertex.x), y = basis(vertex.y), z = basis(vertex.z);
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) for (let c = 0; c < 3; c++) weights[index * 27 + a * 9 + b * 3 + c] = x[a] * y[b] * z[c];
  }
  let last: SquishPose | undefined;
  const direction = new Vector3(), control = new Vector3(), tangent = new Vector3();
  return (pose: SquishPose | undefined) => {
    const amount = pose && Number.isFinite(pose.amount) ? Math.max(0, Math.min(.8, pose.amount)) : 0;
    if (pose) direction.fromArray(pose.point);
    if (!amount || !pose || !pose.point.every(Number.isFinite) || direction.lengthSq() < 1e-8) {
      if (!last) return;
      for (let index = 0; index < positions.count; index++) { positions.setXYZ(index, rest[index * 3], rest[index * 3 + 1], rest[index * 3 + 2]); normals.setXYZ(index, restNormals[index * 3], restNormals[index * 3 + 1], restNormals[index * 3 + 2]); }
      last = undefined; normals.needsUpdate = true;
    } else {
      if (last?.amount === amount && pose.point.every((value, index) => value === last!.point[index])) return;
      direction.normalize();
      const spread = Math.max(.2, Math.min(2, radius));
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) for (let c = 0; c < 3; c++) {
        control.set(a - 1, b - 1, c - 1);
        const depth = control.dot(direction) - 1;
        tangent.copy(control).addScaledVector(direction, -control.dot(direction));
        const falloff = Math.exp(-(tangent.lengthSq() + depth * depth * .5) / (spread * spread));
        control.copy(direction).multiplyScalar(-amount * falloff);
        control.addScaledVector(tangent, amount * .3 * Math.exp(-(tangent.lengthSq() + depth * depth) / 2));
        control.toArray(displacement, (a * 9 + b * 3 + c) * 3);
      }
      for (let index = 0; index < positions.count; index++) {
        vertex.fromArray(unit, index * 3);
        for (let point = 0; point < 27; point++) {
          const weight = weights[index * 27 + point];
          vertex.x += displacement[point * 3] * weight; vertex.y += displacement[point * 3 + 1] * weight; vertex.z += displacement[point * 3 + 2] * weight;
        }
        vertex.applyMatrix4(fromUnit); positions.setXYZ(index, vertex.x, vertex.y, vertex.z);
      }
      last = { point: [...pose.point], amount }; geometry.computeVertexNormals();
      // UV sphere poles contain duplicate vertices with no attached faces.
      for (let index = 0; index < normals.count; index++) if (vertex.fromBufferAttribute(normals, index).lengthSq() < 1e-8) normals.setXYZ(index, restNormals[index * 3], restNormals[index * 3 + 1], restNormals[index * 3 + 2]);
    }
    positions.needsUpdate = true; geometry.computeBoundingBox(); geometry.computeBoundingSphere();
  };
}
