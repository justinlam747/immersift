# Performance upgrades — 2026-10-17

Implemented on `codex/performance-upgrades` in the independent managed worktree `C:/Users/Justin/.codex/worktrees/performance-upgrades/immersift`, starting at `59eb90d`. The original checkout was left intact. Measurements below use this laptop's AMD Ryzen AI 7 350 / Radeon 860M, Windows x64, Node 24.14.1 and Edge 155.0.4283.45.

## Changes

- Share one live RGB image stream per phone controller and connection epoch across feed panes and body capture. Reference counting retains it while a consumer remains and releases it after the final consumer closes. Existing inference scheduling and capture ownership are preserved.
- Replace callback-based base64 byte conversion with an indexed copy into a preallocated byte array.
- Prepare timeline keyframes only when the keyframe view needs them, and convert only the displayed object's lanes. Selected-key metadata, key navigation, velocity retiming and trimmed clips retain their existing behavior.
- Compile immutable rotation routes once per scene sampler, index nonzero segments, and use binary search during playback. Mutable authoring continues through the generic sampler. Each joint adapter reuses its own Euler/quaternion scratch objects.
- Repair the production benchmark's phone pairing flow and explicitly negotiate JPEG for its synthetic sender. Add validated repeat/sample settings and separate, repeatable microbenchmark commands.

## CPU workload measurements

These compare retained generic/original operations with optimized operations in a single warmed Node process. They measure CPU work, rather than displayed FPS, GPU time or physical phone latency. Scene fixtures pass project validation before timing.

| Workload | Before | After | Result |
|---|---:|---:|---|
| Timeline: 16 objects, 96 tracks, 11,520 retimed keys; two visible lanes | 22.937 ms | 0.404 ms | 56.8× faster; 240 keys converted |
| Timeline: collapsed, block or workflow-video mode | 11,520 converted keys | 0 converted keys | Preparation below 0.001 ms reporting precision |
| Rotation route: 64 points | 10.72 µs/sample | 0.89 µs/sample | 12.0× faster |
| Rotation route: 1,024 points | 178.24 µs/sample | 1.09 µs/sample | 162.9× faster |
| Rotation route: 4,096 points | 828.35 µs/sample | 1.61 µs/sample | 515.3× faster |
| Joint adapter: 500,000 applications | 208.65 ms | 117.48 ms | 43.7% less CPU time |
| Base64 bytes: 80 KiB | 4.36 ms | 0.09 ms | 50.6× faster |
| Base64 bytes: 200 KiB | 10.22 ms | 0.72 ms | 14.1× faster |
| Base64 bytes: 300 KiB | 18.37 ms | 0.56 ms | 32.7× faster |
| Shared live RGB: 30 frames, four consumers | 120 Image requests | 30 Image requests | 75% fewer requests |

Route compilation cost was 0.41–1.50 ms per measured track and is paid when creating the immutable scene sampler. Recreate that sampler after edits. The RGB count uses a deterministic fake Image implementation: it verifies sharing, without timing actual pixel decoding. Byte conversion includes `atob`; it does not time JPEG decompression. Results vary with runtime and host load.

Timeline timings use seven trials after one warmup; route/adapter timings use seven trials after warmup with alternating order. Byte conversion uses five warmups and the median of five trials of 40 iterations. Exact values, rounds and fixture sizes are in the [recorded evidence](performance-upgrades-2026-10-17-results.json).

## Production browser comparison

Both bundles ran serially with the same mock services, 1440×1000 viewport, device scale 1, three repetitions and two-second samples. Each bundle produced 33 complete records: idle/playback for 1/8/24 characters, idle/playback for a synthetic Gaussian environment, and connected/aligned/released phone preview states. The baseline bundle was saved before source edits. The table shows medians across repetitions.

| Scene / mode | Viewport FPS before → after | p95 frame interval before → after | Main-thread busy before → after |
|---|---:|---:|---:|
| 1 character, playback | 59.98 → 59.94 | 16.8 → 16.8 ms | 17.08% → 16.88% |
| 8 characters, playback | 59.98 → 59.98 | 16.8 → 16.8 ms | 22.36% → 23.07% |
| 24 characters, playback | 59.99 → 59.92 | 16.8 → 16.8 ms | 37.97% → 35.68% |
| Gaussian + 8 characters, idle | 59.96 → 59.97 | 16.8 → 16.9 ms | 19.04% → 12.21% |
| Gaussian + 8 characters, playback | 59.98 → 60.46 | 16.9 → 16.9 ms | 32.80% → 24.11% |
| Phone preview, connected | 59.99 → 60.00 | 16.8 → 16.8 ms | 24.76% → 18.78% |
| Phone preview, aligned | 59.98 → 60.38 | 16.8 → 16.8 ms | 21.66% → 17.45% |
| Phone preview, released | 60.39 → 59.95 | 16.8 → 16.8 ms | 19.59% → 18.25% |

