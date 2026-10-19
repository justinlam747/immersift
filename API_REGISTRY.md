# Director agent API additions

These local studio routes share project-scoped persistent memory and take records. Existing Director proposal, decision and execution APIs remain the command path for scene changes. State mutations emit persisted bounded audit events with actor, action, outcome and timestamp. Project envelopes expose constraints and next actions.

| Method | Route | Purpose | Status |
| --- | --- | --- | --- |
| GET | `/api/admin/overview` | Local owner dashboard: measured API telemetry, separate historical request snapshot, provider configuration and exact waitlist KPIs | Ready |
| GET | `/api/admin/signups` | Local owner-only paginated waitlist with exact counts and literal email search | Ready |
| POST | `/api/scene-references` | Plan an approximate gray scene from one reference photo using reusable shape templates | Ready |
| GET | `/api/director/projects/:id` | Read memory, conversation and saved takes | AF |
| POST | `/api/director/projects/:id/memories` | Create or correct and lock a memory | AF |
| DELETE | `/api/director/projects/:id/memories/:memoryId` | Forget a memory | AF |
| DELETE | `/api/director/projects/:id/conversation` | Clear durable conversation and summary | AF |
| PATCH | `/api/director/projects/:id/takes/:takeId` | Save rating and feedback | AF |
| POST | `/api/director/projects/:id/takes/:takeId/assessment` | Assess captured views of an applied saved take | AF |

`POST /api/director/turns` additionally accepts optional agent settings, rendered view evidence and project/signature/time-bound surface probe snapshots. It runs bounded tools, returns activity and prompt/assessment results, and stages scene changes through validated proposals. Secrets remain on the server.

`POST /api/scene-references` accepts `{ assetId }` for one saved reference image and returns a validated `ReferenceScenePlan` with `layout: "surround"` and up to 24 reusable shape specifications. Gemini plans a 360-degree gray filming set with an open central performance area. The client validates the response, anchors it to the current visible humanoid, adds bounded missing-side continuation and continuous ground (up to 29 objects), and applies the geometry through the undoable `studio.addReferenceScene` action, retaining the source asset on each object. This read-only route does not modify projects or submit world, image or mesh generation jobs. Legacy plans without `layout` keep their compact geometry semantics.

Appearance tools `apply_scene_theme` and `match_character_lighting` stage the undoable `set_scene_theme` and `set_character_lighting` commands, also used by manual scene look controls. `assess_scene_style` validates rendered evidence IDs. Read-only `probe_scene_surface` returns captured camera-grid or selected-object downward ray intersections, rejects stale or unavailable snapshots and identifies approximate splat/ground results. None of these tools submits generation. Tool calls emit bounded success/failure audit events through the existing Director runtime.
