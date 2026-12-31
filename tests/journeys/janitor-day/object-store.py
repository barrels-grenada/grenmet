"""A stand-in for the object store of the cleaning day walk: PUT, HEAD, GET, DELETE.

It keeps the files in memory, checks no signature and answers the browser's
preflight. Local only (walk.sh); photos are the walk's own made-up pictures.
"""

import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

FILES: dict[str, tuple[str, bytes]] = {}


class Store(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _reply(
        self, status: int, content_type: str = "", body: bytes = b"", length: int = -1
    ) -> None:
        self.send_response(status)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, PUT, HEAD, DELETE")
        self.send_header("Access-Control-Allow-Headers", "*")
        if content_type:
            self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body) if length < 0 else length))
        self.send_header("ETag", '"walk"')
        self.end_headers()
        self.wfile.write(body)

    def _name(self) -> str:
        return self.path.split("?", 1)[0]

    def do_OPTIONS(self) -> None:
        self._reply(204)

    def do_PUT(self) -> None:
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        kind = self.headers.get("Content-Type", "application/octet-stream")
        FILES[self._name()] = (kind, body)
        self._reply(200)

    def do_HEAD(self) -> None:
        found = FILES.get(self._name())
        if found is None:
            self._reply(404)
            return
        self._reply(200, found[0], length=len(found[1]))

    def do_GET(self) -> None:
        found = FILES.get(self._name())
        if found is None:
            self._reply(404)
            return
        self._reply(200, found[0], found[1])

    def do_DELETE(self) -> None:
        FILES.pop(self._name(), None)
        self._reply(204)


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Store).serve_forever()
