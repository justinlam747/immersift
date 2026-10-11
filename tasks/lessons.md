# Implementation lessons

## Reference-driven Director tasks - 2026-10-02

- Pass labeled reference assets as actual image bytes to the interpreting model and route the selected asset ID into the generation task. An ID mentioned in prose does not establish visual conditioning. Assert both Gemini's image parts and World Labs' submitted image payload, including the absence of invented text for an image-only request. See `server/providers.ts`, `server/directorReferences.ts`, and `tests/director-references.test.ts`.
- Capture reference selection at the original user turn, before asynchronous voice tool calls or WebSocket acknowledgements. Correlate typed voice requests with a client request ID, retain the actual utterance rather than a model rewrite, and test replacing attachments before the delayed tool arrives. See `src/core/directorSession.ts` and `tests/director-reference-session.test.ts`.
- Retained attachments provide context, not blanket authorization to condition every new asset or redesign a scene. Enforce plain reference-following environment scope server-side, preserve explicit modifications in the user's words, and leave separately requested text-described props unbound unless a source is explicitly selected. Test an environment reference alongside a new foreground prop. See `server/directorReferences.ts` and `tests/director-references.test.ts`.

## Composition workflow and video generation - 2026-09-19

- Persist the application job ID and instructions locally and in the saved project before submitting a paid video request. Stop when either save fails. A lost response is ambiguous: poll or explicitly retry the same ID and input; never allocate a replacement automatically. The server must persist intent before provider submission and reject reuse with different input. See `src/components/OutputPage.tsx` and `server/jobs.ts`.
- Generation metadata represents an external resource. Preserve it through same-project undo/redo, and keep a submitted request reachable from its original saved project after a project switch. Use the scene signature to mark an old guide stale without discarding the job or completed output. Async object uploads also need both project and object identity checks because humanoid IDs repeat between projects.
- Validate an AI proposal as a complete transaction against its source scene before committing any changes. Preview and application should share the same pure operation. Migration must preserve complete rotation paths, signed turns, key IDs, easing, and independent track ownership; matching endpoints alone does not prove motion survived. Regression tests compare migrated tracks and samples across the timeline.
- On Windows, atomic JSON replacement can fail while the destination is being read. Serialize reads and writes per record, then use bounded retries for transient rename errors. Preserve concurrency across different records and test simultaneous reads/replacements. The current file store assumes one server process per data directory.
- Keep verification boundaries explicit. Actual browser capture, FFmpeg conversion, saved assets, playback, and download can be exercised with mocked provider transport. Those results do not establish provider account access or live generation quality. Paid Gemini/Seedance acceptance remains pending at the user's request; no live success is claimed.
- Test asynchronous restoration by awaiting the resulting state, not just the click or network response that starts it. For concurrent uploads, choose mock responses by content or MIME type rather than call order. Keep sequential expectations only where the workflow itself requires sequencing.

No existing `CLAUDE.md` was found in the workspace or its ancestors, so no agent-rule file was created or changed. Lessons were grounded in source and tests; Git history was unavailable because this workspace has no Git repository.

## Scene camera editing - 2026-09-19

- Route every camera-view entry point through the same navigation operation, including inspector buttons, so Orbit and Camera view stay synchronized. See `src/scene/cameraNavigation.ts` and `src/scene/Viewport.tsx`.
- Reuse one key-edit operation for numeric fields, gizmos, and camera piloting. Tweaking a rotation key must preserve its incoming authored path and the outgoing path stored on the following key; test samples between endpoints so a lost arc cannot hide behind correct endpoint values. See `src/core/keyEditing.ts` and `tests/shot-camera.test.ts`.
- Keep the saved shot camera separate from the editor navigation camera. Orbiting to inspect a scene must not change the shot; preview framing and export must use the saved camera's aspect and sampled pose regardless of the active editor view. See `src/scene/shotCamera.ts` and `src/scene/Viewport.tsx`.
- When adding a selectable target outside the ordinary object collection, include it in selection validation and fallback logic for initial restoration, import, and deletion. A valid camera-only project should still expose a usable timeline after reload. See `primaryTarget` in `src/core/project.ts` and `tests/browser/shot-camera.spec.ts`.
- Verify camera export through decoded frames of the actual encoded guide, using a static scene and a moving camera while the editor remains in Orbit view. This catches an exporter that freezes the editor view despite correct animation state; mocked provider transport still permits that local export check. See `tests/browser/shot-camera.spec.ts`.

## Phone camera capture - 2026-09-19

- Keep incoming phone poses transient while framing and recording. Resample the completed take into one validated camera clip and commit it as a single undoable edit; reject the commit if the project changed during capture. This preserves existing scene motion and prevents tracking packets from flooding history or autosave. See `src/scene/phoneCamera.ts`, `src/core/phoneMotion.ts`, and `studio.recordCameraTake` in `src/core/store.ts`.
- Require increasing frame sequence numbers and monotonic capture timestamps, and treat tracking loss or a material packet gap as a take boundary. Save the usable portion, clear the alignment, and require a new starting pose rather than joining motion across a tracking reset. Test stale packets, gaps, and limited tracking separately. See `src/core/phoneProtocol.ts`, `src/scene/phoneCamera.ts`, and the phone motion and browser tests.
- When leaving the page can create a final project edit, flush persistence after that edit. An earlier pagehide autosave listener may have already saved the pre-recording project, and its debounce cannot be trusted to run afterward. Verify the stored project immediately after pagehide and again after reload. See `stopTake` in `src/scene/phoneCamera.ts` and `tests/browser/phone-camera.spec.ts`.
- Use synthetic poses over the real WebSocket/SSE transport to verify pairing, returned previews, recording, undo, and restoration on Windows, while keeping native acceptance separate. Passing those tests does not validate Xcode compilation, ARKit tracking accuracy, device orientation, or physical movement; document the remaining Mac/iPhone checks explicitly. See `tests/phone-relay.test.ts`, `tests/browser/phone-camera.spec.ts`, and `docs/phone-camera.md`.