Character-only idle scenes rendered zero frames in both builds; the existing render suppression still works. The measured FPS remains around the renderer's 60 FPS budget. Main-thread percentages are directional observations from short, sequential runs; host load and garbage collection vary, including one small increase in the 8-character case. This does not establish a broad FPS speedup or isolate which optimization caused a whole-app change.

The Gaussian fixture has only 357 synthetic splats. It cannot characterize a 500k/2M environment. The phone fixture sends local WebSocket poses at roughly 28–29 Hz and receives rate-limited JPEG previews at roughly 6 FPS in both builds. It does not exercise a physical iPhone, Wi-Fi, WebRTC, live tracking inference or a full motion-to-photon path. The high-frequency requestAnimationFrame probe is reported separately from actual viewport frames. Quick mode excludes the full benchmark's scrub/orbit scenarios.

Production timings were recorded before the final new-pane freshness guard. The measured phone mode sends poses and receives outgoing scene previews; it does not exercise incoming RGB feed adoption. Final unit/build/browser checks cover that guard separately.

Home JavaScript transferred 313,134 → 313,403 bytes in this harness. Median DOMContentLoaded was approximately 344 → 343 ms, with individual samples spanning 211–2,666 ms before and 240–2,252 ms after. Startup and bundle size are not improved by this pass. Heap samples are recorded but are not retained-memory or leak measurements.

## Validation

- `npm test -- --maxWorkers=2`: 158 files, 1,402 tests passed.
- `npm run build`: TypeScript and production build passed; existing large-chunk warning remains.
- Final relevant browser run: 29 passed, covering body capture, phone feeds/sidebar, animation blocks and timeline navigation. The command excluded five assertions reproduced unchanged on baseline `59eb90d`: two long-name tests use an ambiguous global Camera-option locator, and three timeline-theme tests expect a different focus outline color in this Edge version. The initial 34-test run also caught a new shared-image remount regression; the freshness guard and its failing-before/passing-after unit test fixed it, and the browser case now passes.
- Three focused microbenchmark commands passed with schema-valid scene fixtures.
- Implementation critic, reuse/quality/efficiency reviews, benchmark fixture review and observer pass completed.

## Reproduce

Run commands from the performance worktree. Each microbenchmark writes JSON under ignored `test-results-performance/`.

```powershell
npm run test:performance:tracking
npm run test:performance:timeline
npm run test:performance:cpu
npm run build
$env:PERF_REPETITIONS='3'
$env:PERF_SAMPLE_MS='2000'
$env:PERF_OUTPUT='test-results-performance/report.json'
npx tsx scripts/performance.ts --quick
```

For a local baseline comparison, the preserved pre-edit bundle is at `.tmp/baseline-dist`. Set `PERF_DIST_DIR='.tmp/baseline-dist'` and a different `PERF_OUTPUT`, run the same command, then clear `PERF_DIST_DIR` before measuring the current `dist`. A fresh checkout needs its own baseline build at `59eb90d`. `npm run test:performance` builds and runs the longer suite, including scrub/orbit workloads. Keep CPU/GPU-intensive work and browser tests out of measurement runs. All benchmark providers are mocks and project data uses an isolated temporary directory.

## Next priorities

1. **Dense splat frame time.** `src/scene/environment.ts` currently disables LOD and supports up to two million splats. Measure real 500k/2M assets in single and split views, including p95 frame intervals, GPU memory and visual comparisons. Then evaluate LOD or adaptive preview budgets. The synthetic benchmark cannot choose a quality setting.
2. **Initial JavaScript.** The 1.11 MB uncompressed entry contains WebGLRenderer despite lazy Editor loading. Inspect the home route's import graph and separate renderer dependencies from the initial route. A single Three vendor chunk alone would still load eagerly. Gate changes on cold-home transferred bytes, parse time, long tasks and editor opening time, while preserving immediate sidebar controls.
3. **Project thumbnails.** `src/scene/projectPreview.ts` loads full environments, synchronously encodes images and keeps only an in-memory thumbnail cache. Persist previews by project revision and measure downloads, long tasks and time until visible previews are ready on a populated home page. Account for invalidation and storage bounds.
4. **Physical phone streaming.** `src/scene/phonePreview.ts` starts at high quality / 60 FPS; its existing adaptation reduces frame rate after sustained slow diagnostics. Measure device-to-editor p50/p95 latency and WebRTC statistics before testing adaptive resolution or bitrate. The local JPEG fixture cannot establish end-to-end latency or appropriate defaults.
