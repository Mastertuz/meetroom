"""Помощники сборки презентации: тёмная тема «Переговорки», родные фигуры и диаграммы PowerPoint."""
import copy, os
from lxml import etree
from pptx import Presentation
from pptx.util import Inches, Pt, Emu
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.enum.shapes import MSO_SHAPE, MSO_CONNECTOR
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE, XL_LEGEND_POSITION, XL_LABEL_POSITION
from pptx.oxml.ns import qn

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
BASE = os.path.join(ROOT, '..', 'kr_2', 'Переговорка 2.0 — доклад по практикам 1–17.pptx')
TILE, EDGE, BLUE, TEAL, GREEN, RED, YEL, SOFT, AMBER = '1F427F', '8FB0F7', '2F5FD0', '1F8A9E', '1E8E5A', 'A83232', 'FFD54F', 'C9D4E6', '5A3E00'
GEDGE, REDGE, AEDGE, GRAY = '7BE0A8', 'FF9A9A', 'FFC107', '9AA9C2'
rgb = RGBColor.from_string
W = 'FFFFFF'

prs = Presentation(BASE)
LAY = {l.name: l for l in prs.slide_layouts}
src = list(prs.slides)
COVER, CONTENT, END = src[0], src[13], src[17]
TPL = {'cover': [copy.deepcopy(s._element) for s in COVER.shapes], 'content': [copy.deepcopy(s._element) for s in CONTENT.shapes][:3],
       'num': [copy.deepcopy(s._element) for s in CONTENT.shapes if s.is_placeholder and s.placeholder_format.type == 13][0],
       'end': [copy.deepcopy(s._element) for s in END.shapes], 'notes': [copy.deepcopy(s._element) for s in CONTENT.notes_slide.shapes]}
for sid in list(prs.slides._sldIdLst):
    prs.part.drop_rel(sid.rId); prs.slides._sldIdLst.remove(sid)

def set_text(el, text):
    ts = el.findall('.//' + qn('a:t'))
    ts[0].text = text
    for t in ts[1:]: t.getparent().getparent().remove(t.getparent())

def new(layout, kind):
    s = prs.slides.add_slide(LAY[layout])
    for sh in list(s.shapes): sh._element.getparent().remove(sh._element)
    for el in TPL[kind]: s.shapes._spTree.append(copy.deepcopy(el))
    return s

def notes(s, text):
    n = s.notes_slide
    if n.notes_text_frame is None:
        for sh in list(n.shapes): sh._element.getparent().remove(sh._element)
        for el in TPL['notes']: n.shapes._spTree.append(copy.deepcopy(el))
    n.notes_text_frame.text = text.strip()

def slide(title, who, lead, note):
    s = new('LIGHT', 'content')
    el = list(s.shapes)
    set_text(el[0]._element, title); set_text(el[1]._element, f'Докладчик: {who}'); set_text(el[2]._element, lead)
    num = copy.deepcopy(TPL['num']); s.shapes._spTree.append(num)
    for t in num.findall('.//' + qn('a:t')): t.text = str(len(prs.slides))
    notes(s, note)
    return s

def write(tf, items, size=18, color=W, bold=False, align=None, anchor=MSO_ANCHOR.MIDDLE, gap=0):
    """items: строка или список строк / (строка, {size,color,bold})."""
    tf.word_wrap = True; tf.vertical_anchor = anchor
    tf.margin_left = tf.margin_right = Inches(.12); tf.margin_top = tf.margin_bottom = Inches(.04)
    items = items if isinstance(items, list) else [items]
    for i, it in enumerate(items):
        t, o = it if isinstance(it, tuple) else (it, {})
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        if align: p.alignment = align
        if gap and i: p.space_before = Pt(gap)
        r = p.add_run(); r.text = t; f = r.font
        f.size = Pt(o.get('size', size)); f.bold = o.get('bold', bold); f.color.rgb = rgb(o.get('color', color))

def box(s, x, y, w, h, items, fill=TILE, edge=EDGE, size=18, color=W, bold=False, align=PP_ALIGN.CENTER, anchor=MSO_ANCHOR.MIDDLE, shape=MSO_SHAPE.ROUNDED_RECTANGLE, gap=0, name=None):
    b = s.shapes.add_shape(shape, Inches(x), Inches(y), Inches(w), Inches(h))
    if shape == MSO_SHAPE.ROUNDED_RECTANGLE: b.adjustments[0] = min(.12, .1 / min(w, h))
    b.fill.solid(); b.fill.fore_color.rgb = rgb(fill)
    if edge: b.line.color.rgb = rgb(edge); b.line.width = Pt(1.5)
    else: b.line.fill.background()
    b.shadow.inherit = False
    if items is not None: write(b.text_frame, items, size, color, bold, align, anchor, gap)
    if name: b.name = name
    return b

def text(s, x, y, w, h, items, size=18, color=W, bold=False, align=PP_ALIGN.LEFT, anchor=MSO_ANCHOR.MIDDLE, gap=0):
    t = s.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h)); write(t.text_frame, items, size, color, bold, align, anchor, gap); return t

