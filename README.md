# immersift

A browser composition editor with humanoids, multiple box props, independent animation tracks, optional Gemini suggestions, and Seedance video generation through fal. Manual editing works without API credentials. The white interface uses Manrope, with white surfaces throughout and orange accents.

## Run on Windows

Use Node.js 22 or newer:

```powershell
npm install
npm run dev
```

Open http://127.0.0.1:5173 in Chrome or Edge. This runs Vite and the Express API on port 3001. The server binds to loopback and stores files in `data/studio/`. FFmpeg is installed by `ffmpeg-static`; no separate encoder installation is needed on supported platforms.

For live AI, copy `.env.example` to `.env`, fill in `GEMINI_API_KEY` and `FAL_KEY`, then restart. These variables are server-only; never prefix credentials with `VITE_`. Models and the Seedance endpoint are configurable. Access and quota depend on your provider accounts.

```powershell
Copy-Item .env.example .env
# Edit .env locally, then restart npm run dev.
```

`npm run build` checks TypeScript and builds the browser app. `npm start` serves that build and the API on port 3001. This is a single-user local server; public hosting requires authentication and a suitable `APP_ORIGIN`.

## Compose and animate

For generated rigged humanoids, configure `FAL_KEY` and use **Objects → Generate character · Tripo + Meshy**. Tripo H3.1 generates the mesh and Meshy rigs it through fal. Download its rigged GLB, add it to the scene, or use it for an existing humanoid while keeping its animation. See [Tripo setup and recovery](docs/tripo-characters.md).

1. Start with the static mannequin. Use the **Objects**, **Scene**, and **Animate** icons at the top left. Open **Objects** to add boxes or select an object. Maximum: 32 objects. The manual add flow retains one primary humanoid; Director scenes can contain additional independently posed humanoids.
2. Click an object or body part to open its floating controls. Whole-object **Move** changes global placement; animation **Move**, **Rotate**, and **Scale** write keys on that object's track at the current time. Joint controls write local rotation keys. New objects have no motion tracks.
3. Open **Object details** to change a name or dimensions, add reference images, save an object to the library, or delete it. Saved objects retain references and size at the playhead and respawn static.
4. Open **Animate**. The timeline overlays the composition without resizing the scene. Drag the timeline's top divider to make it smaller or larger; its down-chevron minimizes it to a playback strip, and the up-chevron restores it. The focused divider also supports Up/Down arrows and Home/End. Its object selector chooses whose position, rotation, scale, and selected joint tracks appear. Drag keys to retime or delete selected keys. Press Space to play.
   Selecting **Whole character** or a scene object defaults Move to **Global position**. Dragging the gizmo or changing its position fields shifts every frame and animation block together without changing the keys. Choose **Edit position keys**, open a block, or select a timeline key to edit animation positions relative to that global placement. **Move whole object** returns to placement editing. Camera movement still saves frame-specific keys.
5. Use Undo / Redo for edits, AI applications, deletion, and retiming. Ctrl+Z / Ctrl+Shift+Z also work. Delete removes a selected key first, otherwise the selected object when no input is focused.
6. **Save project** writes a server project referencing its media. **Open saved project** restores it. **Save scene / Open scene** export and import JSON. The current scene also autosaves in the browser, including on page exit.

Dimensions use meters, Y points up, and object pivots are at their bottom centers. Scale multiplies base dimensions. Editing dimensions changes geometry throughout the timeline. Clearing motion returns objects to their base transforms.

## Animation blocks

Animations live in each scene as editable blocks. Generate motion through Director, then apply it to the timeline. The separate Animation library and its browser cache have been removed; opening the app clears the old library cache.

