from http.server import BaseHTTPRequestHandler, HTTPServer


def serve(port, process, limit):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            self.connection.settimeout(15)
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= limit or self.headers.get("Origin"):
                    self.send_error(400)
                    return
                body = self.rfile.read(length)
                if len(body) != length:
                    raise ValueError()
                mime, data = process(body, self.headers)
            except Exception:
                self.send_error(422)
                return
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    class Server(HTTPServer):
        def get_request(self):
            sock, address = super().get_request()
            sock.settimeout(10)
            return sock, address

        def handle_error(self, *_):
            pass  # The upstream may already have timed out.

    Server(("127.0.0.1", port), Handler).serve_forever()
