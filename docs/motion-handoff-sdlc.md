# Motion to handoff
## Software Development Lifecycle

Composition | Six-priority implementation playbook

September 24, 2026 | Version 1.0

From editable character and camera motion to a reliable, faster video handoff.

This document translates the six improvement priorities into requirements, technical designs, implementation work packages, verification plans, release gates, and maintenance responsibilities.

**Planning baseline:** Composition repository, branch iosmerge, commit 562c946. Current behavior was checked against the implementation. Proposed changes in this document have not been implemented or benchmarked.

**Reading note:** The requested "SLDC" is interpreted as SDLC: Software Development Lifecycle. Each priority follows discovery, requirements, design, implementation, verification, release, and operation.

**Delivery boundary:** Google remains the voice and image integration; Seedance through fal remains the video integration. This plan does not reintroduce ElevenLabs or Veo.

<!-- page -->
# How to use this playbook
## Scope, navigation, and decision rules

Read the current pipeline first, then use each priority's three-page section as a small release plan. The priorities are ordered by the previous discussion; implementation can overlap only where the dependencies permit it.

| Section | Pages | Intended outcome |
| --- | --- | --- |
| Current pipeline and shared SDLC | 3-4 | Establish the system boundary and release gates |
| P1. Measure every stage | 5-7 | Explain where time and failures occur |
| P2. Export frames directly | 8-10 | Remove the real-time capture dependency where supported |
| P3. Faster draft iterations | 11-13 | Reduce repeated image work and asset uploads |
| P4. Resumable motion jobs | 14-16 | Recover remote work without duplicate paid submissions |
| P5. Better source motion | 17-19 | Improve contacts and transitions before rendering |
| P6. Full human characters | 20-22 | Add a licensed, compatible human character |
| Delivery, validation, and risks | 23-25 | Coordinate releases and define acceptance |
| Source map and references | 26-27 | Trace assumptions and implementation locations |

**Status language:** "Current" describes code that exists at the baseline. "Proposed" describes planned work. "Target" is an initial acceptance goal to validate on named hardware, not a measured result or provider guarantee.

**Responsibility:** Engineering owns implementation and evidence. The product owner chooses acceptable visual tradeoffs. QA owns repeatable acceptance coverage. One person may hold all three roles, but the decisions and evidence remain separate.

**Cost boundary:** Local tests use mocked paid providers. A live benchmark requires a specified account, model, request count, and spending ceiling before execution. Creating this document starts no paid requests.

**Success principle:** A faster pipeline is useful only if it preserves timing, keeps saved projects usable, and makes failures recoverable.

<!-- page -->
# The pipeline we have today
## What crosses each boundary

| Stage | Input and processing | Output |
| --- | --- | --- |
| Body performance | Prompt and duration go to Hunyuan through fal; an FBX is downloaded | Source skeleton animation |
| Retargeting | Map the source skeleton to 17 editor controls; scale translation by limb proportions; bake at 30 fps | 19 editable tracks: 17 joint rotations plus root position and rotation |
| Camera performance | Manual keys or aligned phone position/orientation; phone movement sensitivity scales displacement | Independent camera tracks at 30 fps |
| Scene editing | Combine objects, appearances, camera, clips, source windows, and velocity retiming | Saved Project v2 |
| Guide preparation | Output automatically records a clean viewport, then the server transcodes it | 1280x720, 30 fps H.264 MP4 |
| Optional appearance | Gemini generates a first image, then a last image conditioned on the first | Selected baseline or reference pair |
| Video handoff | Upload guide and selected references; submit prompt and settings to Seedance | Remote request, then a locally stored MP4 |

**The handoff is visual.** Seedance receives a guide video, images, and direction. It does not receive our bones, 3D transforms, contact targets, or editable timeline. Exact movement and identity preservation therefore remain probabilistic after handoff.

Current output defaults are Fast, 480p, 16:9, and audio off. The app accepts whole-second video durations of 4-10 seconds and up to nine image references. Its editor supports 2-10-second scenes. These are application limits, not a complete description of every provider limit. [R5, E2]

Guide recording uses MediaRecorder in real time and pauses when the tab is hidden. Unchanged scene/view signatures reuse a saved guide. Video jobs retain provider IDs and resume polling; interrupted motion jobs currently fail on restart. Generated motion orchestration remains centered on the primary humanoid, although saved humanoid clips can be applied to compatible characters. [R1-R5]

<!-- page -->
# One lifecycle for six releases
## Shared entry criteria and completion gates

| Phase | Required work product | Exit condition |
| --- | --- | --- |
| Discover | Current-flow trace, representative fixtures, observed problems | Reproduce the problem without guessing its cause |
| Specify | User stories, functional requirements, exclusions, measurable targets | Every requirement has a verification method |
| Design | Data contract, failure states, migration, dependency decisions | Review the happy path and interruption paths |
| Implement | Small coherent changes behind a reversible switch where useful | Preserve existing behavior until the new path is ready |
| Verify | Unit, integration, browser, asset, and performance evidence as applicable | All required acceptance gates pass or are explicitly deferred |
| Release | Release note, compatibility check, rollback procedure | A failed rollout can return to known behavior without losing assets |
| Operate | Metrics, support procedure, review cadence, ownership | Regressions can be detected and diagnosed |

**Compatibility rules.** Existing Project v2 files, mannequin appearances, saved clips, phone takes, and running video requests must remain readable. New optional metadata must not accidentally invalidate guides. New visible scene state must participate in guide signatures. Changes that old readers cannot preserve require an explicit format/migration decision.

**Development workflow.** Inspect the working tree, implement a coherent slice, run relevant tests and TypeScript/build checks, review the diff, then commit that verified slice. Browser checks are required for capture, Output, character rendering, or editor interaction changes. Documentation-only work does not require unrelated application tests.

**Release evidence.** Attach the exact commit, OS/browser versions, CPU/GPU, scene fixture, model/endpoint, resolution, timestamps, provider request IDs where applicable, and pass/fail outcomes. Keep credentials, signed URLs, full prompts, and private image contents out of general timing logs.

**Proposed feature switches.** Use separate local configuration switches for direct export, draft image modes, new motion recovery, contact correction, and human assets. Switching a feature off must not erase saved artifacts. Preserve forward-created data through a compatibility reader or an explicit backup before code rollback.

<!-- page -->
# P1 / Measure every stage
## Discovery and requirements

**Problem.** The UI has preparation, queue, generation, and completion states, but they do not explain how much time is spent rendering, encoding, uploading, waiting, downloading, or saving. Optimizing the wrong stage may produce little improvement in the user's total wait. [R1, R4, R5]

