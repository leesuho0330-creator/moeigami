// 불림(BULLIM) — AI 추천 노출 진단서 (프런트엔드)
// 데이터: data/snapshot.json (fetch/genrank.py 가 GenRank.com API v2 응답을 그대로 저장)
//   또는 로컬 실시간 모드(server.py)가 있으면 /live/* 로 최신 API 결과를 받아온다.
import {
  buildReport, listEntities, searchEntitiesLocal, compareReports, deltaText, weekLabel, weekLabelFull,
  fmtDate, toPct, computeScore, gradeOf, SOURCE_LABEL, GENRANK_WEB, genrankQuestionUrl,
} from './core.mjs?v=20261222e';

const state = { snap: null, live: false, liveChecked: false, entities: [], searchSeq: 0, findings: [], scorecards: [] };

const $ = (sel, el = document) => el.querySelector(sel);
const app = () => $('#app');

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function pctText(v) { return v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : `${Math.round(Number(v))}%`; }
function nText(v) { return v === null || v === undefined ? '—' : Number(v).toLocaleString('ko-KR'); }
function prettyUrl(u) { const s = String(u || '').replace(/^https?:\/\//, ''); try { return decodeURI(s).slice(0, 56); } catch (e) { return s.slice(0, 56); } }
function deltaSpan(delta) {
  if (delta === null || delta === undefined) return '<span class="tag-pill">신규</span>';
  if (delta > 0) return `<span class="up">▲${delta}</span>`;
  if (delta < 0) return `<span class="down">▼${Math.abs(delta)}</span>`;
  return '<span class="muted">— 유지</span>';
}

// ---------- 데이터 로딩 ----------
async function loadSnapshot() {
  const demo = new URLSearchParams(location.search).has('demo');
  const files = demo ? ['data/demo-snapshot.json'] : ['data/snapshot.json', 'data/demo-snapshot.json'];
  for (const f of files) {
    try {
      const r = await fetch(f, { cache: 'no-cache' });
      if (r.ok) { state.snap = await r.json(); state.entities = listEntities(state.snap); break; }
    } catch (e) { /* try next */ }
  }
  try { const fr = await fetch('data/findings.json', { cache: 'no-cache' }); if (fr.ok) state.findings = await fr.json(); } catch (e) { /* ignore */ }
  try { const sr = await fetch('data/scorecards.json', { cache: 'no-cache' }); if (sr.ok) state.scorecards = await sr.json(); } catch (e) { /* ignore */ }
  if (!state.snap) { const b = document.querySelector('#modeBadge'); if (b) b.textContent = '데이터를 불러오지 못했습니다'; }
}

async function checkLive() {
  try {
    const r = await fetch('live/health', { cache: 'no-store' });
    if (r.ok) { const j = await r.json(); state.live = Boolean(j.live); }
  } catch (e) { state.live = false; }
  state.liveChecked = true;
}

async function liveFetch(route) {
  const r = await fetch(`live/api/${route}`, { cache: 'no-store' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function liveSearch(q) {
  try {
    const j = await liveFetch(`entities/search?q=${encodeURIComponent(q)}&language=ko&limit=15`);
    return (j.entities || []).map((e) => {
      const c = (e.categories || []).slice().sort((a, b) => (a.level ?? 0) - (b.level ?? 0))[0];
      return { id: e.id, slug: e.slug, name: e.name, category: c ? { key: c.key, name: c.name_ko, rank: null, total: null } : null };
    });
  } catch (e) { /* ignore */ }
  return [];
}

function findInSnapshot(id) {
  if (!state.snap?.entities) return null;
  if (state.snap.entities[id]) return id;
  for (const [k, ov] of Object.entries(state.snap.entities)) {
    if (ov.entity?.slug === id) return k;
  }
  return null;
}

/** 실시간 모드: GenRank API 라우트를 직접 받아 스냅샷과 같은 모양으로 묶고 buildReport로 진단서를 만든다 */
async function fetchLiveReport(id) {
  const ov = await liveFetch(`entities/${encodeURIComponent(id)}/overview?language=ko`);
  const eid = ov.entity?.id || id;
  const cats = (ov.categories || []).slice().sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));
  const bestKey = cats[0]?.key;
  const categories = {};
  let models = [];
  if (bestKey) {
    const key = encodeURIComponent(bestKey);
    const [rk, hi, qn, ct, mx, md] = await Promise.all([
      liveFetch(`categories/${key}/rankings?language=ko&limit=20`),
      liveFetch(`categories/${key}/history?language=ko&weeks=12&top=10`),
      liveFetch(`categories/${key}/questions?language=ko&limit=30`),
      liveFetch(`categories/${key}/citations?language=ko&limit=12&urls=2`).catch(() => ({})),
      liveFetch(`categories/${key}/matrix?language=ko&limit=15`).catch(() => ({})),
      liveFetch('models?language=ko'),
    ]);
    models = md.models || [];
    categories[bestKey] = {
      key: bestKey, name_ko: rk.category?.name_ko || cats[0].name_ko, week_start: rk.week_start, previous_week: rk.previous_week,
      methodology_version: rk.methodology_version, total: rk.total,
      rankings: (rk.rankings || []).map((r) => ({ id: r.id, slug: r.slug, name: r.name, rank: r.rank, score: r.score, previous_rank: r.previous_rank ?? null })),
      history: {
        weeks: (hi.weeks || []).map((w) => ({ week_start: w.week_start, methodology_version: w.methodology_version || null })),
        entities: (hi.entities || []).map((e) => ({ id: e.id, slug: e.slug, name: e.name, points: (e.points || []).map((p) => ({ week_start: p.week_start, rank: p.rank, score: p.score })) })),
      },
      questions: (qn.questions || []).map((q) => ({ slug: q.slug, text: q.text, intent: q.intent })),
      citations: {
        week_start: ct.week_start || null,
        answers: (ct.answers || []).map((a) => ({ model_id: a.model_id, asked: a.asked, answers: a.answers, cited_answers: a.cited_answers })),
        types: (ct.types || []).map((t) => ({ type: t.type, by_model: (t.by_model || []).map((b) => ({ model_id: b.model_id, responses: b.responses })) })),
        domains: (ct.domains || []).map((d) => ({ domain: d.domain, type: d.type, responses: d.responses, questions: d.questions, models: d.models,
          urls: (d.urls || []).map((u) => ({ url: u.url, title: u.title, responses: u.responses })) })),
      },
      matrix: {
        window: mx.window || null,
        surfaces: (mx.surfaces || []).map((s) => ({ model_id: s.model_id, name: s.name, role: s.role, weight: s.weight })),
        rows: (mx.rows || []).map((r) => ({ id: r.id, slug: r.slug, name: r.name, rank: r.rank ?? null, pinned: Boolean(r.pinned),
          cells: (r.cells || []).map((c) => ({ model_id: c.model_id, trials: c.trials, mentions: c.mentions })), total: r.total || null })),
      },
    };
  }
  const snapshot = {
    meta: { source: 'GenRank.com API v2', generated_at: new Date().toISOString(), week_start: categories[bestKey]?.week_start || null,
      methodology_version: categories[bestKey]?.methodology_version || null },
    models, categories, entities: { [eid]: ov },
  };
  return buildReport(snapshot, eid);
}

async function loadReport(id) {
  if (state.live) {
    try { return await fetchLiveReport(id); } catch (e) { console.warn('live report failed, falling back to snapshot', e); }
  }
  const key = findInSnapshot(id);
  if (key) return buildReport(state.snap, key);
  return null;
}

// ---------- 헤더/모드 배지 ----------
function updateBadge() {
  const el = $('#modeBadge');
  if (!el) return;
  if (state.live) {
    el.textContent = '● 실시간 GenRank API';
    el.classList.add('live');
    el.title = '로컬 서버가 GenRank.com API v2를 실시간으로 조회합니다';
  } else if (state.snap?.meta?.demo && !state.snap.meta.week_start) {
    el.textContent = '예시 데이터';
  } else if (state.snap) {
    el.textContent = `${state.snap.meta?.demo ? '예시 · ' : '스냅샷 · '}${weekLabel(state.snap.meta?.week_start)} 기준`;
    el.title = `GenRank.com API v2 응답을 ${state.snap.meta?.generated_at || ''}에 저장 · 출처: GenRank.com`;
  } else {
    el.textContent = '데이터 없음';
  }
}

// ---------- 라우터 ----------
function parseRoute() {
  const h = (location.hash || '#/').replace(/^#/, '');
  const parts = h.split('/').filter(Boolean).map(decodeURIComponent);
  if (!parts.length) return { name: 'home' };
  if (parts[0] === 'about') return { name: 'about' };
  if (parts[0] === 'report' && parts[1]) return { name: 'report', id: parts[1] };
  if (parts[0] === 'compare' && parts[1] && parts[2]) return { name: 'compare', a: parts[1], b: parts[2] };
  return { name: 'home' };
}

async function route() {
  const r = parseRoute();
  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('on', (a.dataset.nav === 'about') === (r.name === 'about')));
  window.scrollTo(0, 0);
  if (r.name === 'about') return renderAbout();
  if (r.name === 'report') return renderReportView(r.id);
  if (r.name === 'compare') return renderCompareView(r.a, r.b);
  return renderHome();
}

// ---------- 홈 ----------
function demoBanner() {
  return (state.snap?.meta?.demo && !state.live)
    ? `<div class="notice">⚠ <b>예시(가상) 데이터 미리보기</b> — 화면 확인용이며 실제 GenRank.com API 응답이 아닙니다. 실제 배포는 <code>data/snapshot.json</code>(실제 API 응답)만 사용합니다.</div>`
    : '';
}

function savedHomeBlock() {
  const ids = savedIds();
  if (!ids.length || !state.entities?.length) return '';
  const items = ids.map((id) => state.entities.find((e) => e.id === id)).filter(Boolean);
  if (!items.length) return '';
  return `<div class="section-title"><h2>저장한 내 브랜드</h2><span class="hint">이 브라우저에 저장됨 · 다음 방문 때도 이 화면에 먼저 표시됩니다</span></div>
  <div class="card"><div class="chips" style="margin-top:0">${items.map((e) => `<a class="chip" href="brand/${encodeURIComponent(e.slug || e.id)}/">${esc(e.name)}${e.category ? `<small>${esc(e.category.name)} ${e.category.rank ? `${e.category.rank}위` : ''}</small>` : ''}</a>`).join('')}</div></div>`;
}

function renderHome() {
  const snap = state.snap;
  const nEnt = state.entities.length;
  const nCat = snap ? Object.keys(snap.categories || {}).length : 0;
  const week = snap?.meta?.week_start;
  const chips = state.entities.slice(0, 10);
  app().innerHTML = `
  <div class="wrap">
    ${demoBanner()}
    <section class="hero">
      <div class="kicker">${esc(SOURCE_LABEL)} · GenRank.com API v2</div>
      <h1>AI는 내 가게를<br><em>부르고 있을까?</em></h1>
      <p class="lead">ChatGPT·Claude·Gemini·네이버 AI에게 “추천해 줘”라고 물으면, 어떤 이름이 대답에 나올까요?
      GenRank.com의 AI 추천 순위 데이터로 <b>우리 브랜드가 불리는 비율·순위 변화·AI 서비스별 차이·인용 출처</b>를 한 장의 진단서로 보여 드립니다.</p>
      <p class="muted" style="margin:8px 0 0">소상공인·브랜드 담당자가 다음 주 콘텐츠·캠페인을 정하기 전날 저녁, 우리 가게가 AI 답변에 이름을 올렸는지 확인할 때 여는 도구입니다.</p>
      <p class="muted" style="margin:4px 0 0">진단서에서 <b>내 브랜드로 저장</b>을 누르면 다음 방문 때 이 화면에 먼저 뜨고, <b>다음 주 점검 일정(.ics)</b>으로 캘린더에 재점검 알림을 넣을 수 있습니다.</p>
      <form class="searchbar" id="searchForm" role="search" autocomplete="off">
        <input id="q" name="q" type="search" placeholder="브랜드 이름 검색 (예: ${esc(chips[0]?.name || '맘스터치')})" aria-label="브랜드 검색">
        <button type="submit">진단서 보기</button>
      </form>
      <div id="searchResults"></div>
      ${chips.length ? `<div class="chips" aria-label="바로 진단해 보기">
        ${chips.map((e) => `<a class="chip" href="brand/${encodeURIComponent(e.slug || e.id)}/">${esc(e.name)}${e.category ? `<small>${esc(e.category.name)} ${e.category.rank ? `${e.category.rank}위` : ''}</small>` : ''}</a>`).join('')}
      </div>` : ''}
      <div class="notice tiny" style="margin-top:16px">
        이 페이지의 모든 순위·언급·인용 수치는 GenRank.com API v2에서 받은 값 그대로이며,
        측정 주는 일요일 00:00 KST에 시작되는 GenRank.com 주간입니다.
        ${week ? `지금 표시하는 측정 주: <b>${esc(weekLabelFull(week))}</b>` : ''}
      </div>
    </section>

    <div class="how">
      <div class="card step"><span class="n">1</span><b>브랜드 이름을 찾고</b><span>AI가 자주 묻는 질문(카테고리)에서 내 브랜드가 몇 번째로 불리는지 확인합니다.</span></div>
      <div class="card step"><span class="n">2</span><b>어느 AI가 부르는지 비교</b><span>같은 질문에도 AI 서비스마다 부르는 브랜드가 다릅니다. 비는 서비스와 그 서비스가 인용하는 출처를 짚어 줍니다.</span></div>
      <div class="card step"><span class="n">3</span><b>처방전을 받아 다음 주를 준비</b><span>순위 변화·등장률·인용 출처·지역 지수로 지금 할 일 1~5개를 만들어 드립니다. 인쇄도 가능합니다.</span></div>
    </div>

    ${state.findings?.length ? `<div class="section-title"><h2>이번 주 데이터에서 찾은 것</h2><span class="hint">GenRank.com API v2 응답에서 계산 · ${esc(week ? weekLabel(week) : '')} · ${esc(SOURCE_LABEL)}</span></div>
    <div class="card"><ul style="margin:0;padding-left:20px;line-height:1.9">${state.findings.map((f) => `<li>${f}</li>`).join('')}</ul></div>` : ''}

    ${state.scorecards?.length ? `<div class="section-title"><h2>브랜드별 진단 요약 — 이번 주</h2><span class="hint">노출 지수 순 · ${esc(SOURCE_LABEL)} · ${esc(week ? weekLabel(week) : '')}</span></div>
    <div class="card"><table><thead><tr><th class="num">#</th><th>브랜드</th><th>카테고리</th><th class="num">노출 지수</th><th class="num">4주 등장률</th><th class="num">순위</th></tr></thead><tbody>
      ${state.scorecards.map((c, i) => `<tr><td class="num">${i + 1}</td><td><a href="brand/${encodeURIComponent(c.slug)}/">${esc(c.name)}</a></td><td>${esc(c.catName)}</td><td class="num"><b>${c.score}</b>/100</td><td class="num">${c.rate === null || c.rate === undefined ? '—' : `${Math.round(c.rate)}%`}</td><td class="num">${c.rank}위</td></tr>`).join('')}
    </tbody></table></div>` : ''}

    ${savedHomeBlock()}

    <div class="section-title"><h2>이 진단서에 담긴 데이터</h2><span class="hint">${esc(SOURCE_LABEL)} · ${snap?.meta?.generated_at ? `받은 시각 ${esc(fmtDate(snap.meta.generated_at))} ${esc(String(snap.meta.generated_at).slice(11, 16))} UTC` : ''}</span></div>
    <div class="kpi-grid">
      <div class="card kpi"><div class="k">진단 가능한 브랜드</div><div class="v">${nEnt}<small> 개</small></div><div class="sub">카테고리 상위 브랜드</div></div>
      <div class="card kpi"><div class="k">카테고리</div><div class="v">${nCat}<small> 개</small></div><div class="sub">질문·순위·인용 출처 포함</div></div>
      <div class="card kpi"><div class="k">측정 AI 서비스</div><div class="v">${snap?.models?.length ?? '—'}<small> 곳</small></div><div class="sub">${esc((snap?.models || []).map((m) => m.name).slice(0, 4).join(' · '))}</div></div>
      <div class="card kpi"><div class="k">측정 주</div><div class="v" style="font-size:18px">${week ? esc(weekLabel(week)) : '—'}</div><div class="sub">${week ? esc(fmtDate(week)) + ' 시작 · 일요일 기준' : ''}</div></div>
    </div>
    <p class="tiny dim" style="margin-top:10px">※ 이 페이지는 GenRank.com 공모전 출품을 위해 만든 비공식 진단 도구입니다. 데이터의 권리와 기준은 GenRank.com에 있습니다.
      · <a href="${GENRANK_WEB}/ko-kr" target="_blank" rel="noopener">GenRank.com에서 전체 순위 보기 ↗</a></p>

    <div class="section-title"><h2>카테고리 원문 · GenRank.com 연결</h2><span class="hint">데이터가 나온 GenRank.com 페이지로 이동 · ${esc(SOURCE_LABEL)}</span></div>
    <div class="card"><div class="chips" style="margin-top:0">
      ${Object.entries(snap?.categories || {}).map(([k, c]) => `<a class="chip" href="${GENRANK_WEB}/ko-kr/c/${encodeURIComponent(k)}" target="_blank" rel="noopener">${esc(c.name_ko || k)} <small>GenRank.com ↗</small></a>`).join('')}
    </div></div>
  </div>`;

  const form = $('#searchForm');
  const qInput = $('#q');
  const resBox = $('#searchResults');
  let timer = null;

  async function updateResults() {
    const q = qInput.value.trim();
    if (!q) { resBox.innerHTML = ''; return; }
    const seq = ++state.searchSeq;
    const local = searchEntitiesLocal(state.snap, q).slice(0, 8);
    let items = local.map((e) => ({ id: e.id, slug: e.slug, name: e.name, cat: e.category ? `${e.category.name}${e.category.rank ? ` · ${e.category.rank}위` : ''}` : '' }));
    if (!items.length && state.live && q.length >= 2) {
      const remote = await liveSearch(q);
      if (seq !== state.searchSeq) return;
      items = remote.slice(0, 8).map((e) => ({ id: e.id, name: e.name, cat: (e.category?.name || '') }));
    }
    if (seq !== state.searchSeq) return;
    if (!items.length) {
      resBox.innerHTML = `<div class="search-results"><a style="cursor:default"><span>‘${esc(q)}’ 검색 결과가 없습니다.</span><small>${state.live ? '다른 이름으로 검색해 보세요.' : '스냅샷에 포함된 브랜드만 검색됩니다. 실시간 모드에서는 전체 검색이 가능합니다.'}</small></a></div>`;
      return;
    }
    resBox.innerHTML = `<div class="search-results">${items.map((e) => `<a href="brand/${encodeURIComponent(e.slug || e.id)}/"><span>${esc(e.name)}</span><small>${esc(e.cat)}</small></a>`).join('')}</div>`;
  }

  qInput.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(updateResults, 180); });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const q = qInput.value.trim();
    if (!q) return;
    const local = searchEntitiesLocal(state.snap, q);
    if (local.length) { location.href = `brand/${encodeURIComponent(local[0].slug || local[0].id)}/`; return; }
    if (state.live) {
      const remote = await liveSearch(q);
      if (remote.length) { location.hash = `#/report/${encodeURIComponent(remote[0].id)}`; return; }
    }
    updateResults();
  });
}

