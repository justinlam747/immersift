# Immersive

A spatial reference studio for AI video. Compose a Gaussian splat or mesh scene, animate it or record a handheld/POV camera take, render a reference, and reuse it across generation branches.

The repository contains the React/Three.js studio, a local Express server, and an iPhone ARKit camera companion. The studio has responsive card and canvas workflow views; it is not a native iOS/iPadOS scene editor. See the [dependency audit](docs/mvp-refactor-inventory.md) and [MVP workflow details](docs/mvp-workflows.md).

## Run

Use Node.js 22 or newer on Windows or macOS:

```powershell
npm install
npm run dev
```

Open http://127.0.0.1:5173 in Chrome or Edge. Files persist in `data/studio/`; browser recovery drafts remain available across reloads. `npm run build` checks TypeScript and builds the app; `npm start` serves the build and API on port 3001. This is a single-user local server.

Copy `.env.example` to `.env` to configure optional server providers. `FAL_KEY` enables existing Seedance video and Hunyuan motion integrations. Credentials stay on the server. Manual scenes, saved take playback, reference export and bundled animation clips work without AI credentials. Do not enable production mock providers.

## Admin dashboard

Open **Admin dashboard** in the project sidebar, or visit `http://127.0.0.1:5173/admin` during development (`http://127.0.0.1:3001/admin` with `npm start`). The dashboard shows all-time waitlist signups, new signups in the selected period, a searchable paginated signup table, request volume, HTTP success rate, response time, Gemini token usage when reported, and a provider/model/operation breakdown. Today, 7-day and 30-day periods use UTC calendar days, including today. Signup table search covers all registration dates.

Gemini, fal.ai (including Seedance, Flux, Hunyuan, Tripo and Meshy), World Labs, Stability AI, direct Tripo character mesh optimization and dashboard Supabase reads are instrumented. Generation requests, status checks, transfers, database reads and voice connection attempts are separate operations. Voice request counts track upstream connections, not individual messages; reported Live input/output/total tokens are aggregated separately without inflating request counts. HTTP success does not establish that a generation job ultimately succeeded. Provider console links expose account usage and billing. The dashboard shows partial USD costs; credit balances and account-wide quotas are not imported.

Tracking starts when the updated server first runs. Aggregates persist for 90 days in `data/studio/api-usage/summary.json` (under `DATA_DIR` when overridden); the latest 50 metadata-only events are retained. Keys, prompts, signup emails and response bodies are not stored in usage records. Calls from other applications or the separately hosted landing site are outside this server's telemetry. The dashboard's own database queries count as Supabase requests. Refresh explicitly to retrieve current data.

The dashboard defaults to **Last 30 days**. **Historical generation requests** displays a separate backfill snapshot, with a daily chart and provider coverage table. Run `npm run admin:backfill` to refresh it. The script reads fal's [model analytics API](https://fal.ai/docs/platform-apis/v1/models/analytics) with the existing server key and `models:metrics:read` permission, follows pagination, and queries the current UTC 30-day range for the studio's known model endpoints. These provider totals cover that fal workspace and those endpoints; calls from other applications using them may be included. The script makes no generation requests.

For other providers, acknowledged task IDs and saved successful outputs establish a **minimum** count. Job creation/submission dates locate those records on the chart; multi-stage jobs may not retain each stage's actual request time. Gemini's historical model IDs, Director calls, live voice, tokens, polling, retries and unrecorded failures cannot be reconstructed. Providers without evidence display **Unavailable**, not zero. Historical counts are never added to measured HTTP totals or used to infer error rates or latency. Re-running the backfill replaces `data/studio/api-usage/history.json` without touching live telemetry; if fal analytics fails, the snapshot explicitly falls back to saved-job evidence. Keep the snapshot with the local workspace backup.

**API costs** adds known spend, average cost per priced generation, provider totals and a model cost column. All amounts are USD. Estimates cover completed videos with saved USD quotes, completed World Labs generations with known quality/reference settings, completed Stable Fast 3D outputs at the current $0.10 list price, and newly reported Gemini tokens for supported models. Image and voice estimates require complete output/input modality breakdowns; unknown models and incomplete reports remain unpriced. Gemini estimates use standard paid-tier prices, including separately reported thinking tokens and supported input-cache discounts. They exclude grounding, storage, free allowances, taxes and negotiated discounts. List prices were checked on October 19, 2026; past actual rates may differ. The average uses priced generations only, excluding token reports and HTTP status checks, downloads and database reads. Failure costs cannot be assigned from HTTP status alone.

