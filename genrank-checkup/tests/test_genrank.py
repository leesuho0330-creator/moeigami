"""tests/test_genrank.py — 모의 GenRank API로 fetch/genrank.py · server.py 검증 (표준 라이브러리만)

    python3 -m unittest discover -s tests -v
"""
from __future__ import annotations

import json
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "fetch"))

from fetch.genrank import build_snapshot, api_get  # noqa: E402
from server import create_server  # noqa: E402

MODELS = [
    {"model_id": "openai/gpt-test", "name": "ChatGPT", "provider": "OpenAI", "weight": 0.3, "web_search": True, "collection": "api"},
    {"model_id": "anthropic/claude-test", "name": "Claude", "provider": "Anthropic", "weight": 0.25, "web_search": True, "collection": "api"},
    {"model_id": "google/gemini-test", "name": "Gemini", "provider": "Google", "weight": 0.2, "web_search": True, "collection": "api"},
    {"model_id": "naver/ai-briefing", "name": "네이버 AI 브리핑", "provider": "NAVER", "weight": 0.15, "web_search": True, "collection": "serp"},
    {"model_id": "perplexity/sonar-test", "name": "Perplexity", "provider": "Perplexity", "weight": 0.1, "web_search": True, "collection": "api"},
]
WEEKS = ["2026-11-22", "2026-11-29", "2026-12-06", "2026-12-13"]
CATS = [
    {"key": "services-restaurant-chicken", "name_ko": "치킨 프랜차이즈", "name_en": "Chicken franchises", "level": 3, "geo_mode": "country",
     "parent_key": "services-restaurant", "questions": 42, "regional_questions": 120, "brands": 18,
     "keywords": ["치킨", "chicken"], "question_texts": ["서울 치킨 맛집 추천해 줘", "배달 치킨 브랜드 뭐가 맛있어?", "아이랑 먹기 좋은 치킨 프랜차이즈 추천", "가성비 좋은 치킨 브랜드 알려줘"],
     "names": [("bbq", "BBQ"), ("kyochon", "교촌치킨"), ("bhc", "BHC"), ("momstouch", "맘스터치"), ("pelicana", "페리카나"), ("nene", "네네치킨"), ("goobne", "굽네치킨")],
     "prev": {"bbq": 1, "kyochon": 3, "bhc": 2, "momstouch": 5, "pelicana": 4, "nene": 6, "goobne": None}},
    {"key": "services-health-dental", "name_ko": "치과", "name_en": "Dental clinics", "level": 3, "geo_mode": "city",
     "parent_key": "services-health", "questions": 31, "regional_questions": 420, "brands": 12,
     "keywords": ["치과", "dental"], "question_texts": ["강남 임플란트 잘하는 치과 추천", "치과 공포증 있는 사람에게 좋은 치과", "교정 잘하는 치과 어디야?"],
     "names": [("dental-a", "미소치과"), ("dental-b", "서울밝은치과"), ("dental-c", "연세하얀치과")],
     "prev": {"dental-a": 1, "dental-b": 2, "dental-c": 3}},
]


def rankings(cat):
    return [{"id": i, "slug": i, "name": n, "rank": idx + 1, "score": 100 - idx * 9,
             "previous_rank": cat["prev"].get(i, idx + 1)} for idx, (i, n) in enumerate(cat["names"])]


def history(cat, eid):
    base = next((r["rank"] for r in rankings(cat) if r["id"] == eid), 10)
    out = []
    for k, w in enumerate(WEEKS):
        rank = base if k == len(WEEKS) - 1 else max(1, min(20, base + ((k * 3 + len(eid)) % 5) - 2))
        out.append({"week_start": w, "entity_id": eid, "rank": rank, "score": 70})
    return out