// ---------- 진단서 ----------
function rankChart(history, weekStart) {
  const pts = (history?.points || []).filter((p) => p.rank !== null && p.rank !== undefined);
  if (pts.length < 2) {
    return `<div class="empty" style="padding:18px">순위 이력이 아직 2주 미만입니다.${pts[0] ? ` 이번 주 ${pts[0].rank}위.` : ''}</div>`;
  }
  const W = 640, H = 190, padL = 38, padR = 14, padT = 14, padB = 26;
  const ranks = pts.map((p) => p.rank);
  const maxR = Math.max(...ranks, 2);
  const minR = 1;
  const xs = (i) => padL + (i * (W - padL - padR)) / (pts.length - 1);
  const ys = (r) => padT + ((r - minR) * (H - padT - padB)) / Math.max(1, maxR - minR);
  const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xs(i).toFixed(1)},${ys(p.rank).toFixed(1)}`).join(' ');
  const ticks = [1, Math.ceil(maxR / 2), maxR].filter((v, i, a) => a.indexOf(v) === i);
  const grid = ticks.map((t) => `<line x1="${padL}" x2="${W - padR}" y1="${ys(t)}" y2="${ys(t)}" stroke="#27304a" stroke-dasharray="3 4"/><text x="${padL - 6}" y="${ys(t) + 4}" text-anchor="end">${t}위</text>`).join('');
  const dots = pts.map((p, i) => `<circle cx="${xs(i)}" cy="${ys(p.rank)}" r="${i === pts.length - 1 ? 5 : 3.5}" fill="${i === pts.length - 1 ? '#ffd166' : '#5eead4'}"/><title>${esc(p.week_start)} · ${p.rank}위</title>`).join('');
  const xl = `<text x="${padL}" y="${H - 6}">${esc(String(pts[0].week_start).slice(5))}</text><text x="${W - padR}" y="${H - 6}" text-anchor="end">${esc(String(pts[pts.length - 1].week_start).slice(5))} (이번 주)</text>`;
  const last = pts[pts.length - 1];
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="최근 순위 변화 그래프, 이번 주 ${last.rank}위">
    ${grid}
    <path d="${d}" fill="none" stroke="#ffd166" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    ${dots}
    ${xl}
    <text x="${W - padR}" y="${ys(last.rank) - 10}" text-anchor="end" fill="#ffd166" font-weight="700">${last.rank}위</text>
  </svg>`;
}

