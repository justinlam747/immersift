# Video output

Choose **Output** in the editor header. Video preview and generation controls are on the left; Direction, image generation and references are on the right. The model selector offers Seedance Mini, Fast, and Standard, at 480p or 720p. Every option uses the motion guide. Each model choice shows an approximate USD price for the current clip; the cost panel updates with model and resolution changes. Generating video requires the server's `FAL_KEY`.

Seedance accepts whole 4–10 second clips and up to nine image references. Queue times vary; no completion time is guaranteed.

After generation, edit **Direction**, visual baseline, references, model or resolution on the same page. **Regenerate video** uses these current settings and displays the next estimated charge. Editing never submits a video request. The previous video remains playable and downloadable until the replacement succeeds, including after failed attempts. Inputs and generation are disabled while a video request is unresolved; unfinished image work also blocks generation. After scene edits, **Update motion guide** prepares a fresh guide without discarding the finished video.

The compact cost panel shows the next request estimate. Expand **Cost details** for pricing sources and the saved previous-request estimate. Preview tabs compare generated video, motion guide and the selected visual baseline.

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