**User story.** As a creator, I want to know what is happening and whether I can keep editing, so that a long wait does not look like a frozen application.

**P1-R1: Trace one output attempt.** Give each preparation/submission attempt a correlation ID. Link its project, guide, image job, motion job where relevant, and video job without treating separate retries as the same execution.

**P1-R2: Capture stage boundaries.** Record asset readiness, guide rendering, browser encoding/muxing where separable, local transfer, server transcode/validation, reference generation, provider upload, submission, observed queue/run states, output download, and local persistence.

**P1-R3: Represent uncertainty.** Queue and run transitions discovered by polling are observations, not exact provider timestamps. Label them accordingly. Do not subtract browser monotonic time from server monotonic time.

**P1-R4: Compare like with like.** Group measurements by scene, clip length, hardware/browser, codec, cache status, model, resolution, reference count, and input bytes. Separate cold runs, warm runs, failures, and cancellation.

**P1-R5: Keep the interface useful.** Show the active stage and elapsed time. Show an estimated range only after enough comparable observations exist. Never invent progress percentages from elapsed time alone.

**Exclusions.** No cloud analytics service, external telemetry upload, provider pricing estimator, or promised turnaround in this release.

**Planning target.** At least 95% of attempted local runs produce a complete trace or an explicitly incomplete trace with a reason. Target under 2% median instrumentation overhead on the fixed local fixture set; validate before keeping the instrumentation enabled by default.

<!-- page -->
# P1 / Measure every stage
## Architecture and implementation work

**Proposed record.** Store a versioned trace outside editable scene state: traceId, projectId, attemptId, related job IDs, scene signature, capture version, environment summary, outcome, and stage records. Each stage has name, start/end observations, local elapsedMs, attempt number, outcome, and an optional structured error code.

**Time model.** Use performance.now() for browser spans and a monotonic server clock for server spans. Use UTC wall timestamps to order cross-process events. Compute end-to-end user latency with a browser span when available; otherwise report server-only latency. Preserve overlapping spans instead of summing them into an incorrect total.

| Work package | Implementation and deliverable |
| --- | --- |
| P1-I1: Trace contract | Add shared typed stage names and a bounded record schema. Exclude trace metadata from scene signatures and undo history. |
| P1-I2: Browser spans | Instrument asset readiness, export, upload, Output readiness, and cancellation. Separate tab-hidden waiting from active work. |
| P1-I3: Server spans | Instrument media conversion, image calls, fal upload/submit/poll, downloads, and file writes. Preserve retry attempts. |
| P1-I4: Persistence | Add a bounded local trace store with retention and a support export that omits sensitive payloads. |
| P1-I5: User view | Add a compact expandable timing breakdown; mark cached and observed stages. Keep the normal Output flow short. |
| P1-I6: Baseline report | Produce a repeatable local benchmark and, separately, an approved live-provider sample report. |

Touchpoints: OutputPage.tsx, guideExport.ts, Viewport.tsx, media.ts, providers.ts, jobs.ts, motionJobs.ts, imageJobs.ts, storage.ts, and shared API types. Proposed new trace modules should remain independent of rendering and provider SDKs. [R1-R5]

**Failure behavior.** Timing persistence failure must not fail an otherwise valid video request. Bound record size and write frequency; coalesce progress events rather than writing on every animation frame. On restart, close abandoned spans as interrupted, never successful.

**Dependency decision.** Use existing local storage mechanisms first. Add a metrics package only if the small typed implementation cannot meet the requirements without duplication.

<!-- page -->
# P1 / Measure every stage
## Verification, release, and operation

| Test | Expected evidence |
| --- | --- |
| Deterministic clocks | Unit tests cover nonnegative durations, overlap, missing end events, and distinct retries. |
| Failure injection | Timeout, disk-write failure, cancelled capture, hidden tab, lost response, and restart produce truthful outcomes. |
| No scene mutation | Adding a trace does not change the scene signature, undo stack, or saved animation values. |
| Browser flow | One Output attempt links its guide and job, shows the active stage, and remains readable after reopening. |
| Sensitive-data check | Exported trace contains no API key, prompt body, media bytes, or signed asset URL. |
| Overhead comparison | Instrumentation on/off runs use the same scene, hardware, browser, and warm-up procedure. |

**Benchmark protocol.** Use fixed 4-, 5-, and 10-second scenes: one mannequin, a multi-object scene, and a textured scene with camera motion. Run one warm-up followed by at least ten local repetitions per selected condition. Report median, range, and failures. Only report p95 as a useful operational estimate once the cohort has enough observations; a small sample must be labelled exploratory.

**Acceptance gates.** All local terminal paths have an outcome. At least 95% meet complete-or-explained trace coverage. No changed project signatures or duplicate paid calls occur. Measured median overhead meets the 2% target or the team reduces instrumentation before release.

**Rollout.** Enable for development first, then local production with conservative retention. Compare visible UI stages against traces on a real capture. Live queue/run timings remain unvalidated until an approved paid trial is performed.

**Rollback.** Disable timing collection and hide the timing drawer while retaining already recorded traces. Existing project and job files remain usable because observability is additive and separate.

**Maintenance.** Engineering reviews unmatched spans and errors weekly during rollout. Re-run the local baseline after changes to rendering, encoding, provider SDKs, or output defaults. Product uses stage data to choose P2/P3 investments; a model label alone is not performance evidence.

**Definition of done.** Typed trace contract, coverage tests, overhead report, accessible UI, retention policy, support-export example, and a verified local commit.

<!-- page -->
# P2 / Export frames directly
## Discovery and requirements

**Problem.** Current guide capture samples the live clock through requestAnimationFrame and records a canvas stream. A five-second shot requires roughly five active seconds before local transfer and server conversion. Browser throttling and capture pacing can affect the recorded frames. Hiding the tab currently pauses recording. [R1]

**Desired behavior.** Opening Output still prepares the guide automatically. A supported direct exporter evaluates exact timeline times and encodes frames as fast as the machine can process them, without changing motion timing.

**P2-R1: Deterministic sampling.** For duration D and 30 fps, emit N = D x 30 video frames when D is frame-aligned. Frame i uses timestamp i/30 and an explicitly specified timeline sample. Never derive animation time from encoding speed.

**P2-R2: Endpoint contract.** Specify the final-frame policy. Proposed baseline: samples cover 0 through D-1/30; the final displayed frame occupies the last frame interval. The guide's decoded final frame remains the appearance-pair source. Do not emit N+1 frames and accidentally lengthen the clip.