function surfaceRows(surfaces) {
  if (!surfaces?.length) return '<div class="empty" style="padding:18px">AI 서비스별 데이터가 없습니다.</div>';
  return surfaces.map((s) => {
    const r = s.rate ?? (s.trials ? (s.mentions || 0) / s.trials : null);
    const pct = r === null ? 0 : Math.round(r * 100);
    return `<div class="surf">
      <div class="nm">${esc(s.name)}<small>${esc(s.provider || '')}</small></div>
      <div class="meter" title="${esc(s.name)}: ${s.mentions ?? 0}회 / ${s.trials ?? 0}회"><i class="${(s.mentions || 0) === 0 ? 'zero' : ''}" style="width:${Math.max(pct, (s.mentions || 0) > 0 ? 4 : 0)}%"></i></div>
      <div class="val"><b>${nText(s.mentions)}</b>/${nText(s.trials)}회 ${pct ? `· ${pct}%` : ''}${s.meanRank ? ` · 평균 ${Math.round(s.meanRank)}위` : ''}</div>
    </div>`;
  }).join('');
}

function adviceLink(a, report) {
  const p = report.primary;
  if (a.tag === '인용 출처 공략' && report.sources?.domains?.[0]) {
    const d = report.sources.domains[0];
    const u = d.urls?.[0]?.url || (d.domain ? `https://${d.domain}` : '');
    if (u) return `<a class="ad-link" href="${esc(u)}" target="_blank" rel="noopener">AI가 가장 많이 인용한 출처 페이지 열기 ↗</a>`;
  }
  if ((a.tag === '등장률' || a.tag === '순위 하락') && report.questions?.length) {
    const q = report.questions.find((x) => (x.inclusionRate ?? 100) < 50) || report.questions[0];
    if (q?.genrankUrl) return `<a class="ad-link" href="${esc(q.genrankUrl)}" target="_blank" rel="noopener">GenRank.com 질문 페이지에서 이 질문 보기 ↗</a>`;
  }
  if (p?.categoryUrl) return `<a class="ad-link" href="${esc(p.categoryUrl)}" target="_blank" rel="noopener">GenRank.com ${esc(p.categoryName)} 순위에서 확인 ↗</a>`;
  return '';
}
function adviceCards(advice, report) {
  if (!advice?.length) return '';
  return `<div class="advice">${advice.map((a) => `<div class="ad"><span class="tag">${esc(a.tag)}</span><div><b>${esc(a.title)}</b><p>${esc(a.body)}</p>${report ? adviceLink(a, report) : ''}</div></div>`).join('')}</div>`;
}

