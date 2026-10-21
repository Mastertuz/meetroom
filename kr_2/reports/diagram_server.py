#!/usr/bin/env python3
"""Вспомогательный сервер для отрисовки диаграмм Mermaid в PNG через браузер.
GET /            — страница-рендерер; GET /list — список .mmd; GET /d/<имя> — исходник;
POST /save/<имя> — сохраняет PNG в reports/img/. Запуск: python3 diagram_server.py"""
import http.server, json, os, pathlib

ROOT = pathlib.Path(__file__).parent
DIAGRAMS, IMG = ROOT / 'diagrams', ROOT / 'img'

class H(http.server.BaseHTTPRequestHandler):
    def _send(self, code, body, ctype='text/plain; charset=utf-8'):
        b = body if isinstance(body, bytes) else body.encode('utf8')
        self.send_response(code); self.send_header('Content-Type', ctype)
        self.send_header('Access-Control-Allow-Origin', '*'); self.send_header('Content-Length', str(len(b)))
        self.end_headers(); self.wfile.write(b)
    def do_OPTIONS(self):
        self.send_response(204)
        for k, v in (('Access-Control-Allow-Origin', '*'), ('Access-Control-Allow-Methods', 'POST, GET'), ('Access-Control-Allow-Headers', '*')):
            self.send_header(k, v)
        self.end_headers()
    def do_GET(self):
        if self.path == '/': return self._send(200, (ROOT / 'render.html').read_text(encoding='utf8'), 'text/html; charset=utf-8')
        if self.path == '/list': return self._send(200, json.dumps(sorted({p.stem for p in DIAGRAMS.glob('*.mmd')} | {p.stem for p in DIAGRAMS.glob('*.svg')})), 'application/json')
        if self.path.startswith('/d/'):
            name = os.path.basename(self.path[3:])
            f = DIAGRAMS / (name + '.mmd')
            if not f.exists(): f = DIAGRAMS / (name + '.svg')
            return self._send(200, f.read_text(encoding='utf8'))
        self._send(404, 'not found')
    def do_POST(self):
        if self.path.startswith('/save/'):
            n = int(self.headers.get('Content-Length', 0)); data = self.rfile.read(n)
            (IMG / (os.path.basename(self.path[6:]) + '.png')).write_bytes(data)
            return self._send(200, f'saved {len(data)}')
        self._send(404, 'not found')
    def log_message(self, *a): pass

if __name__ == '__main__':
    IMG.mkdir(exist_ok=True)
    http.server.ThreadingHTTPServer(('127.0.0.1', 8765), H).serve_forever()
