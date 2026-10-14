# MVP workflows

PRD v2.0 is implemented on the existing studio and iPhone camera companion. This document describes the retained architecture and remaining acceptance boundaries.

## Data and execution

`src/core/cameraTakes.ts` stores independent world-space camera samples, orientation quaternions, editable tracks, field of view, movement scale, starting transform and recording metadata. Original take data is cloned before editing or rendering. Legacy camera clips receive stable take IDs on project parsing.

`src/core/workflow.ts` defines versioned node types and their typed ports. Connections form a DAG. Configuration edits invalidate only descendants; cached outputs and previous revisions survive. Each revision preserves upstream revision IDs and outputs, its own configuration, and the source scene where relevant. Metadata ports remain available in the data model but the editor emphasizes creative nodes.

**Import camera blocks** freezes selected timeline camera movements into separate takes and render branches. The optional take `playbackClip` retains exact source windows, easing and velocity timing at arbitrary frame rates. The movement starts at zero within the current scene; importing a camera movement does not extract the original timeline interval for other objects. Reference duration remains the block's exact length, including blocks shorter than the editor's two-second composition minimum. AI generation retains its whole 4–10 second reference requirement.

The **Output** (`video-output`) node accepts both reference and generated videos. `clipOrder` stores connection IDs, so layout changes do not alter playback order. New connections append after explicitly ordered clips. Frozen revisions retain the ordered inputs. `POST /api/workflow/assemble` creates a new silent 720p H.264 MP4 from ordered local asset IDs, normalizes framing and FPS, and checks actual video duration and file sizes. It supports up to 16 clips and 60 seconds; source assets remain unchanged. Each video node exposes its own download.

`src/core/workflowSession.ts` executes a selected target and its ancestors through the existing API/exporter. It preserves provider job IDs across interrupted polling. A provider-reported terminal failure permits a new retry; a transport failure keeps the existing execution scope for recovery. Graph revisions and all referenced media participate in server validation and `.immersift` packaging.

The Scene node captures Gaussian or mesh appearance and object state independently of camera motion. A Camera Take supplies a trajectory. Reference rendering uses the existing canonical sampler and owned export scene. Shortening a shot preserves the original easing and velocity integral. Characters connected to a render operate independently and can use an optional cached motion asset. Environment-only shots remain valid. The restored timeline edits canonical keys, clips, value curves and velocity timing alongside the take library and workflows.

## Provider adapters

The existing fal adapter supports the Seedance 2.0 Mini, Fast and Standard reference-to-video endpoints. `videoModelConditioning` explicitly declares text, appearance images and MP4 reference-video support. The MVP accepts whole 4–10 second output durations, up to nine appearance images, and 480p/720p output. It sends one reference video through `video_urls` and uses the selected 16:9 or 9:16 output framing. Conditioning support communicates eligibility, not a guarantee of exact trajectory adherence. Provider schema: [Seedance Fast reference-to-video](https://fal.ai/models/bytedance/seedance-2.0/fast/reference-to-video/api).

The optional existing `fal-ai/hunyuan-motion` adapter accepts text and duration and requests FBX. The application limits motion to 0.5–10 seconds, inside the provider's documented 0.5–12 second range. `server/motionJobs.ts` parses the returned FBX and `src/scene/motionRetarget.ts` maps its source bone aliases, rest-pose quaternions and root movement onto the canonical mannequin rig. Missing or incompatible rigs fail explicitly; arbitrary rigs and transition choreography are not assumed. Prompt/model/duration changes produce new motion revisions. Unchanged nodes reuse the saved canonical asset. See [fal motion schema](https://fal.ai/models/fal-ai/hunyuan-motion/api).

The hosted integration requires no local GPU. A self-hosted HY-Motion backend is not installed: the upstream table lists minimum VRAM of 26 GB for the standard model and 24 GB for Lite under its stated reduced-memory settings, excluding its optional prompt-engineering model. These requirements are not device inference targets. See [upstream HY-Motion repository](https://github.com/Tencent-Hunyuan/HY-Motion-1.0).

The Tencent community license is not an unrestricted permissive license. Its territory excludes the EU, UK and South Korea; redistribution includes license/notice requirements; the specified large-user commercial threshold needs a separate grant; its output-use restrictions also require review before distributing a product. No Tencent weights are bundled here. Hosted use also follows fal's service terms. The authoritative [Tencent license](https://github.com/Tencent-Hunyuan/HY-Motion-1.0/blob/master/License.txt) controls; these notes are an adapter inventory, not a license grant.

Bundled idle/walk/jog/run clips use the existing Quaternius CC0 library and need no provider. They are selected explicitly; a failed AI request never silently substitutes a different performance.

## Acceptance boundaries

- The new browser suite uses mocked video jobs and real local MP4 encoding. It covers graph persistence, separate generation revisions and comparisons; it does not spend provider credits.
- Test live Seedance and Hunyuan with configured account access, quota and representative rigs before release. Inspect rendered/returned videos manually and record model/request IDs and costs.
- Build and exercise the Swift companion on macOS/Xcode and a physical iPhone. Verify ARKit position/orientation, reset, movement scaling, repeated takes and virtual preview after removing the native MediaPipe dependency.
- The native iOS/iPadOS studio required by the PRD is not present in this repository. Responsive browser controls do not substitute for native UI or sensor acceptance.
- Run the PRD's text-only, static-reference and spatial-reference experiment using comparable prompts, budgets and one model. Compare camera fidelity, positioning, timing, composition, time, cost and attempts. The side-by-side comparison node supports manual evaluation; no adherence score is fabricated.
