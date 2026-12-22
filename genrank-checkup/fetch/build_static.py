#!/usr/bin/env python3
"""build_static.py — data/snapshot.json 인 실데이터로 정적 HTML(홈 프리렌더·브랜드별 고유 주소·카테고리 페이지)을 만든다.

  python3 fetch/build_static.py

- index.html 의 <main id="app"> 안을 홈 화면 HTML 로 프리렌더 — 첫 HTML 에 내용이 들어가게(검색·AI 크롤러 대응)
- brand/<slug>/index.html — 브랜드마다 따로 열리는 고유 주소(정적 진단서, 페이지별 title·description·og:image)
- category/<key>/index.html — 카테고리마다 따로 열리는 고유 주소
- docs/og-image.png, brand/<slug>/og.png — 공유 그림(1200×630)

JS(app.js)는 이 프리렌더를 부팅 직후 같은 내용으로 다시 그린다(하이드레이션).
"""
from __future__ import annotations

import json
import urllib.parse
from datetime import datetime
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent  # genrank-checkup/
SNAP = ROOT / "data" / "snapshot.json"
SITE = "https://leesuho0330-creator.github.io/moeigami/genrank-checkup"
GENRANK_WEB = "https://www.genrank.com"
FONT = "/usr/share/fonts/pickle-hwp/NotoSansCJKkr-Regular.ttf"
SOURCE_LABEL = "출처: GenRank.com"

_f = {}


def F(sz):
    if sz not in _f:
        _f[sz] = ImageFont.truetype(FONT, sz)
    return _f[sz]


def esc(s):
    return (str(s if s is not None else "")
            .replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace('"', "&quot;").replace("'", "&#39;"))


def ntext(v):
    if v is None:
        return "—"
    return f"{int(v):,}"


def pct_text(v):
    if v is None:
        return "—"
    return f"{round(v)}%"


def to_pct(v):
    if v is None:
        return None
    n = float(v)
    return max(0.0, min(100.0, n * 100 if n <= 1 else n))


def fmt_date(s):
    s = str(s or "")[:10]
    p = s.split("-")
    return f"{p[0]}.{p[1]}.{p[2]}" if len(p) == 3 else s


def week_label(week):
    if not week:
        return ""
    d = datetime.strptime(str(week)[:10], "%Y-%m-%d")
    import datetime as dt
    e = d + dt.timedelta(days=6)
    return f"{d.month}.{d.day}~{e.month}.{e.day} 주간"


def week_label_full(week):
    if not week:
        return ""
    return f"{fmt_date(week)}(일) 시작 주 · {week_label(week)}"


def entity_url(slug):
    return f"{GENRANK_WEB}/ko-kr/e/{urllib.parse.quote(slug or '', safe='')}"


def category_url(key):
    return f"{GENRANK_WEB}/ko-kr/c/{urllib.parse.quote(key or '', safe='')}"


def question_url(slug):
    return f"{GENRANK_WEB}/ko-kr/q/{urllib.parse.quote(slug or '', safe='')}"


def brand_path(slug):
    return f"brand/{urllib.parse.quote(slug, safe='')}/"


# ---------- core.mjs 의 계산을 그대로 옮김 ----------
def rank_score(rank):
    if not rank:
        return 0.0
    return max(0.0, min(1.0, 1 - (rank - 1) / 20))


def trend_score(delta):
    if delta is None:
        return 0.5
    if delta > 0:
        return 1.0
    if delta == 0:
        return 0.5
    return 0.0


def grade_of(total):
    if total >= 80:
        return "AI 추천 상위권", "hi"
    if total >= 55:
        return "눈에 띄는 단계", "mid"
    if total >= 30:
        return "이제 불리기 시작", "low"
    return "AI에게 아직 낯선 이름", "zero"


