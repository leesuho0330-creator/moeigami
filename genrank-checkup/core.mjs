// 불림(BULLIM) — GenRank.com AI 추천 노출 진단서
// core.mjs: 화면·빌드 스크립트·테스트가 함께 쓰는 순수 계산 모듈 (DOM 의존 없음)
// 모든 수치는 GenRank.com API v2 응답의 counts(mentions/trials/rank)만 그대로 쓴다.

export const SOURCE_LABEL = '출처: GenRank.com';

// GenRank.com 웹 페이지 주소 (데이터 근거 페이지로 이어지는 링크)
export const GENRANK_WEB = 'https://www.genrank.com';
export function genrankEntityUrl(slug) { return `${GENRANK_WEB}/ko-kr/e/${encodeURIComponent(slug || '')}`; }
export function genrankCategoryUrl(key) { return `${GENRANK_WEB}/ko-kr/c/${encodeURIComponent(key || '')}`; }
export function genrankQuestionUrl(slug) { return `${GENRANK_WEB}/ko-kr/q/${encodeURIComponent(slug || '')}`; }

// ---------- 숫자 유틸 ----------
export function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
export function round1(x) { return Math.round(x * 10) / 10; }

/** API의 비율 필드는 0~1 또는 0~100 어느 쪽으로 와도 0~100(%)으로 정규화 */
export function toPct(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return null;
  const n = Number(v);
  return clamp(n <= 1 ? n * 100 : n, 0, 100);
}

export function rate(mentions, trials) {
  if (!trials) return 0;
  return clamp(mentions / trials, 0, 1);
}

export function deltaText(delta) {
  if (delta === null || delta === undefined) return '신규';
  if (delta > 0) return `▲${delta}`;
  if (delta < 0) return `▼${Math.abs(delta)}`;
  return '—';
}

export function fmtDate(s) {
  if (!s) return '';
  const d = String(s).slice(0, 10);
  const [y, m, dd] = d.split('-');
  if (!y || !m || !dd) return d;
  return `${y}.${m}.${dd}`;
}

/** GenRank 주(週)는 일요일 00:00 KST 시작 */
export function weekLabel(weekStart) {
  if (!weekStart) return '';
  const d = new Date(`${String(weekStart).slice(0, 10)}T00:00:00+09:00`);
  if (Number.isNaN(d.getTime())) return String(weekStart);
  const end = new Date(d.getTime() + 6 * 86400000);
  const f = (x) => `${x.getMonth() + 1}.${x.getDate()}`;
  return `${f(d)}~${f(end)} 주간`;
}

export function weekLabelFull(weekStart) {
  if (!weekStart) return '';
  return `${fmtDate(weekStart)}(일) 시작 주 · ${weekLabel(weekStart)}`;
}

// ---------- 점수 (산식은 화면과 README에 그대로 공개) ----------
export const SCORE_WEIGHTS = { inclusion: 40, rank: 30, coverage: 20, trend: 10 };

export function rankScore(rank, total) {
  if (!rank) return 0;
  // 1위=1.0, 11위=0.5, 21위 이하=0 (상위 20위 선형)
  return clamp(1 - (rank - 1) / 20, 0, 1);
}

export function trendScore(delta) {
  if (delta === null || delta === undefined) return 0.5; // 첫 측정: 중립
  if (delta > 0) return 1;
  if (delta === 0) return 0.5;
  return 0;
}

/**
 * report.primary = { rank, total, previousRank, delta }
 * report.kpi = { inclusionRate4w (0~100), mentions4w, trials4w, surfaces:[{mentions,trials}] }
 */
