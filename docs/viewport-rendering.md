# Viewport rendering modes

Use the **Solid**, **Wireframe**, and **Rendered** buttons below the viewport toolbar.

- **Solid** shows neutral shaded surfaces without authored textures, colors or glow.
- **Wireframe** shows triangle edges without shadows or camera depth-of-field blur. The editor floor remains filled for orientation.
- **Rendered** shows the scene's authored materials, lighting, background and camera optics. This is the default.

The selected mode applies to Orbit, camera views, phone POV, camera monitors and phone previews. It stays selected through camera changes, playback and scene edits while the editor is open. It does not modify the scene document or undo history.

World Labs environments use their available mesh geometry for Solid and Wireframe. A splat environment uses its collider mesh when available; without geometry, its background stays rendered while characters and props change modes.

Director snapshots, saved project thumbnails and guide exports always use the authored rendered scene. Materials and scene settings are restored after each viewport draw, including failed draws.