## Editor toolbar relocation - 2026-09-19

- Before deleting CSS associated with a removed component, search all class consumers. Removing the bottom dock also removed `.saved-dot`, which `PhoneCameraPanel` still uses for tracking readiness; retain shared styles beside their remaining consumer.
- Moving a toolbar changes the usable space for adjacent floating controls. Check their hit areas together at narrow widths, including camera modes: shifting `.viewport-top` caused it to overlap the camera-match button. Verify clickability as well as the new toolbar's geometry. See `src/styles.css`.

## Project home and persistence - 2026-09-19

- A single browser recovery draft cannot preserve multiple projects. Save the current draft to project storage before creating, opening, or importing another scene; validate imports before mutation, and clear undo history only when the replacement is ready. Failed saves or loads must retain the current scene and history. See `src/core/projectSession.ts`, `studio.openProject` in `src/core/store.ts`, and `tests/project-session.test.ts`.
- A successful save response only confirms the submitted snapshot. If an asynchronous edit changes the same project while saving, save the newer snapshot before reporting completion or leaving the editor. Test this with an edit made while the first save is pending. See `saveCurrentProject` and `tests/project-session.test.ts`.
- Verify saved-project loading in a fresh browser context without local storage, separately from draft recovery after reload. A reload alone can pass by restoring the recovery draft even when server persistence is broken. Also distinguish an actual restored draft from the store's generated default scene so a fresh workspace does not show a misleading resume action. See `tests/browser/projects.spec.ts` and `studio.getDraft`.

No `CLAUDE.md` was found in the workspace or its ancestors during this review, so no agent-rule file was created or changed.

## Separate output workflow - 2026-09-19

- When export depends on the editor's transient camera and renderer, preserve that instance and its dimensions across output navigation. Make the retained editor inert and hidden, and guard its global shortcuts and interactive render work with an explicit active state. CSS hiding alone does not stop window listeners from editing the scene. See `src/App.tsx`, `src/Editor.tsx`, `src/scene/Viewport.tsx`, and `tests/browser/output.spec.ts`.
- Reuse the same prerequisite predicate for both step navigation and Continue buttons. Otherwise a clickable step heading can bypass validation such as the reference-image limit. Verify every forward entry point when a prerequisite is invalid. See `canReviewGeneration` in `src/components/OutputPage.tsx` and `tests/browser/output.spec.ts`.
- Show completed or pending output details from the saved job and guide metadata. The current editable project's duration and references can change after submission, so using them to describe an earlier result misrepresents what was generated. While regeneration preserves the previous video, display job metadata only when that job's output ID matches the preview; otherwise use a neutral saved-video label. Keep the earlier result available and explicitly identify its stale source. See `src/components/OutputPage.tsx` and `tests/browser/output.spec.ts`.
- Verify compact Output layouts with uploaded references and a generated frame pair populated at the shortest supported desktop viewport. Assert document dimensions against the requested viewport and inspect the screenshot; an empty-state fit can hide overflow caused by real content. See `tests/browser/output.spec.ts`.

## Scene priority and timeline overlay - 2026-09-19

- Keep resizable timeline overlays outside the editor's layout flow. Share the overlay height only to reposition floating controls, and remove that value when the overlay unmounts. Assert unchanged scene and camera-frame bounds after resizing, minimizing, and restoring at desktop and mobile widths. See `src/components/TimelinePanel.tsx`, `src/styles.css`, and `tests/browser/editor.spec.ts`.
- A compact timeline must still fit its fixed toolbar, ruler, footer, and at least one usable track row. Position the playhead against an inner wrapper containing all tracks, rather than the scroll viewport, so it reaches the final row after scrolling. See `.timeline-tracks` in `src/styles.css` and the timeline components.

## Project sidebar and scene previews - 2026-09-19

- Derive project thumbnails from a compact sampled scene snapshot, including the saved camera, posed joints, visible objects, and active effects. Share effect sampling with the editor so trimmed clips retain the same web progress. Automatic framing must update posed skin bounds and extend the far clipping plane for distant geometry; verify both distant content and effect visibility in rendered images. See `src/core/projectPreview.ts`, `src/core/webEffect.ts`, `src/scene/projectPreview.ts`, and the preview and browser project tests.
- A project grid should not keep one WebGL renderer per card. Render visible cards through one serialized, idle-disposed renderer and a bounded image cache keyed by project revision. Recheck the cache inside the queue so duplicate requests do not render twice, and cancel stale component updates when a card unmounts. Compute skin bounds only when automatic framing requires them. See `src/components/ProjectPreviewImage.tsx` and `src/scene/projectPreview.ts`.
- Place decorative entry, hover, and preview transitions under `prefers-reduced-motion: no-preference`. Browser checks should verify computed animation and transition behavior in both motion modes, as well as mobile overflow and the actual thumbnail images. See the home styles in `src/styles.css` and `tests/browser/projects.spec.ts`.

## Output image generation - 2026-09-19

- Distinguish a new paid request from a retry when persistence fails. A new request that never dispatched can clear its pending ID so an optional feature does not block the workflow; a retry may refer to an already accepted request and must retain its ID. Clear a dispatched ID only after a definitive rejection. See `submit` in `src/components/OutputImages.tsx`.
- Keep transient request errors separate from project-save errors. A successful status poll should remove a recovered connection warning without hiding a failed save of the completed asset. See `requestError` and `error` in `src/components/OutputImages.tsx`.
- Disable preview approval while replacing the preview. Leaving the previous checkbox active lets a user approve the old guide during capture, only for the new guide to reset that approval afterward. See `review-check` in `src/components/OutputPage.tsx` and `tests/browser/output.spec.ts`.
- Output-only reference selections should affect the paid video request fingerprint without invalidating the unchanged composition guide. Use one deduplicated reference selector for client limits and server submission, and preserve compatibility with existing fingerprints when no extra references are selected. See `videoReferences` in `src/core/proposals.ts`, `server/jobs.ts`, and `tests/image-jobs.test.ts`.

