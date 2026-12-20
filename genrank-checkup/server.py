#!/usr/bin/env python3
"""server.py — 로컬 실시간 모드(선택). 정적 페이지 + GenRank API 프록시를 한 프로세스로 띄운다.

    GENRANK_API_KEY=grk_... python3 server.py               → http://127.0.0.1:8787
    GENRANK_API_KEY=grk_... python3 server.py --port 8787 --root .

키는 이 프로세스의 환경변수에만 있고 브라우저로 내려가지 않는다.
GenRank API는 CORS 헤더가 없어 브라우저가 직접 부를 수 없으므로, 실시간 조회는 이 프록시를 거친다.
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
ALLOWED_PREFIXES = ("entities/", "categories/", "questions/", "models", "runs", "regions", "sources", "methodology")


def _route_allowed(route: str) -> bool:
    if not route or ".." in route or route.startswith("/") or "://" in route:
        return False
    return any(route == p or route.startswith(p if p.endswith("/") else p + "/") or route.startswith(p + "?") for p in ALLOWED_PREFIXES)


def make_handler(root: Path, api_base: str, key: str):
    root = root.resolve()
    cache: dict[str, tuple[float, int, bytes, str]] = {}
    lock = threading.Lock()
    TTL = 300.0

    class Handler(BaseHTTPRequestHandler):
        server_version = "Bullim/1.0"

        def log_message(self, fmt, *args):  # 조용히
            if os.environ.get("BULLIM_LOG"):
                super().log_message(fmt, *args)

        def _send(self, status: int, body: bytes, ctype: str, extra: dict | None = None):
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            try:
                self.wfile.write(body)
            except BrokenPipeError:
                pass

        def _json(self, status: int, obj: dict):
            self._send(status, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

        def do_GET(self):
            parsed = urllib.parse.urlsplit(self.path)
            path = urllib.parse.unquote(parsed.path)

            if path == "/live/health":
                return self._json(200, {"live": bool(key), "api_base": api_base.split("://")[-1]})

            if path.startswith("/live/api/"):
                if not key:
                    return self._json(503, {"error": "GENRANK_API_KEY가 서버에 설정되지 않았습니다.", "code": "NO_KEY"})
                route = path[len("/live/api/"):]
                if not _route_allowed(route):
                    return self._json(403, {"error": "허용되지 않은 경로", "code": "FORBIDDEN"})
                full_route = route + ("?" + parsed.query if parsed.query else "")
                now = time.time()
                with lock:
                    hit = cache.get(full_route)
                if hit and now - hit[0] < TTL:
                    return self._send(hit[1], hit[2], hit[3], {"X-Bullim-Cache": "hit"})
                url = api_base.rstrip("/") + "/" + route + ("?" + parsed.query if parsed.query else "")
                req = urllib.request.Request(url, headers={"Authorization": f"Bearer {key}", "Accept": "application/json",
                                                             "User-Agent": "bullim-genrank-checkup/1.0"})
                try:
                    with urllib.request.urlopen(req, timeout=30) as res:
                        body = res.read()
                        ctype = res.headers.get("Content-Type", "application/json; charset=utf-8")
                        status = res.status
                except urllib.error.HTTPError as e:
                    body = e.read()
                    ctype = e.headers.get("Content-Type", "application/json; charset=utf-8") if e.headers else "application/json; charset=utf-8"
                    status = e.code
                    retry = e.headers.get("Retry-After") if e.headers else None
                    extra = {"X-Bullim-Cache": "miss"}
                    if retry:
                        extra["Retry-After"] = retry
                    return self._send(status, body, ctype, extra)
                except Exception as e:  # noqa: BLE001
                    return self._json(502, {"error": str(e), "code": "UPSTREAM_ERROR"})
                if status == 200:
                    with lock:
                        cache[full_route] = (time.time(), status, body, ctype)
                return self._send(status, body, ctype, {"X-Bullim-Cache": "miss"})

            if path.startswith("/live/"):
                return self._json(404, {"error": "unknown live route", "code": "NOT_FOUND"})

            # 정적 파일
            rel = "index.html" if path == "/" else path.lstrip("/")
            target = (root / rel).resolve()
            if not str(target).startswith(str(root) + os.sep) and target != root:
                return self._send(403, b"forbidden", "text/plain; charset=utf-8")
            if not target.is_file():
                return self._send(404, b"not found", "text/plain; charset=utf-8")
            data = target.read_bytes()
            ctype, _ = mimetypes.guess_type(str(target))
            if ctype is None:
                ctype = "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
                ctype = ctype.split(";")[0] + "; charset=utf-8"
            if target.suffix in (".js", ".mjs"):
                ctype = "text/javascript; charset=utf-8"
            return self._send(200, data, ctype)

    return Handler


def create_server(port: int = 8787, root: Path = HERE, api_base: str | None = None, key: str | None = None) -> ThreadingHTTPServer:
    api_base = api_base if api_base is not None else os.environ.get("GENRANK_API_BASE", "https://www.genrank.com/api/v2")
    key = key if key is not None else os.environ.get("GENRANK_API_KEY", "")
    handler = make_handler(Path(root), api_base, key)
    httpd = ThreadingHTTPServer(("127.0.0.1", port), handler)
    return httpd


def main(argv=None):
    ap = argparse.ArgumentParser(description="불림(BULLIM) 로컬 실시간 서버")
    ap.add_argument("--port", type=int, default=8787)
    ap.add_argument("--root", default=str(HERE))
    args = ap.parse_args(argv)
    httpd = create_server(port=args.port, root=Path(args.root))
    live = bool(os.environ.get("GENRANK_API_KEY"))
    print(f"BULLIM local server: http://127.0.0.1:{args.port}  (live={live})")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