def build_report(snap, eid):
    ov = snap["entities"][eid]
    ent = ov.get("entity", {})
    snap_cats = snap.get("categories") or {}

    cats = []
    for c in ov.get("categories") or []:
        cats.append({
            "key": c.get("key"), "name": c.get("name_ko") or c.get("key"),
            "rank": c.get("rank"), "total": c.get("total"), "score": c.get("score"),
            "mentions4w": c.get("mentions_4w"), "questions": c.get("questions"),
            "url": category_url(c.get("key")),
        })
    cats.sort(key=lambda c: (0 if c["key"] in snap_cats else 1, c["rank"] if c["rank"] is not None else 999))
    best = cats[0] if cats else None
    cat_data = snap_cats.get(best["key"]) if best else None

    primary = None
    if best:
        row = None
        for r in (cat_data or {}).get("rankings") or []:
            if r.get("id") == eid or r.get("slug") == ent.get("slug"):
                row = r
                break
        rank = (row or {}).get("rank", best["rank"])
        prev = (row or {}).get("previous_rank")
        delta = None if prev is None else prev - rank
        primary = {
            "categoryKey": best["key"], "categoryName": best["name"], "categoryUrl": best["url"],
            "rank": rank, "total": (row or {}).get("total") or best.get("total") or (cat_data or {}).get("total"),
            "previousRank": prev, "delta": delta, "score": (row or {}).get("score") or best.get("score"),
            "weekStart": (cat_data or {}).get("week_start") or snap["meta"].get("week_start"),
        }

    model_meta = {m["model_id"]: m for m in snap.get("models") or []}
    matrix = (cat_data or {}).get("matrix") if best else None
    mrow = None
    if matrix:
        for r in matrix.get("rows") or []:
            if r.get("id") == eid or r.get("slug") == ent.get("slug"):
                mrow = r
                break
    cell_by = {c["model_id"]: c for c in (mrow or {}).get("cells") or []}
    surfaces = []
    for s in (matrix or {}).get("surfaces") or []:
        meta = model_meta.get(s["model_id"], {})
        cell = cell_by.get(s["model_id"])
        trials = cell.get("trials") if cell else None
        mentions = cell.get("mentions") if cell else None
        surfaces.append({
            "model_id": s["model_id"], "name": s.get("name") or meta.get("name") or s["model_id"],
            "provider": meta.get("provider") or "",
            "trials": trials, "mentions": mentions,
            "rate": (mentions / trials) if trials else None,
        })
    surfaces.sort(key=lambda s: (s["rate"] if s["rate"] is not None else -1), reverse=True)

    history = {"weeks": [], "points": []}
    if cat_data and cat_data.get("history"):
        h = cat_data["history"]
        for e in h.get("entities") or []:
            if e.get("id") == eid or e.get("slug") == ent.get("slug"):
                history["points"] = e.get("points") or []
                break
        history["weeks"] = [w.get("week_start") for w in h.get("weeks") or []]

    co = [{"id": c.get("id"), "slug": c.get("slug"), "name": c.get("name"), "answers": c.get("answers"),
           "questions": c.get("questions"), "surfaces": c.get("surfaces")} for c in ov.get("co_mentions") or []]

    sources = {"week_start": None, "domains": [], "types": []}
    if cat_data and cat_data.get("citations"):
        c = cat_data["citations"]
        sources = {
            "week_start": c.get("week_start"),
            "domains": [{"domain": d.get("domain"), "type": d.get("type"), "responses": d.get("responses"),
                         "questions": d.get("questions"), "models": d.get("models"),
                         "urls": d.get("urls") or []} for d in c.get("domains") or []],
            "types": [{"type": t.get("type"), "responses": sum(b.get("responses", 0) for b in t.get("by_model") or [])}
                      for t in c.get("types") or []],
        }

    questions = []
    for q in ov.get("questions") or []:
        questions.append({"slug": q.get("slug"), "text": q.get("text"), "status": q.get("status"),
                          "inclusionRate": to_pct(q.get("inclusion_rate_4w")), "meanRank": q.get("mean_rank"),
                          "genrankUrl": question_url(q.get("slug"))})
    questions.sort(key=lambda q: (q["inclusionRate"] if q["inclusionRate"] is not None else -1), reverse=True)

    regions = [{"region_slug": r.get("region_slug"), "category_key": r.get("category_key"), "rank": r.get("rank"),
                "score": r.get("score"), "week_start": r.get("week_start")} for r in ov.get("regions") or []]
    regions.sort(key=lambda r: (r["rank"] if r["rank"] is not None else 999))

    ss = (ent.get("score_summary") or {})
    kpi = {
        "inclusionRate4w": to_pct(ss.get("inclusion_rate_4w")),
        "trials4w": ss.get("trials_4w"), "mentions4w": ss.get("mentions_4w"),
    }

    # score
    inc = kpi["inclusionRate4w"] if kpi["inclusionRate4w"] is not None else (
        (kpi["mentions4w"] / kpi["trials4w"] * 100) if kpi.get("trials4w") else 0)
    covered = sum(1 for s in surfaces if (s["mentions"] or 0) > 0)
    cov = (covered / len(surfaces)) if surfaces else 0
    rs = rank_score(primary["rank"] if primary else None)
    ts = trend_score(primary["delta"] if primary else None)
    parts = [
        {"label": "4주 등장률", "weight": 40, "ratio": max(0, min(1, inc / 100)),
         "raw": f"{round(inc, 1)}% ({ntext(kpi['mentions4w'])}/{ntext(kpi['trials4w'])}회)"},
        {"label": "최고 순위", "weight": 30, "ratio": rs,
         "raw": f"{primary['rank']}위 / {ntext(primary['total'])}개 중" if primary and primary.get("rank") else "순위 없음"},
        {"label": "커버리지", "weight": 20, "ratio": cov, "raw": f"{covered}/{len(surfaces)}곳"},
        {"label": "순위 추세", "weight": 10, "ratio": ts,
         "raw": "첫 측정" if (not primary or primary.get("delta") is None) else (
             f"{primary['delta']}계단 상승" if primary["delta"] > 0 else (
                 f"{abs(primary['delta'])}계단 하락" if primary["delta"] < 0 else "유지"))},
    ]
    total = round(sum(p["weight"] * p["ratio"] for p in parts))
    grade, gcls = grade_of(total)

    report = {
        "entity": {"id": ent.get("id") or eid, "slug": ent.get("slug"), "name": ent.get("name") or eid,
                   "type": ent.get("type") or "", "description": ent.get("description") or "",
                   "website": ent.get("website") or "", "genrankUrl": entity_url(ent.get("slug") or ent.get("name"))},
        "primary": primary, "categories": cats, "kpi": kpi, "surfaces": surfaces, "history": history,
        "coMentions": co, "sources": sources, "questions": questions, "regions": regions,
        "weekStart": (primary or {}).get("weekStart") or snap["meta"].get("week_start"),
        "methodologyVersion": (cat_data or {}).get("methodology_version") or snap["meta"].get("methodology_version"),
        "generatedAt": snap["meta"].get("generated_at"),
        "score": {"total": total, "parts": parts}, "grade": grade, "gcls": gcls,
    }
    return report


def delta_span(delta):
    if delta is None:
        return '<span class="tag-pill">신규</span>'
    if delta > 0:
        return f'<span class="up">▲{delta}</span>'
    if delta < 0:
        return f'<span class="down">▼{abs(delta)}</span>'
    return '<span class="muted">— 유지</span>'