**P2-R3: Visual parity.** Preserve camera framing, margins, tone mapping, lighting, shadows, skybox, textures, and helper visibility. Wait for every required asset before the first frame.

**P2-R4: Bounded resources.** Limit queued frames and encoded chunks, release frames promptly, allow cancellation, and restore editor time and controls on every exit path.

**P2-R5: Compatible fallback.** Detect actual codec support at runtime. Retain the existing MediaRecorder path where direct encoding is unavailable or fails before a valid guide is saved.

**Planning target.** On a named reference desktop, seek at least a 30% median reduction in local guide preparation across representative 5- and 10-second scenes, with no timing or visible-quality regression. This is a release target to measure, not an expected universal speedup.

**Exclusions.** No faster Seedance inference claim, background-tab guarantee, server GPU renderer, or change to shot duration limits in this release.

<!-- page -->
# P2 / Export frames directly
## Architecture and implementation work

Use a shared scene sampler with two export backends: direct frame encoding and the current recorder fallback. A capability check chooses the backend; both receive the same immutable project/camera snapshot and asset-readiness checks. WebCodecs exposes per-frame encoding, but codec availability varies and a separate muxer is needed to produce a playable MP4. [E1]

| Work package | Implementation and deliverable |
| --- | --- |
| P2-I1: Export boundary | Extract sampling/render setup from Viewport into a reusable export session with explicit cleanup and cancellation. |
| P2-I2: Encoder spike | Probe H.264 configurations on supported Chrome/Edge systems. Compare supported muxers, licenses, maintenance, memory, and bundle impact. Record an architecture decision. |
| P2-I3: Frame loop | Render each sampled time, create a timestamped frame, encode, and release it. Bound encodeQueueSize and periodically yield so Cancel remains responsive. |
| P2-I4: Container output | Mux encoded chunks with codec metadata into MP4. Validate time base, ordering, duration, dimensions, and first/last decoded frames. |
| P2-I5: Server ingestion | Keep server validation mandatory. Skip re-encoding only for validated compatible files; otherwise use the current FFmpeg conversion path. |
| P2-I6: Cache and fallback | Version the guide fingerprint by sampler/encoder profile. Preserve signature checks and MediaRecorder fallback without duplicate guide saves. |

**State sequence.** idle -> loading assets -> rendering/encoding -> finalizing container -> validating/storing -> ready. Any active stage can become cancelled or failed. A guide becomes current only after validation and a fresh scene/view-signature check.

**Endpoint images.** Extract first/last appearance sources from the accepted MP4, as today, so image generation and Seedance reference exactly the same guide. An optional exact timeline-end still would need its own semantics; do not silently call it the decoded last frame.

**Memory and scheduling.** Avoid accumulating raw 1280x720 frames. Use a small bounded queue and encoder backpressure. A worker may isolate encoding work later, but does not automatically remove GPU contention or background throttling.

**Dependencies.** P1 measurement is required for comparative acceptance. A new encoder or muxer must not change the paid provider submission path.

<!-- page -->
# P2 / Export frames directly
## Verification, release, and operation

| Test layer | Cases and expected result |
| --- | --- |
| Sampling math | 4-, 5-, and 10-second exports have 120, 150, and 300 frames; timestamps are monotonic and independent of artificial encoder delays. |
| Scene rendering | Static and animated camera, Orbit framing, humanoid textures, skybox, static props, multiple characters, and velocity-retimed clips match reference samples. |
| Real media | Decode actual files with FFmpeg; check 30 fps, H.264, dimensions, duration within one frame, and no missing/black first frame. |
| Cancellation | Cancel during loading, encoding, muxing, and upload. No stale guide becomes current; controls and resources recover. |
| Fallback | Unsupported codec, initialization failure, context loss, and encoder failure produce a usable fallback or actionable error. |
| Stress | Repeat long scenes, switch projects, hide/show the tab, and exhaust a bounded queue; check memory and UI responsiveness. |

**Image comparison.** Compare decoded frames with deterministic scene renders using a tolerance suitable for lossy encoding. Combine numeric image differences with human inspection of feet, silhouettes, camera boundaries, and textures; byte-identical MP4s are not a requirement.

**Acceptance gates.** Required fixtures decode correctly. Sampling times are exact within the defined one-frame endpoint policy. No stale snapshot is published. No persistent resource growth occurs across 20 repeated exports. The target 30% median speed reduction is achieved on the designated cohort before making direct export the default there.

**Rollout.** First expose direct export behind a development switch and record backend/fallback reasons in P1 traces. Expand by browser/device cohort. Preserve automatic Output preparation and avoid introducing a separate Create Preview step.

**Rollback.** Select MediaRecorder for new guides. Existing validated MP4s remain usable. If a rendering bug affects saved guide semantics, invalidate only guides produced by that exporter version and keep their files for diagnosis.

**Maintenance.** Recheck codec support and decoded-output fixtures after browser or muxer upgrades. Track export failures, fallback rate, local preparation latency, and memory pressure. A faster exporter is not successful if it changes the intended shot.

<!-- page -->
# P3 / Faster draft iterations
## Discovery and requirements

**Problem.** Clicking Generate images currently creates a matched pair using two sequential Gemini calls. Every video submission uploads its guide and references again. These are avoidable costs when a creator only wants an early look test or reuses unchanged media. Existing guide caching and Fast/480p defaults already help and should be preserved. [R3-R5]

**User story.** As a creator, I want a quick way to judge the look before spending time on a polished pair or higher-resolution output.

**P3-R1: Explicit appearance modes.** Offer "Use existing references", "Generate first-frame look", and "Generate matched pair". State whether an action starts zero, one, or two image calls. Keep all modes optional for video generation.

**P3-R2: Preserve intent.** A single-frame choice must be sent as a baseline without last-frame instructions. A pair must preserve first/last ordering. Changing modes must not discard gallery assets or reselect removed references.

**P3-R3: Reuse safe uploads.** Cache provider upload results for identical asset bytes within the relevant provider/account scope. Reuse only URLs that are still eligible under the established retention policy. Missing or expired entries trigger upload, not a second inference submission.

**P3-R4: Preserve video settings.** Keep Fast at 480p for new drafts. Existing saved selections remain unchanged. A quality preset may choose 720p or another existing Seedance tier, but switching to it requires an explicit user action and a new paid request.

**P3-R5: Keep identity checks strict.** Include mode, guide source, prompt, reference order, model, and relevant settings in request identity. Reusing an ID with different inputs must return a conflict before calling a provider.

**Planning targets.** Single-look mode invokes exactly one Gemini image request per new accepted request. A valid warm upload cache yields zero additional storage uploads for unchanged assets. These are call-count targets; end-to-end latency and cost still require measurement.