export function computeScore(report) {
  const kpi = report.kpi || {};
  const inclusionPct = kpi.inclusionRate4w === null || kpi.inclusionRate4w === undefined
    ? rate(kpi.mentions4w, kpi.trials4w) * 100
    : kpi.inclusionRate4w;
  const surfaces = report.surfaces || [];
  const covered = surfaces.filter((s) => (s.mentions || 0) > 0).length;
  const cov = surfaces.length ? covered / surfaces.length : 0;
  const rs = rankScore(report.primary?.rank, report.primary?.total);
  const ts = trendScore(report.primary?.delta);

  const parts = [
    {
      key: 'inclusion', label: '4주 등장률', weight: SCORE_WEIGHTS.inclusion,
      ratio: clamp(inclusionPct / 100, 0, 1),
      raw: `${round1(inclusionPct)}% (${kpi.mentions4w ?? '—'}/${kpi.trials4w ?? '—'}회)`,
      detail: '최근 4주 질문·측정에서 이 브랜드가 답변에 이름을 올린 비율',
    },
    {
      key: 'rank', label: '최고 순위', weight: SCORE_WEIGHTS.rank,
      ratio: rs,
      raw: report.primary?.rank ? `${report.primary.rank}위 / ${report.primary.total ?? '—'}개 중` : '순위 없음',
      detail: '1위=만점, 21위 이하=0점 (1~20위 선형)',
    },
    {
      key: 'coverage', label: '서비스 커버리지', weight: SCORE_WEIGHTS.coverage,
      ratio: cov,
      raw: `${covered}/${surfaces.length}곳`,
      detail: '측정 대상 AI 서비스 중 이 브랜드를 한 번이라도 부른 곳의 수',
    },
    {
      key: 'trend', label: '순위 추세', weight: SCORE_WEIGHTS.trend,
      ratio: ts,
      raw: report.primary?.delta === null || report.primary?.delta === undefined
        ? '첫 측정'
        : report.primary.delta > 0 ? `${report.primary.delta}계단 상승` : report.primary.delta < 0 ? `${Math.abs(report.primary.delta)}계단 하락` : '유지',
      detail: '직전 측정 주 대비 (상승=만점, 유지=절반, 하락=0)',
    },
  ];
  const total = Math.round(parts.reduce((s, p) => s + p.weight * p.ratio, 0));
  return { total, parts };
}

export function gradeOf(total) {
  if (total >= 80) return { label: 'AI 추천 상위권', cls: 'hi' };
  if (total >= 55) return { label: '눈에 띄는 단계', cls: 'mid' };
  if (total >= 30) return { label: '이제 불리기 시작', cls: 'low' };
  return { label: 'AI에게 아직 낯선 이름', cls: 'zero' };
}

