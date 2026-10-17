# Desktop SAM hand silhouettes

The phone supplies an RGB image and its matching MediaPipe landmarks. This worker runs **SAM2.1 Tiny** on that RGB image, using palm/finger interior points, a hand box, and separated points on the other hand as negative prompts. SAM supplies image evidence for the hand region; it does not supply 3D position or prove anatomical handedness. Depth fusion and the Kalman estimator remain separate desktop engine stages.

Run once in PowerShell from the project directory:

```powershell
npm run perception:setup
```

If `python` is a Windows Store alias, pass the path to an installed Python 3.10+ interpreter:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File perception/setup.ps1 -Python 'C:/path/to/python.exe'
```

Setup creates `data/perception/venv`, installs CUDA 12.8 wheels for PyTorch 2.11.0 and TorchVision 0.26.0 plus a pinned revision of the official SAM2 repository, downloads only the Tiny checkpoint, and verifies a real GPU operation. All dependencies and weights stay in ignored project data. This download can use several GB. The optional SAM connected-components CUDA extension is disabled; the image predictor does not use that postprocessing.

Start the worker before using POV hand tracking:

```powershell
npm run perception:start
```

It binds to `127.0.0.1:8767`. The existing app server contacts it locally; the phone connects to the app through Wi-Fi. `GET /health` reports readiness/device; `POST /segment` accepts one bounded capture and returns full-image masks as alternating background/foreground run lengths, beginning with background. Each mask is resized to at most 256 pixels per dimension without changing its image coordinate system.

The adapter keeps one inference in progress and one replaceable pending capture. It checks capture sequence/time and mask bounds, expires masks from capture receipt time, and reports unavailable if the model fails or takes too long. It never labels a landmark hull as a SAM silhouette. Unsupported masks are rejected rather than promoted into depth evidence. If segmentation is unavailable, the POV inspector shows that state and existing RGB/depth tracking continues.

To measure warm model compute after setup:

```powershell
data/perception/venv/Scripts/python.exe perception/benchmark.py --frames 10 --hands 2
```

This benchmark uses a generated input and measures SAM inference only. It does not establish segmentation quality, 2–3 cm accuracy, sustained 30 FPS, or phone-to-preview latency; those require synchronized physical captures. CUDA 12.8 and an `sm_120` capable PyTorch wheel are checked for the RTX 5060. If GPU execution fails, update the NVIDIA driver or choose a compatible CUDA wheel with `-TorchIndex`; setup never changes the driver.

Helper tests require only Python, NumPy and Pillow:

```powershell
python -m unittest discover -s perception/tests -v
```

The official SAM2 API and installation guidance are in [Meta's repository](https://github.com/facebookresearch/sam2); choose GPU wheels using [PyTorch's installation selector](https://pytorch.org/get-started/locally/). Meta recommends WSL on Windows. This worker also supports native Windows with the optional extension disabled; verify the actual installed environment with the benchmark.