## Project deletion and action menus - 2026-09-19

- Deleting a saved project must also retire its matching recovery draft, pending autosave, and undo history after server success; otherwise a later project switch can save it back into existence. Preserve the draft on failure or when deleting a different project. Verify absence after reload and after creating another project. See `deleteSavedProject`, `studio.forgetProject`, and the project session and browser tests.
- When a confirmed action removes its own menu trigger, dialog dismissal needs a stable focus fallback. Custom menu items should stay outside the document Tab sequence; close the menu on Tab and resume navigation from its trigger. Verify keyboard navigation and focus after successful deletion, not just menu clicks. See `DropdownMenu.tsx`, `ProjectDeleteDialog.tsx`, and `tests/browser/projects.spec.ts`.

## Velocity retiming and key editing - 2026-09-19

- A normalized speed integral depends on its authored time window. Persist that window before extending the scene, and carry it through animation caching. Split clips in the time domain before velocity mapping; retain the parent's map until a split is edited, then pin that split's boundary source poses. Compare interior samples across extension, split, cache, and reload, including insertion of a collinear speed key, which should leave playback unchanged. See `src/core/velocity.ts`, `src/core/clips.ts`, and the velocity tests.
- A selected pose key's exact source time must survive scene-frame rounding and repeated edits. Resolve the selected key by ID when its mapped, snapped scene time matches the playhead, preserve selection after the edit, and use the same resolved time for both camera channels. Test repeated edits at a source frame such as `91 / 30` under nonlinear retiming; assert that values change without extra keys or shifted times. See `poseTime` in `src/core/store.ts` and `tests/velocity-store.test.ts`.
- Recompute each key-drag preview from the gesture's starting keys when collisions temporarily replace another key. Updating from the previous preview permanently loses a key crossed during the drag, even if the pointer moves past it. Test landing on an occupied time and then moving away, with both keys restored and the whole gesture represented by one undo/redo step. See `updateVelocityKey` in `src/core/store.ts` and `tests/velocity-store.test.ts`.

## Value graph and dropdown theme - 2026-09-19

- Include authored values of visible keys when computing graph bounds, alongside sampled curve values. A zero-speed envelope can hold playback at one value while other authored keys still need to remain visible and selectable. Check key bounds and selection while asserting that playback remains held. See `src/components/ValueTimeline.tsx` and `tests/browser/value-graph.spec.ts`.
- Native `base-select` popups can target keyboard events at options or their descendants. Guard editor shortcuts with ancestor-aware control detection such as `closest('input,textarea,select,option')`. Exercise the opened popup at desktop and mobile widths, checking picker styling, focus, overflow, and selection without triggering playback; selecting an option programmatically alone does not cover popup behavior. See `src/Editor.tsx` and `tests/browser/timeline-theme.spec.ts`.

## Output frame pairs and prompt refinement - 2026-09-19

- Paired generation needs separate pose and appearance inputs: anchor the last image to the actual last composition frame and use the generated first image only for identity, materials and lighting. Preserve endpoint roles in job metadata and request fingerprints; an image's role can change even when the asset list does not. See `server/imageJobs.ts`, `server/jobs.ts`, and `server/providers.ts`.
- Scope deletion tombstones to assets returned by the currently polled image job. Unrelated upload removals must neither accumulate in that set nor evict a deleted job result, which polling would otherwise restore after reload. Clear the set when replacing the request. See `removeOutputImage` in `src/core/outputImages.ts`, `src/components/OutputImages.tsx`, and the output input and browser tests.
- With content-deduplicated assets, a gallery upload can also be an object reference. Derive checkbox state and toggling from the effective video reference set, and deselect every output inclusion path without changing source objects or deleting shared bytes. See `excludeVideoReference`, `toggleReference`, and `tests/output-inputs.test.ts`.
- Keep the original short request, editable AI draft and applied prompt distinct. Regeneration should send the original request plus the previous draft, and applying a draft should be an explicit action. Invalidate pending drafts when their project or guide changes. See `src/components/OutputPromptField.tsx` and `tests/browser/output.spec.ts`.

No `CLAUDE.md` was found in the workspace or its ancestors during this review, so no agent-rule file was created or changed.

## Uploaded references across generation stages - 2026-09-19

- Keep the uploaded-image inventory separate from the provider-limited video selection. Prompt refinement and image generation must use the same full upload list, even when an upload is excluded from the video request. Persist explicit upload provenance; infer source-free gallery uploads only for older projects without that metadata, so generated results do not become new input references accidentally. See `imageGenerationReferences` in `src/core/outputImages.ts`, `server/promptRefinement.ts`, and `tests/output-inputs.test.ts`.

## Gemini Director chat and voice - 2026-09-19

- Bind spoken approval to the proposal ID and revision present when the utterance starts, and consume that utterance once. A stale-scene refresh must require a new yes; the model cannot reuse the previous transcript to approve the revised proposal. Reject conditional assent and cancelled tool calls, and recheck authorization after the decision response. See `src/core/directorSession.ts`, `server/directorLive.ts`, and `tests/browser/director.spec.ts`.
- Guard both success and failure callbacks with the request, execution, and project identities they started with. Late recovery must not replace a newer proposal, and a stale polling failure must not revoke a newer approval. Recovered executions require review rather than automatic replay; expose an explicit progress retry when polling fails. See `DirectorSession` and the delayed-response browser tests.
- Keep provider-facing JSON schemas compact when a model rejects deeply nested application constraints, but retain the complete local schema and scene validation before execution. Normalize only equivalent representations, such as a six-digit color missing its `#`; do not coerce invalid commands or numeric bounds. Verify the real provider boundary as well as mocked responses. See `server/directorSchema.ts` and `tests/director-provider.test.ts`.
- Rebase generated root motion against the scene after all preceding actions in its batch, preserving position and heading and rotating displacement by the same orientation delta. Keep completed animation assets through refreshes and partial failures so review or retry can reuse generation. Test a nonzero starting heading and an earlier placement action. See `rebaseMotion` in `src/core/director.ts`, `server/director.ts`, and the director tests.

