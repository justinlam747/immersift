param([string]$Python = 'python', [string]$TorchIndex = 'https://download.pytorch.org/whl/cu128')
$ErrorActionPreference = 'Stop'
$workspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$runtime = Join-Path $workspace 'data/perception'
$venv = Join-Path $runtime 'venv'
$interpreter = Join-Path $venv 'Scripts/python.exe'
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
if (-not (Test-Path -LiteralPath $interpreter)) {
    & $Python -m venv $venv
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the perception virtual environment. Pass -Python with a Python 3.10+ executable.' }
}
$cache = Join-Path $runtime 'pip-cache'
& $interpreter -m pip install --cache-dir $cache --upgrade pip setuptools wheel
if ($LASTEXITCODE -ne 0) { throw 'Could not install Python packaging dependencies.' }
# CUDA 12.8 wheels include the RTX 5060 Blackwell architecture. CPU wheels cannot meet the live target.
& $interpreter -m pip install --cache-dir $cache 'torch==2.11.0' 'torchvision==0.26.0' --index-url $TorchIndex
if ($LASTEXITCODE -ne 0) { throw 'Could not install CUDA PyTorch.' }
$previousCudaBuild = $env:SAM2_BUILD_CUDA
try {
    # The optional connected-components extension requires a separate compiler; core SAM inference does not.
    $env:SAM2_BUILD_CUDA = '0'
    & $interpreter -m pip install --cache-dir $cache --no-build-isolation -r (Join-Path $PSScriptRoot 'requirements.txt')
    if ($LASTEXITCODE -ne 0) { throw 'Could not install the official SAM2 package.' }
} finally { $env:SAM2_BUILD_CUDA = $previousCudaBuild }
$checkpoint = Join-Path $runtime 'sam2.1_hiera_tiny.pt'
if (-not (Test-Path -LiteralPath $checkpoint)) {
    $partialCheckpoint = Join-Path $runtime 'sam2.1_hiera_tiny.pt.partial'
    Invoke-WebRequest -Uri 'https://dl.fbaipublicfiles.com/segment_anything_2/092824/sam2.1_hiera_tiny.pt' -OutFile $partialCheckpoint
    Move-Item -LiteralPath $partialCheckpoint -Destination $checkpoint -Force
}
& $interpreter -c 'import torch; assert torch.cuda.is_available(), "CUDA GPU is unavailable"; assert torch.cuda.get_device_capability()[0] < 12 or "sm_120" in torch.cuda.get_arch_list(), "Install Blackwell-compatible PyTorch"; print("PyTorch", torch.__version__, "CUDA", torch.version.cuda, torch.cuda.get_device_name()); print(torch.ones(1, device="cuda").item())'
if ($LASTEXITCODE -ne 0) { throw 'PyTorch cannot execute on the GPU. Check the NVIDIA driver and CUDA wheel compatibility.' }
Write-Host 'Ready. Run npm run perception:start in another terminal.'
