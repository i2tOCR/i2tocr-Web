from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen


SITE_DIRECTORY = Path('/Users/sadeq/Documents/Projects/i2tocr-Web')
LOCAL_API = 'http://127.0.0.1:8766/ocr/sync'
WEB_OCR_PATH = '/web/ocr/sync'


class LocalWebHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=SITE_DIRECTORY, **kwargs)

    def send_head(self):
        if self.path.split('?', 1)[0] not in {'/', '/index.html'}:
            return super().send_head()

        content = (SITE_DIRECTORY / 'index.html').read_bytes().replace(
            b'https://ocr.bardouei.space/web/ocr/sync', WEB_OCR_PATH.encode('ascii'), 1,
        )
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(content)))
        self.end_headers()
        return BytesIO(content)

    def do_POST(self):
        if self.path != WEB_OCR_PATH:
            self.send_error(404)
            return

        try:
            length = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            self.send_error(400)
            return
        if not 0 < length <= 10 * 1024 * 1024 + 64 * 1024:
            self.send_error(413 if length > 0 else 400)
            return

        request = Request(LOCAL_API, self.rfile.read(length), headers={
            'Content-Type': self.headers.get('Content-Type', 'application/octet-stream'),
        })
        try:
            response = urlopen(request, timeout=80)
        except HTTPError as error:
            response = error
        except OSError:
            self.send_error(502, 'The local OCR API is unavailable')
            return

        with response:
            payload = response.read()
            self.send_response(response.status)
            self.send_header('Content-Type', response.headers.get('Content-Type', 'application/json'))
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)


if __name__ == '__main__':
    ThreadingHTTPServer(('127.0.0.1', 8765), LocalWebHandler).serve_forever()
