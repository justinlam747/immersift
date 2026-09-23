"""Add a body texture atlas without changing the mannequin's triangles or rig.

Run after prepare-humanoid.mjs. Requires numpy and xatlas==0.0.11 (build tools only).
"""
import json
import struct
from pathlib import Path

import numpy as np
import xatlas

path = Path(__file__).resolve().parents[1] / 'public/models/humanoid.glb'
source = path.read_bytes()
json_length = struct.unpack_from('<I', source, 12)[0]
document = json.loads(source[20:20 + json_length])
binary = bytearray(source[28 + json_length:])
types = {5121: '<u1', 5123: '<u2', 5125: '<u4', 5126: '<f4'}
components = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}


def read(index):
    accessor = document['accessors'][index]
    view = document['bufferViews'][accessor['bufferView']]
    dtype = np.dtype(types[accessor['componentType']])
    count = components[accessor['type']]
    offset = view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
    stride = view.get('byteStride', count * dtype.itemsize)
    return np.ndarray((accessor['count'], count), dtype, binary, offset,
                      (stride, dtype.itemsize)).copy()


def append(values, component_type, kind, metadata=None):
    data = np.ascontiguousarray(values, dtype=types[component_type]).tobytes()
    offset = len(binary)
    binary.extend(data)
    binary.extend(bytes((-len(binary)) % 4))
    view = len(document['bufferViews'])
    document['bufferViews'].append({'buffer': 0, 'byteOffset': offset, 'byteLength': len(data)})
    accessor = {key: value for key, value in (metadata or {}).items()
                if key not in ('bufferView', 'byteOffset', 'count')}
    accessor.update(bufferView=view, componentType=component_type, type=kind, count=len(values))
    document['accessors'].append(accessor)
    return len(document['accessors']) - 1


edges = set()
for mesh in document['meshes']:
    for primitive in mesh['primitives']:
        if document['materials'][primitive['material']]['name'] != 'M_Main':
            continue
        attributes = primitive['attributes']
        positions, indices = read(attributes['POSITION']), read(primitive['indices']).reshape(-1, 3)
        atlas = xatlas.Atlas()
        atlas.add_mesh(positions, indices, read(attributes['NORMAL']))
        pack = xatlas.PackOptions()
        pack.resolution, pack.padding = 2048, 8
        atlas.generate(pack_options=pack)
        mapping, triangles, uv = atlas[0]
        # Duplicated seam vertices retain every original normal, joint and weight.
        assert np.array_equal(positions[indices], positions[mapping][triangles])
        for name, index in list(attributes.items()):
            if name == 'TEXCOORD_0':
                continue
            accessor = document['accessors'][index]
            attributes[name] = append(read(index)[mapping], accessor['componentType'], accessor['type'], accessor)
        attributes['TEXCOORD_0'] = append(uv, 5126, 'VEC2')
        primitive['indices'] = append(triangles.reshape(-1, 1), 5125, 'SCALAR')
        for triangle in uv[triangles]:
            points = [tuple(round(float(v) * 2048, 2) for v in point) for point in triangle]
            for a, b in zip(points, points[1:] + points[:1]):
                edges.add(tuple(sorted((a, b))))

document['buffers'] = [{'byteLength': len(binary)}]
encoded = json.dumps(document, separators=(',', ':')).encode()
encoded += b' ' * ((-len(encoded)) % 4)
output = (struct.pack('<III', 0x46546c67, 2, 28 + len(encoded) + len(binary))
          + struct.pack('<II', len(encoded), 0x4e4f534a) + encoded
          + struct.pack('<II', len(binary), 0x004e4942) + binary)
path.write_bytes(output)
lines = ' '.join(f'M {a[0]} {a[1]} L {b[0]} {b[1]}' for a, b in sorted(edges))
path.with_name('humanoid-body-uv.svg').write_text(
    '<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="2048" viewBox="0 0 2048 2048">'
    '<title>Composition mannequin body texture layout</title>'
    '<desc>Paint over this layout and export a PNG, JPEG or WebP. Joint accents use a separate color.</desc>'
    '<rect width="2048" height="2048" fill="white"/>'
    f'<path d="{lines}" fill="none" stroke="#555" stroke-width="0.6"/></svg>\n', encoding='utf-8')
print(f'Unwrapped body: {len(edges)} UV edges; skeleton and triangles preserved.')
