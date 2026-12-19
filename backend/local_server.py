"""Docker-free stand-in for `sam local start-api`.

It feeds API Gateway-style events to the exact same Lambda handler, so the UI
behaves identically. Use SAM (see README) for the real thing; this is for
machines where Docker is unavailable.
"""
import sys
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

repository_root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(repository_root))
import backend.src.app as app  # noqa: E402


def _api_gateway_event(method, request_path, body, headers):
    url = urlsplit(request_path)
    return {
        "httpMethod": method,
        "path": url.path,
        "queryStringParameters": {
            key: values[-1] for key, values in parse_qs(url.query).items()
        },
        "headers": dict(headers.items()),
        "body": body,
        "isBase64Encoded": False,
    }


class Handler(BaseHTTPRequestHandler):
    def _run(self, method):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length).decode() if length else None
        event = _api_gateway_event(method, self.path, body, self.headers)
        result = app.handler(event, None)
        payload = result["body"].encode()
        self.send_response(result["statusCode"])
        for key, value in result["headers"].items():
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        self._run("GET")

    def do_POST(self):
        self._run("POST")

    def do_PUT(self):
        self._run("PUT")

    def do_OPTIONS(self):
        self._run("OPTIONS")

    def log_message(self, fmt, *args):
        print("[local-api]", fmt % args)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 3001
    os.environ.setdefault("THERMOSYNC_STORE", "file")
    os.environ.setdefault(
        "THERMOSYNC_FILE_STORE",
        str(Path(__file__).resolve().parent / ".data" / "store.json"),
    )
    print(f"ThermoSync local API (no Docker) on http://127.0.0.1:{port}")
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
