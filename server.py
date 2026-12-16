import http.server, socketserver
class H(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        # removed COOP
        # removed COEP
        self.send_header('Access-Control-Allow-Origin','*')
        super().end_headers()
socketserver.TCPServer.allow_reuse_address=True
with socketserver.TCPServer(('0.0.0.0',18093),H) as s:
    s.serve_forever()