def advice_cards(report):
    out = []
    p = report["primary"]
    surfaces = report["surfaces"]
    if len(surfaces) >= 2:
        best, worst = surfaces[0], surfaces[-1]
        zero = [s for s in surfaces if (s["mentions"] or 0) == 0]
        if zero:
            out.append(("서비스 온도차", f"「{zero[0]['name']}」은(는) 아직 이 이름을 한 번도 부르지 않았습니다",
                        f"{', '.join(s['name'] for s in zero)}에서 언급 0회. 반대로 「{best['name']}」은(는) {best['mentions']}/{best['trials']}회 언급({round((best['rate'] or 0) * 100)}%). AI마다 참고하는 출처가 다르니, 비는 서비스가 인용한 출처(아래 'AI가 인용한 출처')에 우리 이야기를 먼저 남기세요."))
        elif (best["rate"] or 0) - (worst["rate"] or 0) >= 0.15:
            out.append(("서비스 온도차", f"「{best['name']}」 {round(best['rate'] * 100)}% vs 「{worst['name']}」 {round(worst['rate'] * 100)}%",
                        "같은 카테고리 질문인데도 AI 서비스마다 부르는 빈도가 다릅니다. 가장 약한 서비스의 인용 출처를 확인해 그쪽을 보완하세요."))
    if p and p.get("rank"):
        if p["delta"] and p["delta"] > 0:
            c = report["coMentions"][0] if report["coMentions"] else None
            out.append(("순위 상승", f"{p['categoryName']} {p['rank']}위 (직전 {p['previousRank']}위 → ▲{p['delta']})",
                        f"상승 흐름입니다. 함께 가장 많이 불린 브랜드는 「{c['name']}」(같은 답변 {c['answers']}회). 그 브랜드가 어떤 질문·출처에서 나오는지 벤치마크해 보세요." if c else "상승 흐름입니다."))
        elif p["delta"] is not None and p["delta"] < 0:
            lowq = next((q for q in report["questions"] if (q["inclusionRate"] or 0) < 50), None)
            out.append(("순위 하락", f"{p['categoryName']} {p['previousRank']}위 → {p['rank']}위 (▼{abs(p['delta'])})",
                        f"직전 측정 주보다 {abs(p['delta'])}계단 내려갔습니다. 노출률이 낮은 질문({lowq['text'] if lowq else '상위 질문'})부터 내용을 정비하세요."))
        elif p["delta"] == 0:
            if p["rank"] == 1:
                out.append(("순위 유지", f"{p['categoryName']} {p['rank']}위 유지",
                            "1위를 지키고 있습니다. 함께 불리는 브랜드와 겹치는 질문에서 노출을 놓치지 않도록 답변·출처 콘텐츠를 최신으로 유지하세요."))
            else:
                out.append(("순위 유지", f"{p['categoryName']} {p['rank']}위 유지",
                            f"직전 측정 주와 같은 순위입니다. 바로 위 {max(1, p['rank'] - 1)}위와의 차이를 좁히려면 함께 불리는 브랜드와 겹치는 질문을 노려야 합니다."))
        elif p["delta"] is None:
            out.append(("첫 측정", f"{p['categoryName']} {p['rank']}위 (이번 주 처음 측정)", "다음 주 순위부터 변화를 추적할 수 있습니다."))
    inc = report["kpi"].get("inclusionRate4w")
    if inc is not None:
        lowq = next((q for q in report["questions"] if (q["inclusionRate"] or 100) < 50), None)
        if inc < 50:
            out.append(("등장률", f"4주 답변의 {round(inc)}%에서만 불렸습니다",
                        f"아직 절반 이상의 답변에서 이 브랜드는 빠집니다.{f' 노출률이 낮은 질문 「{lowq[chr(116)+chr(101)+chr(120)+chr(116)]}」의 답변을 먼저 살펴보세요.' if lowq else ''}"))
        elif inc >= 70:
            out.append(("등장률", f"4주 답변의 {round(inc)}%에서 불리고 있습니다", "이미 자주 불리는 이름입니다. 순위 변동과 AI 서비스별 차이를 지켜보며 상위권을 유지하세요."))
    if report["sources"]["domains"]:
        td = report["sources"]["domains"][0]
        out.append(("인용 출처 공략", f"AI는 이 카테고리에서 「{td['domain']}」을(를) 가장 많이 인용합니다",
                    f"최근 측정 주 인용 {ntext(td['responses'])}회 · {ntext(td['questions'])}개 질문. AI가 답을 만들 때 참고하는 곳이니, 이 출처에 우리 브랜드를 다룬 콘텐츠가 있어야 불릴 확률이 올라갑니다."))
    if report["regions"]:
        r = report["regions"][0]
        out.append(("지역 지수", f"지역 지수에서 {r['rank']}위 ({r['region_slug']})",
                    "지역 질문은 국가 전체 질문과 따로 측정됩니다. 같은 동네 다른 브랜드와 비교해 어떤 지역 질문에서 밀리는지 확인하세요."))
    return out[:5]


# ---------- HTML 조각 ----------
def head_html(title, desc, canonical, og_image, extra_ld=None):
    ld = f'<script type="application/ld+json">{json.dumps(extra_ld, ensure_ascii=False)}</script>' if extra_ld else ""
    return f"""<meta name="description" content="{esc(desc)}">
<link rel="canonical" href="{esc(canonical)}">
<meta name="robots" content="index,follow">
<meta property="og:type" content="website">
<meta property="og:locale" content="ko_KR">
<meta property="og:url" content="{esc(canonical)}">
<meta property="og:title" content="{esc(title)}">
<meta property="og:description" content="{esc(desc)}">
<meta property="og:image" content="{esc(og_image)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{esc(title)}">
<meta name="twitter:description" content="{esc(desc)}">
<meta name="twitter:image" content="{esc(og_image)}">
{ld}"""


