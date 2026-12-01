"""Security regressions for the optional local debug receiver (no repository logs)."""
import http.client
import importlib.util
import json
import logging
import os
from pathlib import Path
import socket
import tempfile
import threading
import unittest

spec = importlib.util.spec_from_file_location('receiver', Path(__file__).resolve().parents[1] / 'tools' / 'log-server.py')
receiver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(receiver)


class ReceiverTests(unittest.TestCase):
    def setUp(self):
        self.lines = []
        lines = self.lines
        class Capture(logging.Handler):
            def emit(self, record):
                lines.append(record.getMessage())
        logger = logging.Logger('test')
        logger.addHandler(Capture())
        self.server = receiver.LogServer(('127.0.0.1', 0), logger)
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={'poll_interval': 0.01}, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def request(self, body=b'[]', *, token=True, origin=None, path='/log', method='POST', extra=None):
        conn = http.client.HTTPConnection(*self.server.server_address, timeout=5)
        headers = {'Content-Type': 'application/json'}
        if token:
            headers['X-Atmosphere-Token'] = self.server.token if token is True else token
        if origin:
            headers['Origin'] = origin
        headers.update(extra or {})
        conn.request(method, path, body=body, headers=headers)
        response = conn.getresponse()
        result = response.status, dict(response.getheaders())
        response.read()
        conn.close()
        return result

    def test_authenticated_log_and_newline_sanitization(self):
        body = json.dumps([{'site': 'netflix', 'kind': 'header', 'msg': 'normal\nforged', 'text': 'x' * 9999}]).encode()
        self.assertEqual(self.request(body)[0], 204)
        self.assertEqual(len(self.lines), 1)
        self.assertIn('normal forged', self.lines[0])
        self.assertNotIn('\n', self.lines[0])
        self.assertLess(len(self.lines[0]), 2200)

    def test_auth_and_origin_and_host(self):
        self.assertEqual(self.request(token=False)[0], 403)
        self.assertEqual(self.request(token='wrong')[0], 403)
        self.assertEqual(self.request(origin='https://example.com')[0], 403)
        self.assertEqual(self.request(path='/wrong')[0], 403)
        self.assertEqual(self.request(extra={'Host': 'attacker.test'})[0], 403)
        self.assertEqual(self.request(origin='safari-web-extension://atmosphere')[0], 204)
        self.assertEqual(self.lines, [])

    def test_preflight_only_for_extension_origin(self):
        status, headers = self.request(method='OPTIONS', token=False, origin='safari-web-extension://atmosphere')
        self.assertEqual(status, 204)
        self.assertEqual(headers['Access-Control-Allow-Origin'], 'safari-web-extension://atmosphere')
        self.assertIn('X-Atmosphere-Token', headers['Access-Control-Allow-Headers'])
        status, headers = self.request(method='OPTIONS', token=False, origin='https://example.com')
        self.assertEqual(status, 403)
        self.assertNotIn('Access-Control-Allow-Origin', headers)

    def test_size_and_shape_limits(self):
        self.assertEqual(self.request(b'x' * (receiver.MAX_BODY + 1))[0], 413)
        for body in (b'{}', b'[null]', b'not json', b'[' + b'{},' * 32 + b'{}]'):
            self.assertEqual(self.request(body)[0], 400)
        self.assertEqual(self.request(extra={'Content-Length': '-1'})[0], 400)
        self.assertEqual(self.request(extra={'Content-Type': 'text/plain'})[0], 400)
        self.assertEqual(self.lines, [])

    def test_rate_limit_applies_to_unauthenticated_requests(self):
        for _ in range(30):
            self.assertEqual(self.request(token=False)[0], 403)
        self.assertEqual(self.request(token=False)[0], 429)

    def test_connection_slots_are_bounded(self):
        sockets = []
        try:
            for _ in range(8):
                sockets.append(socket.create_connection(self.server.server_address, timeout=3))
            # Wait until all eight workers are occupied, without relying on timing.
            import time
            deadline = time.monotonic() + 2
            while self.server.slots._value and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertEqual(self.server.slots._value, 0)
            ninth = socket.create_connection(self.server.server_address, timeout=3)
            sockets.append(ninth)
            ninth.settimeout(2)
            self.assertEqual(ninth.recv(1), b'')
        finally:
            for sock in sockets:
                sock.close()

    def test_rotates_private_logs_and_refuses_symlinks(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'logs' / 'test.log'
            previous = os.umask(0o077)
            logger = receiver.make_logger(path)
            try:
                handler = logger.handlers[0]
                handler.maxBytes = 100
                for _ in range(20):
                    logger.info('x' * 60)
                files = list(path.parent.iterdir())
                self.assertLessEqual(len(files), 4)
                self.assertTrue(all(p.stat().st_mode & 0o077 == 0 for p in files))
            finally:
                for handler in logger.handlers:
                    handler.close()
                os.umask(previous)
            link = path.parent / 'link.log'
            link.symlink_to(path)
            with self.assertRaises(ValueError):
                receiver.make_logger(link)


if __name__ == '__main__':
    unittest.main()
