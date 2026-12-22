#!/usr/bin/env python3
"""fetch/genrank.py — GenRank.com API v2에서 데이터를 받아 진단서 스냅샷(data/snapshot.json)을 만든다.

    GENRANK_API_KEY=grk_... python3 fetch/genrank.py --out data/snapshot.json
    (테스트) python3 fetch/genrank.py --base http://127.0.0.1:PORT/api/v2 --out ...

API 키는 환경변수에서만 읽는다. 저장소·페이지·로그 어디에도 키를 쓰지 않는다.
GenRank.com API v2: https://www.genrank.com/api/v2/docs.md
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_BASE = "https://www.genrank.com/api/v2"
CATEGORY_QUERIES = ["치킨", "카페", "치과", "미용실", "헬스장", "편의점"]


def api_get(base: str, key: str, route: str, retries: int = 2, min_delay: float = 0.15, log=None):
    """API 키로 GET 한 번. 429면 Retry-After만큼(최대 60초) 기다렸다 다시 시도."""
    url = base.rstrip("/") + route
    for attempt in range(retries + 1):
        req = urllib.request.Request(
            url,
            headers={"Authorization": f"Bearer {key}", "Accept": "application/json", "User-Agent": "bullim-genrank-checkup/1.0"},
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as res:
                body = res.read().decode("utf-8")
                if min_delay:
                    time.sleep(min_delay)
                return json.loads(body)
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8", "ignore")
            try:
                err = json.loads(raw)
            except Exception:
                err = {}
            if e.code == 429 and attempt < retries:
                wait = e.headers.get("Retry-After") or err.get("retry_after_seconds") or 5
                try:
                    wait = float(wait)
                except Exception:
                    wait = 5.0
                if log:
                    log(f"429 {err.get('code', '')} @ {route} — {wait:.0f}s 대기 후 재시도")
                time.sleep(min(max(wait, 1.0), 60.0))
                continue
            raise RuntimeError(f"HTTP {e.code} {err.get('code', '')} @ {route}: {err.get('error', '')}")
    raise RuntimeError("unreachable")


def qs(params: dict) -> str:
    pairs = [(k, v) for k, v in params.items() if v is not None and v != ""]
    return urllib.parse.urlencode(pairs)


def build_snapshot(base: str = DEFAULT_BASE, key: str = "", lang: str = "ko", max_cats: int = 4, top: int = 20,
                   overviews: int = 12, min_delay: float = 0.15, log=print):
    """GenRank API 응답을 그대로 담은 스냅샷 dict. (API 필드 이름은 snake_case 그대로 유지)"""
    state = {"requests": 0}

    def get(route: str):
        state["requests"] += 1
        return api_get(base, key, route, min_delay=min_delay, log=log)

    # 1) AI 서비스 패널
    models_res = get(f"/models?{qs({'language': lang})}")
    models = [
        {"model_id": m.get("model_id"), "name": m.get("name"), "provider": m.get("provider"), "weight": m.get("weight"),
         "web_search": m.get("web_search")}
        for m in (models_res.get("models") or [])
    ]

    # 2) 측정 주(runs)
    runs_res = get(f"/runs?{qs({'language': lang, 'weeks': 4})}")
    runs = [
        {"id": r.get("id"), "week_start": r.get("week_start"), "scope": r.get("scope"), "status": r.get("status"),
         "questions_total": r.get("questions_total"), "questions_completed": r.get("questions_completed")}
        for r in (runs_res.get("runs") or [])
    ]
    completed = sorted([r for r in runs if r.get("status") == "completed"], key=lambda r: r.get("week_start") or "", reverse=True)

    # 3) 카테고리 후보: 키워드 검색으로 모아 브랜드 수 많은 leaf를 고른다
    candidates: dict[str, dict] = {}
    for q in CATEGORY_QUERIES:
        res = get(f"/categories?{qs({'language': lang, 'q': q, 'limit': 20})}")
        for c in res.get("categories") or []:
            k = c.get("key")
            if not k:
                continue
            prev = candidates.get(k)
            if prev is None or (c.get("brands") or 0) > (prev.get("brands") or 0):
                candidates[k] = c
    chosen = sorted(
        [c for c in candidates.values() if (c.get("brands") or 0) >= 5 and (c.get("leaders") or [])],
        key=lambda c: c.get("brands") or 0, reverse=True,
    )[:max_cats]
    log("categories chosen: " + ", ".join(f"{c.get('key')}({c.get('name_ko')}, brands {c.get('brands')})" for c in chosen))

    categories: dict[str, dict] = {}
    for c in chosen:
        k = c["key"]
        log(f"category {k}: rankings/history/questions/citations/matrix")
        q_key = urllib.parse.quote(k, safe="")
        rk = get(f"/categories/{q_key}/rankings?{qs({'language': lang, 'limit': top})}")
        hi = get(f"/categories/{q_key}/history?{qs({'language': lang, 'weeks': 12, 'top': 10})}")
        # /categories/{key}/history의 points는 최상위 배열({week_start, entity_id, rank, score})이다 — entity_id로 묶는다.
        hist_points: dict[str, list] = {}
        for pt in (hi.get("points") or []):
            hist_points.setdefault(pt.get("entity_id"), []).append(
                {"week_start": pt.get("week_start"), "rank": pt.get("rank"), "score": pt.get("score")}
            )
        for pts in hist_points.values():
            pts.sort(key=lambda x: x.get("week_start") or "")
        qn = get(f"/categories/{q_key}/questions?{qs({'language': lang, 'limit': 30})}")
        try:
            ct = get(f"/categories/{q_key}/citations?{qs({'language': lang, 'limit': 12, 'urls': 2})}")
        except RuntimeError as e:
            log(f"  citations skip: {e}")
            ct = {}
        try:
            mx = get(f"/categories/{q_key}/matrix?{qs({'language': lang, 'limit': 15})}")
        except RuntimeError as e:
            log(f"  matrix skip: {e}")
            mx = {}

        categories[k] = {
            "key": k,
            "name_ko": c.get("name_ko") or k,
            "name_en": c.get("name_en") or "",
            "level": c.get("level"),
            "geo_mode": c.get("geo_mode"),
            "week_start": rk.get("week_start"),
            "previous_week": rk.get("previous_week"),
            "methodology_version": rk.get("methodology_version"),
            "total": rk.get("total"),
            "rankings": [
                {"id": r.get("id"), "slug": r.get("slug"), "name": r.get("name"), "rank": r.get("rank"),
                 "score": r.get("score"), "previous_rank": r.get("previous_rank")}
                for r in (rk.get("rankings") or [])
            ],
            "history": {
                "weeks": [{"week_start": w.get("week_start"), "methodology_version": w.get("methodology_version")}
                          for w in (hi.get("weeks") or [])],
                "entities": [
                    {"id": e.get("id"), "slug": e.get("slug"), "name": e.get("name"), "current_rank": e.get("current_rank"),
                     "points": hist_points.get(e.get("id"), [])}
                    for e in (hi.get("entities") or [])
                ],
            },
            "questions": [
                {"id": q.get("id"), "slug": q.get("slug"), "text": q.get("text"), "intent": q.get("intent") or "",
                 "topic": q.get("topic") or "", "status": q.get("status") or "active"}
                for q in (qn.get("questions") or [])
            ],
            "citations": {
                "week_start": ct.get("week_start"),
                "answers": [
                    {"model_id": a.get("model_id"), "asked": a.get("asked"), "answers": a.get("answers"),
                     "cited_answers": a.get("cited_answers")}
                    for a in (ct.get("answers") or [])
                ],
                "types": [
                    {"type": t.get("type"),
                     "by_model": [{"model_id": b.get("model_id"), "responses": b.get("responses"),
                                   "questions": b.get("questions"), "answers": b.get("answers")}
                                  for b in (t.get("by_model") or [])]}
                    for t in (ct.get("types") or [])
                ],
                "domains": [
                    {"domain": d.get("domain"), "type": d.get("type"), "responses": d.get("responses"),
                     "questions": d.get("questions"), "models": d.get("models"),
                     "by_model": [{"model_id": b.get("model_id"), "responses": b.get("responses"),
                                   "questions": b.get("questions")} for b in (d.get("by_model") or [])],
                     "urls": [{"url": u.get("url"), "title": u.get("title"), "responses": u.get("responses")}
                              for u in (d.get("urls") or [])]}
                    for d in (ct.get("domains") or [])
                ],
            },
            "matrix": {
                "window": mx.get("window"),
                "surfaces": [{"model_id": s.get("model_id"), "name": s.get("name"), "role": s.get("role"),
                              "weight": s.get("weight")} for s in (mx.get("surfaces") or [])],
                "rows": [
                    {"id": r.get("id"), "slug": r.get("slug"), "name": r.get("name"), "rank": r.get("rank"),
                     "pinned": bool(r.get("pinned")),
                     "cells": [{"model_id": cell.get("model_id"), "trials": cell.get("trials"),
                                "mentions": cell.get("mentions")} for cell in (r.get("cells") or [])],
                     "total": r.get("total")}
                    for r in (mx.get("rows") or [])
                ],
            },
        }

    # 4) 엔티티 개요: 각 카테고리 상위 3개에서 중복 제거해 overviews개까지
    ids: list[str] = []
    for k in categories:
        for r in categories[k]["rankings"][:3]:
            rid = r.get("id")
            if rid and rid not in ids:
                ids.append(rid)
    entities: dict[str, dict] = {}
    for eid in ids[:overviews]:
        log(f"entity overview {eid}")
        try:
            entities[eid] = get(f"/entities/{urllib.parse.quote(eid, safe='')}/overview?{qs({'language': lang})}")
        except RuntimeError as e:
            log(f"  skip {eid}: {e}")

    first_key = next(iter(categories), None)
    meta = {
        "source": "GenRank.com API v2",
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "language": lang,
        "week_start": (completed[0]["week_start"] if completed else None) or (categories[first_key]["week_start"] if first_key else None),
        "methodology_version": categories[first_key]["methodology_version"] if first_key else None,
        "request_count": state["requests"],
        "endpoint_base": "https://www.genrank.com/api/v2" if base.rstrip("/") == DEFAULT_BASE else "(mock/local)",
        "generator": "genrank-checkup/fetch/genrank.py",
    }
    return {"meta": meta, "models": models, "runs": runs, "category_keys": list(categories.keys()),
            "categories": categories, "entities": entities}


def main(argv=None):
    ap = argparse.ArgumentParser(description="GenRank.com API v2 → 불림 스냅샷")
    ap.add_argument("--base", default=DEFAULT_BASE)
    ap.add_argument("--out", default=str(HERE.parent / "data" / "snapshot.json"))
    ap.add_argument("--lang", default="ko")
    ap.add_argument("--max-cats", type=int, default=4)
    ap.add_argument("--top", type=int, default=20)
    ap.add_argument("--overviews", type=int, default=12)
    args = ap.parse_args(argv)

    key = os.environ.get("GENRANK_API_KEY", "")
    if not key:
        print("GENRANK_API_KEY 환경변수가 없습니다. https://www.genrank.com/api-key 에서 발급받으세요.", file=sys.stderr)
        return 2
    snap = build_snapshot(args.base, key, lang=args.lang, max_cats=args.max_cats, top=args.top,
                          overviews=args.overviews, log=lambda m: print(f"[fetch] {m}", file=sys.stderr))
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(snap, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"[fetch] wrote {out} · {snap['meta']['request_count']} requests · categories {len(snap['category_keys'])} · "
          f"entities {len(snap['entities'])} · week {snap['meta']['week_start']}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