No `CLAUDE.md` was found in the workspace or its ancestors during this review, so no agent-rule file was created or changed.

## Director placement markers - 2026-09-19

- Agent commands can change transient editor tools without changing the saved scene. Return those effects alongside the prepared project, keep proposed markers separate until approval, and skip scene-history commits and Undo controls for marker-only actions; otherwise Undo can revert an unrelated scene edit. Verify both unchanged project/history and preview cancellation. See `prepareDirectorActions`, `studio.applyDirector`, `DirectorPanel.tsx`, and the director tests.

## Deterministic Director demos and multi-character scenes - 2026-09-20

- Treat a mode toggle as configuration, not scene authoring. Enabling or disabling a deterministic demo path should preserve objects, animation, selection, and camera; route cached actions through the same validation, preview, approval, apply, and undo transaction as live agent proposals. See `studio.demo`, `demoDirectorResponse`, and `Director.turn`.
- Make cached agent commands deterministic by reserving stable object IDs and validating the complete expected state before each follow-up. Refuse incompatible or ambiguous scenes instead of partially overwriting user work, while letting unmatched requests fall back to the live provider. Carry response provenance through chat and voice so exact cached speech can suppress remote paraphrases without disabling live fallback. See `src/core/demoDirector.ts`, `src/core/directorSession.ts`, and `src/core/directorVoice.ts`.
- Multiple instances of one skinned asset need skeleton-aware cloning plus independent mutable geometry and materials. Key renderer, selection, pose sampling, helper visibility, capture readiness, and disposal by object ID, and serialize preview poses per humanoid rather than in one global map. See `src/scene/mannequin.ts`, `src/scene/Viewport.tsx`, and `src/core/projectPreview.ts`.

## Selectable video providers - 2026-09-20

- Provider selection must change prompt refinement as well as submission. Veo receives direction and images but no motion guide, so refined prompts must describe movement explicitly. Keep first/last-frame inputs distinct from appearance references when validating capabilities: reference-image mode requires 8 seconds, while 720p frame interpolation supports 4, 6, or 8. See `server/promptRefinement.ts`, `server/veo.ts`, and `src/core/videoModels.ts`.

## Independent Director microphone controls - 2026-09-20

- Keep explicit microphone mute separate from session lifetime and temporary input locks during planning or playback. Derive track enablement from both mute and lock state so finishing speech cannot undo the user's mute, and flush input without closing the connection or cancelling output. Preserve the assistant response's turn identity when new input arrives; microphone activity must not discard planning work, while approval still requires its own utterance checks. Verify an in-flight request, playback, mute/unmute, and final track release together. See `src/core/directorVoice.ts`, `src/core/directorSession.ts`, `server/directorLive.ts`, and `tests/browser/director.spec.ts`.

## Panoramic skybox imports - 2026-09-20

- Decoder success does not establish complete uploaded pixel data. Three.js HDRLoader accepts truncated HDR streams; validate raw or RLE scanline completeness and dimensions before decoding, and test truncated payloads through the actual upload endpoint. See `src/core/skybox.ts`, `server/skybox.ts`, and `tests/skybox.test.ts`.
- Recheck capture prerequisites after the final asynchronous load, including project identity and resource readiness. A scene can change while humanoids load after the skybox becomes ready; reject that capture rather than rendering mismatched resources. See `src/scene/Viewport.tsx`.
- Share the source panorama across scene consumers and let each Three.js renderer filter its own environment. Abort superseded downloads, dispose textures that finish decoding after replacement, and block captures when the requested environment is unavailable. See `src/scene/skybox.ts` and `tests/skybox-scene.test.ts`.

## Director YOLO and quiet replies - 2026-09-20

- A quiet assistant needs one reply owner per user turn across local acknowledgements and provider responses. Suppress background completion messages and mark locally spoken tool results silent at the live bridge; prompt instructions alone do not prevent duplicate replies or idle tool calls. Keep execution progress visible in application state and verify that deferred application adds no extra chat message. See `src/core/directorSession.ts`, `server/directorLive.ts`, and the Director browser and live tests.

## Generated model assets - 2026-09-22

- Extending a shared persistence schema can unintentionally expand agent capabilities. Preserve model references through saved objects and project previews, while explicitly excluding unsupported asset creation from agent-facing schemas. Verify both boundaries. See `src/core/proposals.ts`, `src/core/director.ts`, and `server/app.ts`.

## Native voice playback and automatic motion guides - 2026-09-22

- Streaming audio, transcription, and playback completion have separate timelines. A reply can finish arriving before its input transcript; buffer it with bounded size and lifetime, seal it at turn completion, and release it only for the matching user turn. Keep microphone input locked until scheduled audio drains, including across reconnects that omit turn completion. Verify audio-only replies, delayed transcripts, duplicate idle output, and the playback tail. See `server/directorLive.ts`, `src/core/directorVoice.ts`, and their tests.
- Automatic guide reuse must compare every input that affects rendered frames. Camera-less scenes also depend on transient Orbit framing, so persist a separate view signature; project scene data alone cannot establish freshness. Conversely, compare scene signatures rather than project object identity while assets load, so unrelated output metadata updates do not abort a valid capture. Verify both changed framing and concurrent metadata updates. See `src/components/OutputPage.tsx`, `src/scene/Viewport.tsx`, and `tests/browser/output.spec.ts`.