// ---------- 스냅샷 → 진단서 ----------
/** 엔티티 id/slug로 스냅샷에서 진단서 객체를 만든다. 없으면 null */
export function buildReport(snapshot, entityId) {
  if (!snapshot || !snapshot.entities) return null;
  const ov = snapshot.entities[entityId];
  if (!ov) return null;
  const ent = ov.entity || {};
  const eid = ent.id || entityId;

  // 엔티티의 카테고리 순위 목록 (스냅샷에 있는 카테고리를 먼저 고른다 — 그 카테고리에만 순위·이력·인용 데이터가 있다)
  const snapCats = snapshot.categories || {};
  const cats = (ov.categories || []).map((c) => ({
    key: c.key, name: c.name_ko || c.key,
    rank: c.rank, total: c.total, score: c.score,
    mentions4w: c.mentions_4w, questions: c.questions,
    url: genrankCategoryUrl(c.key),
  })).sort((a, b) => {
    const aIn = snapCats[a.key] ? 0 : 1;
    const bIn = snapCats[b.key] ? 0 : 1;
    if (aIn !== bIn) return aIn - bIn;
    return (a.rank ?? 999) - (b.rank ?? 999);
  });
  const best = cats[0] || null;

  // 주 카테고리(최고 순위)의 이번 주·직전 주 순위
  let primary = null;
  const catData = best ? snapshot.categories?.[best.key] : null;
  if (best) {
    const row = (catData?.rankings || []).find((r) => r.id === eid || r.slug === ent.slug);
    const rank = row?.rank ?? best.rank;
    const previousRank = row ? row.previous_rank : null;
    const delta = previousRank === null || previousRank === undefined ? null : previousRank - rank;
    primary = {
      categoryKey: best.key, categoryName: best.name,
      categoryUrl: genrankCategoryUrl(best.key),
      rank, total: row?.total ?? best.total ?? catData?.total,
      previousRank, delta, score: row?.score ?? best.score,
      weekStart: catData?.week_start || snapshot.meta?.week_start || null,
    };
  }

  // AI 서비스별: overview.models가 있으면 그걸 쓰고, 없으면 카테고리 matrix의 이 브랜드 row(서비스별 멘션/시도)를 쓴다.
  const modelMeta = new Map((snapshot.models || []).map((m) => [m.model_id, m]));
  const matrix = best ? catData?.matrix : null;
  const mRow = matrix?.rows?.find((r) => r.id === eid || r.slug === ent.slug);
  const cellByModel = new Map((mRow?.cells || []).map((c) => [c.model_id, c]));
  const rawSurfaces = (ov.models?.length
    ? ov.models.map((m) => {
        const meta = modelMeta.get(m.model_id) || {};
        const cell = cellByModel.get(m.model_id);
        const trials = cell?.trials ?? m.trials ?? null;
        const mentions = cell?.mentions ?? m.mentions ?? null;
        return {
          model_id: m.model_id,
          name: matrix?.surfaces?.find((s) => s.model_id === m.model_id)?.name || meta.name || m.model_id,
          provider: meta.provider || '',
          weight: meta.weight ?? matrix?.surfaces?.find((s) => s.model_id === m.model_id)?.weight ?? null,
          trials, mentions, meanRank: m.mean_rank ?? null,
          rate: trials ? rate(mentions, trials) : null,
          inMatrix: Boolean(cell),
        };
      })
    : (matrix?.surfaces || []).map((s) => {
        const meta = modelMeta.get(s.model_id) || {};
        const cell = cellByModel.get(s.model_id);
        const trials = cell?.trials ?? null;
        const mentions = cell?.mentions ?? null;
        const w = meta.weight ?? (s.weight != null ? s.weight / 100 : null);
        return {
          model_id: s.model_id,
          name: s.name || meta.name || s.model_id,
          provider: meta.provider || '',
          weight: w,
          trials, mentions, meanRank: null,
          rate: trials ? rate(mentions, trials) : null,
          inMatrix: Boolean(cell),
        };
      })).sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1));
  const surfaces = rawSurfaces;

  // 순위 히스토리(주 카테고리): categories[key].history 에서 이 엔티티 points
  let history = { weeks: [], points: [] };
  if (best && catData?.history) {
    const h = catData.history;
    const entHist = (h.entities || []).find((e) => e.id === eid || e.slug === ent.slug);
    const pts = (entHist?.points || []).map((p) => ({ week_start: p.week_start, rank: p.rank, score: p.score }));
    history = { weeks: (h.weeks || []).map((w) => w.week_start), points: pts };
  }
  if (!history.points.length && primary) {
    // trend fallback (overview.trend[0].points)
    const t = (ov.trend || []).find((t) => t.category?.key === best?.key) || (ov.trend || [])[0];
    if (t?.points) history = { weeks: t.points.map((p) => p.week_start), points: t.points.map((p) => ({ week_start: p.week_start, rank: p.rank, score: p.score })) };
  }

  const coMentions = (ov.co_mentions || []).map((c) => ({
    id: c.id, slug: c.slug, name: c.name, answers: c.answers, questions: c.questions, surfaces: c.surfaces,
  }));

  // 출처: 카테고리 citations 우선, 없으면 overview.sources
  let sources = { week_start: null, domains: [], types: [], answers: [] };
  if (best && catData?.citations) {
    const c = catData.citations;
    sources = {
      week_start: c.week_start || null,
      domains: (c.domains || []).map((d) => ({ domain: d.domain, type: d.type, responses: d.responses, questions: d.questions, models: d.models, urls: d.urls || [] })),
      types: (c.types || []).map((t) => ({ type: t.type, responses: (t.by_model || []).reduce((s, b) => s + (b.responses || 0), 0) })),
      answers: c.answers || [],
    };
  } else if (ov.sources?.length) {
    sources = {
      week_start: null,
      domains: ov.sources.map((s) => ({ domain: s.domain, type: s.type, responses: s.answers, questions: s.questions, models: s.surfaces, urls: [] })),
      types: [],
      answers: [],
    };
  }

  const questions = (ov.questions || []).map((q) => ({
    slug: q.slug, text: q.text, status: q.status,
    inclusionRate: toPct(q.inclusion_rate_4w), meanRank: q.mean_rank ?? null,
    genrankUrl: genrankQuestionUrl(q.slug),
  })).sort((a, b) => (b.inclusionRate ?? -1) - (a.inclusionRate ?? -1));

  const categoryQuestions = (best ? catData?.questions : []) || [];

  const regions = (ov.regions || []).map((r) => ({
    region_slug: r.region_slug, region_id: r.region_id, category_key: r.category_key,
    rank: r.rank, score: r.score, week_start: r.week_start,
  })).sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));

  const kpi = {
    inclusionRate4w: toPct(ov.entity?.score_summary?.inclusion_rate_4w ?? ov.score_summary?.inclusion_rate_4w),
    trials4w: ov.entity?.score_summary?.trials_4w ?? ov.score_summary?.trials_4w ?? null,
    mentions4w: ov.entity?.score_summary?.mentions_4w ?? ov.score_summary?.mentions_4w ?? null,
  };

  const report = {
    entity: {
      id: eid, slug: ent.slug, name: ent.name || entityId, type: ent.type || '',
      description: ent.description || '', website: ent.website || '', aliases: ent.aliases || [],
      genrankUrl: genrankEntityUrl(ent.slug || ent.name || entityId),
    },
    primary, categories: cats, kpi, surfaces, history, coMentions, sources,
    questions, categoryQuestions, regions,
    weekStart: primary?.weekStart || snapshot.meta?.week_start || null,
    methodologyVersion: catData?.methodology_version || snapshot.meta?.methodology_version || null,
    generatedAt: snapshot.meta?.generated_at || null,
    dataSource: snapshot.meta?.source || 'GenRank.com API v2',
  };
  report.score = computeScore(report);
  report.advice = buildAdvice(report);
  return report;
}

