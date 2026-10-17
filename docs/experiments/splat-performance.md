# Gaussian preview performance experiment

Branch: `experiment/gaussian-preview-performance`. Measured 2026-09-30 using the existing 500,000-splat workshop, mannequin, and three procedural props. No new paid generation.

## Retained change

Cap **environment editor previews** at device pixel ratio 1. Preserve antialiasing, all 500k splats, and the existing ratio-2 cap for scenes without an environment. Director captures and guide exports own separate fixed-size renderers and are unchanged. This trades high-DPI preview sharpness for responsiveness; CSS overlays retain their normal resolution.

In the actual editor, at 1440x1000 CSS pixels and simulated device scale 2:

| | Before | After |
|---|---:|---:|
| Drawing buffer | 2880x2000 | 1440x1000 |
| Moving-camera median interval | 62.5 ms | 20.9 ms |
| Moving-camera p95 interval | 125.1 ms | 45.9 ms |

One before/after smoke comparison, 200 camera updates with the first 20 discarded, no browser errors. A subsequent run using the committed viewport harness measured 20.8 ms median / 41.7 ms p95 after the change, again without errors. These are requestAnimationFrame intervals, not GPU timer queries or a guarantee of displayed FPS. The script also exercises camera edits and editor UI work. The change benefits high-DPI displays; ratio-1 displays already use this resolution.

## Isolated rendering experiments

Edge headless on AMD Radeon 860M / ANGLE D3D11, 1280x720 CSS viewport. Two rounds, second in reverse order; 60 warmup frames, 180 stationary and 180 moving frames per case. New browser context per case, same scene and path. No concurrent GPU benchmark runs. The isolated harness reproduces scene lighting and objects but excludes editor UI, collider loading, selection overlays, and animation tracks. Headless scheduling and driver caches affect results; compare settings within this run, not against unrelated benchmarks.

| Setting | Moving median, round 1 / 2 | Moving p95, round 1 / 2 |
|---|---:|---:|
| 500k, AA on, ratio 1 | 16.6 / 16.7 ms | 33.3 / 33.4 ms |
| 500k, AA off, ratio 1 | 12.6 / 12.5 ms | 29.2 / 29.2 ms |
| 200k LoD, AA off, ratio 1 | 8.4 / 8.3 ms | 20.8 / 16.7 ms |
| 100k LoD, AA off, ratio 1 | 4.2 / 4.2 ms | 12.5 / 8.6 ms |
| 200k LoD, AA on, ratio 1 | 8.5 / 12.4 ms | 20.9 / 20.9 ms |
| 300k LoD, AA on, ratio 1 | 12.6 / 12.5 ms | 33.3 / 29.1 ms |
| 500k, AA off, ratio .75 | 4.2 / 4.2 ms | 12.5 / 12.5 ms |
| 500k, AA on, ratio 2 | 50.1 / 54.1 ms | 103.9 / 103.9 ms |

The two AA-on LoD cases were a separate two-round follow-up. Visual inspection found noticeable detail loss at 100k, softer background detail at 200k, and jagged foreground edges with AA disabled. Keep these as experiments rather than silently lowering source detail. A future interactive preview mode could use 200-300k during navigation and restore 500k after settling.

## What caching buys

Local asset fetch: roughly 25-42 ms in completed runs; not a cold-network benchmark. Initial plain SPZ decode: roughly 119-136 ms. Decoding again from retained compressed bytes still took 111-135 ms. With LoD tree construction, those stages took roughly 1.2-1.7 seconds. A compressed-byte cache cannot eliminate decoding or LoD construction.

Submitting a changed camera on the already resident scene took roughly 9-21 ms. The `firstRenderMs` and `residentShotMs` fields measure CPU-side preparation/submission, **not completed GPU work or time until presentation**, and should not be treated as like-for-like end-to-end load latencies.

The useful next cache is a bounded resident-scene/decoded-data cache keyed by asset ID and decode settings, particularly if LoD is enabled. The editor already retains an unchanged environment across shots; the opportunities are returning to an evicted environment and independent thumbnail/capture controllers. Ownership matters: `SplatMesh.dispose()` disposes its packed splats. Sharing that object blindly would invalidate other consumers. GPU resources still belong to their renderer. Browser HTTP caching and the existing thumbnail image cache already cover repeat downloads/cards.

Idle rendering suppression and persistent thumbnail/guide caching were not implemented or benchmarked in this pass. Safe idle suppression must account for camera damping, asynchronous splat sorting, loaded assets, animation, and phone-camera updates.

## Reproduce

Start `npm run dev`. Use a saved project JSON whose referenced assets exist on that server:

```powershell
node scripts/benchmarks/splats.mjs data/live-set-validation/project.json data/splat-performance
node scripts/benchmarks/viewport.mjs data/live-set-validation/project.json data/splat-viewport
```

The first command runs all eight settings twice and saves JSON plus PNGs. The second runs the real editor on a simulated scale-2 display. Both use isolated browser storage. `BENCH_ORIGIN` overrides localhost:5173; `PLAYWRIGHT_CHANNEL` overrides Edge. To run selected rendering cases:

```powershell
$env:BENCH_CASES='lod-200k-aa,lod-300k-aa'
node scripts/benchmarks/splats.mjs data/live-set-validation/project.json data/splat-performance-aa
```

Recorded numeric evidence: [splat-performance-results.json](splat-performance-results.json). Local screenshots are in ignored `data/splat-performance-clean/` and `data/splat-performance-aa/`. Test coverage in `tests/browser/environments.spec.ts` checks ratio 2 to 1 to 2 as environments are applied/removed, and verifies full 1280x720 guide export while the reduced preview is active.