## Humanoid appearance and texture coordinates - 2026-09-22

- An existing `TEXCOORD_0` attribute does not establish that a mesh can display painted textures. The original humanoid body mapped every vertex to the same coordinate. Inspect coordinate variation and render a patterned texture before promising texture support; provide a painting template generated from the final atlas. See `scripts/unwrap-humanoid.py`, `public/models/humanoid-body-uv.svg`, and the humanoid appearance tests.
- UV unwrapping can duplicate vertices at seams without changing the surface. Apply the atlas vertex mapping to every original vertex attribute, including normals, joint indices and weights, while retaining bones and bind matrices. Verify the indexed triangle attributes against the original asset, rather than comparing raw vertex counts, and commit the mesh and its matching UV template together. See `scripts/unwrap-humanoid.py` and `public/models/SOURCE.md`.
- Reuse owned Three.js color attributes across appearance edits. Disable vertex colors on the material when leaving a colored preset, but keep the attribute attached so later edits can reuse it and geometry disposal can release its GPU buffer. Replacing or deleting the attribute on every color change can lose that cleanup path. See `src/scene/humanoidAppearance.ts` and `tests/humanoid-appearance.test.ts`.

## Tripo character generation and model replacement - 2026-09-25

- An object and asset ID pair does not identify an asynchronous load after an A-to-B-to-A replacement. Guard publication, errors and cleanup with the current load promise too. Detach gizmos before disposing a selected model, and invalidate selection caches when its replacement arrives, even though the selected object ID is unchanged. Exercise replacement with an active selection. See `src/scene/Viewport.tsx` and `tests/browser/character-generation.spec.ts`.
- Normalize an imported humanoid's whole-body orientation before aligning individual limb directions and recording joint rest frames. Matching bone names and arm directions alone can leave the torso facing sideways. Compare shoulder and limb directions for rigs with different initial headings, while preserving skin bind matrices. See `src/scene/mannequin.ts` and `tests/character-rig.test.ts`.
- Multi-stage paid generation needs recovery at each provider task, including the final download. Resume known task IDs after polling or download failures without repeating completed paid stages; distinguish these failures from an ambiguous submission whose task ID was never saved. Test simultaneous resume requests as well as restart recovery. See `server/characterJobs.ts` and `tests/character-jobs.test.ts`.

## Animation library retirement - 2026-09-25

- Retiring a shared cache requires removing every writer as well as its UI. Clear only the retired storage key on startup, preserve scene-owned animation copies, and pass generated assets directly to their consumers so generation cannot recreate the cache. Verify an existing cached key is removed across reload, unrelated storage and saved scenes survive, and newly generated motion can still be applied or dragged without restoring the key. See `src/main.tsx`, `src/components/AIPanel.tsx`, `src/core/directorSession.ts`, and the animation browser tests.

## Video model contracts and cost estimates - 2026-09-25

- Check a provider's endpoint schema before adapting example requests, especially nested inputs. LTX conditioning uses `start_frame_num`; preserving a motion guide's timing requires both `resample_fps: true` and `target_fps: 24`. Assert the full request contract, including first/last frame placement and disabled paid options, in transport-mocked tests. See `server/videoInput.ts` and `tests/providers.test.ts`.
- Estimate every billed input as well as output, then save the estimate and pricing date with the paid job before submission. Motion-guide duration contributes to Seedance charges. Show that saved estimate after reload or scene edits; legacy jobs and output-only records without a snapshot must show "Not recorded" instead of a new quote based on the current scene. See `src/core/videoModels.ts`, `server/jobs.ts`, `src/components/OutputPage.tsx`, and the API and output browser tests.

## Tripo and Meshy provider migration - 2026-09-25

- Verify retry behavior at the SDK operation that submits a paid request. The installed fal client's `queue.submit` overrides the client's zero-retry setting; use one HTTP POST and assert one transport call for both HTTP and network failures. Preserve ambiguous submissions for manual recovery rather than automatically spending again. See `server/characterProvider.ts` and `tests/character-jobs.test.ts`.
- Normalize a generated mesh's forward axis before sending it to an automatic rigger. Tripo exports +X-forward while Meshy expects +Z-forward; correcting orientation only in the editor cannot repair the resulting bad skeleton. Preserve the mesh under a rotated root, persist the prepared URL, and resume preparation failures without regenerating the paid mesh. See `server/characterModels.ts`, `server/characterJobs.ts`, and `tests/character-jobs.test.ts`.
- Adapt known provider quirks at the import boundary while retaining strict humanoid validation. Meshy can include a default clip with animation disabled and names its spine chain in reverse order; remove the clip and normalize names without reparenting bones or changing bind transforms and binary data. Verify the normalized asset across posing, thumbnails, Director capture, guide export and reload, since parsing alone does not establish usable motion. See `server/characterModels.ts`, `tests/character-jobs.test.ts`, and `docs/tripo-characters.md`.

## Video regeneration after reload - 2026-09-25

- A persisted request ID records history, not necessarily active work. Resolve busy state from authoritative request status, and keep status tracking alive independently of the visible workflow step. Test regeneration after reload with both completed and pending image requests so completed history does not block edits and active work cannot be bypassed. See `src/components/OutputImages.tsx`, `src/components/OutputPage.tsx`, and `tests/browser/output.spec.ts`.

## Compact Objects sidebar - 2026-09-25