// ---------- 처방전(규칙 기반, API 수치만 사용) ----------
export function buildAdvice(report) {
  const out = [];
  const p = report.primary;
  const kpi = report.kpi || {};
  const surfaces = report.surfaces || [];

  // 1) AI 서비스 온도차
  if (surfaces.length >= 2) {
    const best = surfaces[0];
    const worst = surfaces[surfaces.length - 1];
    const zero = surfaces.filter((s) => (s.mentions ?? 0) === 0);
    if (zero.length) {
      out.push({
        tag: '서비스 온도차',
        title: `「${zero[0].name}」은(는) 아직 이 이름을 한 번도 부르지 않았습니다`,
        body: `${zero.map((s) => s.name).join(', ')}에서 언급 0회. 반대로 「${best.name}」은(는) ${best.mentions}/${best.trials}회 언급(${Math.round((best.rate ?? 0) * 100)}%). AI마다 참고하는 출처가 다르니, 비는 서비스가 인용한 출처(아래 'AI가 인용한 출처')에 우리 이야기를 먼저 남기세요.`,
      });
    } else if (best.rate - worst.rate >= 0.15) {
      out.push({
        tag: '서비스 온도차',
        title: `「${best.name}」 ${Math.round(best.rate * 100)}% vs 「${worst.name}」 ${Math.round(worst.rate * 100)}%`,
        body: `같은 카테고리 질문인데도 AI 서비스마다 부르는 빈도가 다릅니다. 가장 약한 「${worst.name}」의 인용 출처를 확인해 그쪽을 보완하세요.`,
      });
    }
  }

  // 2) 순위 추세
  if (p?.rank) {
    if (p.delta > 0) {
      const c = report.coMentions?.[0];
      out.push({
        tag: '순위 상승',
        title: `${p.categoryName} ${p.rank}위 (직전 ${p.previousRank}위 → ▲${p.delta})`,
        body: c ? `상승 흐름입니다. 함께 가장 많이 불린 브랜드는 「${c.name}」(같은 답변 ${c.answers}회). 그 브랜드가 어떤 질문·출처에서 나오는지 벤치마크해 보세요.`
          : '상승 흐름입니다. 지금 불리는 질문의 답변 품질을 유지하세요.',
      });
    } else if (p.delta < 0) {
      out.push({
        tag: '순위 하락',
        title: `${p.categoryName} ${p.previousRank}위 → ${p.rank}위 (▼${Math.abs(p.delta)})`,
        body: `직전 측정 주보다 ${Math.abs(p.delta)}계단 내려갔습니다. 노출률이 낮은 질문(${report.questions.find((q) => (q.inclusionRate ?? 0) < 50)?.text || '상위 질문'})부터 내용을 정비하세요.`,
      });
    } else if (p.delta === 0) {
      out.push({
        tag: '순위 유지',
        title: `${p.categoryName} ${p.rank}위 유지`,
        body: p.rank === 1
          ? '1위를 지키고 있습니다. 함께 불리는 브랜드와 겹치는 질문에서 노출을 놓치지 않도록 답변·출처 콘텐츠를 최신으로 유지하세요.'
          : `직전 측정 주와 같은 순위입니다. 바로 위 ${Math.max(1, p.rank - 1)}위와의 차이를 좁히려면 함께 불리는 브랜드와 겹치는 질문을 노려야 합니다.`,
      });
    } else if (p.delta === null) {
      out.push({
        tag: '첫 측정',
        title: `${p.categoryName} ${p.rank}위 (이번 주 처음 측정)`,
        body: '다음 주 순위부터 변화를 추적할 수 있습니다. 이번 주 기준선을 기억해 두세요.',
      });
    }
  }

  // 3) 등장률
  const inclusion = kpi.inclusionRate4w ?? (kpi.trials4w ? rate(kpi.mentions4w, kpi.trials4w) * 100 : null);
  if (inclusion !== null && inclusion !== undefined) {
    const lowQ = report.questions.find((q) => (q.inclusionRate ?? 100) < 50);
    if (inclusion < 50) {
      out.push({
        tag: '등장률',
        title: `4주 답변의 ${Math.round(inclusion)}%에서만 불렸습니다`,
        body: `아직 절반 이상의 답변에서 이 브랜드는 빠집니다.${lowQ ? ` 노출률이 낮은 질문 「${lowQ.text}」의 답변을 먼저 살펴보세요.` : ''}`,
      });
    } else if (inclusion >= 70) {
      out.push({
        tag: '등장률',
        title: `4주 답변의 ${Math.round(inclusion)}%에서 불리고 있습니다`,
        body: '이미 자주 불리는 이름입니다. 순위 변동과 AI 서비스별 차이를 지켜보며 상위권을 유지하세요.',
      });
    }
  }

  // 4) 인용 출처
  const topDomain = report.sources?.domains?.[0];
  if (topDomain) {
    out.push({
      tag: '인용 출처 공략',
      title: `AI는 이 카테고리에서 「${topDomain.domain}」을(를) 가장 많이 인용합니다`,
      body: `최근 측정 주 인용 ${topDomain.responses}회 · ${topDomain.questions ?? '—'}개 질문. AI가 답을 만들 때 참고하는 곳이니, 이 출처에 우리 브랜드를 다룬 콘텐츠가 있어야 불릴 확률이 올라갑니다.`,
    });
  }

  // 5) 지역
  if (report.regions?.length) {
    const r = report.regions[0];
    out.push({
      tag: '지역 지수',
      title: `지역 지수에서 ${r.rank}위 (${r.region_slug})`,
      body: '지역 질문은 국가 전체 질문과 따로 측정됩니다. 같은 동네 다른 브랜드와 비교해 어떤 지역 질문에서 밀리는지 확인하세요.',
    });
  }

  return out.slice(0, 5);
}