def report_body(report, home_href):
    e = report["entity"]
    p = report["primary"]
    kpi = report["kpi"]
    covered = sum(1 for s in report["surfaces"] if (s["mentions"] or 0) > 0)
    best_surf = report["surfaces"][0] if report["surfaces"] else None
    zero_surf = [s for s in report["surfaces"] if (s["mentions"] or 0) == 0]
    rows = []
    rows.append(f"""
    <div class="card rpt-head">
      <div class="who">
        <div class="breadcrumb"><a href="{home_href}">진단하기</a> / {esc(p['categoryName']) if p else '브랜드'}</div>
        <h1>{esc(e['name'])} <span class="muted" style="font-size:.55em;font-weight:600">{esc(e['type'])}</span></h1>
        <p class="desc">{esc(e['description'])}</p>
        <div class="meta-row">
          <span class="tag-pill src">출처: GenRank.com</span>
          <span class="tag-pill week">측정 주 {esc(week_label_full(report['weekStart']))}</span>
          <span class="tag-pill">방법론 v{esc(report['methodologyVersion'])}</span>
          <span class="tag-pill">받은 시각 {esc(str(report['generatedAt'])[:16].replace('T', ' '))} UTC</span>
          <a class="tag-pill src" href="{esc(e['genrankUrl'])}" target="_blank" rel="noopener">GenRank.com에서 이 브랜드 보기 ↗</a>
          {f'<a class="tag-pill" href="{esc(e["website"])}" target="_blank" rel="noopener">웹사이트 ↗</a>' if e.get('website') else ''}
        </div>
      </div>
    </div>""")
    rows.append(f"""
    <div class="card scorebox" style="margin-top:12px">
      <div class="score-dial">
        <div class="num">{report['score']['total']}<small>/100</small></div>
        <div class="grade {report['gcls']}">{esc(report['grade'])}</div>
        <div class="tiny dim">AI 추천 노출 지수</div>
      </div>
      <div>
        <div class="parts">
          {''.join(f'<div class="part"><div class="p-top"><b>{esc(pt["label"])}</b><span class="w">{pt["weight"]}점 × {round(pt["ratio"] * 100)}%</span></div><div class="bar"><i style="width:{round(pt["ratio"] * 100)}%"></i></div><div class="raw">{esc(pt["raw"])}</div></div>' for pt in report['score']['parts'])}
        </div>
        <div class="formula">산식: 등장률×40 + 순위×30 + 서비스 커버리지×20 + 추세×10 · <a href="{home_href}#/about">전체 산식 보기</a></div>
      </div>
    </div>
    <div class="kpi-grid" style="margin-top:12px">
      <div class="card kpi"><div class="k">4주 등장률</div><div class="v">{pct_text(kpi['inclusionRate4w'])}</div><div class="sub">{ntext(kpi['mentions4w'])}회 / {ntext(kpi['trials4w'])}회 답변</div></div>
      <div class="card kpi"><div class="k">최고 순위</div><div class="v">{f"{p['rank']}<small>위</small>" if p else '—'}</div><div class="sub">{esc(p['categoryName']) if p else ''} · 전체 {ntext(p['total']) if p else '—'}개 중 · {delta_span(p['delta']) if p else ''}</div></div>
      <div class="card kpi"><div class="k">AI 서비스 커버리지</div><div class="v">{covered}<small>/{len(report['surfaces'])}곳</small></div><div class="sub">{f"가장 많이 부른 곳 {esc(best_surf['name'])}" if best_surf else ''}</div></div>
      <div class="card kpi"><div class="k">4주 언급</div><div class="v">{ntext(kpi['mentions4w'])}<small>회</small></div><div class="sub">{(f"{len(zero_surf)}곳은 아직 0회" if zero_surf else '모든 서비스에서 언급') if report['surfaces'] else '서비스별 데이터 없음'}</div></div>
    </div>""")
    # ① surfaces
    surf_html = "".join(
        f'<div class="surf"><div class="nm">{esc(s["name"])}<small>{esc(s["provider"])}</small></div>'
        f'<div class="meter" title="{esc(s["name"])}: {s["mentions"] or 0}회 / {s["trials"] or 0}회"><i class="{"zero" if not (s["mentions"] or 0) else ""}" style="width:{max(round((s["rate"] or 0) * 100), 4 if (s["mentions"] or 0) > 0 else 0)}%"></i></div>'
        f'<div class="val"><b>{ntext(s["mentions"])}</b>/{ntext(s["trials"])}회 {f"· {round((s["rate"] or 0) * 100)}%" if s["rate"] else ""}</div></div>'
        for s in report["surfaces"])
    rows.append(f"""
    <div class="section-title"><h2>① AI 서비스별 온도차</h2><span class="hint">같은 질문에도 AI마다 부르는 브랜드가 다릅니다 · {SOURCE_LABEL}</span></div>
    <div class="card">{surf_html or '<div class="empty">데이터 없음</div>'}</div>""")
    # ② history table
    hist = report["history"]["points"][-6:]
    hist_html = "".join(f'<tr><td>{esc(pt["week_start"])}{" <span class=\"tag-pill week\">이번 주</span>" if pt["week_start"] == report["weekStart"] else ""}</td><td class="num">{pt["rank"]}위</td></tr>' for pt in reversed(hist)) if hist else ""
    rows.append(f"""
    <div class="section-title"><h2>② 순위 변화</h2><span class="hint">{esc(p['categoryName']) if p else ''} · {SOURCE_LABEL}{f' · <a href="{esc(p["categoryUrl"])}" target="_blank" rel="noopener">GenRank.com {esc(p["categoryName"])} 순위 전체 보기 ↗</a>' if p else ''}</span></div>
    <div class="card">{f'<table><thead><tr><th>측정 주</th><th class="num">순위</th></tr></thead><tbody>{hist_html}</tbody></table>' if hist_html else '<div class="empty">순위 이력이 아직 없습니다.</div>'}</div>""")
    # ③ co-mentions
    if report["coMentions"]:
        co_html = "".join(
            f'<a class="co-item" href="{home_href}#/compare/{urllib.parse.quote(e["id"], safe="")}/{urllib.parse.quote(c.get("slug") or c.get("id") or "", safe="")}">{esc(c["name"])} <small>{c["answers"]}회 · 질문 {c["questions"]}개 · AI {c["surfaces"]}곳</small></a>'
            for c in report["coMentions"][:12])
        rows.append(f"""
    <div class="section-title"><h2>③ 함께 불리는 브랜드</h2><span class="hint">같은 AI 답변에 이름을 올린 브랜드 · {SOURCE_LABEL}</span></div>
    <div class="card"><div class="co-list">{co_html}</div></div>""")
    # ④ citations
    if report["sources"]["domains"]:
        dom_html = "".join(
            f'<div class="src-item"><div class="d"><span>{esc(d["domain"])}</span><span class="muted">{ntext(d["responses"])}회</span></div>'
            f'<div class="t">질문 {ntext(d["questions"])}개{f" · AI {ntext(d['models'])}곳" if d.get("models") else ""}</div></div>'
            for d in report["sources"]["domains"][:8])
        rows.append(f"""
    <div class="section-title"><h2>④ AI가 인용한 출처</h2><span class="hint">AI가 답을 만들 때 참고한 곳 · {SOURCE_LABEL}{f" · {esc(report['sources']['week_start'])} 주" if report['sources'].get('week_start') else ''}</span></div>
    <div class="card"><div class="src-domains">{dom_html}</div></div>""")
    # ⑤ questions
    if report["questions"]:
        q_html = "".join(
            f'<div class="q-item"><div class="q-text">“{esc(q["text"])}” <a class="tiny" href="{esc(q["genrankUrl"])}" target="_blank" rel="noopener">GenRank.com ↗</a></div>'
            f'<div class="q-bar"><i style="width:{max(2, q["inclusionRate"] or 0)}%"></i></div>'
            f'<div class="q-meta"><span>4주 등장률 {f"{round(q["inclusionRate"])}%" if q["inclusionRate"] is not None else "—"}</span><span>{f"평균 {round(q[chr(109)+chr(101)+chr(97)+chr(110)+chr(82)+chr(97)+chr(110)+chr(107)])}위" if q.get("meanRank") else ""}</span></div></div>'
            for q in report["questions"][:8])
        rows.append(f"""
    <div class="section-title"><h2>⑤ 공략 질문</h2><span class="hint">이 브랜드가 자주 불리는 질문 순 · {SOURCE_LABEL}</span></div>
    <div class="card"><div class="q-list">{q_html}</div></div>""")
    # ⑥ regions
    if report["regions"]:
        reg_html = "".join(f'<tr><td>{esc(r["region_slug"])}</td><td>{esc(r["category_key"])}</td><td class="num">{r["rank"]}위</td><td class="num">{esc(r["week_start"] or "")}</td></tr>' for r in report["regions"][:10])
        rows.append(f"""
    <div class="section-title"><h2>⑥ 지역 지수</h2><span class="hint">지역 질문은 따로 측정됩니다 · {SOURCE_LABEL}</span></div>
    <div class="card"><table><thead><tr><th>지역</th><th>카테고리</th><th class="num">순위</th><th class="num">측정 주</th></tr></thead><tbody>{reg_html}</tbody></table></div>""")
    # advice
    adv = advice_cards(report)
    if adv:
        rows.append(f"""
    <div class="section-title"><h2>처방전</h2><span class="hint">위 수치에서 규칙으로 만든 다음 행동</span></div>
    <div class="advice">{''.join(f'<div class="ad"><span class="tag">{esc(t)}</span><div><b>{esc(ti)}</b><p>{esc(b)}</p></div></div>' for t, ti, b in adv)}</div>""")
    rows.append(f"""
    <div class="actions">
      <a class="btn" href="{home_href}#/report/{urllib.parse.quote(e['id'], safe='')}">불림 앱에서 진단서 열기 (인쇄·JSON·비교)</a>
      <a class="btn ghost" href="{home_href}">다른 브랜드 진단</a>
      <a class="btn ghost" href="{GENRANK_WEB}/ko-kr" target="_blank" rel="noopener">GenRank.com 전체 순위 ↗</a>
    </div>
    <p class="tiny dim" style="margin-top:12px">출처: GenRank.com · GenRank.com API v2 응답을 그대로 표시하며 임의 보정하지 않습니다. 이 도구는 GenRank.com과 별개의 비공식 진단 도구입니다. · 고유 주소: {SITE}/{brand_path(e['slug'])}</p>
    """)
    return "".join(rows)