- Drag a block to move it. Drag either edge to make the same motion play faster or slower; this stretches playback rather than trimming the source. Blocks on the same object cannot overlap. Gaps hold the preceding block's end pose.
- Move the playhead inside a selected block and choose **Split**. The two pieces preserve the original motion, including easing and rotation paths.
- Double-click a block, or choose **Edit keyframes**, to see its internal keys. **All blocks** returns to the scene timeline.
- Choose **Value graph** in the timeline mode menu to plot a property's actual value against time. Pick Position, Rotation or Scale and an X/Y/Z axis. Select a key to reveal yellow horizontal Bézier handles, then drag the final key's incoming handle left to lengthen its slowdown into a flat stop. Drag keys to edit time/value, or enter exact values below; arrows adjust keys and handle influence. Outlined handles are available but not yet applied. **Reset value handles** restores that axis's original interpolation. No presets; the curve controls real playback and is saved with the scene.
- Choose **Velocity** in the same menu for a single velocity lane. **Add key** (or K) creates an independent speed key at the playhead. Drag it horizontally to retime and vertically to change speed, or select it to enter exact **Time** and **Speed** values. Delete and undo work like ordinary keys. Speeds are relative weights, blended linearly, that redistribute the whole object's or block's motion within its existing duration. Zero-speed sections pause motion; all-zero keys hold the starting pose. Choose **Keyframes** to return to the ordinary lanes.
- Scene saves include each block's full animation source, so playback works without a separate cache.
- Accepted AI movement suggestions are added as blocks. Live generation still needs the configured provider; saved scene playback does not.


## Cameras

**Phone mapping** connects up to eight ARKit iPhone companions to the Mac or Windows editor for character POV or independent scene-camera control, per-phone virtual previews, and editable recorded takes. Run `npm run dev:phone`, then open the phone icon to pair. The companion Xcode project is in `ios/CompositionCamera.xcodeproj`; building/installing it requires a Mac. See [setup, controls and device acceptance](docs/phone-camera.md) and the [JPEG vs WebRTC latency experiment](docs/phone-latency-experiment.md). The native app compiles for iPhoneOS; physical iPhone acceptance and measured device latency remain required.

**Camera view** adds a scene camera and looks through its fixed 16:9 frame. Drag in the frame to aim, use WASD to move, and Q/E to move down/up (Shift moves faster). These edits save position and rotation keys at the current playhead; choose another time in **Animate** to build a camera move. **Key camera** keys both channels. Drag timeline keys to retime the move, or use the **Velocity** lane to adjust its speed. No lens settings are needed.

The camera also appears in **Objects**. Select it to use Move/Rotate handles or numeric values, or choose **Set camera from this view** to align it to the editor view. **Orbit** navigates the editor without changing the saved camera. Camera poses and keys survive autosave, project save, JSON export/import, and undo/redo. When a scene camera exists, guide export renders through it and replays its keys regardless of the current editor view. Older scenes without a camera retain export from the current view.

## Optional AI

Open the sparkle button. The panel sits beside the canvas on desktop and opens as a bottom sheet on mobile.

- **Object:** request a reference image and dimensions. Preview the box proxy, edit values, then **Spawn**, or **Save object** for later. A humanoid concept uses the existing rig; no new rig or mesh is generated.
- **Composition:** suggest placement for existing objects. Placement shifts their existing animation paths with them.
- **Movement:** suggest editable paths and simple humanoid gestures. Listed tracks replace only those tracks; other objects and channels retain their keys.

Suggestions have an editable JSON view and **Preview in scene**. Preview never enters saved scene state. Apply is enabled after validation and creates one undoable change. Unknown IDs, unsupported tracks, invalid dimensions/times, duplicates, and stale proposals are rejected before mutation.


## Guide and output video

