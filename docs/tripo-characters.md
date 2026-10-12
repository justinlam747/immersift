# Tripo H3.1 + Meshy rigged characters

The Objects panel can generate a textured humanoid with Tripo H3.1, optimize it with texture-preserving Tripo retopology targeting 15,000 triangles, then pass the optimized GLB to Meshy for humanoid rigging through fal. Completed characters can be downloaded as GLB, added as independent humanoids, or used as the model for an existing humanoid while keeping its animation. Replacement is undoable.

## Setup and first generation

1. Use an API key from your [fal account](https://fal.ai/dashboard/keys). Also get a separate Tripo API key from the [Tripo developer console](https://platform.tripo3d.ai/). No Meshy key is required.
2. Add `FAL_KEY=...` and `TRIPO_API_KEY=...` to the local server `.env` file. Keep it out of source control and browser environment variables.
3. Restart `npm run dev:phone` (or `npm run dev` if phone tracking is not needed).
4. Open **Objects → Generate character** from the section dropdown. Enter a name and a description, then choose **Generate rigged character**.
5. Wait for generation, optimization and rigging. The server continues processing when the panel closes. Preview the result, then add it or choose **Use for [character]** to retain that character's existing timeline.

Generation and rigging consume fal credits; optimization consumes separate Tripo API credits. Both keys must be configured before a new request can start. The application does not quote a fixed price or completion time. Check the current fal and Tripo pricing and balances before a trial. No live result is implied by the automated tests; those use an explicitly mocked provider and a fixture derived from the bundled humanoid.

## Provider contract

- fal queue model `tripo3d/h3.1/text-to-3d`: textured PBR, 30,000-face limit, standard geometry/textures, triangular GLB. The prompt requests a full-body T-pose with separated limbs.
- Optimization uses `POST https://openapi.tripo3d.ai/v3/mesh/decimate` with the generated GLB URL, `model: v2.0`, `face_limit: 15000`, `quad: false`, and `bake: true`. Poll `GET /v3/tasks/{task_id}`; only its successful optimized GLB proceeds to rigging. The target is a provider request, not a guaranteed measured polygon count.
- Before rigging, validate the optimized static GLB, rotate Tripo's X-forward export to Meshy's required +Z forward direction, upload the corrected file to fal storage, and persist its URL.
- fal queue model `fal-ai/meshy/rigging`: the corrected GLB URL, `height_meters: 1.7`, `enable_animation: false`. There is no separate rig-check stage. Meshy rejects unsuitable input.
- The loader uses `rigged_character_glb`, not walking/running or preset animation outputs. Meshy uses `Spine02 -> Spine01 -> Spine` for its lower-to-upper spine; the importer renames that chain to the editor's expected `Spine -> Spine1 -> Spine2` without changing its hierarchy or bind data. Meshy can embed a default clip in the rigged file even with optional animation disabled; the importer removes that clip while preserving bind transforms, skin weights, textures and binary data. Existing editor motion remains authoritative.
- Each stage persists its provider request ID and uses queue status/result APIs. Paid submissions use a single HTTP request because the SDK overrides client retry settings for queue submissions. Credentials remain on the server and are never attached to asset downloads.

References: [Tripo H3.1 generation](https://fal.ai/models/tripo3d/h3.1/text-to-3d/api), [Tripo retopology](https://developers.tripo3d.ai/en/docs/mesh-decimate), [Meshy rigging](https://fal.ai/models/fal-ai/meshy/rigging/api), [Meshy input orientation requirement](https://docs.meshy.ai/en/api/rigging), [Tripo export orientation](https://developers.tripo3d.ai/en/docs/models-convert).

## Persistence and recovery

`POST /api/character-jobs` accepts `{id, projectId, name, prompt}`. `GET /api/character-jobs?projectId=...` lists a project's requests; `GET /api/character-jobs/:id` returns a single request. The same request ID and inputs return the existing job. Reusing an ID with changed inputs returns a conflict. `POST /api/character-jobs/:id/resume` resumes a recoverable polling/download failure using saved task IDs, without repeating completed paid steps.

The client saves the exact request before sending it. If the response is lost, **Recover character request** sends the same ID. Stage request IDs, the original generated, optimized and orientation-corrected model URLs, and status are stored in `data/studio/character-jobs`. On server restart, known task IDs resume polling. Existing fal jobs finish their original generation/rigging pipeline without adding a paid optimization stage. Completed characters and environments are unchanged; this step applies to newly generated characters. Original generated URLs are retained for recovery, but are not archived locally and may expire. Temporary preparation/upload/polling/download failures offer **Resume character request**. A crash or lost response between provider submission and task-ID persistence is ambiguous: the app flags it and does not automatically submit again. Check fal request history and Tripo task history before starting another generation. A completed rig is downloaded and stored locally as a `character` asset, so project reloads do not depend on expiring provider URLs.

Old unfinished requests from the direct Tripo integration are marked as legacy and cannot resume through fal. Their IDs remain visible for checking in the Tripo console; already downloaded characters and scenes keep working. New jobs carry the `fal-tripo-h3.1-optimize-meshy` pipeline identifier to prevent cross-provider recovery.

## Character compatibility

The loader accepts a self-contained GLB up to 50 MB with the expected humanoid joints and skin attributes. It maps Mixamo names (including common `mixamorig` prefixes and provider spine-name normalization) to the editor's 17 controls while preserving the full skeleton and original materials. The complete character is oriented using its body frame, then its neutral limb directions are aligned with the bundled mannequin before recording joint adapters. Each character owns its decoded resources; previews, scene capture, thumbnails and saved objects use the same model asset.

Motion remains the application's existing joint rotation and root-motion data. Different body proportions can still produce foot sliding, ground penetration or imperfect hand contact; generated results should be inspected in motion. This does not add facial animation, finger controls, clothing simulation, quadruped animation, or arbitrary skeleton support. Tripo's generated texture layout is different from the mannequin's; use the character's original materials or a texture authored for that character.

## Live validation

On 2026-09-25, a real Tripo H3.1 generation and Meshy rigging result produced a 24-joint, approximately 4.8 MB character. The first uncorrected orientation produced an invalid rig and was rejected; the mesh was reused for a corrected rigging request. The accepted character was checked in the editor for joint edits, existing animation, scene reload, thumbnail/Director capture and guide-video export. It is saved locally in **Tripo + Meshy live trial**. Automated tests remain provider-mocked; the live trial is separate evidence for this specific result.