def build_og(name, sub, score_line, out_path):
    W, H = 1200, 630
    img = Image.new("RGB", (W, H), (11, 15, 24))
    d = ImageDraw.Draw(img)
    for x in range(0, W, 80):
        d.line([(x, 0), (x, H)], fill=(15, 20, 32), width=1)
    for y in range(0, H, 80):
        d.line([(0, y), (W, y)], fill=(15, 20, 32), width=1)
    d.rectangle([0, 0, W, 10], fill=(255, 209, 102))
    d.rounded_rectangle([60, 70, 180, 190], radius=22, fill=(255, 209, 102))
    d.text((120, 130), "B", font=F(78), fill=(16, 20, 30), anchor="mm")
    d.text((205, 95), "불림(BULLIM) — AI 추천 노출 진단서", font=F(42), fill=(236, 240, 247))
    d.text((205, 155), "출처: GenRank.com · GenRank.com API v2", font=F(26), fill=(150, 164, 184))
    d.text((60, 270), name, font=F(92), fill=(236, 240, 247))
    d.text((60, 400), sub, font=F(44), fill=(94, 234, 212))
    d.text((60, 480), score_line, font=F(34), fill=(255, 209, 102))
    d.text((60, 560), "leesuho0330-creator.github.io/moeigami/genrank-checkup", font=F(24), fill=(150, 164, 184))
    img.save(out_path, "PNG")


