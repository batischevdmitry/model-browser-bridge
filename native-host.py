#!/usr/bin/python3
import json
import os
import queue
import socket
import struct
import sys
import threading
import uuid
from pathlib import Path

runtime = Path(os.environ.get('XDG_RUNTIME_DIR', f'/run/user/{os.getuid()}'))
address = runtime / 'pi-firefox-bridge.sock'
responses = {}
responses_lock = threading.Lock()
output_lock = threading.Lock()


def read_message():
    header = sys.stdin.buffer.read(4)
    if not header:
        return None
    if len(header) != 4:
        raise EOFError('Неполный заголовок Native Messaging.')
    size = struct.unpack('<I', header)[0]
    data = sys.stdin.buffer.read(size)
    if len(data) != size:
        raise EOFError('Неполное сообщение Native Messaging.')
    return json.loads(data)


def send_message(message):
    data = json.dumps(message, ensure_ascii=False).encode()
    with output_lock:
        sys.stdout.buffer.write(struct.pack('<I', len(data)) + data)
        sys.stdout.buffer.flush()


def handle(client):
    with client:
        request_id = uuid.uuid4().hex
        response_queue = queue.Queue(maxsize=1)
        try:
            client.settimeout(35)
            with client.makefile('rb') as stream:
                request = json.loads(stream.readline(1024 * 1024))
            if not isinstance(request, dict):
                raise ValueError('Ожидается JSON-объект.')
            request['id'] = request_id
            with responses_lock:
                responses[request_id] = response_queue
            send_message(request)
            response = response_queue.get(timeout=35)
        except Exception as error:
            response = {'error': str(error) or 'Firefox не ответил вовремя.'}
        finally:
            with responses_lock:
                responses.pop(request_id, None)
        try:
            client.sendall(json.dumps(response, ensure_ascii=False).encode() + b'\n')
        except OSError:
            pass


def serve(server):
    while True:
        try:
            client, _ = server.accept()
        except OSError:
            break
        threading.Thread(target=handle, args=(client,), daemon=True).start()


def main():
    os.umask(0o177)
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    if address.exists():
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as probe:
            try:
                probe.connect(str(address))
            except OSError:
                address.unlink()
            else:
                return
    server.bind(str(address))
    inode = address.stat().st_ino
    server.listen(16)
    try:
        threading.Thread(target=serve, args=(server,), daemon=True).start()
        while True:
            message = read_message()
            if message is None:
                break
            with responses_lock:
                response = responses.get(message.get('id'))
            if response:
                try:
                    response.put_nowait(message)
                except queue.Full:
                    pass
    finally:
        server.close()
        if address.exists() and address.stat().st_ino == inode:
            address.unlink()


if __name__ == '__main__':
    main()