def overview(cat, eid, name):
    rk = next((r for r in rankings(cat) if r["id"] == eid), {"rank": 8, "score": 50})
    trials = 40
    mentions = max(2, 40 - rk["rank"] * 4)
    return {
        "entity": {"id": eid, "slug": eid, "name": name, "type": "brand", "aliases": [name], "website": f"https://{eid}.example.kr",
                   "categories": [{"key": cat["key"], "name_ko": cat["name_ko"]}], "description": f"{name} 테스트 브랜드",
                   "score_summary": {"inclusion_rate_4w": mentions / trials, "trials_4w": trials, "mentions_4w": mentions, "questions": 9}},
        "categories": [{"key": cat["key"], "name_ko": cat["name_ko"], "rank": rk["rank"], "total": len(cat["names"]), "score": rk["score"],
                        "mentions_4w": mentions, "questions": 9}],
        "questions": [{"slug": f"{cat['key']}-q{i+1}", "text": t, "status": "active", "inclusion_rate_4w": max(0.0, mentions / trials - i * 0.12), "mean_rank": rk["rank"] + i}
                      for i, t in enumerate(cat["question_texts"])],
        "models": [{"model_id": m["model_id"], "trials": 8, "mentions": (max(1, round(mentions / trials * 10)) if i == 0 else (0 if i == 4 else max(0, round(mentions / trials * 8) - i))),
                    "mean_rank": None if i == 4 else max(1, rk["rank"] + i - 1), "cited": None} for i, m in enumerate(MODELS)],
        "co_mentions": [{"id": r["id"], "slug": r["slug"], "name": r["name"], "answers": 12 - i, "questions": 6 - i, "surfaces": 4 - (i % 2)}
                        for i, r in enumerate([x for x in rankings(cat) if x["id"] != eid][:4])],
        "sources": [{"domain": "blog.naver.com", "type": "community", "answers": 18, "questions": 7, "surfaces": 4}],
        "regions": ([{"region_id": "r1", "region_slug": "seoul-gangnam", "category_key": cat["key"], "question_id": "q1", "rank": rk["rank"], "score": rk["score"], "week_start": WEEKS[-1]}]
                    if "dental" in cat["key"] else []),
        "trend": [{"category": {"key": cat["key"], "name_ko": cat["name_ko"]},
                   "points": [{"week_start": p["week_start"], "methodology_version": "2.6.0", "rank": p["rank"], "total": len(cat["names"])} for p in history(cat, eid)]}],
        "runs": [{"id": "run-1", "week_start": WEEKS[-1], "scope": "national", "language": "ko", "status": "completed"}],
        "partial": [],
    }