def main():
    snap = json.loads(SNAP.read_text(encoding="utf-8"))
    eids = list(snap["entities"].keys())
    reports = {eid: build_report(snap, eid) for eid in eids}
    week = snap["meta"]["week_start"]

    # ---- 홈 프리렌더 조각 ----
    entities_sorted = sorted([reports[e] for e in eids], key=lambda r: r["entity"]["name"])
    chips = "".join(
        f'<a class="chip" href="{brand_path(r["entity"]["slug"])}">{esc(r["entity"]["name"])}'
        f'{"<small>" + esc(r["primary"]["categoryName"]) + " " + str(r["primary"]["rank"]) + "위</small>" if r["primary"] else ""}</a>'
        for r in entities_sorted)
    # 카테고리 링크 (GenRank.com 원문 페이지)
    cat_links = "".join(
        f'<a class="chip" href="{category_url(k)}" target="_blank" rel="noopener">{esc(c.get("name_ko") or k)} <small>GenRank.com ↗</small></a>'
        for k, c in snap["categories"].items())
    # findings
    findings = []
    zero_max = None
    for r in entities_sorted:
        z = [s["name"] for s in r["surfaces"] if (s["mentions"] or 0) == 0]
        if z and (zero_max is None or len(z) > len(zero_max[1])):
            zero_max = (r, z)
    if zero_max:
        r, z = zero_max
        findings.append(f'<b>{esc(r["entity"]["name"])}</b>({esc(r["primary"]["categoryName"])} {r["primary"]["rank"]}위)는 4주 동안 6개 AI 중 <b>{len(z)}곳</b>({esc(", ".join(z))})이 한 번도 부르지 않았습니다.')
    best_rate = max((s["rate"] or 0) for r in entities_sorted for s in r["surfaces"][:1])
    br = next(r for r in entities_sorted if (r["surfaces"][0]["rate"] or 0) == best_rate)
    bs = br["surfaces"][0]
    findings.append(f'4주 답변에서 가장 자주 불린 브랜드는 <b>{esc(br["entity"]["name"])}</b> — 「{esc(bs["name"])}」에서 {bs["mentions"]}/{bs["trials"]}회({round(best_rate * 100)}%) 답변에 등장했습니다.')
    top_dom = snap["categories"][list(snap["categories"].keys())[0]]["citations"]["domains"][0]["domain"]
    findings.append(f'AI가 답을 만들 때 가장 많이 인용한 출처는 <b>{esc(top_dom)}</b> — 이 카테고리에서 {ntext(snap["categories"][list(snap["categories"].keys())[0]]["citations"]["domains"][0]["responses"])}회 인용됐습니다.')
    findings_html = "".join(f"<li>{f}</li>" for f in findings)
    (ROOT / "data" / "findings.json").write_text(json.dumps(findings, ensure_ascii=False, indent=1), encoding="utf-8")

    # 브랜드별 진단 요약(노출 지수 순) — 홈 표·data/scorecards.json
    cards = sorted([
        {"name": r["entity"]["name"], "slug": r["entity"]["slug"],
         "catName": (r["primary"] or {}).get("categoryName", ""), "rank": (r["primary"] or {}).get("rank"),
         "score": r["score"]["total"], "rate": r["kpi"].get("inclusionRate4w"), "delta": (r["primary"] or {}).get("delta")}
        for r in entities_sorted], key=lambda c: c["score"], reverse=True)
    (ROOT / "data" / "scorecards.json").write_text(json.dumps(cards, ensure_ascii=False, indent=1), encoding="utf-8")
    cards_html = "".join(
        f'<tr><td class="num">{i + 1}</td><td><a href="{brand_path(c["slug"])}">{esc(c["name"])}</a></td><td>{esc(c["catName"])}</td>'
        f'<td class="num"><b>{c["score"]}</b>/100</td><td class="num">{(f"{round(c["rate"])}%") if c["rate"] is not None else "—"}</td><td class="num">{c["rank"]}위</td></tr>'
        for i, c in enumerate(cards))

    home = f"""
  <div class="wrap">
    <section class="hero">
      <div class="kicker">{SOURCE_LABEL} · GenRank.com API v2</div>
      <h1>AI는 내 가게를<br><em>부르고 있을까?</em></h1>
      <p class="lead">ChatGPT·Claude·Gemini·네이버 AI에게 “추천해 줘”라고 물으면, 어떤 이름이 대답에 나올까요?
      GenRank.com의 AI 추천 순위 데이터로 <b>우리 브랜드가 불리는 비율·순위 변화·AI 서비스별 차이·인용 출처</b>를 한 장의 진단서로 보여 드립니다.</p>
      <p class="muted" style="margin:8px 0 0">소상공인·브랜드 담당자가 다음 주 콘텐츠·캠페인을 정하기 전날 저녁, 우리 가게가 AI 답변에 이름을 올렸는지 확인할 때 여는 도구입니다.</p>
      <p class="muted" style="margin:4px 0 0">진단서에서 <b>내 브랜드로 저장</b>을 누르면 다음 방문 때 이 화면에 먼저 뜨고, <b>다음 주 점검 일정(.ics)</b>으로 캘린더에 재점검 알림을 넣을 수 있습니다.</p>
      <form class="searchbar" id="searchForm" role="search" autocomplete="off" action="#/">
        <input id="q" name="q" type="search" placeholder="브랜드 이름 검색 (예: 리안헤어)" aria-label="브랜드 검색">
        <button type="submit">진단서 보기</button>
      </form>
      <div id="searchResults"></div>
      <div class="chips" aria-label="바로 진단해 보기">
        {chips}
      </div>
      <div class="notice tiny" style="margin-top:16px">
        이 페이지의 모든 순위·언급·인용 수치는 GenRank.com API v2에서 받은 값 그대로이며,
        측정 주는 일요일 00:00 KST에 시작되는 GenRank.com 주간입니다.
        지금 표시하는 측정 주: <b>{esc(week_label_full(week))}</b> · <a href="{GENRANK_WEB}/ko-kr" target="_blank" rel="noopener">GenRank.com에서 전체 순위 보기 ↗</a>
      </div>
    </section>

    <div class="how">
      <div class="card step"><span class="n">1</span><b>브랜드 이름을 찾고</b><span>AI가 자주 묻는 질문(카테고리)에서 내 브랜드가 몇 번째로 불리는지 확인합니다.</span></div>
      <div class="card step"><span class="n">2</span><b>어느 AI가 부르는지 비교</b><span>같은 질문에도 AI 서비스마다 부르는 브랜드가 다릅니다. 비는 서비스와 그 서비스가 인용하는 출처를 짚어 줍니다.</span></div>
      <div class="card step"><span class="n">3</span><b>처방전을 받아 다음 주를 준비</b><span>순위 변화·등장률·인용 출처·지역 지수로 지금 할 일 1~5개를 만들어 드립니다. 인쇄도 가능합니다.</span></div>
    </div>

    <div class="section-title"><h2>이번 주 데이터에서 찾은 것</h2><span class="hint">GenRank.com API v2 응답에서 계산 · {esc(week_label(week))} · {SOURCE_LABEL}</span></div>
    <div class="card"><ul style="margin:0;padding-left:20px;line-height:1.9">{findings_html}</ul></div>

    <div class="section-title"><h2>브랜드별 진단 요약 — 이번 주</h2><span class="hint">노출 지수 순 · {SOURCE_LABEL} · {esc(week_label(week))}</span></div>
    <div class="card"><table><thead><tr><th class="num">#</th><th>브랜드</th><th>카테고리</th><th class="num">노출 지수</th><th class="num">4주 등장률</th><th class="num">순위</th></tr></thead><tbody>{cards_html}</tbody></table></div>

    <div class="section-title"><h2>이 진단서에 담긴 데이터</h2><span class="hint">{SOURCE_LABEL} · 받은 시각 {esc(fmt_date(snap['meta']['generated_at']))} {esc(str(snap['meta']['generated_at'])[11:16])} UTC</span></div>
    <div class="kpi-grid">
      <div class="card kpi"><div class="k">진단 가능한 브랜드</div><div class="v">{len(eids)}<small> 개</small></div><div class="sub">카테고리 상위 브랜드</div></div>
      <div class="card kpi"><div class="k">카테고리</div><div class="v">{len(snap['categories'])}<small> 개</small></div><div class="sub">질문·순위·인용 출처 포함</div></div>
      <div class="card kpi"><div class="k">측정 AI 서비스</div><div class="v">{len(snap.get('models') or [])}<small> 곳</small></div><div class="sub">{esc(' · '.join(m['name'] for m in (snap.get('models') or [])[:4]))}</div></div>
      <div class="card kpi"><div class="k">측정 주</div><div class="v" style="font-size:18px">{esc(week_label(week))}</div><div class="sub">{esc(fmt_date(week))} 시작 · 일요일 기준</div></div>
    </div>

    <div class="section-title"><h2>브랜드별 고유 진단서 주소</h2><span class="hint">브랜드마다 따로 열리는 정적 페이지 · {SOURCE_LABEL}</span></div>
    <div class="card"><div class="chips" style="margin-top:0">
      {''.join(f'<a class="chip" href="{brand_path(r["entity"]["slug"])}">{esc(r["entity"]["name"])} <small>{esc(r["primary"]["categoryName"]) if r["primary"] else ""} {r["primary"]["rank"] if r["primary"] else ""}위</small></a>' for r in entities_sorted)}
    </div></div>

    <div class="section-title"><h2>카테고리 원문 · GenRank.com 연결</h2><span class="hint">데이터가 나온 GenRank.com 페이지로 이동 · {SOURCE_LABEL}</span></div>
    <div class="card"><div class="chips" style="margin-top:0">{cat_links}</div></div>

    <p class="tiny dim" style="margin-top:10px">※ 이 페이지는 GenRank.com 공모전 출품을 위해 만든 비공식 진단 도구입니다. 데이터의 권리와 기준은 GenRank.com에 있습니다.
      · <a href="{GENRANK_WEB}/ko-kr" target="_blank" rel="noopener">GenRank.com에서 전체 순위 보기 ↗</a></p>
  </div>"""

    # ---- index.html 프리렌더 + head 메타 ----
    idx = (ROOT / "index.html").read_text(encoding="utf-8")
    import re
    m = re.search(r'(<main id="app"[^>]*>)(.*?)(</main>)', idx, re.S)
    assert m, "main#app not found"
    idx = idx[:m.start(2)] + home + idx[m.end(2):]
    # head: replace description/meta block with full set (only if not already added)
    if 'property="og:image"' not in idx:
        og_image = f"{SITE}/docs/og-image.png"
        new_meta = head_html("불림(BULLIM) — AI 추천 노출 진단서",
                             "GenRank.com API v2로 AI 서비스별 추천 노출·순위 변화·인용 출처를 진단하고 처방전을 제안합니다. 브랜드별 고유 진단서 주소와 카테고리 순위 페이지를 제공합니다.",
                             f"{SITE}/", og_image,
                             {"@context": "https://schema.org", "@type": "WebApplication", "name": "불림(BULLIM) — AI 추천 노출 진단서",
                              "url": f"{SITE}/", "applicationCategory": "BusinessApplication", "operatingSystem": "Web",
                              "inLanguage": "ko", "isBasedOn": "https://www.genrank.com",
                              "offers": {"@type": "Offer", "price": "0", "priceCurrency": "KRW"}})
        start = idx.index('<meta name="description"')
        end = idx.index('</script>\n', start) + len('</script>\n')
        idx = idx[:start] + new_meta + "\n" + idx[end:]
    # 캐시버스터 버전 올리기(e → f)
    idx = idx.replace('styles.css?v=20261222e', 'styles.css?v=20261222g').replace('app.js?v=20261222e', 'app.js?v=20261222g')
    (ROOT / "index.html").write_text(idx, encoding="utf-8")

    # ---- 공유 그림: 홈 ----
    (ROOT / "docs").mkdir(exist_ok=True)
    build_og("불림(BULLIM)", "AI는 내 가게를 부르고 있을까? · AI 추천 노출 진단서",
             f"GenRank.com API v2 · 측정 주 {fmt_date(week)} · 방법론 v{snap['meta']['methodology_version']}",
             ROOT / "docs" / "og-image.png")

    # ---- 브랜드별 고유 주소 페이지 ----
    for r in entities_sorted:
        e = r["entity"]
        d = ROOT / "brand" / e["slug"]
        d.mkdir(parents=True, exist_ok=True)
        build_og(e["name"], f'{r["primary"]["categoryName"] if r["primary"] else ""} · AI 추천 노출 지수 {r["score"]["total"]}/100',
                 f'4주 등장률 {pct_text(r["kpi"]["inclusionRate4w"])} · {r["grade"]} · 출처: GenRank.com',
                 d / "og.png")
        title = f'{e["name"]} — AI 추천 노출 진단서 | 불림(BULLIM)'
        desc = f'{e["name"]}이(가) AI 답변에 불리는 비율 {pct_text(r["kpi"]["inclusionRate4w"])} · 노출 지수 {r["score"]["total"]}/100 · {r["primary"]["categoryName"] if r["primary"] else ""} {r["primary"]["rank"] if r["primary"] else ""}위. GenRank.com API v2 · {SOURCE_LABEL}'
        html = f"""<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(title)}</title>
{head_html(title, desc, f"{SITE}/{brand_path(e['slug'])}", f"{SITE}/{brand_path(e['slug'])}og.png", {"@context": "https://schema.org", "@type": "Report", "name": title, "about": {"@type": "Brand", "name": e["name"]}, "publisher": {"@type": "Organization", "name": "불림(BULLIM)"}})}
<link rel="stylesheet" href="../../styles.css?v=20261222g">
</head>
<body>
<a class="skip" href="#app">본문으로</a>
<header class="top"><div class="top-in">
  <a class="brand" href="../../" aria-label="불림 홈"><span class="brand-mark" aria-hidden="true">B</span><span class="brand-txt"><b>불림</b><small>BULLIM · AI 추천 노출 진단서</small></span></a>
  <nav class="nav" aria-label="주요 메뉴"><a href="../../">진단하기</a><a href="../../#/about">산식·출처</a></nav>
  <div id="modeBadge" class="mode-badge" title="데이터 모드">스냅샷 · {esc(week_label(week))} 기준</div>
</div></header>
<main id="app" tabindex="-1">
<div class="wrap">
{report_body(r, "../../")}
</div>
</main>
<footer class="foot"><div class="foot-in">
  <p><b>출처: GenRank.com</b> — 이 페이지의 모든 순위·언급·인용 수치는 GenRank.com API v2 응답을 그대로 표시합니다.</p>
  <p class="muted">비공식 진단 도구(GenRank.com 개발·영상 공모전 2027 출품작) · 측정 주는 일요일 00:00 KST에 시작되는 GenRank.com 주간 단위입니다. · <a href="../../#/about">산식·데이터 출처</a> · <a href="../../demo.html">시연 영상</a></p>
</div></footer>
</body>
</html>
"""
        (d / "index.html").write_text(html, encoding="utf-8")

    # ---- 카테고리 페이지 ----
    for key, c in snap["categories"].items():
        d = ROOT / "category" / key
        d.mkdir(parents=True, exist_ok=True)
        build_og(c.get("name_ko") or key, "카테고리 순위 · GenRank.com AI 추천 순위",
                 f'{ntext(c.get("total"))}개 브랜드 중 상위 20 · 측정 주 {fmt_date(c.get("week_start"))} · 출처: GenRank.com',
                 d / "og.png")
        rk_rows = "".join(f'<tr><td class="num">{x["rank"]}</td><td><a href="../../brand/{urllib.parse.quote(x["slug"], safe="")}/">{esc(x["name"])}</a></td><td class="num">{ntext(x.get("score") and round(x["score"], 1))}</td><td class="num">{x.get("previous_rank") if x.get("previous_rank") is not None else "—"}</td></tr>' for x in c["rankings"][:20])
        q_rows = "".join(f'<li><a href="{question_url(q.get("slug"))}" target="_blank" rel="noopener">{esc(q["text"])} ↗</a></li>' for q in (c.get("questions") or [])[:12])
        dom_rows = "".join(f'<li><b>{esc(x["domain"])}</b> · {ntext(x["responses"])}회 · 질문 {ntext(x["questions"])}개</li>' for x in (c["citations"]["domains"] if c.get("citations") else [])[:8])
        title = f'{c.get("name_ko") or key} AI 추천 순위 — {esc(week_label(c.get("week_start")))} | 불림(BULLIM)'
        desc = f'{c.get("name_ko") or key} 카테고리 AI 추천 순위 상위 20 · 전체 {ntext(c.get("total"))}개 브랜드 · GenRank.com API v2 · {SOURCE_LABEL}'
        html = f"""<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(title)}</title>
{head_html(title, desc, f"{SITE}/category/{key}/", f"{SITE}/category/{key}/og.png", {"@context": "https://schema.org", "@type": "Dataset", "name": title, "isBasedOn": category_url(key)})}
<link rel="stylesheet" href="../../styles.css?v=20261222g">
</head>
<body>
<a class="skip" href="#app">본문으로</a>
<header class="top"><div class="top-in">
  <a class="brand" href="../../" aria-label="불림 홈"><span class="brand-mark" aria-hidden="true">B</span><span class="brand-txt"><b>불림</b><small>BULLIM · AI 추천 노출 진단서</small></span></a>
  <nav class="nav" aria-label="주요 메뉴"><a href="../../">진단하기</a><a href="../../#/about">산식·출처</a></nav>
  <div id="modeBadge" class="mode-badge" title="데이터 모드">스냅샷 · {esc(week_label(week))} 기준</div>
</div></header>
<main id="app" tabindex="-1">
<div class="wrap">
  <div class="card rpt-head"><div class="who">
    <div class="breadcrumb"><a href="../../">진단하기</a> / 카테고리</div>
    <h1>{esc(c.get("name_ko") or key)}</h1>
    <div class="meta-row">
      <span class="tag-pill src">{SOURCE_LABEL}</span>
      <span class="tag-pill week">측정 주 {esc(week_label_full(c.get("week_start")))}</span>
      <span class="tag-pill">방법론 v{esc(c.get("methodology_version"))}</span>
      <a class="tag-pill src" href="{category_url(key)}" target="_blank" rel="noopener">GenRank.com에서 이 카테고리 보기 ↗</a>
    </div>
  </div></div>
  <div class="section-title"><h2>AI 추천 순위 상위 20</h2><span class="hint">전체 {ntext(c.get("total"))}개 브랜드 · {SOURCE_LABEL}</span></div>
  <div class="card"><table><thead><tr><th class="num">순위</th><th>브랜드</th><th class="num">점수</th><th class="num">직전 주</th></tr></thead><tbody>{rk_rows}</tbody></table></div>
  <div class="section-title"><h2>AI가 자주 묻는 질문</h2><span class="hint">{SOURCE_LABEL} · GenRank.com 질문 페이지로 이동</span></div>
  <div class="card"><ul style="line-height:1.9">{q_rows}</ul></div>
  <div class="section-title"><h2>AI가 인용한 출처</h2><span class="hint">{SOURCE_LABEL}</span></div>
  <div class="card"><ul style="line-height:1.9">{dom_rows}</ul></div>
  <div class="actions"><a class="btn" href="../../">불림 앱에서 진단하기</a><a class="btn ghost" href="{category_url(key)}" target="_blank" rel="noopener">GenRank.com 카테고리 페이지 ↗</a></div>
</div>
</main>
<footer class="foot"><div class="foot-in"><p><b>출처: GenRank.com</b> — 모든 수치는 GenRank.com API v2 응답 그대로입니다.</p><p class="muted">비공식 진단 도구(GenRank.com 개발·영상 공모전 2027 출품작)</p></div></footer>
</body>
</html>
"""
        (d / "index.html").write_text(html, encoding="utf-8")

    # ---- sitemap 갱신 ----
    urls = [f"{SITE}/"] + [f"{SITE}/{brand_path(r['entity']['slug'])}" for r in entities_sorted] + [f"{SITE}/category/{k}/" for k in snap["categories"]] + [f"{SITE}/demo.html"]
    sm = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + "".join(
        f"  <url><loc>{esc(u)}</loc><lastmod>2026-12-22</lastmod><changefreq>weekly</changefreq><priority>{'1.0' if u.endswith('/genrank-checkup/') else '0.7'}</priority></url>\n" for u in urls) + "</urlset>\n"
    (ROOT / "sitemap.xml").write_text(sm, encoding="utf-8")
    print("built: index.html prerender, brand pages", len(entities_sorted), ", category pages", len(snap["categories"]))


if __name__ == "__main__":
    main()