The backfill also attempts fal's [billed events API](https://fal.ai/docs/platform-apis/v1/models/billing-events). Optionally configure `FAL_BILLING_KEY` in the server's ignored `.env` with `billing:usage:read`, `auth:keys:read` and `account:users:read`; otherwise it tries `FAL_KEY`. A key that can read request metrics may lack billing permissions. Billed imports are account-wide for the selected model endpoints, so other apps or API keys in the same fal account may contribute. The import follows pagination and stores net billed USD in `data/studio/api-usage/billing.json`. Imported billing replaces local fal quotes for matching models and timestamps, including zero-cost events, so the same work is never summed twice. A failed import preserves the last successful billing range and labels it stale; later jobs retain their estimates. Refreshing the dashboard reads local records and never fetches paid generations or provider billing.

Costs have **partial coverage**: old Gemini image model/token details, videos without saved quotes, fal models without billing access, cached World Labs mesh exports, direct Tripo optimization charges, and Supabase plan/compute/egress allocation are unavailable. Missing costs are never shown as $0. Provider pricing/billing sources and coverage notes appear beside every provider. Known spend is not an invoice or a budget limit. New Gemini cost metadata persists with usage aggregates; job estimates are recalculated from saved records when the dashboard refreshes.

Waitlist queries use server-only `SUPABASE_URL` and `SUPABASE_SECRET_KEY` from the studio environment, falling back to those two values in `landing-page/.env.local`. The existing private `public.users` table needs SELECT access for the server role. Counts use exact database counts, independently of the 25-row table pages. Missing credentials or query failures display **unavailable**, not zero. The page cannot edit or delete signups.

Admin APIs require a loopback connection and a localhost Host header and reject cross-site browser requests. Optionally set `ADMIN_TOKEN` in the studio's ignored `.env` and restart to require an access token as well. The browser holds that token only in memory. Keep the server bound to loopback; this is a private local dashboard, not a hosted multi-user administration service.

## Make a reference

1. Open or create a project. In **Objects → Environment**, import a World Labs SPZ, Gaussian PLY/SPLAT, or self-contained static GLB exported in meters with Y up. Director can also generate an environment when its provider is configured. Place optional humanoid proxies and boxes using the existing scene controls.
2. Enter Camera view for desktop positioning, or use **Phone mapping** for handheld/POV navigation. Run `npm run dev:phone` for the bridge. The Swift project is `ios/ImmersiftCamera.xcodeproj`; installation and tracking acceptance require macOS/Xcode and a physical iPhone. See [phone setup](docs/phone-camera.md); hand capture controls from older versions are retired.
3. Record one or more phone takes. Each recording retains its own trajectory and metadata, even when the active timeline is replaced. Alternatively choose **Workflow → Save camera take** to capture an existing scene camera's animation.
4. Open **Workflow**. Preview, select, rename or duplicate takes. Choose **Import camera blocks** to bring selected timeline camera movements into independent render branches, preserving trims, speed curves and lens settings. **Reference branch** does the same for an existing saved take.
5. Select **Reference Render**, choose landscape/portrait and 24/30 FPS, then **Render reference**. Rendering freezes the scene, samples the saved camera movement deterministically and exports a 720p H.264 MP4 at the block's length. Each rendered node has its own preview and download. AI branches are added automatically for whole 4–10 second shots; other lengths remain directly renderable, and can be adjusted before connecting a Generate Video node.
6. Select **Generate Video**, enter a prompt and optional appearance images, choose the Seedance model and resolution, then generate. This submits a paid request using your fal account. Branch a node to try another style using the same reference. Regeneration keeps prior outputs as separate revisions.
7. Select **Compare Outputs** and compare branches. Choose a result. Save the project to reopen the graph, takes, references and revisions. **Save scene** packages their assets in a portable `.immersift` file; opening a package creates a new project.
8. Add an **Output** node and connect rendered shots or generated videos to its **Videos** input. Arrange **Playback order**, choose framing and FPS, then **Join videos**. Download the resulting MP4 from that node. Outputs support up to 16 clips and 60 seconds; joining preserves source videos and matches their framing and frame rate. The joined video has no audio.

**Cards** provides touch-friendly vertical navigation and explicit input selection. **Canvas** adds pan, zoom, draggable nodes and typed connections. Both edit the same persisted graph. Incompatible or cyclic connections are rejected.

