"""Build the Composition SDLC playbook PDF.

Requires reportlab. Run from the repository root with Python 3.10+.
Source: docs/motion-handoff-sdlc.md
Output: output/pdf/composition-motion-handoff-sdlc.pdf
The small parser supports only the Markdown constructs used by this document.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.platypus import Paragraph, Spacer, Table, TableStyle

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "docs/motion-handoff-sdlc.md"
OUTPUT = ROOT / "output/pdf/composition-motion-handoff-sdlc.pdf"
QA = ROOT / "tmp/pdfs/motion-handoff-sdlc/layout.json"
PAGE_W, PAGE_H = 612, 792
LEFT, WIDTH = 48, 516
INK = colors.HexColor("#152B34")
ACCENT = colors.HexColor("#127B75")
MUTED = colors.HexColor("#566A72")
PALE = colors.HexColor("#EFF5F4")
LINE = colors.HexColor("#D6E2E0")


def fonts():
    candidates = [
        (Path("C:/Windows/Fonts/segoeui.ttf"), Path("C:/Windows/Fonts/segoeuib.ttf")),
        (Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
         Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")),
    ]
    for normal, bold in candidates:
        if normal.exists() and bold.exists():
            pdfmetrics.registerFont(TTFont("Body", str(normal)))
            pdfmetrics.registerFont(TTFont("BodyBold", str(bold)))
            pdfmetrics.registerFontFamily("Body", normal="Body", bold="BodyBold", italic="Body", boldItalic="BodyBold")
            return "Body", "BodyBold"
    return "Helvetica", "Helvetica-Bold"


NORMAL, BOLD = fonts()
STYLES = {
    "body": ParagraphStyle("body", fontName=NORMAL, fontSize=10.1, leading=14.1,
                           textColor=INK, spaceAfter=8, alignment=TA_LEFT),
    "cell": ParagraphStyle("cell", fontName=NORMAL, fontSize=8.9, leading=12.0,
                           textColor=INK, spaceAfter=0, splitLongWords=True),
    "headcell": ParagraphStyle("headcell", fontName=BOLD, fontSize=8.9, leading=11.8,
                               textColor=colors.white, spaceAfter=0),
    "title": ParagraphStyle("title", fontName=BOLD, fontSize=24, leading=29, textColor=INK),
    "subtitle": ParagraphStyle("subtitle", fontName=NORMAL, fontSize=12, leading=17, textColor=MUTED),
    "cover": ParagraphStyle("cover", fontName=BOLD, fontSize=43, leading=48, textColor=INK),
}


def inline(text):
    # Escape content before introducing ReportLab's limited HTML markup.
    text = escape(text)
    text = re.sub(r"\[([^\]]+)\]\((https://[^)]+)\)",
                  lambda m: f'<link href="{m[2]}" color="#127B75"><u>{m[1]}</u></link>', text)
    text = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", text)
    return text


def make_table(lines):
    rows = [[cell.strip() for cell in line.strip().strip("|").split("|")] for line in lines]
    rows = [row for row in rows if not all(re.fullmatch(r":?-+:?", cell.replace(" ", "")) for cell in row)]
    cols = len(rows[0])
    if any(len(row) != cols for row in rows):
        raise ValueError("Inconsistent table columns")
    if cols == 3 and rows[0][1] == "Pages":
        widths = [210, 48, 258]
    elif cols == 3:
        widths = [122, 170, 224]
        if rows[0][1] == "Effort range":
            widths = [145, 100, 271]
    elif rows[0][0] == "ID":
        widths = [36, 480]
    else:
        widths = [140, 376]
    data = [[Paragraph(inline(cell), STYLES["headcell" if i == 0 else "cell"])
             for cell in row] for i, row in enumerate(rows)]
    table = Table(data, colWidths=widths, hAlign="LEFT")
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), ACCENT),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 9),
        ("RIGHTPADDING", (0, 0), (-1, -1), 9),
        ("TOPPADDING", (0, 0), (-1, -1), 7),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [PALE, colors.white]),
        ("LINEBELOW", (0, 1), (-1, -1), .35, LINE),
    ]))
    return table


def parse_page(text):
    lines = text.strip().splitlines()
    title = lines.pop(0).removeprefix("# ")
    subtitle = lines.pop(0).removeprefix("## ")
    blocks, index = [], 0
    while index < len(lines):
        line = lines[index].strip()
        if not line:
            index += 1
            continue
        if line.startswith("|"):
            table_lines = []
            while index < len(lines) and lines[index].strip().startswith("|"):
                table_lines.append(lines[index]); index += 1
            blocks.extend([make_table(table_lines), Spacer(1, 12)])
        else:
            paragraph = [line]; index += 1
            while index < len(lines) and lines[index].strip() and not lines[index].strip().startswith("|"):
                paragraph.append(lines[index].strip()); index += 1
            blocks.extend([Paragraph(inline(" ".join(paragraph)), STYLES["body"]), Spacer(1, 8)])
    return title, subtitle, blocks


def draw_paragraph(pdf, text, style, x, top, width):
    para = Paragraph(inline(text), style)
    _, height = para.wrap(width, PAGE_H)
    para.drawOn(pdf, x, top - height)
    return height


def footer(pdf, number, total):
    pdf.setStrokeColor(LINE)
    pdf.line(LEFT, 42, LEFT + WIDTH, 42)
    pdf.setFillColor(MUTED); pdf.setFont(NORMAL, 8)
    pdf.drawString(LEFT, 27, "COMPOSITION  /  SDLC PLAYBOOK  /  24 SEP 2026")
    pdf.drawRightString(LEFT + WIDTH, 27, f"{number:02d} / {total:02d}")


def main():
    content = SOURCE.read_text(encoding="utf-8")
    if any(ch in content for ch in "\u2011\u2013\u2014"):
        raise ValueError("Use ASCII hyphens in the document")
    pages = [parse_page(page) for page in content.split("<!-- page -->")]
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    QA.parent.mkdir(parents=True, exist_ok=True)
    pdf = canvas.Canvas(str(OUTPUT), pagesize=(PAGE_W, PAGE_H), pageCompression=1)
    pdf.setTitle("Composition - Motion to Handoff SDLC Playbook")
    pdf.setAuthor("Composition")
    pdf.setSubject("Detailed development lifecycle for six motion-to-video improvement priorities")
    report = []
    for number, (title, subtitle, blocks) in enumerate(pages, 1):
        pdf.bookmarkPage(f"page-{number}")
        pdf.addOutlineEntry(title + " - " + subtitle, f"page-{number}", level=0)
        if number == 1:
            pdf.setFillColor(PALE); pdf.rect(0, 0, PAGE_W, PAGE_H, fill=1, stroke=0)
            pdf.setFillColor(ACCENT); pdf.rect(LEFT, 708, 58, 7, fill=1, stroke=0)
            pdf.setFont(BOLD, 11); pdf.drawString(LEFT, 680, "COMPOSITION / ENGINEERING PLAYBOOK")
            draw_paragraph(pdf, title, STYLES["cover"], LEFT, 643, 480)
            draw_paragraph(pdf, subtitle, STYLES["subtitle"], LEFT, 532, WIDTH)
            top = 490
        else:
            pdf.setFillColor(ACCENT); pdf.setFont(BOLD, 8.5)
            pdf.drawString(LEFT, 754, "COMPOSITION  /  MOTION TO HANDOFF")
            top = 728
            top -= draw_paragraph(pdf, title, STYLES["title"], LEFT, top, WIDTH) + 7
            top -= draw_paragraph(pdf, subtitle, STYLES["subtitle"], LEFT, top, WIDTH) + 18
        start = top
        for block in blocks:
            _, height = block.wrap(WIDTH, PAGE_H)
            if top - height < 57:
                raise ValueError(f"Page {number} overflows by {57 - (top - height):.1f} points: {title}")
            block.drawOn(pdf, LEFT, top - height)
            top -= height
        report.append({"page": number, "title": title, "subtitle": subtitle,
                       "content_height": round(start - top, 2), "bottom": round(top, 2)})
        footer(pdf, number, len(pages))
        pdf.showPage()
    pdf.save()
    QA.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({"pdf": str(OUTPUT), "pages": len(pages), "minimum_bottom": min(p["bottom"] for p in report)}))


if __name__ == "__main__":
    main()