**Exclusions.** No automatic quality upgrade, paid speculative generation, reference truncation, or promise that Mini always beats Fast. Provider guidance supports 480p as a faster option, but queue conditions vary. [E2, E3]

<!-- page -->
# P3 / Faster draft iterations
## Architecture and implementation work

**Image request contract.** Prefer an explicit appearanceMode enum in the UI and map it to a validated request contract. Preserve legacy paired/count behavior during migration. A first-frame look uses the current guide's first frame and relevant uploaded references; a pair adds the last-frame call using the first image for appearance continuity.

**Upload cache contract.** Proposed key: provider scope + account-scope identifier + SHA-256 asset bytes + MIME type + preprocessing version. Value: uploaded URL, createdAt, expiry/eligibility metadata if known, and last successful use. Keep URLs server-side and out of support logs. Cache eligibility must follow provider documentation or a conservative tested policy; do not invent an unlimited TTL.

| Work package | Implementation and deliverable |
| --- | --- |
| P3-I1: Mode UI | Add clear appearance choices and call-count copy; keep direction editable while local preparation runs. |
| P3-I2: Job identity | Extend saved request validation, retries, selected baseline/pair behavior, and migration tests. |
| P3-I3: Image execution | Run one or two calls according to the selected mode. Keep a completed first image if the last-image call fails. |
| P3-I4: Upload cache | Add content hashing, bounded persistence, per-key concurrent upload coalescing, and explicit invalidation. |
| P3-I5: Provider assembly | Construct baseline/pair/supporting-reference instructions from the actual selected inputs. Preserve the nine-image limit and stable ordering. |
| P3-I6: Timing comparison | Record image-call counts, cache hits, bytes uploaded, and preparation time using P1 traces. |

Touchpoints: OutputImages.tsx, OutputPage.tsx, outputImages.ts, project.ts, imageJobs.ts, jobs.ts, providers.ts, storage.ts, and docs/output-direction.md. [R3-R5]

**Concurrency and errors.** Two jobs may share an in-flight storage upload, but they remain separate inference requests. Cache-write failure falls back to a normal upload. A failed inference caused by an expired input must surface a recoverable error; never silently resubmit an ambiguously accepted paid job.

**Dependencies.** P1 supplies evidence. P2 is optional: draft mode and upload caching can ship with the current guide recorder.

<!-- page -->
# P3 / Faster draft iterations
## Verification, release, and operation

| Test | Required result |
| --- | --- |
| Image modes | No-image mode makes no image call; first-look makes one; pair makes two in the required dependency order. |
| Partial failure | Failure of the second image retains the first image and an honest failed/partial state without automatic repayment. |
| Reference assembly | Baseline comes first, last image second when selected, supporting images follow, duplicates collapse, and nine unique images is enforced. |
| Upload reuse | Identical content shares a valid upload; changed bytes, MIME, provider/account scope, or preprocessing version do not. |
| Cache invalidation | Expired, missing, corrupt, or disallowed URLs are replaced by an upload before submission, without starting an extra inference. |
| Persistence | Reload, undo, project switch, removal, and legacy paired projects retain correct selections and request IDs. |

**Comparison experiment.** Hold the scene and direction fixed. Compare guide plus existing references, one generated look, and a generated pair. Record calls, local preparation latency, total observed turnaround, identity consistency, pose adherence, and visual preference. Use a bounded approved live trial for actual video quality; mocks verify request behavior only.

**Acceptance gates.** Exact image-call counts match the chosen mode. Warm-cache repeat submissions perform no redundant storage uploads for valid unchanged assets. No mode change starts a paid request. Saved legacy requests retain their original meaning. Reference ordering is identical before and after reload.

**Rollout.** Ship image-mode choice first, then upload caching behind a separate switch. Keep the current pair workflow available. Display Fast/Mini/Standard descriptions without unmeasured timing promises. Expand cache retention only after its invalidation behavior has been demonstrated.

**Rollback.** Disable cache lookup and return to fresh uploads; existing jobs keep their submitted URLs. Hide new creation modes if necessary while preserving readers for saved single-look and pair metadata. Never clear image galleries as part of rollback.

**Maintenance.** Monitor cache hit rate, upload failures, image-call count by mode, and time-to-first-usable-look. Reverify provider media limits and URL retention behavior when the endpoint or SDK changes.

**Definition of done.** Mode and cache contracts, migration coverage, browser selection tests, provider call-count evidence, revised user documentation, and independently reversible releases.

<!-- page -->
# P4 / Resumable motion jobs
## Discovery and requirements

**Problem.** Motion generation currently submits and polls inside one provider function. Its remote request ID and randomly chosen seed are not persisted in the motion job. Restart recovery marks a running job failed, even if fal is still computing or has finished. The original FBX is used for retargeting but not retained by the general motion job path. [R2]

**User story.** As a creator, I want to restart the app and recover motion I already requested without paying for a second generation or losing an editable result.

**P4-R1: Durable identity.** Save prompt, duration, seed, provider/model, project ID, request fingerprint, and an immutable input snapshot before remote submission. Return the same logical job for an identical repeated request ID; reject conflicting input.

**P4-R2: Durable remote progress.** Persist the provider request ID immediately after acknowledgement. After restart, resume status checks for known remote jobs. Do not resubmit them.

**P4-R3: Preserve ambiguous outcomes.** If submission may have succeeded but no provider ID was saved, mark the job as needing reconciliation. Exactly-once remote submission cannot be promised without provider-supported idempotency or a lookup mechanism. [E4]

**P4-R4: Save reusable source.** Retain validated FBX bytes, source hash, seed, and retargeting version. A local conversion failure can then retry retargeting without another paid generation.

**P4-R5: Protect scene edits.** Completion makes a result available; it does not silently mutate the current scene. Director's proposal revision, cancellation, and stale-scene checks remain authoritative.

**P4-R6: Honest cancellation.** Distinguish stopping local application from confirmed provider cancellation. A cancelled provider request may still complete or incur cost; preserve recoverable output where available and label it appropriately.

**Acceptance intent.** Every restart after a persisted provider ID resumes or reaches a truthful terminal state without a second submit call. Ambiguous submission stays blocked from automatic resubmission.

**Exclusions.** No distributed multi-server worker system, universal provider cancellation guarantee, or automatic motion application after a restart.

<!-- page -->
# P4 / Resumable motion jobs
## Architecture and implementation work

