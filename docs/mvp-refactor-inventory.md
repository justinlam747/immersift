# MVP refactor inventory

This inventory records the dependency audit for PRD v2.0 and the boundaries used for the refactor. The repository contains a React/Three.js studio, a local Express server, and a Swift ARKit camera companion. It does **not** contain a native iOS scene/workflow editor. The existing studio remains the implementation surface; the companion retains spatial tracking and camera controls. A full native iPhone/iPad studio requires a separate implementation and device acceptance pass.

## Retain

| Responsibility | Existing modules | Dependency decision |
| --- | --- | --- |
| Scene and viewport | `src/scene/Viewport.tsx`, `prop.ts`, `mannequin.ts`, `modelAsset.ts`, `renderMode.ts`, `cameraOptics.ts` | Retain Three.js renderer, mesh loading, transforms, humanoid proxy and camera framing. These also support reference export. Remove joint editing entry points, rather than deleting the rig used for playback. |
| Spatial camera input | `ios/CompositionCamera/MotionController.swift`, `src/scene/phoneCamera.ts`, `src/core/phoneMotion.ts`, `src/core/phonePov.ts` | Retain ARSession, timestamped pose transmission, alignment, movement scaling, look assistance, pause/rebase and camera mapping. Hand tracking is independent and is disabled in every studio-created phone controller. |
| Camera navigation | `src/scene/cameraNavigation.ts`, `desktopPov.ts`, `liveCameraSmoothing.ts`, `livePovSmoothing.ts`, `phonePovProjection.ts` | Retain working phone POV and desktop controls. Basic camera interpolation and smoothing are core infrastructure, not skeletal motion enhancement. |
| Phone connections and preview | `server/phoneRelay.ts`, `src/scene/phonePreview.ts`, `phoneSensors.ts`, `PhonePairingCard.tsx` | Retain QR pairing and independent cameras/POV inputs. Several local phones are inputs to a single user's scene; they are not collaborative project editing or room-based actor sessions. Existing relay source had a user change before the refactor and is not part of cleanup edits. |
| Native camera RGB | `ios/CompositionCamera/CameraPreviewEncoder.swift` | Extract the independent video encoding path from `HandTracker.swift`. Cadence, compression, camera intrinsics, capture revision guard and separate encoder queue are preserved. This removes the active camera preview's MediaPipe build dependency. |
| Canonical animation and rig | `src/core/project.ts`, `clips.ts`, `rotationPath.ts`, `velocity.ts`, `valueGraph.ts`; `src/scene/rigAdapter.ts`, `motionRetarget.ts` | Retain canonical tracks, timestamp-based sampling, clip playback, interpolation, blending and rig retargeting. Old projects can still play authored animation even though advanced authoring interfaces are retired. |
| Reference rendering | `src/scene/guideScene.ts`, `guideFrames.ts`, `guideExport.ts`, `guideEncoder.ts`, `guideEncoding.worker.ts`, `server/media.ts` | Reuse owned scene snapshot rendering and video encoding. Do not replace the existing scene/camera sampler. Reference export now uses mesh environments and retains timing/framing settings. |
| AI video | `src/core/videoModels.ts`, `server/providers.ts`, `videoInput.ts`, `jobs.ts`, `src/core/outputSession.ts`, `src/components/OutputPage.tsx` | Retain functional fal/Seedance integration, job IDs, recoverable polling and stored output media. Explicit conditioning capabilities validate reference-video support. Appearance-image generation stays available where supported. Live service success still requires provider credentials and a paid request. |
| Optional motion generation | `server/motionJobs.ts`, `server/providers.ts`, `src/scene/motionRetarget.ts` | Existing fal Hunyuan Motion endpoint produces an FBX that is retargeted into the canonical humanoid rig. Reuse this adapter. An unconfigured motion backend must not block environment-only camera references. |
| Project persistence | `src/core/projectSession.ts`, `project.ts`, `sceneFile.ts`, `server/storage.ts`, `sceneFiles.ts` | Preserve browser recovery drafts, server JSON project records, content-addressed assets and `.immersift` packages. Legacy v1 projects migrate to v2; legacy v2 tracks/clips remain usable. New takes/workflow revisions extend this format rather than replacing it. |

## Remove from active product