- Give form drafts and expensive previews separate lifetimes when switching sidebar tools. Mount each generation form on first use and retain it hidden afterward, while only the active form portals its preview into the shared preview slot. Test that switching tools preserves drafts and leaves at most one preview canvas. See `src/components/ObjectsPanel.tsx`, the generation panels, and `tests/browser/objects-panel.spec.ts`.
- Project validation deep-clones object data, so an unchanged appearance object can still acquire a new identity after a name or size edit. Key preview renderer setup by the model's semantic source values and update dimensions separately. Verify that the same canvas survives name and size edits, while an appearance change replaces it. See `src/components/ObjectModelPreview.tsx` and `tests/browser/objects-panel.spec.ts`.
- Humanoid dimensions and prop dimensions have different rendering semantics: humanoids scale relative to `HUMANOID_DIMENSIONS`, while props use exact bounding-box dimensions. A shared preview must preserve that distinction before normalizing height for framing, or imported characters become distorted. See `src/components/ObjectModelPreview.tsx`.

## Timeline layout - 2026-09-25

- Adapt timeline controls to their container width: a desktop viewport can still leave a narrow timeline beside an open sidebar. Verify that combination alongside desktop and mobile layouts. See `src/styles.css` and `tests/browser/timeline-theme.spec.ts`.
- Share the display predicate between timeline rendering and automatic panel expansion. Direct manual and camera key views need the same space as clip drilldown, while later manual resizing must remain available. See `src/components/Timeline.tsx` and `src/components/TimelinePanel.tsx`.

## Director generation and imported rigs - 2026-09-25

- Cancelling an orchestrator does not stop an independently running child job from submitting its next paid stage. Persist the parent execution ID with the child and check cancellation before each new submission, including after asynchronous preparation. Preserve completed stages for an explicit resume. Verify cancellation during Tripo generation prevents the later Meshy request. See `server/characterJobs.ts`, `server/directorAssets.ts`, and `tests/director-generation.test.ts`.
- Bind asynchronous motion to the requested object's actual rig and capture its destination clip and start time before submitting. Apply against that captured target even if selection changes, rebase root motion to the target's scene transform, and reject reuse when the rig changes. Verify a non-primary imported character and a selection change during generation. See `server/motionJobs.ts`, `server/director.ts`, `src/components/AIPanel.tsx`, `tests/motion-targets.test.ts`, and `tests/browser/animation-generation.spec.ts`.
- Server-side skeleton loading must bypass material and texture decoding rather than assume a GLTF loader is independent of browser image APIs. Retargeting needs bones and geometry, so supply inert materials at the loader boundary and dispose temporary models. Test an imported rig containing an embedded texture to exercise that path. See `loadMotionRig` in `server/motionJobs.ts` and `tests/motion-targets.test.ts`.

## Director target selection - 2026-09-25

- Preserve a valid explicit target across request interpretation, including props and cameras when the text mentions a human. Apply humanoid fallback only where the action requires a rig, and bind missing or name-shaped motion targets to actual object IDs before approval. Test camera framing, prop renaming, hidden characters, and characters created earlier in the same plan. See `src/core/directorTargets.ts` and `tests/director-targets.test.ts`.
- Separate the latest unresolved request from a previous completed execution. A clarification response must clear obsolete completed proposal/execution state so target selection and replanning remain available; keeping the old applied state can hide those controls. Exercise two consecutive requests, with the second requiring a different target. See `src/core/directorSession.ts` and `tests/browser/director-targets.spec.ts`.

## Gemini Director schema compatibility - 2026-09-25

- A successful plain-text model probe does not validate the application's structured-output request. Isolate schema changes against the same full request: Director's nested numeric `prefixItems` tuples produced HTTP 400, while fixed-length numeric arrays succeeded. Adapt those vectors at the provider boundary and retain strict local tuple, coordinate and floor-placement validation. Assert both the transmitted schema and rejected invalid commands; distinguish malformed-request errors from access, quota and availability failures. See `server/directorSchema.ts`, `server/providers.ts`, and `tests/director-provider.test.ts`.

## Gaussian filming sets - 2026-09-30

- Spark's GPU state belongs to a specific WebGL renderer. Give editor, thumbnail and capture renderers separate Spark instances, prepare each capture before reading pixels, and wait for asynchronous sorting/readback before disposing its render targets. Verify rendered pixels in the actual capture paths, not just successful SPZ loading. See `src/scene/environment.ts` and `tests/browser/environments.spec.ts`.
- A refreshed Director execution can report `ready` while retaining only some generated assets. Check every generation action's required output before offering application or automatic approval; an environment result does not establish that its accompanying props are complete. See `directorAssetsReady` in `src/core/director.ts` and `tests/environments.test.ts`.
- Checkpoint each downloaded world asset immediately. If a later collider or thumbnail download fails, retry from the persisted asset IDs so the successful SPZ download and paid world operation are reused. Test a failure after the splat has already been saved. See `server/environments.ts` and `tests/environments.test.ts`.
- Removing animation from a reusable set must first preserve the sampled joint pose as well as object and camera transforms. Bake the template's time-zero pose into static object data before assigning fresh IDs and clearing tracks; verify it remains posed at later times in independently created shots. See `src/core/sets.ts` and `tests/environments.test.ts`.

## Gaussian preview performance - 2026-09-30

- Measure the drawing buffer on high-DPI displays before reducing splat detail. The environment editor's ratio-1 cap improved moving-camera intervals while retaining all splats and antialiasing. Scope preview quality changes to the editor renderer, and test both restoration after environment removal and decoded export dimensions. See `src/scene/Viewport.tsx`, `tests/browser/environments.spec.ts`, and `docs/experiments/splat-performance.md`.
- Separate cached downloads, decoded scene data, CPU submission time, and completed rendering when evaluating performance. Retaining compressed SPZ bytes did not remove decode or LoD construction costs, and requestAnimationFrame intervals do not measure GPU execution time. Run rendering variants serially with warmup and reversed order, then confirm the chosen setting in the real editor. See `scripts/benchmarks/` and `docs/experiments/splat-performance.md`.

## ARKit character POV - 2026-10-10