**Proposed internal state machine.** created -> submitting -> queued -> running -> downloading -> retargeting -> completed. Separate terminal or exceptional states are failed, cancelled, and submission_unknown. The public UI may group these states, but storage must retain enough detail to resume safely.

**Crash-window policy.** Before the submit call, persist submitting. Once acknowledged, persist requestId and queued. A crash between acknowledgement and persistence remains ambiguous; recover as submission_unknown. A crash after raw bytes are saved resumes local retargeting. A crash after conversion is saved returns the existing result.

| Work package | Implementation and deliverable |
| --- | --- |
| P4-I1: Split provider adapter | Separate submitMotion, pollMotion, and downloadMotion. Keep endpoint, seed, and request IDs explicit. |
| P4-I2: Durable schema | Add fingerprint, provider state, rawAssetId, sourceHash, retargetVersion, attempt metadata, and structured errors. |
| P4-I3: Recovery worker | Scan resumable states on boot and through a bounded worker loop. Serialize state changes per job and retry transient status/download errors with backoff. |
| P4-I4: Source persistence | Save bounded, validated FBX content before parsing; retry local conversion from the saved source. Reject unsupported download locations. |
| P4-I5: Director/UI integration | Preserve proposal state; surface queued/running/recovering/conversion-failed/unknown outcomes and explicit next actions. |
| P4-I6: Migration and support | Preserve old completed animations; treat old interrupted records without provider IDs as unrecoverable/unknown, not safe-to-resubmit. |

**Idempotency boundary.** Local job IDs and fingerprints prevent repeat application submissions. They do not close the remote acknowledgement crash window on their own. Verify any provider idempotency capability before depending on it; queue APIs expose request IDs for status/result retrieval. [E4]

**Storage discipline.** Use atomic records, per-job locks, and a single server per data directory as today. Persist the source before the derived animation and record versions independently so a new retargeter cannot silently replace an approved take.

**Dependencies.** P1 provides traces; P5 and P6 benefit from retained source motion. This reliability work can ship before P2 or P3 if interrupted work is a frequent problem.

<!-- page -->
# P4 / Resumable motion jobs
## Verification, release, and operation

| Interruption point | Expected recovery |
| --- | --- |
| Before job creation completes | No remote request starts without the durable input record. |
| During submit, no persisted provider ID | Mark submission_unknown; do not auto-submit again. |
| After request ID is persisted | Resume polling the same provider request. |
| During source download | Retry retrieval with the saved ID; reject oversized or invalid content. |
| After source save, before conversion | Retarget from local FBX without any new paid request. |
| After animation save | Return the existing completed animation and provenance. |
| After user cancellation | Do not apply motion; distinguish local cancellation from remote completion. |

**Test construction.** Use fake provider transitions and controlled storage failures at every boundary. Recreate the server against the same temporary data directory. Count remote submits explicitly. Test concurrent duplicate POSTs, input conflicts, transient failures, permanent errors, and outdated retarget versions.

**Director acceptance.** A recovered result belongs to its original project and proposal. Editing the scene while it runs triggers the existing refresh/review path. Cancelling, replacing, or opening another project cannot cause a late result to mutate the wrong scene.

**Acceptance gates.** Known-ID restart cases make zero new submit calls. Identical request repeats reuse the job. Changed inputs return a conflict. Local conversion retry reuses saved source bytes. Completed old-format records remain readable. Every unknown state gives a concrete reconciliation instruction.

**Rollout.** Start with new jobs using the new schema while reading old records. Exercise injected restarts before a limited live test. Do not run two recovery implementations against the same data directory.

**Rollback.** Stop new-format submissions and keep the compatibility recovery reader for in-flight jobs. Do not roll back to code that treats new states as absent work. Preserve all records and raw assets; create a backup before a schema-affecting downgrade.

**Maintenance.** Review stuck jobs, unknown submissions, repeated downloads, and disk usage. Define raw-motion retention independently from selected animation retention. Store a seed for reproducibility, while acknowledging provider model/version changes can still affect results. [E5]

<!-- page -->
# P5 / Better source motion
## Discovery and requirements

**Problem.** Current retargeting preserves major joint motion and adapts proportions, but it is not a general contact solver. Adjacent animation blocks do not overlap, and the editor holds poses in gaps. This leaves room for sliding feet, abrupt joins, and hands that do not meet furniture. Existing demo-specific grounding tests do not establish a general correction system. [R2, R6]

**Desired behavior.** A creator can improve a selected motion segment with a previewable, reversible correction, then render exactly the approved result into the guide.

**P5-R1: Preserve the source.** Keep original tracks and generated-source provenance. Corrections must be reversible and produce one coherent undoable edit when applied.

**P5-R2: Foot contacts.** Support an explicit planted-foot interval and optional contact suggestions. Use floor height, world-space foot movement, and user confirmation; do not classify jumps or deliberate slides as planted automatically.

**P5-R3: Hand targets.** Allow a hand to approach a world-space target or an object-local anchor over an interval. Animated object anchors must be evaluated at the same scene time as the body.

**P5-R4: Transitions.** Smooth a join over a defined source/timeline window while preserving clip durations and protected poses. Respect the current no-overlap clip contract; a first release can bake the join into boundary keys instead of introducing overlapping clips.

**P5-R5: Retiming and rigs.** Evaluate contacts after source-window and velocity time mapping. Validate behavior on scaled characters and define what happens when the character or timing changes.

**Proposed fixture targets.** For explicitly planted intervals on a 1.9 m test character: horizontal foot drift under 2 cm and floor penetration under 1 cm. Reachable hand targets should settle within 3 cm. These are starting tolerances for controlled fixtures, not guarantees for arbitrary anatomy or motion.

**Exclusions.** No full-body physics, automatic collision avoidance, finger articulation, arbitrary furniture understanding, or guarantee that Seedance preserves exact contacts.

<!-- page -->
# P5 / Better source motion
## Architecture and implementation work

**Proposed first-release design.** Use an offline correction preview and bake approved results into editable canonical tracks. This limits runtime complexity and keeps guide rendering consistent with the editor. Persist correction provenance separately from the original clip; later procedural playback can be evaluated as a separate architecture decision.

**Solver sequence.** Sample the unmodified animation at the current mapped time. Resolve floor and object anchors. Apply bounded pelvis/root compensation if permitted. Solve two-bone leg or arm chains with a stable bend direction. Blend corrections near interval boundaries. Convert solved joint transforms back through the canonical rig adapter.

