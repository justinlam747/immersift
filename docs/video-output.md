# Video output

Choose **Output** in the editor header to open the generation sidebar. The scene and timeline stay editable. Closing the sidebar leaves a compact floating progress card above the timeline; **Open Output** restores the controls and **Minimize** reduces the card to a status chip. There is no composition or video player in the sidebar. Completed results have **Open** and **Download** actions.

Opening Output does not render or submit anything. Enter Direction, select references, model and resolution, then choose **Generate video**. This saves a snapshot of the composition, camera, direction and settings at that moment. Subsequent scene edits apply to the next request; the active export keeps using its snapshot. The model selector offers Seedance Mini, Fast and Standard at 480p or 720p and shows approximate USD prices. Video generation requires the server's `FAL_KEY`.

Seedance accepts whole 4-10 second clips and up to nine image references. Queue times vary; no completion time is guaranteed. Optional image/baseline tools use an explicit **Prepare motion guide** action when a source guide is needed. Reuse a guide while its scene/camera signature remains current. Image generation remains a separate paid action.

After generation, **Regenerate video** snapshots your current scene and settings and displays the next estimated charge. Editing never submits a paid request. The previous video and download remain available until replacement succeeds, including after failure. Output inputs may be locked during an unresolved request, while scene editing continues. Results from older scene snapshots are identified as such. Cost details include the pricing source and saved previous-request estimate.

Progress distinguishes loading composition assets, rendering actual frames, encoding, upload/preparation, provider submission, queueing, provider processing, and output retrieval. Frame counts show measurable export progress; provider processing has an activity indicator and elapsed time, without invented percentages or completion estimates. The first observed provider completion is saved before downloading, so retrieval retries cannot inflate generation time. **Timing details** includes saved stage boundaries, provider request ID and last successful check. Older jobs without timing records show **Not recorded**.

Provider queue position is shown when reported (the UI starts at 1). fal exposes `IN_QUEUE`, `IN_PROGRESS` and `COMPLETED`; a distinct model-starting phase is not guaranteed. Stage boundaries observed during polling are approximate. If a request moves directly from queued to completed between checks, queue time includes unobserved processing time. Status checks and recovery reuse the saved request ID instead of submitting another paid job. Background provider checks use up to four independent slots so a slow download does not hold up later checks for other jobs.

Export builds an independent scene from the saved composition, samples the timeline at exact 30 fps frame times, and encodes frames with WebCodecs in a worker when supported. The renderer has its own objects and camera, and never advances the live editor playhead. Encoding applies backpressure to bound pending frame memory. On browsers without the supported encoder, independent real-time capture remains the compatibility fallback. Local preparation still needs the browser session; closing/reloading it before upload cannot preserve the local renderer. Accepted provider requests remain recoverable.

For quicker drafts, use **Seedance Fast at 480p**, shorten the clip to the minimum useful duration, reuse a current guide and keep only useful references. Compare timings for the same model, duration and resolution before drawing conclusions. Faster export removes the mandatory real-time recording wait where supported; it does not accelerate fal's own model inference. See [fal queue status](https://fal.ai/docs/documentation/model-apis/inference/queue).

LTX is no longer offered. Saved projects using it switch to Seedance Fast for new requests while retaining their existing job and output references. Previously submitted LTX jobs can finish polling, and their stored estimates remain historical values.

## Estimates

Public fal prices checked September 25, 2026. These are video-only estimates, excluding separate image generation; final provider billing may differ. A five-second guide and five-second output are estimated as follows:

| Model | 480p | 720p | Source |
| --- | ---: | ---: | --- |
| Seedance Mini | $0.58 | $1.24 | [fal Mini pricing](https://fal.ai/models/bytedance/seedance-2.0/mini/reference-to-video) |
| Seedance Fast | $0.65 | $1.45 | [fal Fast pricing](https://fal.ai/models/bytedance/seedance-2.0/fast/reference-to-video) |
| Seedance Standard | $0.81 | $1.81 | [fal Standard pricing](https://fal.ai/models/bytedance/seedance-2.0/reference-to-video) |

Mini uses published output/input rates of $0.0721/$0.0433 per second at 480p and $0.1547/$0.0928 at 720p. Fast and Standard use the provider's token formula: output pixels × 24 × (guide seconds + output seconds) / 1024. Their rates are $0.0112 and $0.014 per 1,000 tokens respectively, with the documented 0.6 multiplier for video-input requests. We estimate 16:9 output at 854×480 or 1280×720; actual provider dimensions can vary.

The UI and server share `src/core/videoModels.ts`. Update its rates and checked date when fal pricing changes. The server saves a cost snapshot on each new job; reloads and retries show that snapshot. Existing jobs without a snapshot show **Not recorded**, and their results remain downloadable.