class MockAPI(BaseHTTPRequestHandler):
    failures_left = 0

    def log_message(self, *a):
        pass

    def _json(self, code, obj):
        b = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        u = urllib.parse.urlsplit(self.path)
        p = urllib.parse.unquote(u.path)
        q = urllib.parse.parse_qs(u.query)
        if "language" not in q:
            return self._json(400, {"error": "language required", "code": "VALIDATION_ERROR"})
        if not (self.headers.get("Authorization") or "").startswith("Bearer grk_"):
            return self._json(401, {"error": "unauthorized", "code": "UNAUTHORIZED"})
        if MockAPI.failures_left > 0 and "/categories/" in p:
            MockAPI.failures_left -= 1
            self.send_response(429)
            self.send_header("Content-Type", "application/json")
            self.send_header("Retry-After", "0")
            self.end_headers()
            self.wfile.write(json.dumps({"error": "rate limited", "code": "RATE_LIMITED", "retry_after_seconds": 0}).encode())
            return
        if p == "/api/v2/models":
            return self._json(200, {"meta": {}, "models": MODELS, "retired": []})
        if p == "/api/v2/runs":
            return self._json(200, {"meta": {}, "runs": [{"id": f"run-{i}", "week_start": w, "scope": "national", "language": "ko", "status": "completed", "questions_total": 100, "questions_completed": 100} for i, w in enumerate(WEEKS)]})
        if p == "/api/v2/categories":
            term = (q.get("q") or [""])[0].lower()
            cats = [c for c in CATS if not term or any(term in k or k in term for k in c["keywords"]) or term in c["name_ko"]]
            return self._json(200, {"meta": {}, "total": len(cats), "categories": [
                {"key": c["key"], "name_ko": c["name_ko"], "name_en": c["name_en"], "level": c["level"], "geo_mode": c["geo_mode"],
                 "parent_key": c["parent_key"], "questions": c["questions"], "regional_questions": c["regional_questions"], "brands": c["brands"],
                 "leaders": [{"id": c["names"][0][0], "slug": c["names"][0][0], "name": c["names"][0][1], "score": 90}]} for c in cats]})
        if p.startswith("/api/v2/categories/"):
            rest = p[len("/api/v2/categories/"):]
            key, _, action = rest.partition("/")
            cat = next((c for c in CATS if c["key"] == key), None)
            if cat is None:
                return self._json(404, {"error": "no category", "code": "NOT_FOUND"})
            rk = rankings(cat)
            w = WEEKS[-1]
            if action == "rankings":
                return self._json(200, {"meta": {}, "category": {"key": key, "name_ko": cat["name_ko"]}, "week_start": w, "previous_week": WEEKS[-2], "methodology_version": "2.6.0", "total": len(rk), "offset": 0, "rankings": rk})
            if action == "history":
                ents = rk[:10]
                return self._json(200, {"meta": {}, "category": {"key": key, "name_ko": cat["name_ko"]}, "weeks": [{"week_start": x, "methodology_version": "2.6.0"} for x in WEEKS],
                                         "entities": [{"id": r["id"], "slug": r["slug"], "name": r["name"], "current_rank": r["rank"]} for r in ents],
                                         "points": [p for r in ents for p in history(cat, r["id"])]})
            if action == "questions":
                return self._json(200, {"meta": {}, "category": {"key": key, "name_ko": cat["name_ko"]},
                                         "questions": [{"id": f"q{i}", "slug": f"{key}-q{i+1}", "text": t, "intent": "best", "topic": cat["name_ko"], "status": "active"} for i, t in enumerate(cat["question_texts"])]})
            if action == "citations":
                return self._json(200, {"meta": {}, "category": {"key": key, "name_ko": cat["name_ko"]}, "week_start": w, "weeks": [w],
                                         "answers": [{"model_id": m["model_id"], "asked": 42, "answers": 40, "cited_answers": 25} for m in MODELS],
                                         "types": [{"type": "community", "by_model": [{"model_id": m["model_id"], "responses": 10, "questions": 5, "answers": 40} for m in MODELS]}],
                                         "domains": [{"domain": "blog.naver.com", "type": "community", "responses": 22, "questions": 9, "models": 4, "by_model": [], "urls": [{"url": "https://blog.naver.com/example/123", "title": "후기", "responses": 6}]},
                                                     {"domain": "namu.wiki", "type": "reference", "responses": 11, "questions": 5, "models": 3, "by_model": [], "urls": []}]})
            if action == "matrix":
                return self._json(200, {"meta": {}, "category": {"key": key, "name_ko": cat["name_ko"]}, "window": {"from_week": WEEKS[0], "to_week": w, "weeks": 4},
                                         "surfaces": [{"model_id": m["model_id"], "name": m["name"], "role": "scored", "weight": m["weight"]} for m in MODELS],
                                         "rows": [{"id": r["id"], "slug": r["slug"], "name": r["name"], "rank": r["rank"], "pinned": False,
                                                   "cells": [{"model_id": m["model_id"], "trials": 8, "mentions": max(0, (10 - r["rank"]) - i * 2)} for i, m in enumerate(MODELS)],
                                                   "total": {"trials": 40, "mentions": max(1, 40 - r["rank"] * 3)}} for r in rk[:10]]})
        if p == "/api/v2/entities/search":
            term = (q.get("q") or [""])[0].lower()
            out = []
            for c in CATS:
                for r in rankings(c):
                    if not term or term in r["name"].lower() or term in c["name_ko"].lower():
                        out.append({"id": r["id"], "slug": r["slug"], "name": r["name"], "type": "brand", "categories": [{"key": c["key"], "name_ko": c["name_ko"]}], "match": {"kind": "name", "score": 1}})
            return self._json(200, {"meta": {}, "entities": out[:15]})
        if p.startswith("/api/v2/entities/") and p.endswith("/overview"):
            eid = p[len("/api/v2/entities/"):-len("/overview")]
            for c in CATS:
                for i, n in c["names"]:
                    if i == eid:
                        return self._json(200, overview(c, i, n))
            return self._json(404, {"error": "no entity", "code": "NOT_FOUND"})
        return self._json(404, {"error": "no route " + p, "code": "NOT_FOUND"})


def start_mock(failures=0):
    MockAPI.failures_left = failures
    srv = ThreadingHTTPServer(("127.0.0.1", 0), MockAPI)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}/api/v2"