def arrow(s, x1, y1, x2, y2, color=YEL, width=2.5, both=False):
    c = s.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Inches(x1), Inches(y1), Inches(x2), Inches(y2))
    c.line.color.rgb = rgb(color); c.line.width = Pt(width)
    ln = c.line._get_or_add_ln()
    if both: etree.SubElement(ln, qn('a:headEnd'), type='triangle')
    etree.SubElement(ln, qn('a:tailEnd'), type='triangle')
    return c

def circle(s, x, y, d, t, fill=YEL, color='1A2030', size=18):
    b = s.shapes.add_shape(MSO_SHAPE.OVAL, Inches(x), Inches(y), Inches(d), Inches(d))
    b.fill.solid(); b.fill.fore_color.rgb = rgb(fill); b.line.fill.background(); b.shadow.inherit = False
    write(b.text_frame, t, size, color, True, PP_ALIGN.CENTER); b.text_frame.margin_left = b.text_frame.margin_right = 0
    return b

def chart(s, x, y, w, h, cats, series, colors, title=None, fmt='General', legend=True, kind=XL_CHART_TYPE.COLUMN_CLUSTERED, size=14, vmax=None, gap=60):
    cd = CategoryChartData(); cd.categories = cats
    for n, v in series: cd.add_series(n, v)
    ch = s.shapes.add_chart(kind, Inches(x), Inches(y), Inches(w), Inches(h), cd).chart
    ch.font.size = Pt(size); ch.font.color.rgb = rgb(W)
    ch.has_title = bool(title)
    if title:
        ch.chart_title.text_frame.text = title
        r = ch.chart_title.text_frame.paragraphs[0].runs[0]; r.font.size = Pt(16); r.font.bold = True; r.font.color.rgb = rgb(W)
    ch.has_legend = legend and len(series) > 1
    if ch.has_legend: ch.legend.position = XL_LEGEND_POSITION.BOTTOM; ch.legend.include_in_layout = False; ch.legend.font.size = Pt(size)
    pl = ch.plots[0]; pl.gap_width = gap; pl.has_data_labels = True
    dl = pl.data_labels; dl.number_format = fmt; dl.number_format_is_linked = False; dl.font.size = Pt(size); dl.font.bold = True; dl.font.color.rgb = rgb(W)
    if kind in (XL_CHART_TYPE.COLUMN_CLUSTERED, XL_CHART_TYPE.BAR_CLUSTERED): dl.position = XL_LABEL_POSITION.OUTSIDE_END; pl.overlap = -5
    for se, c in zip(pl.series, colors): se.format.fill.solid(); se.format.fill.fore_color.rgb = rgb(c)
    va = ch.value_axis; va.visible = False; va.has_major_gridlines = False
    va.minimum_scale = 0
    if vmax: va.maximum_scale = vmax
    ch.category_axis.format.line.color.rgb = rgb(GRAY); ch.category_axis.tick_labels.font.size = Pt(size); ch.category_axis.has_major_gridlines = False
    return ch

def picture(s, path, x, y, w, h, crop_bottom=0, alt=''):
    """Вписывает снимок в рамку по ширине, лишнее снизу обрезается."""
    from PIL import Image
    iw, ih = Image.open(path).size
    need = h / w; vis = iw * need / ih
    p = s.shapes.add_picture(path, Inches(x), Inches(y), Inches(w))
    if vis < 1: p.crop_bottom = 1 - vis; p.height = Inches(h)
    p.line.color.rgb = rgb(EDGE); p.line.width = Pt(1.5)
    p._element.nvPicPr.cNvPr.set('descr', alt)
    return p

def save(path, parts=None):
    P14 = 'http://schemas.microsoft.com/office/powerpoint/2010/main'
    parts = parts or [('Введение', 2), ('Основа: практики 16–19', 5), ('Доверие: практики 20–22', 3), ('Качество: практики 23–25', 3), ('Работа: практики 26–28', 3), ('Люди и итоги: практики 29–32', 3)]
    sl = prs.part._element.find('.//{%s}sectionLst' % P14)
    if sl is not None:  # разделы исходной презентации заменяются своими
        for c in list(sl): sl.remove(c)
        ids = [x.get('id') for x in prs.slides._sldIdLst]
        for k, (name, n) in enumerate(parts):
            sec = etree.SubElement(sl, '{%s}section' % P14, name=name, id='{%08X-0000-4000-8000-000000000000}' % (k + 1))
            lst = etree.SubElement(sec, '{%s}sldIdLst' % P14)
            for i in ids[:n]: etree.SubElement(lst, '{%s}sldId' % P14, id=i)
            ids = ids[n:]
        assert not ids
    for s in prs.slides:
        for g in s._element.iter(qn('a:prstGeom')):
            if g.get('prst') == 'ellipse':
                for gd in list(g.iter(qn('a:gd'))): gd.getparent().remove(gd)
        for i, e in enumerate(s._element.iter(qn('p:cNvPr')), 1): e.set('id', str(i + 1))
    prs.save(path)
