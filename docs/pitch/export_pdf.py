"""Make a faithful PDF preview from the visually reviewed slide renders.

The PPTX is the editable original; this PDF is a raster preview for sharing.
"""
from pathlib import Path
from reportlab.pdfgen import canvas
from pypdf import PdfReader
import shutil
import subprocess

root = Path(__file__).resolve().parents[2]
build = root / 'research' / 'pitch-build'
output = root / 'docs' / 'pitch' / 'output' / 'Immersift-YC-W27.pdf'
pdf = canvas.Canvas(str(output), pagesize=(960, 540))
pdf.setTitle('Immersift — YC W27 pitch and research appendix')
pdf.setSubject('12-slide pitch plus 6-slide research appendix; editable original supplied as PPTX')
for i in range(1, 19):
    pdf.drawImage(str(build / f'slide-{i:02d}.png'), 0, 0, width=960, height=540)
    pdf.showPage()
pdf.save()
assert len(PdfReader(output).pages) == 18
renderer = shutil.which('pdftoppm')
if not renderer:
    raise RuntimeError('pdftoppm is required to inspect the exported PDF.')
subprocess.run([renderer, '-png', '-r', '96', str(output), str(build / 'pdf')], check=True)
print('Verified 18-page PDF and rendered every page for visual inspection.')