- Keep phone pose transport independent of its character or camera binding. Character gaze needs the full orientation and the rig's ancestor rotations, while floor movement needs a gravity-aligned yaw mapping; account for camera -Z versus humanoid +Z. Preserve that original movement yaw when rebasing pause or sensitivity, so looking around does not change walking axes. See `src/core/phonePov.ts`, `src/scene/phoneCamera.ts`, and `tests/phone-pov.test.ts`.
- Two cameras sharing one WebGL renderer still need separate Spark sorting state. Key that state by renderer and camera, reuse stable camera objects across capture preparation and rendering, and release every view with its renderer. Verify both views and repeated captures, rather than only loading the environment. See `src/scene/environment.ts`, `src/scene/Viewport.tsx`, and `tests/environment-views.test.ts`.
- Preserving raw animation around an inserted take requires sampled holds and interpolation even in spans containing no keys. Stop conversion at the earliest existing clip so shadowed raw keys do not revive or overlap it. Verify sparse keys, one-frame spans, and existing clips through saved-project replay. See `src/core/clips.ts` and `tests/clips.test.ts`.
- Synthetic pose tests establish transport, calibration and replay behavior, not native build success or physical tracking quality. Keep iPhone acceptance explicit for drift, backward and sideways movement while looking elsewhere, pause/recenter, interruptions and preview latency. See `docs/phone-camera.md` and `tests/browser/phone-pov.spec.ts`.

## Phone mapping and multiple scene cameras - 2026-10-10

- Give every paired phone its own relay session, controller, preview, expiry and cleanup. Renew or remove only that session, await its deletion before allocating a replacement, and revoke a late pairing response after cancellation. Keep session lifetime independent of the selected phone's form; invalidate pending calibration when the project changes. Verify renewal, disconnect and stale asynchronous work while another phone stays live. See `server/phoneRelay.ts`, `src/scene/phoneCamera.ts`, `src/components/PhoneCameraPanel.tsx`, `tests/phone-relay.test.ts`, and `tests/phone-mappings.test.ts`.
- Derive shared editor control from all aligned controllers rather than clearing a global flag when one phone stops. Permit independent live targets, reserve each target for one phone, and serialize recordings while they share the editor playhead and project snapshot. Test stopping or losing one controller without releasing another, as well as rejecting target collisions and simultaneous takes. See `src/scene/phoneCamera.ts` and `tests/phone-mappings.test.ts`.
- Extending a single-camera project must preserve the legacy main-camera identity and output framing. Pass the requested camera ID through navigation, piloting and take commits instead of inferring it from current selection. Generic Camera view can use an existing camera when every slot is occupied, while an explicit main-camera request must report capacity failure. Verify additional-camera-only projects, full capacity and secondary recordings without changing the main camera. See `src/core/project.ts`, `src/core/store.ts`, `src/scene/cameraNavigation.ts`, `src/scene/Viewport.tsx`, `tests/scene-cameras.test.ts`, and `tests/browser/phone-mapping.spec.ts`.

## Retired preset compatibility - 2026-10-10

When retiring a persisted preset, assign the schema's parsed result back into project data; validation alone discards preprocessing migrations. Normalize raw project previews that bypass full import parsing, and test both import and thumbnail paths. Keep runtime appearance normalization lightweight because it runs during viewport updates.

## Video generation timing and polling - 2026-10-10

- Persist the first observed provider completion before downloading its result, and preserve that timestamp across retrieval retries. Otherwise download failures inflate measured generation time and hide whether the delay belongs to the provider or output retrieval. See `server/jobs.ts`, `server/providers.ts`, and `tests/video-jobs.test.ts`.
- Schedule background status checks through bounded independent slots with per-job exclusion and fair rotation. Awaiting a slow job inside a globally guarded polling cycle stalls every other job; freeing one slot should let later cycles progress while that job remains pending. Verify stalled retrieval and subsequent scheduling. See `server/jobs.ts`, `server/index.ts`, and `tests/video-jobs.test.ts`.

## Editable Output sidebar and snapshot export - 2026-10-10

The Output sidebar replaces the earlier separate-page and preview-approval workflow described above.

- Capture scene data and camera synchronously at the action, then give export its own renderer, objects and appearance controllers. Sharing live instances lets later edits leak into the guide. Sample canonical timeline poses at fixed frame times, use exact encoder timestamps and bounded frame backpressure, and dispose frames and render resources on every exit. Verify decoded duration, camera motion and environment pixels while editing the live scene; exercise the realtime fallback separately. See `src/scene/guideScene.ts`, `src/scene/guideFrames.ts`, and `tests/browser/guide-export.spec.ts`.
- Merge asynchronous output fields into the latest project rather than replacing it with the export snapshot. Recheck the active project after a saved-project fetch and after each metadata save; serialize all client writes per project with bodies captured when invoked. Narrow completion updates to the matching request's result fields so newer prompts, references and image requests survive. Test held fetches and PUTs across edits and navigation. See `src/core/outputSession.ts`, `src/core/api.ts`, `tests/output-session.test.ts`, and `tests/project-save-order.test.ts`.
- Give generation and monitor preferences a lifetime independent of the visible sidebar. Persist stage boundaries and the original start time, but keep per-frame progress in memory. On reload, resume a saved submitted request and report interrupted local preparation without submitting again. Check that closing, minimizing and reopening Output preserve status and timing, and that floating controls remain clear of both the resized timeline and mobile camera controls. See `src/core/outputSession.ts`, `src/components/OutputProgress.tsx`, and `tests/browser/generation-progress.spec.ts`.
- Preparing a replacement guide is a separate operation from replacing a completed video. Preserve the previous result's guide provenance and matching recorded job through preparation and rejected replacement submissions; clear only guide-dependent baseline state. Verify repeated Prepare operations and a rejected regeneration still expose the prior result and immutable quote. See `src/core/outputSession.ts`, `src/components/OutputPage.tsx`, and `tests/output-session.test.ts`.