1. Frame and optionally animate the scene camera, then choose **Output** from the Scene menu. This opens a separate output page; **Back to editor** restores the scene and framing. Scenes without a camera use the current Orbit view.
2. **Automatic motion guide:** opening Output records the scene camera and animation without editor helpers, then prepares an H.264 MP4. Keep the tab visible while it records. Enter direction while the guide prepares; no separate preview creation or review checkbox is needed. A saved guide is reused until the scene or its Orbit framing changes. Guide preparation does not use AI credits.
3. **Direction:** enter instructions and review the optional appearance references. Generate images with **Gemini** here, download them, and check **Use for video** to send selected images to Seedance. Images are generated from their own text prompt; the scene is not modified. Generated images stay in the project gallery, and video requests accept nine unique references including object references. Instructions and images remain saved when you return to editing or reload. Image requests use saved IDs, so checking status or recovering a lost response does not submit another paid request.
4. **Generate & download:** choose Seedance 2.0 Fast (lower latency), Mini (lightweight), or Standard (full model), and 480p (faster drafts) or 720p (more detail). Resolve any listed prerequisites and choose **Generate with Seedance**. This uploads the guide and references to fal and starts a paid request using your account.
5. The output page shows preparation, queue, generation, completion, and failures. You can return to editing and reopen Output to resume checking a saved request. Success provides playback and **Download video**. Output bytes are saved locally, so projects do not depend on expiring provider URLs.

Defaults for new guides: Seedance 2.0 Fast, five seconds, 480p, 16:9, generated audio off. All three Seedance tiers receive the same motion guide and appearance references. Shorter clips and 480p reduce generation time; provider queue times vary, so no fixed turnaround is promised. Existing projects without a model selection retain Standard at 720p. The guide preserves viewport framing inside a 1280×720 frame with margins as needed. Editing timelines remain 2–10 seconds; Seedance output requires a whole duration of 4–10 seconds. Up to nine unique reference images are submitted. Limits: 50 MB guides, 30 MB per reference, 100 MB outputs.

Job IDs are saved in the browser and server project before submission; repeating the same ID/input does not create another paid request. Reloading, undoing edits, or switching projects preserves access to the request. Queued jobs resume status checks after server restart. Interruption before a provider request ID was saved is reported explicitly; ambiguous paid requests are never automatically resubmitted. Recorded phone camera blocks use the same guide-export path as manually authored camera keys.

## Shared structure

`src/core/project.ts` defines Project v2; `src/core/proposals.ts` defines pure validation/application; `src/core/api.ts` defines HTTP contracts. `server/` owns files, providers, and jobs. Saved JSON contains no renderer instances. Math helpers use Three.js quaternions; Swift can implement the same sampling rules.

Legacy v1 JSON and the `take-one-scene-v1` local-storage key are supported. Migration adds humanoid ownership to tracks while retaining key values, easing, IDs, and complete rotation paths. Previously removed v1 humanoids stay hidden with their tracks intact until added again.

See [docs/api.md](docs/api.md) for contracts and live acceptance steps. JSON exports reference asset IDs rather than embedding media. Back up the whole `data/studio` folder with your projects.