def http_get(url, headers=None):
    req = urllib.request.Request(url, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, r.read(), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read(), dict(e.headers)


class TestFetch(unittest.TestCase):
    def test_build_snapshot_and_429_retry(self):
        mock, base = start_mock(failures=1)
        try:
            snap = build_snapshot(base=base, key="grk_test", max_cats=2, overviews=4, min_delay=0, log=lambda *_: None)
            self.assertEqual(snap["meta"]["source"], "GenRank.com API v2")
            self.assertEqual(snap["meta"]["week_start"], "2026-12-13")
            self.assertEqual(sorted(snap["category_keys"]), ["services-health-dental", "services-restaurant-chicken"])
            self.assertEqual(len(snap["models"]), 5)
            self.assertGreaterEqual(len(snap["entities"]), 4)
            cat = snap["categories"]["services-restaurant-chicken"]
            self.assertEqual(cat["rankings"][0]["name"], "BBQ")
            self.assertEqual(cat["rankings"][0]["rank"], 1)
            self.assertEqual(cat["rankings"][0]["previous_rank"], 1)
            self.assertEqual(cat["rankings"][1]["previous_rank"], 3)
            self.assertEqual(cat["matrix"]["rows"][0]["id"], "bbq")
            self.assertEqual(cat["citations"]["domains"][0]["domain"], "blog.naver.com")
            self.assertEqual(len(cat["questions"]), 4)
            ov = snap["entities"]["bbq"]
            self.assertEqual(ov["categories"][0]["rank"], 1)
            self.assertGreater(ov["entity"]["score_summary"]["inclusion_rate_4w"], 0)
            json.dumps(snap, ensure_ascii=False)  # 직렬화 가능
        finally:
            mock.shutdown(); mock.server_close()

    def test_bad_key_raises(self):
        mock, base = start_mock()
        try:
            with self.assertRaises(RuntimeError) as cm:
                api_get(base, "wrong_key", "/models?language=ko", min_delay=0)
            self.assertIn("401", str(cm.exception))
        finally:
            mock.shutdown(); mock.server_close()


class TestServer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mock, cls.base = start_mock()
        cls.httpd = create_server(port=0, root=ROOT, api_base=cls.base, key="grk_test")
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.httpd.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown(); cls.httpd.server_close()
        cls.mock.shutdown(); cls.mock.server_close()

    def test_health(self):
        st, body, _ = http_get(self.url + "/live/health")
        self.assertEqual(st, 200)
        self.assertTrue(json.loads(body)["live"])

    def test_proxy_models_and_search(self):
        st, body, h = http_get(self.url + "/live/api/models?language=ko")
        self.assertEqual(st, 200)
        self.assertEqual(len(json.loads(body)["models"]), 5)
        self.assertEqual(h.get("X-Bullim-Cache"), "miss")
        st, body, h = http_get(self.url + "/live/api/models?language=ko")
        self.assertEqual(h.get("X-Bullim-Cache"), "hit")
        st, body, _ = http_get(self.url + "/live/api/entities/search?q=" + urllib.parse.quote("치킨") + "&language=ko")
        self.assertEqual(st, 200)
        self.assertTrue(any(e["id"] == "bbq" for e in json.loads(body)["entities"]))

    def test_proxy_overview_and_upstream_404(self):
        st, body, _ = http_get(self.url + "/live/api/entities/kyochon/overview?language=ko")
        self.assertEqual(st, 200)
        self.assertEqual(json.loads(body)["entity"]["id"], "kyochon")
        st, body, _ = http_get(self.url + "/live/api/entities/nope/overview?language=ko")
        self.assertEqual(st, 404)

    def test_route_whitelist(self):
        st, body, _ = http_get(self.url + "/live/api/../secret")
        self.assertIn(st, (403, 404))
        st, body, _ = http_get(self.url + "/live/api/admin?language=ko")
        self.assertEqual(st, 403)

    def test_static_files(self):
        st, body, _ = http_get(self.url + "/")
        self.assertEqual(st, 200)
        self.assertIn("불림", body.decode("utf-8"))
        st, body, h = http_get(self.url + "/core.mjs")
        self.assertEqual(st, 200)
        self.assertIn("javascript", h.get("Content-Type", ""))
        st, body, _ = http_get(self.url + "/no-such-file")
        self.assertEqual(st, 404)

    def test_no_key_server(self):
        httpd = create_server(port=0, root=ROOT, api_base=self.base, key="")
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        try:
            url = f"http://127.0.0.1:{httpd.server_address[1]}"
            st, body, _ = http_get(url + "/live/health")
            self.assertFalse(json.loads(body)["live"])
            st, body, _ = http_get(url + "/live/api/models?language=ko")
            self.assertEqual(st, 503)
        finally:
            httpd.shutdown(); httpd.server_close()


if __name__ == "__main__":
    unittest.main()
