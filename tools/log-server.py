#!/usr/bin/env python3
"""Authenticated loopback debug receiver. Paste its session token into the popup."""
import datetime
import hmac
import json
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import re
import secrets
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

LOG = Path(__file__).resolve().parent.parent / 'logs' / 'atmosphere.log'
MAX_BODY = 128 * 1024
MAX_BATCH = 32


def clean(value, limit):
    if not isinstance(value, str):
        return ''
    return ''.join(c if c.isprintable() else ' ' for c in value[:limit])


class LogServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, logger):
        self.token = secrets.token_hex(32)
        self.logger = logger
        self.slots = threading.BoundedSemaphore(8)
        self.rate_lock = threading.Lock()
        self.request_times = []
        super().__init__(address, Handler)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            request.close()
            return
        try:
            request.settimeout(3)
            super().process_request(request, client_address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def allowed_rate(self):
        with self.rate_lock:
            now = time.monotonic()
            self.request_times = [t for t in self.request_times if now - t < 1]
            if len(self.request_times) >= 30:
                return False
            self.request_times.append(now)
            return True


class Handler(BaseHTTPRequestHandler):
    def allowed_origin(self):
        origin = self.headers.get('Origin')
        if origin is None:
            return True  # Some extension requests omit Origin; token is mandatory.
        try:
            u = urlsplit(origin)
            return (u.scheme in ('safari-web-extension', 'moz-extension', 'chrome-extension')
                    and bool(u.hostname) and not u.username and not u.password
                    and not u.path and not u.query and not u.fragment)
        except ValueError:
            return False

    def valid_target(self):
        hosts = self.headers.get_all('Host', [])
        return self.path == '/log' and hosts == [f'127.0.0.1:{self.server.server_port}']

    def reply(self, status):
        self.send_response(status)
        if self.allowed_origin() and self.headers.get('Origin'):
            self.send_header('Access-Control-Allow-Origin', self.headers['Origin'])
            self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Allow-Methods', 'POST')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Atmosphere-Token')
        self.send_header('Content-Length', '0')
        self.end_headers()
        self.close_connection = True

    def do_OPTIONS(self):
        if not self.server.allowed_rate():
            return self.reply(429)
        self.reply(204 if self.valid_target() and self.allowed_origin() else 403)

    def do_POST(self):
        if not self.server.allowed_rate():
            return self.reply(429)
        if not self.valid_target() or not self.allowed_origin():
            return self.reply(403)
        tokens = self.headers.get_all('X-Atmosphere-Token', [])
        if len(tokens) != 1 or not hmac.compare_digest(tokens[0].encode(), self.server.token.encode()):
            return self.reply(403)
        if self.headers.get('Transfer-Encoding') or self.headers.get_content_type() != 'application/json':
            return self.reply(400)
        lengths = self.headers.get_all('Content-Length', [])
        if len(lengths) != 1 or not re.fullmatch(r'[0-9]{1,8}', lengths[0]):
            return self.reply(400)
        size = int(lengths[0])
        if not 0 < size <= MAX_BODY:
            return self.reply(413)
        try:
            raw = self.rfile.read(size)
            if len(raw) != size:
                return self.reply(400)
            batch = json.loads(raw)
            if not isinstance(batch, list) or len(batch) > MAX_BATCH or any(not isinstance(e, dict) for e in batch):
                return self.reply(400)
            stamp = datetime.datetime.now().strftime('%H:%M:%S')
            for entry in batch:
                self.server.logger.info('%s [%s/%s] %s :: %s', stamp,
                    clean(entry.get('site'), 16), clean(entry.get('kind'), 32),
                    clean(entry.get('msg'), 256), clean(entry.get('text'), 2048))
        except (ValueError, OSError, RecursionError):
            return self.reply(400)
        self.reply(204)

    def log_message(self, *args):
        pass


def make_logger(path):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Do not follow a pre-existing log-file symlink.
    for candidate in [path, *(Path(str(path) + f'.{i}') for i in range(1, 4))]:
        if candidate.is_symlink():
            raise ValueError('Refusing a symlinked log file')
        if candidate.exists():
            candidate.chmod(0o600)
    path.touch(mode=0o600, exist_ok=True)
    logger = logging.Logger('atmosphere', logging.INFO)
    logger.addHandler(RotatingFileHandler(path, maxBytes=1024 * 1024, backupCount=3, encoding='utf-8'))
    return logger


def main():
    os.umask(0o077)
    logger = make_logger(LOG)
    server = LogServer(('127.0.0.1', 47123), logger)
    print('Local receiver: http://127.0.0.1:47123/log', flush=True)
    print('Paste this session token into Stats for nerds → Debugging → Local log token:', flush=True)
    print(server.token, flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        for handler in logger.handlers:
            handler.close()


if __name__ == '__main__':
    main()
