#!/usr/bin/env python3
"""Сборка .docx из Markdown-отчётов: pandoc + оформление (Times New Roman, поля, рамки таблиц, подписи рисунков).
Запуск: python3 build_docx.py [файл.md ...]   (без аргументов — все ПР*.md и ОТЧЕТ в каталоге)"""
import pathlib, subprocess, sys
from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

ROOT = pathlib.Path(__file__).parent

def shade(cell, hex_fill):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement('w:shd'); shd.set(qn('w:val'), 'clear'); shd.set(qn('w:color'), 'auto'); shd.set(qn('w:fill'), hex_fill)
    tcPr.append(shd)

def borders(table):
    tblPr = table._tbl.tblPr
    b = OxmlElement('w:tblBorders')
    for edge in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'):
        e = OxmlElement(f'w:{edge}')
        e.set(qn('w:val'), 'single'); e.set(qn('w:sz'), '4'); e.set(qn('w:space'), '0'); e.set(qn('w:color'), '808080')
        b.append(e)
    tblPr.append(b)

def fit_table(t, total_cm=16.5):
    """Растягивает таблицу на ширину страницы; ширины столбцов — по длине содержимого (с ограничениями)."""
    ncols = len(t.columns)
    weights = []
    for ci in range(ncols):
        lens = []
        for row in t.rows:
            txt = row.cells[ci].text
            lens.append(max((len(w) for w in txt.split()), default=1) * 0.6 + min(len(txt), 90) * 0.4)
        weights.append(max(6, max(lens)))
    tot = sum(weights)
    widths = [int(Cm(total_cm) * w / tot) for w in weights]
    tblPr = t._tbl.tblPr
    for el in tblPr.findall(qn('w:tblW')): tblPr.remove(el)
    w = OxmlElement('w:tblW'); w.set(qn('w:w'), str(int(total_cm / 2.54 * 1440))); w.set(qn('w:type'), 'dxa'); tblPr.append(w)
    for el in tblPr.findall(qn('w:tblLayout')): tblPr.remove(el)
    lay = OxmlElement('w:tblLayout'); lay.set(qn('w:type'), 'fixed'); tblPr.append(lay)
    grid = t._tbl.tblGrid
    for gc, wd in zip(grid.findall(qn('w:gridCol')), widths): gc.set(qn('w:w'), str(int(wd / 635)))
    for row in t.rows:
        for c, wd in zip(row.cells, widths): c.width = wd

def style(path):
    d = Document(path)
    for s in d.sections:
        s.page_width, s.page_height = Cm(21), Cm(29.7)
        s.left_margin, s.right_margin, s.top_margin, s.bottom_margin = Cm(2.5), Cm(1.5), Cm(2), Cm(2)
    def font(st, name, size, bold=None, color=None):
        st.font.name = name; st.font.size = Pt(size)
        rpr = st.element.get_or_add_rPr(); rf = rpr.find(qn('w:rFonts'))
        if rf is None: rf = OxmlElement('w:rFonts'); rpr.append(rf)
        for a in ('w:ascii', 'w:hAnsi', 'w:cs', 'w:eastAsia'): rf.set(qn(a), name)
        if bold is not None: st.font.bold = bold
        if color is not None: st.font.color.rgb = RGBColor.from_string(color)
    for n in ('Normal', 'Body Text', 'First Paragraph', 'Compact', 'Block Text'):
        if n in [x.name for x in d.styles]:
            font(d.styles[n], 'Times New Roman', 12)
            d.styles[n].paragraph_format.line_spacing = 1.25
    for n, sz in (('Heading 1', 16), ('Heading 2', 14), ('Heading 3', 12.5)):
        font(d.styles[n], 'Times New Roman', sz, True, '000000')
    for n in ('Source Code', 'Verbatim Char'):
        if n in [x.name for x in d.styles]: font(d.styles[n], 'Courier New', 9)
    for p in d.paragraphs:
        if p.style.name in ('Body Text', 'First Paragraph'):
            p.paragraph_format.space_after = Pt(6)
    for t in d.tables:
        borders(t); t.alignment = WD_TABLE_ALIGNMENT.CENTER; fit_table(t)
        for ri, row in enumerate(t.rows):
            for c in row.cells:
                if ri == 0: shade(c, 'E8EBF0')
                for p in c.paragraphs:
                    p.paragraph_format.line_spacing = 1.0
                    for r in p.runs:
                        r.font.size = Pt(10); r.font.name = 'Times New Roman'
                        if ri == 0: r.font.bold = True
    for sh in d.inline_shapes:   # рисунки не шире рабочей области страницы
        max_w, max_h = Cm(16.5), Cm(22)
        k = min(1, max_w / sh.width, max_h / sh.height)
        if k < 1:
            sh.width = int(sh.width * k); sh.height = int(sh.height * k)
    d.save(path)

def build(md):
    out = md.with_suffix('.docx')
    subprocess.run(['pandoc', str(md), '-f', 'gfm+pipe_tables', '-o', str(out), '--resource-path', f'{md.parent}:{ROOT}', '--wrap=none'], check=True)
    style(out)
    print('OK', out.name)

if __name__ == '__main__':
    files = [pathlib.Path(a) for a in sys.argv[1:]] or sorted(ROOT.glob('ПР*.md'))
    for f in files: build(f)