| Work package | Implementation and deliverable |
| --- | --- |
| P5-I1: Motion diagnostics | Build fixtures for walk, turn, reach, sit, jump, and clip join. Measure foot displacement, penetration, hand error, and boundary continuity. |
| P5-I2: Constraint contract | Define effector, interval, anchor space, weight, blend window, solver version, source signature, and character identity. |
| P5-I3: Foot correction | Add explicit contact intervals first; introduce automatic suggestions only after labelled fixture evaluation. |
| P5-I4: Hand correction | Implement reachable targets, stable pole/bend direction, joint bounds, and visible unreachable-target feedback. |
| P5-I5: Transition baking | Blend root transforms and joint quaternions, preserve signed-turn intent where needed, and maintain existing clip ownership. |
| P5-I6: Editor integration | Preview, apply, undo, and restore original motion. Invalidate a pending correction when its source, rig, or timing changes. |

Touchpoints: motionRetarget.ts, rigAdapter.ts, project.ts, clips.ts, velocity.ts, store.ts, timeline controls, and rendering fixtures. P4's retained source makes alternative retarget/correction versions easier to compare. [R2, R6]

**Failure behavior.** Reject nonfinite transforms and singular chains. Clamp unreachable targets with clear feedback rather than stretching anatomy silently. A failed correction leaves the original clip untouched.

**Frame choice.** Solve on deterministic sample times. If key reduction is introduced, measure maximum position/orientation error and preserve contact boundaries. Do not optimize key counts before correctness is established.

<!-- page -->
# P5 / Better source motion
## Verification, release, and operation

| Test | Required evidence |
| --- | --- |
| Feet | Planted, walking, turning, stepping, airborne, and deliberate-slide fixtures distinguish intended contact from free motion. |
| Hands | Reachable and unreachable anchors; moving props; left/right chains; stable elbows; no nonfinite results. |
| Timing | Split, trimmed, stretched, reversed-intent rotation paths, and velocity-retimed clips preserve the intended constraint intervals. |
| Transitions | Root continuity and joint continuity are measured immediately before/after joins; no accidental duration or clip ownership change. |
| Edit lifecycle | Preview has no saved side effect; Apply is undoable; restore-original works; reload reproduces the same baked result. |
| Rendering | Editor, thumbnail, guide, and decoded video frames use the same corrected pose at matched times. |

**Numerical gates.** On declared fixtures, meet the 2 cm foot-drift, 1 cm penetration, and 3 cm reachable-hand targets, or document an approved revised tolerance before release. Require no invalid transforms and no unintended limb scaling. Compare total trajectory change so a contact fix does not radically change the performance.

**Visual acceptance.** Review side-by-side uncorrected/corrected playback from two camera angles. Check knees, elbows, balance, timing, and intentional airborne movement. Numerical contact success alone can still look unnatural.

**Rollout.** Ship manual foot contacts first, hand targets next, transitions third. Keep corrections opt-in. Automatic suggestions should expose confidence and remain reviewable; they must not silently rewrite existing takes.

**Rollback.** Disable creation of new corrections. Already baked tracks continue playing as ordinary animations. Preserve the original clip and correction provenance so creators can restore the unmodified performance.

**Maintenance.** Expand the fixture set when a new failure class appears. Record solver version with corrected results and never recompute saved takes automatically on version upgrades. If P6 changes body proportions, invalidate pending corrections and require a new preview rather than silently reusing old constraints.

**Definition of done.** Controlled solver tests, visual acceptance examples, undo/restore coverage, documented tolerances, explicit unsupported cases, and a release that cannot damage the source motion.

<!-- page -->
# P6 / Full human characters
## Discovery and requirements

**Problem.** The renderer loads a fixed mannequin GLB and expects specific bone names. Appearance controls change its materials or body texture; they do not add human anatomy, hair, or clothing. The separate static-object GLB validator rejects skins and animation data. Replacing the asset file blindly would therefore be unsafe. [R7]

**First-release scope.** Add one bundled, appropriately licensed human character alongside the mannequin. Keep the 17 canonical body controls and existing animation workflow. Custom uploads, arbitrary rigs, and facial animation follow only after the bundled path is proven.

**P6-R1: Per-character selection.** Save a stable character asset ID and rig-profile version per humanoid. Older scenes without this field use the current mannequin. One character's materials, skeleton, and selection effects must not affect another.

**P6-R2: Rig compatibility.** Define a mapping for all required controls, neutral-pose corrections, root orientation, units, normalization, and limb proportions. Preserve additional bones needed for deformation even if the editor does not expose them.

**P6-R3: Appearance fidelity.** Preserve original skin, eyes, hair, and clothing materials by default. Do not apply the mannequin's body tint or joint-material naming rules to every human material.

**P6-R4: Complete asset readiness.** Thumbnail, Director capture, viewport, and guide export must all await model and texture loading. A missing asset must produce an actionable error or an explicit fallback choice, not an invisible character in a submitted guide.

**P6-R5: Provenance and budgets.** Document source, license, redistribution rights, asset version, texture dimensions, triangle count, bones, and compressed size. Choose performance budgets from P1/P2 measurements before committing the asset.

**Outcome hypothesis.** A more human-looking guide may improve visual conditioning, but this must be tested with comparable Seedance outputs. It does not guarantee identity retention or turn the guide into a strict motion-control interface.

**Exclusions.** No auto-rigging service, arbitrary character upload, face/lip animation, cloth simulation, or automatic conversion of a photograph into a rigged person.

<!-- page -->
# P6 / Full human characters
## Architecture and implementation work

**Proposed asset registry.** Define characterAssetId -> model path, rig profile, material policy, reference dimensions, source/license, and version. Keep the mannequin entry unchanged. A later custom importer can use a separate validated character-asset role; do not weaken the static-prop validator to accept all GLBs.

**Retargeting strategy.** Preserve canonical animation semantics and add a rig adapter per supported character. Test both joint orientation and root travel against different leg lengths. P4's saved FBX enables a deliberate character-specific retarget if canonical tracks alone produce unacceptable contacts. Never overwrite existing approved animation as a side effect of choosing a character.

| Work package | Implementation and deliverable |
| --- | --- |
| P6-I1: Asset selection | Select a candidate, verify redistribution permissions, and record provenance. If licensing is unclear, do not bundle it. |
| P6-I2: Offline preparation | Normalize scale/axes and neutral pose; check weights, bind matrices, materials, textures, mesh bounds, and supported GLB features. |
| P6-I3: Registry and adapters | Generalize loading and required-bone mapping; preserve full skeletons and independent instances. |
| P6-I4: Project and library | Add optional selection metadata, validation, signatures, object-library round trips, and migration to the mannequin default. |
| P6-I5: Material policy | Keep original materials; expose only intentional overrides; handle hair transparency and selection highlighting without corrupting textures. |
| P6-I6: Render integration | Use the registry consistently for viewport, thumbnail, Director snapshot, motion retargeting, and guide export. |
| P6-I7: Character choice UI | Provide a simple supported-character selector, loading state, compatibility feedback, and undoable replacement. |