## Director and character motion

V1 focuses on motion tracking and recording. Ball deformation and cup grabbing are retained as development prototypes, but their controls and live interactions are disabled by default. To work on those prototypes locally, set `VITE_EXPERIMENTAL_OBJECT_INTERACTIONS=true` in `.env` and restart Vite (or rebuild). Leave it unset or `false` for v1 demo builds. Existing props and previously recorded deformation remain loadable and playable.

The **Director** microphone button opens the existing conversational assistant for scene changes, placement, animation and camera direction. It supports text, appearance references and optional voice through the configured Gemini connection. Its draft and conversation remain available when switching to Objects or Workflow.

The **Timeline** starts collapsed at the bottom of the scene. Expand it to edit animation blocks, camera/object keyframes, value curves and velocity timing. **Scene menu → Show timeline** saves visibility across reloads; **Animate** opens it again. Use **K** to save a key, **Delete** to remove the selected key or clip, and **Show skeleton** with the joint selector to pose humanoids. GLB import remains available alongside Gaussian imports; environments with both representations expose **Environment view** to switch between splats and textured meshes.

Add a **Text to Motion** node and a **Character** node. Connect Motion → Character → Reference Render. Choose an existing idle/walk/jog/run clip, or enter a motion prompt for the existing Hunyuan adapter. Prepare motion and preview it on a humanoid. Completed canonical animations are cached in the workflow and included in reference rendering. Characters animate independently; no contact simulation or body capture is required.

For captured body motion, open **Phone mapping → Full-body posing**, choose a character, and select **Start body capture**. Place the paired iPhone on a stand facing you, with your head and feet visible. Save the current pose at the playhead or record a body take onto the timeline. Body capture uses local MediaPipe inference, preserves unseen joints and fingers, and keeps the character in its scene position. Stop camera/POV control before starting. The native companion must include the body-capture settings support; rebuild it after updating this repository.

For relative camera framing, select a camera in **Objects**, or open **Camera lock settings** in the viewport toolbar. **Character lock** follows the character at a fixed offset and distance, leaving camera orientation free. Drag in Camera view or turn the paired phone to aim; WASD, Q/E and phone translation do not move the locked camera. Adjust **Camera offset** to change its position relative to the character. Enabling the lock preserves the current camera position. **Move lock point** exposes a draggable character-local anchor in Editor view, and its XYZ fields offer precise placement. **Orbit character** adds aim locks, a rotation axis, radius and orbit buttons; dragging horizontally in Camera view rotates around the chosen axis. The scene uses **Y for height** and **XZ for the horizontal plane**. The connecting line and orbit sphere appear in Editor views and stay out of camera output. Camera locks persist with the project; saved camera takes freeze their resolved framing.

In **Camera view**, WASD, Q/E and mouse aiming also work while the timeline plays. Movement adjusts live framing without recording a camera path or pausing the animation. Pausing keeps the final framing as one undoable camera edit at the playhead (or at the preceding camera block's end when its pose is being held).

## Persistence and recovery

Project v2 is extended with a take library and versioned workflow graph. Compatible legacy camera clips are promoted into deterministic take IDs on load. Canonical tracks, easing, rotation paths and velocity timing remain supported. Saved Gaussian and mesh environments retain their selected representation in the viewport, previews and reference renders.

Prompt changes invalidate their downstream generation/comparison nodes while keeping rendered references and unrelated motion. Camera-node replacement invalidates its render branch. Each completed revision retains its configuration, input revisions, source scene and media IDs. Provider jobs are saved before submission; interrupted checks resume the same job ID. Portable copies clear workspace-specific pending jobs.

Back up the entire `data/studio` folder. Asset IDs refer to files in that workspace; exporting JSON alone does not embed media.

## Verify

```powershell
npm test
npm run build
npm run test:browser -- tests/browser/mvp-workflow.spec.ts
```

Vitest includes canonical `tests/**/*.test.ts` only. Browser acceptance uses installed Edge and isolated mock servers; it exercises real reference encoding but makes no paid provider calls. The MVP suite covers take cards, typed connections, reference/generation branching, history, reload and phone-sized layouts. Director, environment-import, environment-mesh, render-mode-environment and timeline suites cover the restored controls. Hand capture remains retired.

Native ARKit/device validation, live provider acceptance and the PRD's text/static/spatial-reference product experiment remain external acceptance steps. Automated web tests do not establish improved video adherence or certify a native iOS editor.
