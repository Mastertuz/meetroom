#!/usr/bin/env python3
"""Генерирует ER-диаграмму MeetRoom 2.0 в SVG с ручной раскладкой (автораскладка Mermaid давала наложение подписей на линии).
Показаны ключевые атрибуты. Запуск: python3 make_er_svg.py  → er-v2.svg"""
import html, pathlib

ROW, HEAD, W = 34, 46, 280
WIDE = {'BOOKING_PARTICIPANTS': 350, 'IDEMPOTENCY_KEYS': 330}
C = [20, 430, 840, 1250, 1660]          # колонки
Y0, Y1, Y2 = 40, 400, 700               # строки
E = {  # имя: (x, y, [(атрибут, метка)])
 'EQUIPMENT': (C[0], Y0, [('id','PK'),('code','UK'),('name','UK')]),
 'ROOM_EQUIPMENT': (C[1], Y0, [('room_id','PK,FK'),('equipment_id','PK,FK'),('quantity','')]),
 'ROOMS': (C[2], Y0, [('id','PK'),('name','UK'),('capacity',''),('floor',''),('version','ETag')]),
 'BOOKINGS': (C[3], Y0, [('id','PK'),('room_id','FK'),('user_id','FK'),('start_at',''),('end_at',''),('status','')]),
 'BOOKING_PARTICIPANTS': (C[4], Y0, [('booking_id','PK,FK'),('user_id','PK,FK')]),
 'USERS': (C[3], Y1, [('id','PK'),('email','UK'),('name',''),('role','')]),
 'NOTIFICATIONS': (C[2], Y1, [('id','PK'),('user_id','FK'),('booking_id','FK'),('type',''),('is_read','')]),
 'AUDIT_LOG': (C[4], Y1, [('id','PK'),('user_id','FK'),('action',''),('ip','')]),
 'IDEMPOTENCY_KEYS': (C[4], Y2, [('user_id','PK,FK'),('key','PK'),('status_code','')]),
}
def box(n):
    x, y, rows = E[n]; return x, y, WIDE.get(n, W), HEAD + ROW * len(rows)

out = []
def line(p, q, one, many, label, lp):
    (x1, y1), (x2, y2) = p, q
    out.append(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="#5C6678" stroke-width="3"/>')
    import math
    L = math.hypot(x2-x1, y2-y1) or 1; ux, uy = (x2-x1)/L, (y2-y1)/L; nx, ny = -uy, ux
    if ny < -0.01 or (abs(ny) <= 0.01 and nx < 0): nx, ny = -nx, -ny   # подписи кратности всегда ниже/правее линии
    def mark(pt, d, txt):
        mx, my = pt[0]+ux*d*26+nx*22, pt[1]+uy*d*26+ny*22
        out.append(f'<text x="{mx:.0f}" y="{my+7:.0f}" font-size="22" font-weight="700" fill="#2559C4" text-anchor="middle">{txt}</text>')
    mark(p, 1, one); mark(q, -1, many)
    out.append(f'<text x="{lp[0]}" y="{lp[1]}" font-size="21" fill="#1A2030" text-anchor="middle" stroke="#FFFFFF" stroke-width="7" paint-order="stroke" stroke-linejoin="round">{html.escape(label)}</text>')

W_ALL, H_ALL = C[4] + 350 + 20, Y2 + HEAD + ROW * 3 + 20
out.append(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W_ALL}" height="{H_ALL}" viewBox="0 0 {W_ALL} {H_ALL}" font-family="Arial, Helvetica, sans-serif">')
out.append(f'<rect width="{W_ALL}" height="{H_ALL}" fill="#FFFFFF"/>')

def rc(n, side, row=0):  # точка на краю таблицы; row — индекс строки для боковых сторон
    x, y, w, h = box(n)
    if side == 'l': return (x, y + HEAD + ROW*row + ROW//2)
    if side == 'r': return (x + w, y + HEAD + ROW*row + ROW//2)
    if side == 't': return (x + row, y)
    if side == 'b': return (x + row, y + h)
# связи: (родитель "1", потомок "N")
line(rc('EQUIPMENT','r'), rc('ROOM_EQUIPMENT','l'), '1', 'N', 'в составе', (365, 82))
line(rc('ROOMS','l'), rc('ROOM_EQUIPMENT','r'), '1', 'N', 'оснащает', (775, 82))
line(rc('ROOMS','r'), rc('BOOKINGS','l'), '1', 'N', 'в комнате', (1185, 82))
line(rc('BOOKINGS','r'), rc('BOOKING_PARTICIPANTS','l'), '1', 'N', 'участники', (1595, 82))
line(rc('USERS','t',140), rc('BOOKINGS','b',140), '1', 'N', 'организует', (1480, 352))
line(rc('USERS','l',0), rc('NOTIFICATIONS','r',0), '1', 'N', 'получает', (1185, 442))
line(rc('BOOKINGS','b',40), (1100, 400), '1', 'N', 'по брони', (1180, 340))
line((1500, 400), (1800, 160), '1', 'N', 'участник', (1690, 262))
line(rc('USERS','r',0), rc('AUDIT_LOG','l',0), '1', 'N', 'пишет', (1595, 448))
line((1480, 582), (1720, 700), '1', 'N', 'ключи', (1560, 655))

for n, (x, y, rows) in E.items():
    _, _, w, h = box(n)
    out.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="#FFFFFF" stroke="#8A93A3" stroke-width="2"/>')
    out.append(f'<rect x="{x}" y="{y}" width="{w}" height="{HEAD}" fill="#E3E9F4" stroke="#8A93A3" stroke-width="2"/>')
    out.append(f'<text x="{x+w/2}" y="{y+31}" font-size="23" font-weight="700" fill="#12203A" text-anchor="middle">{n}</text>')
    for i, (a, m) in enumerate(rows):
        yy = y + HEAD + ROW*i
        if i % 2: out.append(f'<rect x="{x+1}" y="{yy}" width="{w-2}" height="{ROW}" fill="#F4F6FA"/>')
        out.append(f'<text x="{x+14}" y="{yy+24}" font-size="21" fill="#1A2030">{a}</text>')
        if m: out.append(f'<text x="{x+w-12}" y="{yy+24}" font-size="17" font-weight="700" fill="#566070" text-anchor="end">{m}</text>')
out.append('</svg>')
pathlib.Path(__file__).with_name('er-v2.svg').write_text('\n'.join(out), encoding='utf8')
print('ok', W_ALL, H_ALL, round(W_ALL/H_ALL, 2))
