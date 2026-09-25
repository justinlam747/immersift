# Tripo rigged characters

The Objects panel can generate a textured humanoid through Tripo, check whether it is riggable, and request a Mixamo-named skeleton. Completed characters can be downloaded as GLB, added as independent humanoids, or used as the model for an existing humanoid while keeping its animation. Replacement is undoable.

## Setup and first generation

1. Create an API key in the [Tripo console](https://platform.tripo3d.ai).
2. Add `TRIPO_API_KEY=...` to the local server `.env` file. Keep it out of source control and browser environment variables.
3. Restart `npm run dev:phone` (or `npm run dev` if phone tracking is not needed).
4. Open **Objects → Generate character · Tripo**. Enter a name and a description, then choose **Generate rigged character**.
5. Wait for generation, rig checking, and rigging. The server continues processing when the panel closes. Preview the result, then add it or choose **Use for [character]** to retain that character's existing timeline.

Generation and rigging consume Tripo credits. The application does not quote a fixed price or completion time. Check the current Tripo account pricing and balance before a trial. No live result is implied by the automated tests; those use an explicitly mocked provider and a fixture derived from the bundled humanoid.

## Provider contract

- `POST https://openapi.tripo3d.ai/v3/generation/text-to-model`: `v3.1-20260211`, textured PBR, 30,000-face limit. The character prompt requests a full-body T-pose with separated limbs.
- `POST /animations/rig-check`: checks the generated task. Only `riggable: true` and `rig_type: biped` proceed.
- `POST /animations/rig`: `v1.0-20240301` (the documented humanoid model), `rig_type: biped`, `spec: mixamo`, `out_format: glb`.
- `GET /tasks/{task_id}`: polls each stage. Provider credentials remain on the server and are never attached to asset downloads.

References: [generation](https://developers.tripo3d.ai/en/docs/generation-text-to-model/standard), [rig check](https://developers.tripo3d.ai/en/docs/animations-rig-check), [rigging](https://developers.tripo3d.ai/en/docs/animations-rig), [task status](https://developers.tripo3d.ai/en/docs/task-query).

## Persistence and recovery

`POST /api/character-jobs` accepts `{id, projectId, name, prompt}`. `GET /api/character-jobs?projectId=...` lists a project's requests; `GET /api/character-jobs/:id` returns a single request. The same request ID and inputs return the existing job. Reusing an ID with changed inputs returns a conflict. `POST /api/character-jobs/:id/resume` resumes a recoverable polling/download failure using saved task IDs, without repeating completed paid steps.

The client saves the exact request before sending it. If the response is lost, **Recover character request** sends the same ID. Stage task IDs and progress are stored in `data/studio/character-jobs`. On server restart, known task IDs resume polling. Temporary polling/download failures offer **Resume character request**. A crash or lost response between provider submission and task-ID persistence is ambiguous: the app flags it and does not automatically submit again. Check the Tripo console before starting another generation. A completed rig is downloaded and stored locally as a `character` asset, so project reloads do not depend on expiring provider URLs.

## Character compatibility

The loader accepts a self-contained GLB up to 50 MB with the expected humanoid joints and skin attributes. It maps Mixamo names (including common `mixamorig` prefixes) to the editor's 17 controls while preserving the full skeleton and original materials. The complete character is oriented using its body frame, then its neutral limb directions are aligned with the bundled mannequin before recording joint adapters. Each character owns its decoded resources; previews, scene capture, thumbnails and saved objects use the same model asset.

Motion remains the application's existing joint rotation and root-motion data. Different body proportions can still produce foot sliding, ground penetration or imperfect hand contact; the first real Tripo result must be inspected in motion. This does not add facial animation, finger controls, clothing simulation, quadruped animation, or arbitrary skeleton support. Tripo's generated texture layout is different from the mannequin's; use the character's original materials or a texture authored for that character.