## Editor performance - 2026-10-10

- Tracking packet cadence and desktop render cadence are independent. Ease live display poses on every render using elapsed time and quaternion interpolation, keep smoothing state per phone and target, and preserve raw recording samples. Verify movement between packets and equal response over equal elapsed time at different refresh rates. See `src/scene/liveCameraSmoothing.ts`, `src/scene/Viewport.tsx`, and `tests/live-camera-smoothing.test.ts`.
- When a viewport sleeps between changes, asynchronous model, texture and skybox completion must wake it. Connected phone previews may still need frames before alignment. Test actual viewport draw submissions after dormancy and after delayed loads. See `src/scene/Viewport.tsx` and `tests/browser/render-scheduling.spec.ts`.
- A frame-rate cap must carry its scheduling remainder across callbacks. Restarting the interval after every frame under-renders on displays such as 75 or 144 Hz. Test multiple refresh rates and accumulated animation time. See `src/scene/frameScheduler.ts` and `tests/frame-scheduler.test.ts`.
- Scope animation indexes to one immutable project snapshot and rebuild after edits; keep the canonical sampler free of mutable global caches. Compare optimized output against canonical sampling through clip gaps, velocity windows, camera tracks and interior keyframe times. See `src/core/sceneSampler.ts` and `tests/scene-sampler.test.ts`.
- Give parallel Vite browser-test servers separate dependency caches. Sharing optimized React modules across server restarts can cause invalid hook calls in lazily loaded panels. Restart development servers after store edits before tests import the store directly, so test commands address the same module instance as the UI. See `vite.config.ts` and `playwright.config.ts`.
- Pre-optimize dependencies imported only by workers during development. Vite can discover the encoder on the first export and reload the page while it is preparing a guide. Verify the first export against a fresh dependency cache, rather than relying on warmed browser suites. See `vite.config.ts` and `src/scene/guideEncoding.worker.ts`.
- Separate sidebar code availability from component lifetime. Load panels within the editor's readiness boundary while retaining their intended mounting and cleanup behavior. Verify the first opening with subsequent script downloads blocked; a warmed cache can hide a loading fallback. See `src/Editor.tsx` and `tests/browser/sidebar-overlays.spec.ts`.

## Desktop camera alongside phone POV - 2026-10-10

- Independent targets can still share a recording snapshot and global undo transaction. Stage desktop camera poses outside the project during a phone take, preserve each camera's initial edit time, and apply them after the take saves as a separate undo step. Discard drafts when their project or target ownership changes. Verify project reference identity during capture and both undo steps afterward. See `src/scene/desktopCameraDrafts.ts`, `src/scene/Viewport.tsx`, `tests/desktop-camera-drafts.test.ts`, and `tests/browser/desktop-pov-camera.spec.ts`.
- Keep desktop view selection separate from each phone's returned preview. When both views share a renderer, capture the phone view before drawing the desktop view and monitor overlays. Compare actual transmitted preview pixels before and after desktop piloting, then compare them with the desktop main frame; state assertions alone can miss a feed rendered from the wrong camera. See `src/scene/Viewport.tsx` and `tests/browser/desktop-pov-camera.spec.ts`.
- End phone sessions at explicit disconnect, project replacement, or editor deactivation rather than sidebar unmount. The editor remains mounted on Home, so unmount cleanup alone misses that boundary; save the partial take and flush staged desktop-camera edits even when rendering is inactive. Verify closing and switching panels still receive fresh poses and previews, and leaving the editor preserves both edits. See `src/Editor.tsx`, `src/scene/Viewport.tsx`, and `tests/browser/desktop-pov-camera.spec.ts`.

## Procedural POV walking - 2026-10-10

- An additive gait must preserve the calibrated head's ancestor rotations unless gaze and eye placement are recalculated with every body pose. Apply walking to limbs while keeping hips, spine, chest and neck fixed; verify walking does not change the gaze frame or floor height. See `src/core/phoneWalk.ts` and `tests/phone-walk.test.ts`.
- Store independent joint snapshots for each incoming pose, then interpolate root, gaze and limbs together when clipping a recording endpoint. Reusing mutable joint arrays changes earlier samples and corrupts replay; verify saved frame values and sparse rotation arcs. See `src/core/phonePov.ts`, `tests/phone-pov.test.ts`, and `tests/browser/phone-pov.spec.ts`.
- Pause and sensitivity rebases must reset displacement and velocity history while preserving stride phase and the held joint pose. Otherwise repositioning the phone produces a false step or restarts the walk. Test both the immediate resumed pose and subsequent travel. See `src/core/phoneWalk.ts`, `src/scene/phoneCamera.ts`, and `tests/phone-walk.test.ts`.

## POV split view beside overlays - 2026-10-10

- Sidebars and mobile sheets cover the canvas without resizing it. Derive split panes, controls and input bounds from the visible editor area while retaining the full renderer and phone-capture dimensions. Observe overlay changes so the divider and close control remain reachable; verify open panels at desktop and mobile sizes and unchanged returned preview pixels after resizing. See `src/scene/splitView.ts`, `src/scene/Viewport.tsx`, and `tests/browser/desktop-pov-camera.spec.ts`.

## Compact phone mapping controls - 2026-10-11

- In native `base-select` controls, truncation on the select does not constrain its selected label. Give the select button a shrinkable flex area and constrain `selectedcontent` with `min-width: 0`, overflow clipping and ellipsis, while retaining the native picker arrow and ordinary-select fallback. Verify a long selected name leaves geometric space for the chevron at desktop and mobile widths; checking the panel's scroll width alone can miss text painting over the arrow. See `src/components/PhoneCameraPanel.tsx`, `src/styles.css`, and `tests/browser/phone-mapping.spec.ts`.
