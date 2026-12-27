"""Run from the checkout with Firefox, Python 3 and Node.js. Uses a disposable profile."""
import contextlib
import http.server
import json
import os
from pathlib import Path
import runpy
import shutil
import socket
import subprocess
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)


class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.split('?')[0] != '/':
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.end_headers()
        self.wfile.write(Path('tests/fixture.html').read_bytes())

    def log_message(self, *args):
        pass


def install(port):
    for _ in range(150):
        try:
            sock = socket.create_connection(('127.0.0.1', port), 15)
            break
        except OSError:
            time.sleep(.1)
    else:
        raise TimeoutError('Marionette did not start')
    with sock, sock.makefile('rb') as stream:
        def receive():
            size = b''
            while (part := stream.read(1)) != b':':
                if not part or len(size) > 10:
                    raise RuntimeError('Invalid Marionette response')
                size += part
            return json.loads(stream.read(int(size)))
        receive()
        for i, (name, args) in enumerate([
            ('WebDriver:NewSession', {}),
            ('Addon:Install', {'path': str(ROOT / 'addon'), 'temporary': True})
        ]):
            data = json.dumps([0, i, name, args]).encode()
            sock.sendall(str(len(data)).encode() + b':' + data)
            result = receive()
            assert result[2] is None, result


@contextlib.contextmanager
def firefox(tmp):
    os.environ['XDG_RUNTIME_DIR'] = str(tmp)
    profile = tmp / 'profile'
    profile.mkdir()
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    (profile / 'user.js').write_text(f'user_pref("marionette.port",{port});')
    proc = subprocess.Popen(['firefox','-no-remote','-headless','-profile',str(profile),'-marionette'],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        install(port)
        for _ in range(60):
            if (tmp / 'pi-firefox-bridge.sock').exists():
                break
            time.sleep(.1)
        else:
            raise RuntimeError('Register the Firefox Native Messaging host first')
        yield
    finally:
        proc.terminate()
        proc.wait(15)


def check(url):
    mcp = runpy.run_path('mcp-server.py')

    def call(action, **kw):
        result = mcp['handle']({'method':'tools/call', 'params':{
            'name':'browser', 'arguments':dict(action=action, **kw)}})
        if result.get('isError'):
            raise RuntimeError(result['content'][0]['text'])
        return next(x['text'] for x in result['content'] if x['type'] == 'text')

    def reject(action, **kw):
        try:
            call(action, **kw)
        except RuntimeError:
            return
        raise AssertionError((action, kw))

    def out():
        return call('read', selector='#out').splitlines()[2]

    try:
        assert 'Extension' in call('status')
        call('new_tab',url=url)
        assert 'Viewport' in call('status')
        other = runpy.run_path('mcp-server.py')
        try:
            tab_id = json.loads(call('tabs'))[0]['id']
            result = other['call_tool'](dict(name='browser', arguments=dict(action='read', tab_id=tab_id)))
            assert result.get('isError')
        finally:
            other['browser_call']({'action':'close_all'})
        assert 'frame ok' in call('read',frame='iframe',selector='#inside')
        assert 'private-test-value' not in call('inspect')
        assert 'canvas' in call('inspect')
        assert json.loads(call('styles', selector='canvas'))['width'] == 300
        call('screenshot',selector='canvas',max_width=150)
        assert 'click:120' in call('click_at',x=50,y=20)
        reject('click_at',x=50,y=20)
        call('screenshot')
        reject('drag',x=2,y=2,to_x=99999,to_y=10)
        assert 'end=140' in call('drag',x=50,y=50,to_x=140,to_y=60)
        call('screenshot')
        assert 'card moved' in call('drag',x=60,y=240,to_x=400,to_y=240)
        for opts, expected in [({'count':2},'double'),({'button':'right'},'context'),
                               ({'ctrl':True,'shift':True},'ctrl:true shift:true')]:
            call('click',selector='canvas',**opts)
            assert expected in out(), out()
        print('PASS coordinates, crop, click variants, drag, iframe')
        call('click',selector='li:has-text("Task A") button')
        assert out()=='REMOVED'
        for selector in ['#ro','#off','#out']:
            reject('fill',selector=selector,value='bad')
        call('fill',label='Example',value='abc')
        call('focus',placeholder='Write')
        for key in ['End','ArrowLeft','Backspace']:
            call('key',value=key)
        assert out()=='ac', out()
        call('key',value='Delete')
        assert out()=='a', out()
        call('key',value='Control+a')
        call('type',value='xyz')
        assert out()=='xyz',out()
        call('focus',selector='#txt')
        call('key',value='Enter')
        assert out()=='"\\n"',out()
        call('focus',role='button',label='Btn')
        for key, expected in [('Enter','BUTTON'),('Space','space'),('Control+z','undo'),('Control+Shift+z','redo')]:
            call('key',value=key)
            assert out()==expected, out()
        call('click',selector='#modal')
        call('wait',selector='dialog[open]')
        call('key',value='Escape')
        call('wait',selector='dialog',state='hidden')
        print('PASS forms, keys, selectors')
        call('open',url=url+'?controls')
        name = 'control=Slow download'
        listing = call('inspect', selector=name)
        assert 'Найдено элементов: 3' in listing and '"inViewport":false' in listing, listing
        assert 'Найдено элементов: 0' in call('inspect', selector='control=Missing')
        all_controls = call('inspect', selector='control=*')
        assert 'private-test-value' not in all_controls
        assert 'control=Other link' in all_controls
        assert 'Найдено элементов: 0' in call('inspect', selector='control=private-test-value')
        records = [json.loads(line) for line in all_controls.splitlines() if line.startswith('{')]
        buttons = [row['selector'] for row in records if row.get('label') == 'Slow download']
        assert buttons == [name+' >> nth=0', name+' >> nth=1'], buttons
        literal = next(row for row in records if row.get('label') == 'Slow download >> nth=0')
        assert literal.get('selector') != buttons[0]
        assert 'control=Slow download >> nth=2' in call('inspect', selector=name, role='link')
        assert 'Найдено элементов: 1' in call('inspect', selector='control=Save file', role='button')
        reject('click', selector=name)
        reject('click', selector='control=Disabled control')
        reject('click', selector='control=Inactive')
        call('wait', selector='control=other LINK')
        call('scroll', value='top')
        reject('click', selector='control=*')
        call('click', selector=name+' >> nth=0')
        assert out() == 'FIRST'
        call('scroll', value='top')
        second = name+' >> nth=1'
        call('scroll', selector=second)
        assert '"inViewport":true' in call('inspect', selector=second)
        call('click', selector=second)
        assert out() == 'SECOND'
        call('screenshot', selector=second)
        assert 'Цель клика: button' in call('click_at', x=5, y=5)
        call('screenshot')
        assert 'Кнопка или ссылка не обнаружена' in call('click_at', x=2, y=2)
        print('PASS offscreen controls, open shadow roots, duplicates and click feedback')
        call('open',url=url+'?errors')
        call('wait',text='ready',timeout=3000)
        call('wait',selector='#absent',state='hidden')
        reject('wait',selector='#absent',timeout=100)
        time.sleep(.2)
        logs=call('console',clear=True)
        print('Diagnostics:',logs)
        for value in ['fixture exception','fixture warning','fixture error','rejection','resource']:
            assert value in logs, value
        assert 'private-test-value' not in logs and 'fixture' not in call('console')
        call('open',url=url+'?move')
        call('screenshot')
        time.sleep(1.6)
        reject('click_at',x=40,y=40)
        call('open',url=url+'?scroll')
        call('screenshot')
        time.sleep(1.6)
        reject('click_at',x=40,y=40)
        call('back')
        call('forward')
        call('reload')
        call('handoff')
        reject('tabs')
        reject('read')
        print('PASS diagnostics, wait, stale screenshot, navigation, handoff')
    finally:
        mcp['browser_call']({'action':'close_all'})


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Run without -O')
    subprocess.run(['node','tests/access.js'],check=True)
    with tempfile.TemporaryDirectory() as tmp, firefox(Path(tmp)):
        with http.server.ThreadingHTTPServer(('127.0.0.1',0),Fixture) as server:
            threading.Thread(target=server.serve_forever,daemon=True).start()
            url = f'http://127.0.0.1:{server.server_port}/'
            if shutil.which('pi'):
                subprocess.run(['node','tests/pi.mjs',url],check=True)
            else:
                print('SKIP Pi (not installed)')
            check(url)
            server.shutdown()