| Feature | Audited boundary | Action and compatibility |
| --- | --- | --- |
| MediaPipe and body/hand capture | `ios/CompositionCamera/HandTracker.swift`; `src/core/phoneHands.ts`, `mediaPipeHands.ts`, `handSignalFusion.ts`, `handEstimator.ts`, `handWorld.ts`, `handCalibration.ts`; `src/scene/handIk.ts` | Remove hand toggles/calibration/overlay from the studio and native UI. Reject retired hand settings in production controllers, including old remote enable/mount packets. No native landmark/body inference runs. Remove MediaPipe package and model from the Xcode target after extracting camera preview. Preserve old source and pure math temporarily for archived regression coverage and data compatibility. |
| Learned hand enhancement | `perception/`, `server/handPerception.ts`, `src/core/handModel.ts`, `handEstimator.ts` | No active MVP UI starts or configures these systems. Native camera preview emits RGB plus camera optics, without landmark/depth analysis frames. Offline scripts remain quarantined; they are not necessary for camera take capture or playback. |
| Gaussian environment workflows | `src/components/EnvironmentImport.tsx`, old `EnvironmentPanel.tsx`, `server/environmentImports.ts`, `environments.ts`, `environmentMeshes.ts`; `src/scene/spark.ts` | The active objects panel uses GLB import. No SPZ/PLY/SPLAT upload, image-to-world generation or splat renderer mode is exposed. A saved environment with a mesh uses that mesh with its existing coordinate transform. A splat-only environment remains in project data, displays a replacement notice and cannot be silently exported as a complete reference. |
| Director agents | `src/components/DirectorPanel.tsx`, `DirectorAgentOptions.tsx`, `src/core/directorSession.ts`, `directorAgent.ts`, `server/director*.ts` | Remove active editor entry and mounted session. Preserve server records and compatibility modules; they are intertwined with historical scene proposals, generation recovery and persisted projects. Do not delete shared motion/provider/asset code with the Director UI. |
| Image-based scene reconstruction | `src/components/SceneKnowledgePage.tsx`, `src/core/sceneKnowledge*.ts`, `server/sceneKnowledge.ts` | Remove active navigation to the old scene-generation page. Historical evidence and generated environment provenance remain readable in saved project data. A workflow graph becomes the active creative model. |
| Professional timeline and rig UI | `src/components/Timeline*.tsx`, `AnimationTimeline.tsx`, `ValueTimeline.tsx`, `VelocityTimeline.tsx`, `Inspector.tsx` | Replace active timeline entry with play/pause, scrub, rewind and loop. Remove selected-joint controls, skeleton helpers and key-authoring shortcuts. Keep underlying tracks/clip math for animation playback and old projects. Basic scene placement remains available. |
| Complex asset construction | `ObjectGenerationPanel.tsx`, `CharacterGenerationPanel.tsx`, generated asset provider modules | Remove generate-object/character sections from active Objects UI. Keep imported/saved assets, simple boxes and multiple independent humanoid proxies. Asset readers and existing provider implementations remain compatible with saved models. |
| Character interactions | Scene/animation code audited | No separate collision/contact/handshake/fighting solver was found. Do not invent a removal or delete shared rig/animation routines. Character playback operates independently. |
| Multiplayer | `phoneMappings`, `server/phoneRelay.ts` audited | No shared-project room or collaborative actor orchestration was found. Keep independent local camera inputs and recording ownership protections. Do not add multiplayer infrastructure. |

## Replace and promote

| Product responsibility | Active implementation |
| --- | --- |
| Environment acquisition | `MeshEnvironmentPanel.tsx`, `/api/environments/mesh/import`, `server/meshEnvironmentImport.ts`, GLB schema and native glTF axes in `src/scene/environment.ts`. Self-contained static GLB scenes use the existing mesh loader; files remain content-addressed local assets. |
| Human performance capture | Optional text-to-motion workflow nodes, canonical humanoid animations, existing saved/basic clips. Camera-only workflows remain independent. |
| Professional editing surface | Scene placement, minimal playback, reusable camera take cards and typed workflow graph. |
| One-off generation | Reference render and generation branches with preserved inputs, outputs and revisions. Existing provider integration is reused. |

## Persisted data and removal constraints

- Browser recovery uses the versioned project JSON under the existing draft key. It is not a separate hand-capture format.
- Server `projects/` records store complete canonical projects. `assets/` use a SHA-256 ID scoped by asset role. Jobs and their provider IDs are stored separately and recovered by their existing services.
- `.immersift` files package a versioned manifest and verified asset bytes; original assets and completed outputs must remain included when a workflow is duplicated/exported.
- Camera recording originally produced canonical animation clips. The take layer retains those compatible clips and adds explicit timestamped camera samples and capture metadata. Animation utilities must not be removed because both sources use them.
- Legacy splat schemas, Spark loading code and associated tests remain in a compatibility boundary. Production viewport, preview and export controllers explicitly disable splats. Removing `@sparkjsdev/spark` completely also requires removing that archived factory branch and its tests; doing so before auditing legacy conversion would discard a supported saved-scene interpretation.
- The old native hand source/model remains in the repository for provenance, but neither is included in the Xcode source/resource phases and MediaPipe has no target package reference. Camera preview has an independent encoder with no inference dependency.
- Native ARKit/device acceptance and the native application build require macOS/Xcode plus a physical phone. Web tests cannot validate ARKit sensor behavior or claim a shipped native iOS editor.

## Regression focus

The refactor adds tests for disabled remote hand settings preserving aligned POV motion, imported GLB axes, legacy mesh promotion and splat-only export rejection. Existing camera mapping, mesh loading, rendering-mode and owned guide snapshot tests remain applicable. Run `npm test`, `npm run build`, and the browser workflow/camera/reference scenarios for the active UI. Retired Director/professional timeline UI scenarios describe the old product and should not be treated as active MVP acceptance.
