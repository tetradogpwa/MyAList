#!/usr/bin/env python3
"""Servidor local para la PWA.

Uso: python3 serve.py [puerto]   (por defecto 8080)

Igual que `python3 -m http.server` pero sin caché: el navegador guarda los
ficheros del http.server y te enseña versiones viejas al retocar el código.
"""
import http.server
import socketserver
import sys

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8080


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, max-age=0')
        super().end_headers()

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))


class Server(socketserver.TCPServer):
    allow_reuse_address = True


if __name__ == '__main__':
    with Server(('127.0.0.1', PORT), Handler) as httpd:
        print(f'Temporada Anime en http://localhost:{PORT}  (Ctrl+C para parar)')
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print('\nParado.')
