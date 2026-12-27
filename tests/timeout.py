"""Optional real-time regression. Run python3 tests/timeout.py from the checkout."""
from concurrent.futures import ThreadPoolExecutor
from http.server import ThreadingHTTPServer
from pathlib import Path
import runpy
import tempfile
import threading
import time

from run import Fixture, firefox


class BusyPage(Fixture):
    def do_GET(self):
        if self.path != '/busy':
            return super().do_GET()
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.end_headers()
        # Block only the disposable tab's main thread beyond the command deadline.
        self.wfile.write(b"""<body>busy fixture<script>
            setTimeout(() => {
                const end = performance.now() + 35000;
                while (performance.now() < end) {}
            }, 1000);
        </script>""")


def check(url):
    handle = runpy.run_path('mcp-server.py')['handle']

    def send(action, **args):
        result = handle({'method': 'tools/call', 'params': {
            'name': 'browser', 'arguments': dict(action=action, **args)}})
        return result['content'][0]['text']

    assert 'busy fixture' in send('new_tab', url=url + 'busy')
    time.sleep(1.5)
    with ThreadPoolExecutor() as pool:
        start = time.monotonic()
        read = pool.submit(send, 'read')
        time.sleep(2)
        queued = pool.submit(send, 'new_tab', url=url)
        assert 'Firefox подключён' in send('status')
        assert not read.done()
        assert 'Истекло время' in read.result()
        assert 29 < time.monotonic() - start < 35
        assert 'устарел' in queued.result()
        assert 'Bridge test' in send('new_tab', url=url)
    print('PASS blocked page, independent status, stale request and recovery')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp, firefox(Path(tmp)):
        with ThreadingHTTPServer(('127.0.0.1', 0), BusyPage) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                check(f'http://127.0.0.1:{server.server_port}/')
            finally:
                server.shutdown()
