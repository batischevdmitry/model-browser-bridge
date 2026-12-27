#!/usr/bin/python3
import json
import os
import socket
import sys
import uuid
from pathlib import Path

TOOL = json.loads((Path(__file__).parent / 'tool.json').read_text())
ADDRESS = Path(os.environ.get('XDG_RUNTIME_DIR', f'/run/user/{os.getuid()}')) / 'pi-firefox-bridge.sock'
PROTOCOLS = {'2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'}
SESSION = uuid.uuid4().hex
CLIENT = 'MCP'


def browser_call(arguments):
    request = {**arguments, 'bridge_version': '2.3.0', 'session': SESSION, 'client': CLIENT}
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(40)
        try:
            connection.connect(str(ADDRESS))
        except OSError as error:
            raise RuntimeError('Firefox не подключён. Откройте Model Browser Bridge и проверьте соединение.') from error
        connection.sendall(json.dumps(request, ensure_ascii=False).encode() + b'\n')
        with connection.makefile('rb') as stream:
            response = json.loads(stream.readline())
    if 'error' in response:
        raise RuntimeError(response['error'])
    return response['result']


def call_tool(params):
    if params.get('name') != 'browser':
        raise ValueError('Неизвестный инструмент.')
    arguments = params.get('arguments', {})
    schema = TOOL['inputSchema']['properties']
    if not isinstance(arguments, dict) or set(arguments) - set(schema):
        raise ValueError('Недопустимые параметры браузера.')
    if arguments.get('action') not in schema['action']['enum']:
        raise ValueError('Неизвестное действие браузера.')
    try:
        result = browser_call(arguments)
        content = []
        if result.get('image'):
            content.append({'type': 'image', 'mimeType': 'image/jpeg', 'data': result['image']})
        if result.get('text'):
            content.append({'type': 'text', 'text': result['text']})
        return {'content': content}
    except (OSError, RuntimeError, ValueError) as error:
        return {'content': [{'type': 'text', 'text': str(error)}], 'isError': True}


def handle(message):
    global CLIENT
    method = message.get('method')
    params = message.get('params', {})
    if method == 'initialize':
        requested = params.get('protocolVersion')
        CLIENT = str(params.get('clientInfo', {}).get('name') or 'MCP')[:80]
        return {
            'protocolVersion': requested if requested in PROTOCOLS else '2025-11-25',
            'capabilities': {'tools': {'listChanged': False}},
            'serverInfo': {'name': 'firefox-model-bridge', 'version': '2.3.0'},
            'instructions': 'Используйте browser для управления Firefox. Сессии изолированы по вкладкам; пользователь может передать вкладку через меню расширения.'
        }
    if method == 'ping':
        return {}
    if method == 'tools/list':
        return {'tools': [{'name': 'browser', **TOOL}]}
    if method == 'tools/call':
        return call_tool(params)
    if method == 'resources/list':
        return {'resources': []}
    if method == 'resources/templates/list':
        return {'resourceTemplates': []}
    if method == 'prompts/list':
        return {'prompts': []}
    raise LookupError('Метод не поддерживается.')


def main():
    try:
        for line in sys.stdin:
            try:
                message = json.loads(line)
            except ValueError:
                print(json.dumps({'jsonrpc': '2.0', 'id': None, 'error': {'code': -32700, 'message': 'Invalid JSON'}}), flush=True)
                continue
            if 'id' not in message:
                continue
            response = {'jsonrpc': '2.0', 'id': message['id']}
            try:
                response['result'] = handle(message)
            except LookupError as error:
                response['error'] = {'code': -32601, 'message': str(error)}
            except (TypeError, ValueError) as error:
                response['error'] = {'code': -32602, 'message': str(error)}
            print(json.dumps(response, ensure_ascii=False), flush=True)
    finally:
        try:
            browser_call({'action': 'close_all'})
        except Exception:
            pass


if __name__ == '__main__':
    main()