**Ownership rules.** Skeleton clones must be independent. Track geometry, material, and texture ownership explicitly so disposal does not invalidate shared assets or leak GPU memory. Define whether immutable textures are reference-counted or owned by each instance.

**Dependencies.** Finalize the rig profile before P5's cross-character acceptance. Asset preparation may run earlier; rollout depends on loading, persistence, and guide parity tests.

<!-- page -->
# P6 / Full human characters
## Verification, release, and operation

| Test | Acceptance evidence |
| --- | --- |
| Asset contract | Every required control maps once; weights/bind data are valid; external references and unsupported features are handled explicitly. |
| Rig math | Neutral pose and representative joint rotations round-trip through adapters with tight numerical tolerance. |
| Motion suite | Idle, walk, turn, reach, crouch, jump, and prepared takes retain understandable motion with no inverted limbs or invalid transforms. |
| Instance isolation | Two different characters animate and change appearance independently; deleting one does not break the other. |
| Persistence | Save/open, undo/redo, object library, project migration, and unavailable asset handling preserve identity and animation. |
| Render parity | Skin, eyes, hair, clothing, shadows, and transparency agree in viewport, snapshots, thumbnails, and decoded guides. |
| Performance | Record load time, memory, frame pacing, and guide export time for one and several characters on reference hardware. |

**Acceptance gates.** Legacy scenes remain visually unchanged. The new character passes the fixture suite and per-instance isolation tests. License/provenance is stored with the asset. The agreed performance budget is met, or a visible supported-scene limit is documented before release. Missing textures cannot silently pass guide readiness.

**Quality experiment.** Compare mannequin and human guides with identical motion, camera, direction, and selected appearance references. Review source-guide clarity separately from generated-video quality. Only an approved repeated live comparison can establish whether the human guide improves Seedance results.

**Rollout.** Ship the character as an opt-in choice. Keep the mannequin available. Begin with one verified asset and rig profile; add custom upload only after invalid rigs, material limits, and migration rules are designed as a separate feature.

**Rollback.** Disable new selections but retain the asset loader and saved asset mapping for existing scenes. If an emergency fallback is necessary, ask the creator to choose the mannequin and preserve the original selection metadata for recovery.

**Maintenance.** Version character assets, rig profiles, and licenses. Re-run rig and rendering fixtures after Three.js upgrades or asset re-exports. A content change must invalidate affected guide signatures even if the asset's display name stays the same.

<!-- page -->
# Delivery sequence and dependencies
## A proposed schedule, not a delivery promise

The ranges below are planning estimates for one experienced engineer with part-time product/QA review, an available reference machine, and no major asset procurement delay. They include implementation and focused verification, but exclude provider waiting, external approvals, and unknown licensing work. Refine them after each discovery gate.

| Priority | Effort range | Dependency and first deliverable |
| --- | --- | --- |
| P1: Stage measurement | 3-5 engineer-days | No prerequisite; trace contract and baseline fixtures |
| P2: Direct export | 5-9 engineer-days | P1 for acceptance; working encoder/muxer spike |
| P3: Draft iterations | 3-5 engineer-days | P1 for evidence; explicit single/pair mode |
| P4: Motion recovery | 4-7 engineer-days | P1 contract useful; durable submit/poll boundary |
| P5: Motion correction | 8-14 engineer-days | Stable rig; P4 recommended for source provenance |
| P6: Human character | 5-9 engineer-days | Available licensed asset and supported rig profile |

**Total planning range:** 28-49 engineer-days, approximately 6-10 working weeks for one engineer before external waiting. This is an additive estimate; it is not a claim that every task can run concurrently.

**Suggested releases.** Release A delivers P1 and the P4 recovery foundation so paid work becomes observable and recoverable. Release B delivers P2 and P3 for faster iterations. Release C adds opt-in P5 corrections on the mannequin. Release D adds P6 and reruns correction tests against the human rig. Human asset discovery can begin during A without changing the runtime.

**First five working days, proposed.** Day 1: record fixture scenes and trace requirements. Day 2: implement browser/server spans. Day 3: complete failure-path tracing and capture the first local baseline. Day 4: spike direct export and document compatibility. Day 5: review results and choose the next slice based on measured waiting and interruption frequency.

**Change control.** Each release should be a small set of verified commits. Avoid combining schema migration, exporter replacement, a new rig, and a solver into one change: a visual regression would then be difficult to locate or reverse.

<!-- page -->
# Integrated verification plan
## Evidence required across the complete workflow

| Layer | Existing foundation | Planned additions |
| --- | --- | --- |
| Unit/math | rig, clips, velocity, phone-motion, output-inputs tests | Timestamp math, traces, cache identity, contact constraints, rig profiles |
| Server/provider | api, providers, image-jobs, director-api tests | Motion restart matrix, upload-cache scope, unknown submission, source retry |
| Real media | guide-export and guide-frames tests | Direct-export decoded frames, duration, color, framing, codec fallback |
| Browser | output, workflow, shot-camera, phone-camera, humanoid-appearance tests | Mode choice, cancellation, recovery, character switch, guide parity |
| Live/device | Manual acceptance documented in README and phone docs | Bounded provider benchmarks and physical phone recordings |

**Standard commands.** Run npm test and npm run build for implementation changes. Run npm run test:browser for affected interactions, using focused specs during development and the agreed regression set at release. Test servers use isolated data and mocked providers. Never interpret a mocked successful video as proof of live model access or visual quality. [R8]

**Fixture matrix.** Cover 4/5/10-second shots; saved camera and Orbit framing; one and multiple humanoids; textured props and skybox; phone camera takes; trimmed/split/velocity-retimed clips; cold and warm assets; supported and unsupported encoder configurations; restarts and lost responses.

**Performance protocol.** Hold fixture bytes and hardware stable. Warm up once, run repeated samples, keep outliers and errors visible, and compare local preparation separately from provider turnaround. Report the number of runs, median, spread, failures, and cache state. Do not mix different models or resolutions into one speed average.

**Live quality rubric.** Score action/timing adherence, camera adherence, contact quality, identity consistency, appearance match, and visible artifacts. Use the same prompts/references for comparisons and retain provenance. A small pilot is exploratory; approve a larger comparison only if the product decision requires it.

