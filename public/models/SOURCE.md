# Humanoid mannequin

- Author: Quaternius
- Pack: Universal Animation Library, Standard
- License: CC0 1.0 Universal. Original notice is in LICENSE.txt.
- Creator: https://quaternius.com/packs/universalanimationlibrary.html
- Original download: https://opengameart.org/sites/default/files/universal_animation_librarystandard.zip
- Source file: Animation Library[Standard]/Godot/AnimationLibrary_Godot_Standard.glb

The bundled humanoid.glb retains the source model, normals, mesh weights, original
bones and bind matrices. The first Idle_Loop pose is baked as the static starting
pose; animation clips and their unused binary data are removed. Materials are
changed to light gray and slate blue. The body has an xatlas texture atlas;
UV seam vertices duplicate their original positions, normals, joint indices and
weights without changing triangles or the rig. Joint accents retain their own
material color. `humanoid-body-uv.svg` is the matching body painting template.

Rebuild from the source with:

```sh
node scripts/prepare-humanoid.mjs data/assets/quaternius-source.glb
python -m pip install numpy xatlas==0.0.11
python scripts/unwrap-humanoid.py
```

Python 3.12 has prebuilt xatlas wheels. These packages are asset preparation
tools only; the application needs no Python or xatlas at runtime. Run the unwrap
step once after preparing the original GLB, and commit the GLB and SVG together.

The app exposes 17 major body controls. Additional source bones, including fingers,
remain in the original rig and follow their parents. All motion during editing is
driven by the app's keyframe tracks, not an imported animation mixer.

## POV locomotion clips

`src/core/locomotionClips.json` contains `Idle_Loop`, `Walk_Loop`,
`Jog_Fwd_Loop`, and `Sprint_Loop` from Universal Animation Library Standard v3
(June 2026), downloaded from https://quaternius.itch.io/universal-animation-library.
These clips are CC0. The input is `Unreal-Godot/UAL1_Standard.glb`, the in-place
version. Planar travel comes from AR; authored pelvis weight transfer and bounce
are retained as an additive model-space hips position channel.

Rebuild the compact samples with:

```sh
npx tsx scripts/prepare-locomotion.ts path/to/UAL1_Standard.glb
```

The script retargets world orientations through the original mannequin's neutral
frames and samples at 60 Hz. Backward walking currently reverses the forward
clip; the Standard pack does not supply a dedicated backward walk.