// ---------- 목록/검색 ----------
export function listEntities(snapshot) {
  if (!snapshot?.entities) return [];
  return Object.values(snapshot.entities).map((ov) => {
    const e = ov.entity || {};
    const cats = (ov.categories || []).slice().sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));
    return {
      id: e.id, slug: e.slug, name: e.name,
      category: cats[0] ? { key: cats[0].key, name: cats[0].name_ko, rank: cats[0].rank, total: cats[0].total } : null,
      categories: cats.map((c) => ({ key: c.key, name: c.name_ko })),
    };
  }).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
}

export function searchEntitiesLocal(snapshot, q) {
  const all = listEntities(snapshot);
  const kw = String(q || '').trim().toLowerCase();
  if (!kw) return all;
  return all.filter((e) => {
    if (e.name.toLowerCase().includes(kw)) return true;
    const ov = snapshot.entities[e.id];
    return (ov?.entity?.aliases || []).some((a) => String(a).toLowerCase().includes(kw));
  });
}

export function compareReports(a, b) {
  const rows = [
    { label: '노출 지수', get: (r) => r.score.total, unit: '점', better: 'high' },
    { label: '주 카테고리 순위', get: (r) => r.primary?.rank ?? null, unit: '위', better: 'low' },
    { label: '4주 등장률', get: (r) => r.kpi.inclusionRate4w !== null && r.kpi.inclusionRate4w !== undefined ? Math.round(r.kpi.inclusionRate4w) : null, unit: '%', better: 'high' },
    { label: '4주 언급', get: (r) => r.kpi.mentions4w, unit: '회', better: 'high' },
    { label: '부른 AI 서비스', get: (r) => (r.surfaces || []).filter((s) => (s.mentions ?? 0) > 0).length, unit: '곳', better: 'high' },
  ];
  return rows.map((row) => {
    const av = row.get(a), bv = row.get(b);
    let winner = 0;
    if (av !== null && av !== undefined && bv !== null && bv !== undefined && av !== bv) {
      winner = row.better === 'high' ? (av > bv ? 1 : 2) : (av < bv ? 1 : 2);
    }
    return { ...row, a: av, b: bv, winner };
  });
}