**Release stop conditions.** Duplicate paid submission, lost saved motion, wrong-project application, stale guide acceptance, missing character/texture in output, or material timing corruption blocks release regardless of speed gains.

<!-- page -->
# Risks, tradeoffs, and open decisions
## What must be resolved before each release

| Risk or decision | Mitigation and owner |
| --- | --- |
| Polling hides exact queue boundaries | Label timestamps as observed; engineering owns trace semantics. |
| Device lacks chosen encoder | Probe support and retain MediaRecorder; engineering owns fallback coverage. |
| Direct export changes endpoint timing | Approve one frame-sampling contract and decode-test it; engineering + QA. |
| Upload URLs expire or scope changes | Conservative eligibility and account-scoped keys; engineering verifies provider behavior. |
| Remote submit accepted before ID save | Keep submission_unknown and reconcile; do not claim exactly-once without provider support. |
| Contact correction looks unnatural | Opt-in preview, fixture tolerances, source restoration; product owns visual acceptance. |
| Human asset cannot be redistributed | Verify permissions before bundling; asset owner retains license evidence. |
| New rig changes foot travel | Test limb proportions, root displacement, and contacts together; animation engineering. |
| Rollback cannot read new data | Add compatible readers first; retain raw assets and backups; release owner. |

**Decisions for the first planning review.** Name the reference Windows machine and browser versions; select three benchmark scenes; agree on local trace retention; choose the first human asset candidate; define whether the 30% local-export target is the right release threshold after the baseline.

**Decisions before live trials.** Specify the fal/Google account, exact endpoints, request counts, scene/reference fixtures, and spending ceiling. Decide who reviews visual results and what evidence is sufficient to change default model or resolution labels. This document authorizes no new provider expenditure.

**Product boundary.** Adding a realistic human mesh improves the source render. It does not make Seedance a deterministic renderer. If exact geometry, camera trajectories, or identity must be guaranteed in a final deliverable, assess a separate direct-3D-render output path rather than promising those guarantees from reference-to-video generation.

**Operational ownership.** Engineering maintains traces, schemas, adapters, and tests. Product chooses quality/performance tradeoffs. QA or the release owner signs the evidence checklist. No role should report a proposed target as an achieved measurement.

<!-- page -->
# Repository source map
## Current implementation evidence

These references identify the implementation inspected for this plan. Paths are relative to the Composition repository at commit 562c946. Code is the authority where older explanatory prose is less specific.

| ID | Files and responsibility |
| --- | --- |
| R1 | src/scene/guideExport.ts: real-time recorder and hidden-tab handling. src/scene/Viewport.tsx: guide snapshot, asset readiness, camera framing, clean render. server/media.ts: H.264 conversion and first/last decoded frames. |
| R2 | server/motionJobs.ts: motion lifecycle and restart failure behavior. server/providers.ts: Hunyuan submit/poll/download and seed. src/scene/motionRetarget.ts: 17-joint mapping and 19 baked tracks. server/director.ts: approval, recovery, and stale-scene flow. |
| R3 | src/components/OutputImages.tsx and src/core/outputImages.ts: reference selection and gallery behavior. server/imageJobs.ts: sequential matched frames, persisted requests, and partial results. docs/output-direction.md: current image workflow. |
| R4 | server/jobs.ts: video fingerprints, submission, polling, and recovery. server/providers.ts: fal uploads and Seedance payload. server/storage.ts: atomic asset/job persistence. server/index.ts: background video polling. |
| R5 | src/components/OutputPage.tsx: automatic guide preparation and generation lifecycle. src/core/videoModels.ts: model labels and defaults. src/core/proposals.ts: scene signatures and reference ordering. src/core/project.ts: persisted project contracts. |
| R6 | src/core/clips.ts and src/core/velocity.ts: block timing, splitting, and retiming. src/core/phoneMotion.ts and src/scene/phoneCamera.ts: phone alignment and camera takes. tests/rig.test.ts: existing rig/demo grounding fixtures. |
| R7 | src/scene/mannequin.ts: fixed GLB and required bone mapping. src/scene/rigAdapter.ts: neutral-pose conversion. src/scene/humanoidAppearance.ts: current material overrides. src/core/modelAsset.ts: static-prop GLB validation. |
| R8 | AGENTS.md, package.json, README.md, docs/api.md, docs/phone-camera.md, and tests/: project validation workflow and limits of mocked/live acceptance. |

**Audit note.** This is a documentation and design deliverable. No implementation change, paid generation, device acceptance run, or speed benchmark was performed to create it. Tests described in the priority sections are future release requirements, not results claimed by this report.

<!-- page -->
# External references and glossary
## Provider and browser documentation

Official sources checked September 24, 2026. Provider schemas and browser capabilities can change; recheck the exact selected endpoint during implementation. The engineering designs and target metrics in this playbook are proposals, not claims made by these sources.

**E1. WebCodecs API, MDN.** Per-frame encoding, configuration support, resource handling, and the need for a separate container muxer.

[developer.mozilla.org/en-US/docs/Web/API/WebCodecs_API](https://developer.mozilla.org/en-US/docs/Web/API/WebCodecs_API)

**E2. Seedance 2.0 Fast reference-to-video, fal.** Guide/reference inputs, resolution options, duration schema, and output format.

[fal.ai/models/bytedance/seedance-2.0/fast/reference-to-video/api](https://fal.ai/models/bytedance/seedance-2.0/fast/reference-to-video/api)

**E3. Seedance 2.0 Mini reference-to-video, fal.** Alternative existing model tier and reference-input contract.

[fal.ai/models/bytedance/seedance-2.0/mini/reference-to-video/api](https://fal.ai/models/bytedance/seedance-2.0/mini/reference-to-video/api)

**E4. Asynchronous inference queue, fal.** Submit, status, and result lifecycle using remote request IDs.

[fal.ai/docs/documentation/model-apis/inference/queue](https://fal.ai/docs/documentation/model-apis/inference/queue)

**E5. Hunyuan Motion API, fal.** Prompt, duration, seed, and FBX/raw-motion output contract.

[fal.ai/models/fal-ai/hunyuan-motion/api](https://fal.ai/models/fal-ai/hunyuan-motion/api)

| Term | Meaning in this plan |
| --- | --- |
| Retargeting | Translating motion between skeletons with different proportions and joint axes |
| Guide | The rendered scene video used as a visual motion reference |
| Muxing | Packaging encoded video chunks and timing into a playable file |
| Idempotency | Repeating the same logical request without repeating its intended side effect |
| IK / contact solving | Computing joint rotations so a hand or foot reaches a specified target |
| Provenance | The source, settings, versions, and ownership evidence behind an asset or result |