The bundled [Quaternius Universal Animation Library humanoid](https://quaternius.com/packs/universalanimationlibrary.html) is CC0; source/license details are in `public/models/`. Its 17 controls and rest-pose adapter retain legacy compatibility. New rig generation and automatic collision avoidance are excluded. The Swift companion is limited to camera tracking and a virtual-shot monitor.

Select a humanoid and open **Appearance** in its pose controls to choose Mannequin, Graphite or Clay, adjust body/accent colors, or upload a body texture. Each character keeps its own appearance through undo/redo, project saves, and **Save object**. PNG, JPEG and WebP textures are limited to 10 MB and 4096 pixels per side. Use **Download texture layout** to paint a texture fitted to the mannequin; an ordinary photograph is not automatically fitted. Uploading starts with a white body tint; color controls can tint it afterward. Joint accents remain separately colored. **Remove texture** keeps colors; **Reset appearance** restores the original mannequin. Textures load before thumbnails, Director captures and video guides; a missing texture blocks capture until removed or replaced. Appearance changes preserve the rig and existing Hunyuan animation and do not call an AI provider.

## Verification

```powershell
npm test
npm run build
npm run test:browser
```

Tests cover migration/full-turn paths, independent tracks, atomic proposals, file/project/library persistence, real FFmpeg conversion, idempotent jobs, restart recovery, provider request contracts, and failures. Browser tests use installed Edge and isolated servers on ports 5174/3002. Only those test servers inject mocked providers; production has no mock fallback switch.

`npm run test:performance` builds the production app and measures 1, 8, and 24 animated humanoids through idle, playback, scrubbing, and sustained orbit movement, with three repetitions. It also checks a synthetic 357-splat environment and local phone JPEG previews before alignment, while aligned, and after returning to editing. The benchmark starts isolated mock servers on available ports, preserves saved projects, removes its temporary data, and writes `test-results-performance/report.json`.

Add `-- --quick` for one shorter run; `-- --ordinary-only` or `-- --special-only` restrict the scenarios. `PERF_OUTPUT` changes the report path; `PERF_DIST_DIR` selects an existing production build for baseline comparisons; `PLAYWRIGHT_CHANNEL` selects an installed browser. Compare reports on the same hardware without other browser tests running. Reports distinguish browser animation callbacks from viewport frames that submit GPU draws, including a viewport's zero frame rate while idle. Phone and Gaussian scenes retain continuous rendering. These synthetic fixtures check scheduling and relay behavior; dense real environments, physical iPhone tracking, Wi-Fi, decoding, and motion-to-photon latency need separate measurements.

Local production comparison on 2026-10-10: headless Edge 155.0.4283.45, 1440×1000, device scale 1, three four-second samples per case after warmup, with the baseline and updated runs performed sequentially. The baseline uses the production build from `a0ee6d1`. Cold Home JavaScript transfer fell from 1,274,161 to 271,704 bytes (78.7% smaller), including response headers; editor and Gaussian chunks load on demand.

| Animated humanoids | Idle busy before | Idle busy after | Playback busy before | Playback busy after |
|---|---:|---:|---:|---:|
| 1 | 20.9% | 3.6% | 96.7% | 23.0% |
| 8 | 40.9% | 3.9% | 99.6% | 24.8% |
| 24 | 88.1% | 3.7% | 99.7% | 35.5% |

These medians measure browser main-thread task occupancy using CDP, including the benchmark probe. All nine ordinary idle samples had zero viewport draw calls; playback submitted about 60 viewport frames per second. The synthetic Gaussian retained that cadence, and phone previews received 5.98–5.99 JPEG frames per second across alignment modes. The phone sender targets 30 Hz; its measured input rate was 22.46–22.98 Hz on this run. Raw local reports are `test-results-performance/baseline-final.json` (36 samples) and `test-results-performance/after-final.json` (51 samples).

The browser suite exercises prompt → spawn → animate → actual browser guide export → mocked Seedance → MP4 download, plus save/reopen, undo, key deletion, saved scale, and mobile layout. Paid Gemini/Seedance end-to-end acceptance is **pending**, as requested; no live success is claimed.

Provider contracts checked against [Gemini structured outputs](https://ai.google.dev/gemini-api/docs/structured-output), [Gemini image generation](https://ai.google.dev/gemini-api/docs/generate-content/image-generation), [Seedance reference-to-video](https://fal.ai/models/bytedance/seedance-2.0/reference-to-video/api), and [fal queue APIs](https://fal.ai/docs/documentation/model-apis/inference/queue).

## Project home and saving

The app opens to **Projects**, with a sidebar for all projects, the six most recent projects, and animated scenes. Create a named project, search, or sort by last edit or name. Cards show an actual first-frame preview, duration, object count, and last edit date. Previews use the saved camera when available; otherwise they frame the scene's visible objects. Title-only links in the sidebar quickly open projects; the current browser draft appears first. The three-dot menu on each card opens that project directly in **Output** or deletes it after confirmation. The sidebar becomes a compact icon rail on mobile. Hover lift, preview zoom, and staggered entrances respect reduced-motion preferences.

In the editor, use the **Save current project** icon, **Ctrl+S / Cmd+S**, or **Scene menu ? Save project**. Click **immersift** or **Scene menu ? All projects** to save and return home. **Rename project** is in the scene menu. Switching saved projects, creating another project, and importing scene JSON save the current draft before replacing it. A failed save keeps the current project available for retry. Opening a different project starts a fresh undo history.

Projects, generated models, images, videos, and media are stored in `data/studio/` on the local server; this is not cloud storage. The browser keeps only a best-effort recovery draft, and browser quota failures do not block generation after the project is saved to the server. Refreshing `#editor` stays in the editor; opening the app's root URL opens the project home.

For a portable device copy, choose **Scene menu → Save scene**. This downloads a `.immersift` package containing the scene, animation, referenced images, models, textures, environments, guides and retained video output. Keep as many files as your device has space for. Choose **Open scene** on Projects or in the scene menu to import a package as a separate project; existing projects remain intact. The imported assets are restored into the active server workspace, so the package can reopen on another installation without the original workspace. Generation jobs and Director conversations are not included or resumed. Packages are limited to 1 GB and are checked for missing assets and damaged bytes before import. Legacy `.json` scenes are accepted up to 8 MB, but their referenced assets must already exist in the workspace. Browser recovery drafts and server saves continue to work alongside these device files.

## Director: chat, voice, props and motion

The microphone button at the top right opens **Director**. Type a direction, or press **Talk to Director** to start a continuous Gemini Live conversation. Replies play to completion before Director accepts another typed or spoken turn; use Stop when you intentionally want to cancel speech. You can minimize the panel while editing, and closing Director, changing project, leaving the editor, or hiding the tab releases the microphone. Typed chat remains available if voice is unavailable or microphone permission is denied.

For “add a desk here,” either press **Pick placement point** and click the floor, or tell Director where to place the marker: “Place the marker 5 units to the right of the humanoid.” After the marker is placed, say “Add a desk here.” Relative marker placement uses the object's animated position at the requested playhead time; right means world +X and one unit is one meter. The marker stays on the floor within 20 units of the origin on X/Z. It is temporary editor context, so placing it does not add a scene object or an undo entry. Gemini receives the scene's objects, selection, playhead and camera context plus a virtual-scene snapshot. Physical camera and phone feeds are not sent. It asks for missing details and summarizes its proposed change. Director automatically applies requested changes and reports preparation, results, and errors in the chat. Say or type “cancel” to stop a pending request. Scene changes are atomic and undoable. Props are built from editable composite geometry: a desk has a top and legs, while its overall position, dimensions and animation remain ordinary editor controls.

Director can create/edit/delete procedural props, generate detailed 3D objects from a prompt or reference image, and generate rigged humans through **Tripo H3.1 + Meshy**. For example: "Generate a rigged astronaut at the marker, then make that astronaut wave." Object meshes use the same Gemini concept-image and Stable Fast 3D services as the Objects panel; character generation uses the same recoverable fal jobs. Configure `STABILITY_API_KEY` for object meshes and `FAL_KEY` for characters and Hunyuan motion.

Director can move, rotate, resize, rename, pose, animate, or retime any visible humanoid, including newly generated Tripo/Meshy rigs. It sees each character's current joint pose and selected body part. **Hunyuan Motion 1B** targets the named/selected character's actual skeleton, while precise joint edits use the editor's shared controls. Camera and prop keyframes remain supported.

Use **Target object** in Director to choose a visible scene object or camera. **Use for this request** replans an unresolved request for that selection. Human references resolve automatically to the selected character or the closest matching character name (for example, "the human" matches "Human"), with a visible humanoid as the fallback. Props and hidden characters are never treated as motion rigs.

Generation begins automatically for valid requests. A plan can generate an object or character and animate it in order; its scene changes apply together and can be undone. Keep editing during preparation. Director plans and prepares against the scene snapshot captured when the request starts. Editing during preparation does not require a refresh or review; actions apply to the current scene while preserving unrelated edits. Conflicting changes are reported in chat, and completed assets and job IDs are retained. Recoverable character downloads resume without repeating mesh generation or rigging. Cancelling stops later steps and prevents scene application, though an already submitted provider task may finish. Scenes support up to 32 objects and ten seconds.

Director streams native Google Live audio directly to browser playback, using the same Gemini connection as voice input. Replies play in order; typing and microphone input pause until the audio finishes. Muting the microphone leaves the connection and playback active. Stop, Close, Clear, project changes, and hidden-tab cleanup stop playback. Typed chat remains available without starting voice. If clarification is needed, Director asks one concise question and waits for the next user message.

Set server-only `GEMINI_API_KEY` and `FAL_KEY` using `.env.example`. Google Live is the only voice integration and Seedance via fal is the only video integration. `GEMINI_DIRECTOR_MODEL` overrides the structured planner (otherwise `GEMINI_TEXT_MODEL`, default `gemini-2.5-flash`); `GEMINI_LIVE_MODEL` defaults to `gemini-3.8-live`. `GEMINI_LIVE_VOICE` defaults to `Kore` and selects the same voice for all spoken replies, including new and resumed sessions. Restart the server and start a new voice session after configuration changes. Voice requires localhost or HTTPS and microphone and AudioWorklet support; Chrome and Edge are the primary targets.

Conversation history stays in the current browser session. Execution records are persisted separately from the project. Recovery resumes an already requested preparation and automatically applies its completed result when the project is active. Completed or cancelled requests are not replayed. A cancelled remote generation may finish at the provider, but its result cannot apply automatically.

Director verification includes mocked API/voice/browser tests and live checks of Gemini desk planning, Gemini Live session setup, and a two-second Hunyuan performance retargeted to 19 editor tracks. Full spoken live acceptance still needs a person speaking into a microphone. Tests never use production keys. For concurrent browser runs, override `TEST_WEB_PORT`, `TEST_API_PORT`, and `TEST_PHONE_PORT`; the defaults remain 5174, 3002 and 3004.


## Reusable filming sets

Use **Objects → Environment → Import environment** for downloaded World Labs `.spz`, Gaussian `.ply`, or `.splat` files. Imports run locally without provider keys or generation charges, preserve the original file format, and can be saved/reopened or undone. Files are limited to 512 MB and two million splats. Gaussian PLY imports require a binary little-endian export with Gaussian scale, rotation, opacity and color fields; ordinary PLY meshes and point clouds are not splat environments. Standard SPZ versions 2 and 3 are supported; SPZ files with level-of-detail trees require a standard SPZ or Gaussian PLY re-export. World Labs axis alignment is applied automatically; use **Edit transforms**, including **Metric scale** and **Ground offset**, to align standalone exports whose API scale metadata is unavailable. Imported files do not have a World Labs API world ID, so paid mesh generation is unavailable for them.

Open **Director** to create an environment. Attach or drop up to eight PNG/JPEG/WebP references (30 MB combined) and ask to follow the references. Multiple views of the same space are sent together to World Labs as one multi-image environment request; five to eight images enable World Labs reconstruction mode. For those requests, use views of the same space with matching resolution and aspect ratio. Name an image or subset to use only those references. Sending images without text requests an environment from the attached images. Reference thumbnails stay in the conversation; reattach images to use them in a later request. Referenced props still use one selected image.

Director receives the actual reference images separately from the editor screenshot. A reference-following environment sends the selected images directly to World Labs without an invented scene description; explicit modifications use your words. Source image IDs are retained with the saved environment. Visible furniture stays inside the splat unless you request separate editable props. A referenced prop goes directly to image-to-mesh rather than generating a replacement concept image. Character generation does not support reference images. Images guide a generated world; unseen areas are inferred rather than reconstructed exactly.

Choose Standard or Draft environment quality in Director. Describe the set in chat; Director generates and applies it automatically, with progress and errors in the conversation. **Objects → Environment** retains alignment, foreground staging and saved-set controls. The completed environment is applied with the other requested changes in one undoable scene edit. Cancel prevents application and later generation steps; already submitted remote work can finish and incur a charge.

Configure server-only `WORLDLABS_API_KEY` and `GEMINI_API_KEY`; detailed mesh props also require `STABILITY_API_KEY`. World Labs API credits are separate from Marble web subscriptions. Standard uses `marble-1.1`; Draft uses `marble-1.0-draft`. Estimates use [World Labs API pricing](https://docs.worldlabs.ai/api/pricing): 1,580 or 230 credits for a text/non-panorama image request, and 1,600 or 250 credits for multiple images, at 1,250 credits/USD. Prop charges are additional and unestimated. Existing panorama inputs can cost less. Estimates are not a billing guarantee.

The splat supplies dense, static scenery without consuming the 32 editable-object slots. Important foreground objects and characters remain ordinary editable objects. The environment takes precedence over a skybox and hides the editor floor. Position, rotation, and uniform scale controls let you align it to the cast. Surface picking uses the downloaded collider when available and an aligned floor plane otherwise. No physics, background-object segmentation, full relighting, or linked master sets are included.

In **Objects → Environment**, **Generate textured mesh** exports the current Marble world as a self-contained GLB (up to 250 MB). The first HQ export costs 3,500 API credits, approximately $2.80 USD; Marble reuses existing or running exports for that world at no extra cost. Generation starts only when you click the button. Reopening the sidebar recovers progress, and **Resume mesh generation** retries the saved operation/download or reconnects an interrupted submission. After completion, download the GLB or switch **Environment view** between Gaussian splat and textured mesh. Mesh view preserves alignment and provides normal geometry depth occlusion in the editor, previews and exported guides. Projects and saved sets retain the mesh reference and view choice. Surface placement prefers the coarse collider and uses the visible mesh when no collider exists; walking physics is not included.

**Save current set** stores its first-frame object arrangement and asset references. **Create shot** first saves the current project, then creates an independent project with fresh IDs, static transforms, and no animation/output history. Local environment assets are reused. Template edits never propagate to existing shots. Environment transforms participate in undo/redo and invalidate previous guide signatures.

World generation operation IDs and downloaded SPZ/collider assets persist under `data/studio/`. After an interrupted preparation, retry Director preparation to poll the original operation and recover its downloads. An interrupted submission without an operation ID is not automatically resubmitted; check World Labs history before making another request. For demos, new environments prefer the provider's full-resolution SPZ, accepting up to 2 million splats; unavailable or over-limit tiers fall back to 500k, then 100k. Existing saved environments keep their downloaded assets. Full-resolution scenes need more memory and rendering work; adaptive level of detail is currently disabled. The renderer applies the provider's metric scale/ground metadata and OpenCV-to-Three.js axis conversion.

Environment rendering is shared by the viewport, Director captures, project thumbnails, and baseline-guide exports. Browser coverage uses a synthetic Gaussian wall and mocked providers. Live acceptance on 2026-09-30 generated a standard Marble workshop, recovered the same operation after a server restart, downloaded its bounded SPZ and collider, and applied three procedural props alongside the mannequin. Director capture, thumbnail rendering, a five-second 1280×720 moving-camera MP4 guide, and two independent shots sharing one saved set all passed without browser errors. A 120-frame headless Edge sample measured 24.3 ms median / 40.6 ms p95 frame intervals; this is a local smoke measurement, not a hardware-independent benchmark. Local artifacts are under the ignored `data/live-set-validation/` directory. This validates the scene/guide pipeline; downstream paid video generation is separate.