// ---------- 내 브랜드 저장(localStorage) · 다음 주 점검 일정(.ics) ----------
const SAVE_KEY = 'bullim.saved.v1';
function savedIds() { try { const v = JSON.parse(localStorage.getItem(SAVE_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
function isSaved(id) { return savedIds().includes(id); }
function toggleSaved(id) {
  const cur = savedIds();
  const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(next)); } catch (e) { /* ignore */ }
  return next.includes(id);
}
function icsTime(d) { return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z'); }
function downloadIcs(report) {
  const e = report.entity, p = report.primary;
  const ws = report.weekStart || '2026-12-20';
  const base = new Date(`${ws}T00:00:00+09:00`).getTime();
  const start = new Date(base + 8 * 86400000 + 9 * 3600000); // 다음 주 월요일 09:00 KST
  const end = new Date(start.getTime() + 3600000);
  const site = location.origin + location.pathname.replace(/index\.html$/, '');
  const url = `${site}brand/${encodeURIComponent(e.slug || e.id)}/`;
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//BULLIM//AI 추천 노출 진단서//KO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT', `UID:bullim-${e.slug || e.id}-${ws}@bullim`, `DTSTAMP:${icsTime(new Date())}`,
    `DTSTART:${icsTime(start)}`, `DTEND:${icsTime(end)}`,
    `SUMMARY:[불림] ${e.name} AI 추천 노출 재점검 (${weekLabel(ws)} → 다음 주)`,
    `DESCRIPTION:지난 주 진단서: 노출 지수 ${report.score.total}/100${p ? ` · ${p.categoryName} ${p.rank}위` : ''}. 새 측정 주가 나오면 다시 진단하세요. ${url} · 출처: GenRank.com`,
    `URL:${url}`, 'BEGIN:VALARM', 'TRIGGER:-PT15M', 'ACTION:DISPLAY', `DESCRIPTION:불림 재점검: ${e.name}`, 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR',
  ];
  const body = lines.join('\r\n');
  const blob = new Blob([body], { type: 'text/calendar;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `bullim_checkup_${e.slug || e.id}_${ws}.ics`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function sourceDomains(sources) {
  const ds = sources?.domains || [];
  if (!ds.length) return '<div class="empty" style="padding:18px">이번 주 인용 출처 데이터가 없습니다.</div>';
  const typeLabels = { portal: '포털', social: '소셜', community: '커뮤니티', directory: '디렉터리', shopping: '쇼핑', media: '미디어', reference: '레퍼런스', public: '공공', other: '기타' };
  const totalByType = (sources.types || []).map((t) => ({ type: typeLabels[t.type] || t.type, n: t.responses })).filter((t) => t.n > 0).sort((a, b) => b.n - a.n).slice(0, 5);
  return `${totalByType.length ? `<div class="chips" style="margin-top:0;margin-bottom:10px">${totalByType.map((t) => `<span class="tag-pill">${esc(t.type)} ${t.n}회</span>`).join('')}</div>` : ''}
  <div class="src-domains">${ds.slice(0, 8).map((d) => `<div class="src-item">
    <div class="d"><span>${esc(d.domain)}</span><span class="muted">${nText(d.responses)}회</span></div>
    <div class="t">${esc(typeLabels[d.type] || d.type || '')} · 질문 ${nText(d.questions)}개${d.models ? ` · AI ${nText(d.models)}곳` : ''}${d.urls?.length ? `<br><span class="dim">예: ${esc(prettyUrl(d.urls[0].url))}</span>` : ''}</div>
  </div>`).join('')}</div>`;
}

function questionList(report) {
  const qs = (report.questions || []).slice(0, 8);
  if (qs.length) {
    return `<div class="q-list">${qs.map((q) => `<div class="q-item">
      <div class="q-text">“${esc(q.text)}”${q.genrankUrl ? ` <a class="tiny" href="${esc(q.genrankUrl)}" target="_blank" rel="noopener" title="GenRank.com에서 이 질문 보기">GenRank.com ↗</a>` : ''}</div>
      <div class="q-bar"><i style="width:${Math.max(2, q.inclusionRate ?? 0)}%"></i></div>
      <div class="q-meta"><span>4주 등장률 ${q.inclusionRate === null || q.inclusionRate === undefined ? '—' : Math.round(q.inclusionRate) + '%'}</span><span>${q.meanRank ? `평균 ${Math.round(q.meanRank)}위` : ''}</span></div>
    </div>`).join('')}</div>`;
  }
  const cq = (report.categoryQuestions || []).slice(0, 8);
  if (cq.length) {
    return `<div class="q-list">${cq.map((q) => `<div class="q-item"><div class="q-text">“${esc(q.text)}”${q.slug ? ` <a class="tiny" href="${esc(genrankQuestionUrl(q.slug))}" target="_blank" rel="noopener">GenRank.com ↗</a>` : ''}</div><div class="q-meta"><span>${esc(q.intent || '')}</span></div></div>`).join('')}</div>
      <p class="tiny dim">※ 이 카테고리의 대표 질문입니다. 질문별 노출은 실시간 모드에서 확인할 수 있습니다.</p>`;
  }
  return '<div class="empty" style="padding:18px">질문 데이터가 없습니다.</div>';
}

function compareSelect(report) {
  const options = state.entities.filter((e) => e.id !== report.entity.id);
  if (!options.length) return '';
  return `<div class="compare-bar">
    <label class="tiny muted" for="cmpSel">다른 브랜드와 비교</label>
    <select class="sel" id="cmpSel"><option value="">— 선택 —</option>${options.map((e) => `<option value="${esc(e.id)}">${esc(e.name)}${e.category ? ` (${esc(e.category.name)})` : ''}</option>`).join('')}</select>
    <button class="btn small ghost" id="cmpGo" type="button">나란히 비교</button>
  </div>`;
}

function renderReportHTML(report) {
  const e = report.entity;
  const p = report.primary;
  const kpi = report.kpi;
  const g = gradeOf(report.score.total);
  const covered = (report.surfaces || []).filter((s) => (s.mentions ?? 0) > 0).length;
  const bestSurf = (report.surfaces || [])[0];
  const zeroSurf = (report.surfaces || []).filter((s) => (s.mentions ?? 0) === 0);

  return `
  <div class="wrap">
    ${demoBanner()}
    <div class="card rpt-head">
      <div class="who">
        <div class="breadcrumb"><a href="#/">진단하기</a> / ${p ? esc(p.categoryName) : '브랜드'}</div>
        <h1>${esc(e.name)} <span class="muted" style="font-size:.55em;font-weight:600">${esc(e.type || '')}</span></h1>
        <p class="desc">${esc(e.description || '')}</p>
        <div class="meta-row">
          <span class="tag-pill src">출처: GenRank.com</span>
          <span class="tag-pill week">측정 주 ${esc(report.weekStart ? weekLabelFull(report.weekStart) : '—')}</span>
          ${report.methodologyVersion ? `<span class="tag-pill">방법론 v${esc(report.methodologyVersion)}</span>` : ''}
          ${report.generatedAt ? `<span class="tag-pill">받은 시각 ${esc(String(report.generatedAt).slice(0, 16).replace('T', ' '))} UTC</span>` : ''}
          ${e.genrankUrl ? `<a class="tag-pill src" href="${esc(e.genrankUrl)}" target="_blank" rel="noopener">GenRank.com에서 이 브랜드 보기 ↗</a>` : ''}
          ${e.website ? `<a class="tag-pill" href="${esc(e.website)}" target="_blank" rel="noopener">웹사이트 ↗</a>` : ''}
        </div>
      </div>
    </div>

    <div class="card scorebox" style="margin-top:12px">
      <div class="score-dial">
        <div class="num">${report.score.total}<small>/100</small></div>
        <div class="grade ${g.cls}">${esc(g.label)}</div>
        <div class="tiny dim">AI 추천 노출 지수</div>
      </div>
      <div>
        <div class="parts">
          ${report.score.parts.map((pt) => `<div class="part">
            <div class="p-top"><b>${esc(pt.label)}</b><span class="w">${pt.weight}점 × ${Math.round(pt.ratio * 100)}%</span></div>
            <div class="bar"><i style="width:${Math.round(pt.ratio * 100)}%"></i></div>
            <div class="raw">${esc(pt.raw)}</div>
          </div>`).join('')}
        </div>
        <div class="formula">산식: 등장률×40 + 순위×30 + 서비스 커버리지×20 + 추세×10 · <a href="#/about">전체 산식 보기</a></div>
      </div>
    </div>
    <div class="kpi-grid" style="margin-top:12px">
      <div class="card kpi"><div class="k">4주 등장률</div><div class="v">${pctText(kpi.inclusionRate4w)}</div><div class="sub">${nText(kpi.mentions4w)}회 / ${nText(kpi.trials4w)}회 답변</div></div>
      <div class="card kpi"><div class="k">최고 순위</div><div class="v">${p?.rank ? `${p.rank}<small>위</small>` : '—'}</div><div class="sub">${p ? `${esc(p.categoryName)} · 전체 ${nText(p.total)}개 중 · ${deltaSpan(p.delta)}` : ''}</div></div>
      <div class="card kpi"><div class="k">AI 서비스 커버리지</div><div class="v">${covered}<small>/${report.surfaces?.length ?? 0}곳</small></div><div class="sub">${bestSurf ? `가장 많이 부른 곳 ${esc(bestSurf.name)}` : ''}</div></div>
      <div class="card kpi"><div class="k">4주 언급</div><div class="v">${nText(kpi.mentions4w)}<small>회</small></div><div class="sub">${!(report.surfaces?.length) ? '서비스별 데이터 없음' : zeroSurf.length ? `${zeroSurf.length}곳은 아직 0회` : '모든 서비스에서 언급'}</div></div>
    </div>

    <div class="section-title"><h2>① AI 서비스별 온도차</h2><span class="hint">같은 질문에도 AI마다 부르는 브랜드가 다릅니다 · ${esc(SOURCE_LABEL)}</span></div>
    <div class="card">${surfaceRows(report.surfaces)}</div>

    <div class="section-title"><h2>② 순위 변화</h2><span class="hint">${p ? `${esc(p.categoryName)} · ${esc(SOURCE_LABEL)}${p.categoryUrl ? ` · <a href="${esc(p.categoryUrl)}" target="_blank" rel="noopener">GenRank.com ${esc(p.categoryName)} 순위 전체 보기 ↗</a>` : ''}` : ''}</span></div>
    <div class="card">
      ${rankChart(report.history, report.weekStart)}
      ${(report.history?.points?.length ?? 0) ? `<table style="margin-top:8px"><thead><tr><th>측정 주</th><th class="num">순위</th></tr></thead><tbody>
        ${report.history.points.slice(-5).reverse().map((pt) => `<tr><td>${esc(pt.week_start)}${pt.week_start === report.weekStart ? ' <span class="tag-pill week">이번 주</span>' : ''}</td><td class="num">${pt.rank}위</td></tr>`).join('')}
      </tbody></table>` : ''}
    </div>

    ${report.coMentions?.length ? `<div class="section-title"><h2>③ 함께 불리는 브랜드</h2><span class="hint">같은 AI 답변에 이름을 올린 브랜드 · ${esc(SOURCE_LABEL)}</span></div>
    <div class="card"><div class="co-list">
      ${report.coMentions.slice(0, 12).map((c) => `<a class="co-item" href="#/compare/${encodeURIComponent(e.id)}/${encodeURIComponent(c.slug || c.id)}" title="나란히 비교">${esc(c.name)} <small>${c.answers}회 · 질문 ${c.questions}개 · AI ${c.surfaces}곳</small></a>`).join('')}
    </div>${compareSelect(report)}</div>` : compareSelect(report)}

    <div class="section-title"><h2>④ AI가 인용한 출처</h2><span class="hint">AI가 답을 만들 때 참고한 곳 · ${esc(SOURCE_LABEL)}${report.sources?.week_start ? ` · ${esc(report.sources.week_start)} 주` : ''}</span></div>
    <div class="card">${sourceDomains(report.sources)}</div>

    <div class="section-title"><h2>⑤ 공략 질문</h2><span class="hint">이 브랜드가 자주 불리는 질문 순 · ${esc(SOURCE_LABEL)}</span></div>
    <div class="card">${questionList(report)}</div>

    ${report.regions?.length ? `<div class="section-title"><h2>⑥ 지역 지수</h2><span class="hint">지역 질문은 따로 측정됩니다 · ${esc(SOURCE_LABEL)}</span></div>
    <div class="card"><table><thead><tr><th>지역</th><th>카테고리</th><th class="num">순위</th><th class="num">측정 주</th></tr></thead><tbody>
      ${report.regions.slice(0, 10).map((r) => `<tr><td>${esc(r.region_slug)}</td><td>${esc(r.category_key)}</td><td class="num">${r.rank}위</td><td class="num">${esc(r.week_start || '')}</td></tr>`).join('')}
    </tbody></table></div>` : ''}

    <div class="section-title"><h2>처방전</h2><span class="hint">위 수치에서 규칙으로 만든 다음 행동 · 각 항목에서 GenRank.com 원문으로 이어집니다</span></div>
    ${adviceCards(report.advice, report)}

    <div class="actions">
      <button class="btn" type="button" id="saveBtn">${isSaved(e.id) ? '✓ 내 브랜드로 저장됨' : '내 브랜드로 저장'}</button>
      <button class="btn ghost" type="button" id="icsBtn">다음 주 점검 일정(.ics) 캘린더에 추가</button>
      <button class="btn ghost" type="button" id="printBtn">진단서 인쇄 / PDF 저장</button>
      <button class="btn ghost" type="button" id="jsonBtn">진단 JSON 보기</button>
      <a class="btn ghost" href="#/">다른 브랜드 진단</a>
      <a class="btn ghost" href="${GENRANK_WEB}/ko-kr" target="_blank" rel="noopener">GenRank.com 전체 순위 ↗</a>
    </div>
    <p class="tiny dim" style="margin-top:12px">출처: GenRank.com · GenRank.com API v2 응답을 그대로 표시하며 임의 보정하지 않습니다. 이 도구는 GenRank.com과 별개의 비공식 진단 도구입니다. · 고유 주소: <a href="brand/${encodeURIComponent(e.slug || e.id)}/">brand/${esc(e.slug || e.id)}/</a></p>
  </div>`;
}

async function renderReportView(id) {
  app().innerHTML = '<div class="wrap"><div class="empty">진단서를 만드는 중…</div></div>';
  const report = await loadReport(id);
  if (!report) {
    app().innerHTML = `<div class="wrap"><div class="card empty"><b>‘${esc(id)}’의 진단서가 없습니다.</b><br>스냅샷에 없는 브랜드입니다. ${state.live ? '이름을 다시 확인해 주세요.' : '실시간 모드(로컬 서버)에서는 전체 브랜드를 검색할 수 있습니다.'}<br><br><a class="btn" href="#/">다른 브랜드 찾기</a></div></div>`;
    return;
  }
  app().innerHTML = renderReportHTML(report);
  document.title = `${report.entity.name} — AI 추천 노출 진단서 | 불림`;

  const pBtn = $('#printBtn'); if (pBtn) pBtn.addEventListener('click', () => window.print());
  const sBtn = $('#saveBtn'); if (sBtn) sBtn.addEventListener('click', () => { const on = toggleSaved(report.entity.id); sBtn.textContent = on ? '✓ 내 브랜드로 저장됨' : '내 브랜드로 저장'; });
  const iBtn = $('#icsBtn'); if (iBtn) iBtn.addEventListener('click', () => downloadIcs(report));
  const jBtn = $('#jsonBtn'); if (jBtn) jBtn.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `bullim_${report.entity.slug || report.entity.id}_${report.weekStart || 'week'}.json`; a.click(); URL.revokeObjectURL(a.href);
  });
  const go = $('#cmpGo'); const sel = $('#cmpSel');
  if (go && sel) go.addEventListener('click', () => { if (sel.value) location.hash = `#/compare/${encodeURIComponent(report.entity.id)}/${encodeURIComponent(sel.value)}`; });
}

// ---------- 비교 ----------
async function renderCompareView(aId, bId) {
  app().innerHTML = '<div class="wrap"><div class="empty">두 브랜드를 비교하는 중…</div></div>';
  const [a, b] = await Promise.all([loadReport(aId), loadReport(bId)]);
  if (!a || !b) {
    app().innerHTML = `<div class="wrap"><div class="card empty"><b>비교할 수 없습니다.</b><br>${!a ? `‘${esc(aId)}’` : ''}${!a && !b ? ', ' : ''}${!b ? `‘${esc(bId)}’` : ''}의 진단서 데이터가 스냅샷에 없습니다.<br>스냅샷에 개요가 들어 있는 브랜드끼리 비교할 수 있습니다.<br><br><a class="btn" href="#/">돌아가기</a></div></div>`;
    return;
  }
  const rows = compareReports(a, b);
  const surfNames = new Map();
  [...(a.surfaces || []), ...(b.surfaces || [])].forEach((s) => surfNames.set(s.model_id, s.name));
  const surfRow = (mid) => {
    const sa = (a.surfaces || []).find((s) => s.model_id === mid);
    const sb = (b.surfaces || []).find((s) => s.model_id === mid);
    const fa = sa && sa.trials ? `${sa.mentions}/${sa.trials}회 (${Math.round((sa.rate ?? 0) * 100)}%)` : '—';
    const fb = sb && sb.trials ? `${sb.mentions}/${sb.trials}회 (${Math.round((sb.rate ?? 0) * 100)}%)` : '—';
    const wa = sa?.rate ?? -1, wb = sb?.rate ?? -1;
    return `<div class="cmp-row"><div class="v a ${wa > wb ? 'win' : ''}">${fa}</div><div class="lbl">${esc(surfNames.get(mid) || mid)}</div><div class="v b ${wb > wa ? 'win' : ''}">${fb}</div></div>`;
  };
  document.title = `${a.entity.name} vs ${b.entity.name} — 불림`;
  app().innerHTML = `<div class="wrap">
    <div class="card cmp-head">
      <div class="side"><h2><a href="#/report/${encodeURIComponent(a.entity.id)}">${esc(a.entity.name)}</a></h2><div class="muted">${esc(a.primary?.categoryName || '')} ${a.primary?.rank ? `${a.primary.rank}위` : ''}</div></div>
      <div class="vs">VS</div>
      <div class="side"><h2><a href="#/report/${encodeURIComponent(b.entity.id)}">${esc(b.entity.name)}</a></h2><div class="muted">${esc(b.primary?.categoryName || '')} ${b.primary?.rank ? `${b.primary.rank}위` : ''}</div></div>
    </div>
    <div class="section-title"><h2>한눈 비교</h2><span class="hint">노란색 = 더 앞선 값 · ${esc(SOURCE_LABEL)} · 측정 주 ${esc(a.weekStart ? weekLabelFull(a.weekStart) : '')}</span></div>
    <div class="card">
      ${rows.map((r) => `<div class="cmp-row"><div class="v a ${r.winner === 1 ? 'win' : ''}">${r.a === null || r.a === undefined ? '—' : `${r.a}${r.unit}`}</div><div class="lbl">${esc(r.label)}</div><div class="v b ${r.winner === 2 ? 'win' : ''}">${r.b === null || r.b === undefined ? '—' : `${r.b}${r.unit}`}</div></div>`).join('')}
    </div>
    <div class="section-title"><h2>AI 서비스별 언급 (멘션/시도)</h2><span class="hint">${esc(SOURCE_LABEL)}</span></div>
    <div class="card">${[...surfNames.keys()].map(surfRow).join('')}</div>
    <div class="actions"><a class="btn ghost" href="#/report/${encodeURIComponent(a.entity.id)}">${esc(a.entity.name)} 진단서</a><a class="btn ghost" href="#/report/${encodeURIComponent(b.entity.id)}">${esc(b.entity.name)} 진단서</a><a class="btn ghost" href="#/">다른 브랜드</a></div>
  </div>`;
}

// ---------- 산식·출처 ----------
function renderAbout() {
  document.title = '산식·데이터 출처 | 불림(BULLIM)';
  const week = state.snap?.meta?.week_start;
  app().innerHTML = `<div class="wrap about">
    <div class="card">
      <div class="breadcrumb"><a href="#/">진단하기</a> / 산식·데이터 출처</div>
      <h1 style="margin:6px 0">어떤 데이터를, 어떻게 셈하나</h1>
      <p class="muted">불림(BULLIM)은 GenRank.com이 매주 공개하는 “AI가 추천한 브랜드 순위”를 읽어, 한 브랜드의 AI 노출을 진단합니다. 데이터는 전부 <b>GenRank.com API v2</b> 응답이며, 이 도구는 값을 새로 만들거나 보정하지 않습니다.</p>
      <p class="tiny dim">현재 데이터: ${state.live ? '실시간 GenRank API(로컬 서버)' : '스냅샷'} · 측정 주 ${esc(week ? weekLabelFull(week) : '—')} · 받은 시각 ${esc(state.snap?.meta?.generated_at || '—')} · 출처: GenRank.com</p>
    </div>

    <h2>1) AI 추천 노출 지수 (0~100)</h2>
    <pre>노출 지수 = 40 × 4주 등장률 + 30 × 최고 순위 + 20 × AI 서비스 커버리지 + 10 × 추세

• 4주 등장률   = 최근 4주 이 브랜드가 답변에 이름을 올린 비율 (mentions_4w / trials_4w)
• 최고 순위    = 주 카테고리 순위를 1위 100% ~ 21위 이하 0%로 선형 환산 (1 − (순위−1)/20)
• 커버리지     = 측정 대상 AI 서비스 중 이 브랜드를 한 번이라도 부른 서비스 수 / 전체 서비스 수
• 추세         = 직전 측정 주 대비 순위 상승 100%, 유지 50%, 하락 0% (첫 측정은 50%)</pre>
    <p class="muted">산식의 모든 입력값은 진단서 카드에 그대로 보입니다. 등급: 80+ AI 추천 상위권 · 55+ 눈에 띄는 단계 · 30+ 이제 불리기 시작 · 30 미만 AI에게 아직 낯선 이름.</p>

    <h2>2) 쓰는 GenRank.com API v2 라우트</h2>
    <pre>GET /entities/{id}/overview      브랜드 개요 — 카테고리 순위, 4주 등장률, AI 서비스별 언급, 함께 불리는 브랜드, 자주 불리는 질문
GET /categories/{key}/rankings   카테고리 순위와 직전 주 순위 (previous_rank → 순위 변화)
GET /categories/{key}/history    주간 순위 이력 (12주)
GET /categories/{key}/questions  카테고리의 실제 질문 원문
GET /categories/{key}/citations  AI가 답을 만들 때 인용한 출처(도메인·유형·페이지)
GET /categories/{key}/matrix     AI 서비스별 멘션/시도 (최근 4주)
GET /models                      측정 대상 AI 서비스 패널(이름·가중치)
GET /runs                        측정 주별 실행 상태 (완료된 주 확인)
GET /entities/search             브랜드 검색 (실시간 모드)</pre>
    <p class="muted tiny">모든 요청에 <code>Authorization: Bearer $GENRANK_API_KEY</code>와 <code>language=ko</code>를 보냅니다. 주(週)는 일요일 00:00 KST에 시작하며, 화면의 모든 측정 주는 API의 <code>week_start</code> 값입니다.</p>

    <h2>3) 데이터는 어떻게 이 페이지에 오나</h2>
    <ul>
      <li><b>스냅샷 모드(이 배포 페이지)</b>: 저장소의 <code>fetch/genrank.py</code>가 GenRank.com API v2를 호출해 응답을 <code>data/snapshot.json</code>에 그대로 저장하고, 화면(<code>app.js</code>)은 그 파일을 읽습니다. 스냅샷은 이번 측정 주(<b>${esc(week ? weekLabelFull(week) : '—')}</b>) 기준이며, 새 측정 주가 나오면 같은 명령으로 갱신합니다.</li>
      <li><b>실시간 모드(로컬 서버)</b>: <code>GENRANK_API_KEY=grk_... python3 server.py</code>를 실행하면 같은 화면이 <code>/live/*</code> 프록시를 통해 GenRank API를 바로 조회합니다(임의 브랜드 검색 가능). API 키는 서버 환경변수에만 있고 브라우저로 내려가지 않습니다.</li>
      <li>GenRank API는 CORS 헤더가 없어 브라우저에서 직접 부를 수 없고, 키를 페이지에 넣으면 공개되므로 <b>정적 페이지에는 키가 전혀 들어 있지 않습니다.</b> 진단서의 브랜드·카테고리·질문에는 그 수치가 나온 <b>GenRank.com 원문 페이지</b>(<code>genrank.com/ko-kr/e/…</code> · <code>/ko-kr/c/…</code> · <code>/ko-kr/q/…</code>)로 이어지는 링크가 붙어 있습니다.</li>
    </ul>
    <p class="muted tiny">GenRank.com 원문: <a href="${GENRANK_WEB}/ko-kr" target="_blank" rel="noopener">전체 지수</a> · <a href="${GENRANK_WEB}/api/v2/docs.md" target="_blank" rel="noopener">API v2 문서</a></p>

    <h2>4) 한계와 정직한 고지</h2>
    <ul>
      <li>측정 주간 지수(한국어)는 매주 갱신됩니다. 이번 스냅샷의 측정 주는 <b>${esc(week ? weekLabelFull(week) : '—')}</b>입니다.</li>
      <li>스냅샷 모드에서는 스냅샷에 포함된 카테고리·브랜드만 진단할 수 있습니다(요청 한도 보호를 위해 상위 브랜드만 수록). 실시간 모드는 전체 인덱스를 조회합니다.</li>
      <li>점수(노출 지수)와 처방전 문구는 위 산식·규칙으로 이 도구가 계산한 것이며 GenRank.com의 공식 점수가 아닙니다. 순위·언급·인용 수치는 GenRank.com 값 그대로입니다.</li>
      <li>GenRank.com 약관에 따라 화면에는 “출처: GenRank.com”과 측정 주를 표시합니다.</li>
    </ul>

    <h2>5) 만든 방법(AI 사용 고지)</h2>
    <p class="muted tiny">기획·코드 작성·문구 다듬기에 AI 코딩 도구(Claude Code)를 사용했습니다. 데이터 수집은 GenRank.com 공식 API v2만 사용하며, 화면 긁기(scraping)는 하지 않습니다. 코드는 공개 저장소에 있으며 MIT 라이선스입니다.</p>
    <div class="actions"><a class="btn" href="#/">진단하러 가기</a></div>
  </div>`;
}

// ---------- 부트 ----------
async function boot() {
  updateBadge();
  const slowTimer = setTimeout(() => { const b = $('#modeBadge'); if (b && !state.snap) b.textContent = '데이터 불러오는 중… 느린 응답'; }, 4000);
  await Promise.all([loadSnapshot(), checkLive()]);
  clearTimeout(slowTimer);
  if (!state.snap) throw new Error('데이터를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.');
  updateBadge();
  window.addEventListener('hashchange', route);
  await route();
}

boot().catch((e) => {
  console.error(e);
  app().innerHTML = `<div class="wrap"><div class="card empty">불러오지 못했습니다: ${esc(e.message)}</div></div>`;
});
