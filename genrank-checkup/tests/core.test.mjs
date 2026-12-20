// tests/core.test.mjs — core.mjs용 테스트 (Node에서도, 브라우저 tests/core.test.html에서도 실행)
import {
  toPct, rate, deltaText, weekLabel, rankScore, trendScore, computeScore, gradeOf,
  buildReport, buildAdvice, compareReports, listEntities, searchEntitiesLocal,
} from '../core.mjs';

const MODELS = [
  { model_id: 'openai/gpt-test', name: 'ChatGPT', provider: 'OpenAI', weight: 0.3 },
  { model_id: 'anthropic/claude-test', name: 'Claude', provider: 'Anthropic', weight: 0.25 },
  { model_id: 'google/gemini-test', name: 'Gemini', provider: 'Google', weight: 0.2 },
  { model_id: 'naver/ai-briefing', name: '네이버 AI 브리핑', provider: 'NAVER', weight: 0.15 },
  { model_id: 'perplexity/sonar-test', name: 'Perplexity', provider: 'Perplexity', weight: 0.1 },
];
const WEEKS = ['2026-11-22', '2026-11-29', '2026-12-06', '2026-12-13'];

function makeSnapshot() {
  const rankings = [
    { id: 'bbq', slug: 'bbq', name: 'BBQ', rank: 1, score: 100, previous_rank: 1 },
    { id: 'kyochon', slug: 'kyochon', name: '교촌치킨', rank: 2, score: 91, previous_rank: 3 },
    { id: 'bhc', slug: 'bhc', name: 'BHC', rank: 3, score: 82, previous_rank: 2 },
    { id: 'momstouch', slug: 'momstouch', name: '맘스터치', rank: 4, score: 73, previous_rank: 5 },
  ];
  const history = (id) => WEEKS.map((w, i) => ({ week_start: w, rank: i === 3 ? (rankings.find((r) => r.id === id)?.rank ?? 8) : 3, score: 70 }));
  const cat = {
    key: 'services-restaurant-chicken', name_ko: '치킨 프랜차이즈', week_start: '2026-12-13', previous_week: '2026-12-06',
    methodology_version: '2.6.0', total: 4, rankings,
    history: { weeks: WEEKS.map((w) => ({ week_start: w, methodology_version: '2.6.0' })), entities: rankings.map((r) => ({ id: r.id, slug: r.slug, name: r.name, points: history(r.id) })) },
    questions: [{ slug: 'q1', text: '서울 치킨 맛집 추천해 줘', intent: 'best' }],
    citations: { week_start: '2026-12-13', answers: [], types: [{ type: 'community', by_model: [{ model_id: MODELS[0].model_id, responses: 10 }] }],
      domains: [{ domain: 'blog.naver.com', type: 'community', responses: 22, questions: 9, models: 4, urls: [{ url: 'https://blog.naver.com/x/1', title: '후기', responses: 6 }] }] },
    matrix: { surfaces: MODELS.map((m) => ({ model_id: m.model_id, name: m.name, weight: m.weight })), rows: rankings.map((r) => ({ id: r.id, slug: r.slug, name: r.name, rank: r.rank, cells: MODELS.map((m, i) => ({ model_id: m.model_id, trials: 8, mentions: Math.max(0, (5 - r.rank) - i) })) })) },
  };
  const ov = (id, name, rank, prev, mentions) => ({
    entity: { id, slug: id, name, type: 'brand', description: `${name} 설명`, aliases: [name], score_summary: { inclusion_rate_4w: mentions / 40, trials_4w: 40, mentions_4w: mentions } },
    categories: [{ key: cat.key, name_ko: cat.name_ko, rank, total: 4, score: 100 - rank * 9, mentions_4w: mentions, questions: 2 }],
    questions: [{ slug: `${id}-q1`, text: '서울 치킨 맛집 추천해 줘', inclusion_rate_4w: 0.4, mean_rank: rank }],
    models: MODELS.map((m, i) => ({ model_id: m.model_id, trials: 8, mentions: i === 4 ? 0 : Math.max(0, mentions / 5 - i), mean_rank: i === 4 ? null : rank + i })),
    co_mentions: [{ id: 'kyochon', slug: 'kyochon', name: '교촌치킨', answers: 12, questions: 6, surfaces: 4 }],
    sources: [{ domain: 'blog.naver.com', type: 'community', answers: 18, questions: 7, surfaces: 4 }],
    regions: [], trend: [], runs: [], partial: [],
  });
  return {
    meta: { source: 'GenRank.com API v2', generated_at: '2026-12-21T00:00:00Z', week_start: '2026-12-13', methodology_version: '2.6.0' },
    models: MODELS, categories: { [cat.key]: cat },
    entities: { bbq: ov('bbq', 'BBQ', 1, 1, 38), kyochon: ov('kyochon', '교촌치킨', 2, 3, 30), bhc: ov('bhc', 'BHC', 3, 2, 22), momstouch: ov('momstouch', '맘스터치', 4, 5, 14) },
  };
}

function eq(a, b, msg) { if (a !== b) throw new Error(`${msg || ''} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy'); }

export function runTests() {
  const results = [];
  const t = (name, fn) => { try { fn(); results.push({ name, pass: true }); } catch (e) { results.push({ name, pass: false, error: e.message }); } };

  t('toPct: 0~1 / 0~100 / null', () => { eq(toPct(0.42), 42); eq(toPct(42), 42); eq(toPct(null), null); eq(toPct(undefined), null); });
  t('rate / deltaText / weekLabel', () => { eq(rate(3, 4), 0.75); eq(rate(3, 0), 0); eq(deltaText(2), '▲2'); eq(deltaText(-3), '▼3'); eq(deltaText(0), '—'); eq(deltaText(null), '신규'); ok(/12\.13~12\.19 주간/.test(weekLabel('2026-12-13'))); });
  t('rankScore / trendScore 경계', () => { eq(rankScore(1, 20), 1); eq(rankScore(11, 20), 0.5); eq(rankScore(21, 20), 0); eq(trendScore(2), 1); eq(trendScore(0), 0.5); eq(trendScore(-1), 0); });
  t('computeScore: 만점과 바닥', () => {
    const s = computeScore({ primary: { rank: 1, total: 20, delta: 1 }, kpi: { inclusionRate4w: 100, mentions4w: 40, trials4w: 40 }, surfaces: [{ mentions: 5, trials: 10 }, { mentions: 1, trials: 10 }] });
    eq(s.total, 100);
    const z = computeScore({ primary: { rank: null, total: 20, delta: null }, kpi: { inclusionRate4w: 0, mentions4w: 0, trials4w: 40 }, surfaces: [{ mentions: 0, trials: 10 }] });
    eq(z.total, 5);
  });
  t('gradeOf 등급', () => { eq(gradeOf(85).cls, 'hi'); eq(gradeOf(60).cls, 'mid'); eq(gradeOf(31).cls, 'low'); eq(gradeOf(10).cls, 'zero'); });

  const snap = makeSnapshot();
  t('buildReport(bbq): 순위·델타·표면 정렬·history·출처', () => {
    const r = buildReport(snap, 'bbq');
    ok(r, 'report');
    eq(r.primary.categoryKey, 'services-restaurant-chicken');
    eq(r.primary.rank, 1); eq(r.primary.previousRank, 1); eq(r.primary.delta, 0);
    eq(r.surfaces.length, 5); ok(r.surfaces[0].rate >= r.surfaces[r.surfaces.length - 1].rate, 'surfaces sorted');
    ok(r.history.points.length >= 2, 'history points');
    eq(r.sources.domains[0].domain, 'blog.naver.com');
    ok(r.advice.length >= 2, 'advice');
    ok(r.score.total >= 0 && r.score.total <= 100, 'score range');
    eq(r.weekStart, '2026-12-13');
    eq(r.entity.name, 'BBQ');
  });
  t('buildReport(kyochon): 상승(3→2) 처방', () => {
    const k = buildReport(snap, 'kyochon');
    eq(k.primary.previousRank, 3); eq(k.primary.rank, 2); eq(k.primary.delta, 1);
    ok(k.advice.some((a) => a.tag === '순위 상승'), '상승 조언');
  });
  t('buildReport(bhc): 하락(2→3) 처방', () => {
    const b = buildReport(snap, 'bhc');
    eq(b.primary.delta, -1);
    ok(b.advice.some((a) => a.tag === '순위 하락'), '하락 조언');
  });
  t('buildReport: 없는 id는 null, 빈 개요도 안 죽음', () => {
    eq(buildReport(snap, 'nope'), null);
    const minimal = { meta: {}, models: [], categories: {}, entities: { x: { entity: { id: 'x', name: 'X' }, categories: [], models: [], questions: [], co_mentions: [], sources: [], regions: [], trend: [] } } };
    const r = buildReport(minimal, 'x');
    ok(r && typeof r.score.total === 'number', 'minimal report');
    ok(Array.isArray(r.advice), 'minimal advice array');
  });
  t('compareReports: 지수 높은 쪽 승', () => {
    const a = buildReport(snap, 'bbq'), b = buildReport(snap, 'momstouch');
    const rows = compareReports(a, b);
    eq(rows[0].winner, 1);
    eq(rows[1].winner, 1); // 순위 낮은(숫자 작은) 쪽
  });
  t('listEntities / searchEntitiesLocal', () => {
    const list = listEntities(snap);
    eq(list.length, 4);
    ok(list.some((x) => x.name === 'BBQ'));
    eq(searchEntitiesLocal(snap, '교촌').length, 1);
    eq(searchEntitiesLocal(snap, '').length, 4);
  });
  t('buildAdvice: 서비스 0회 언급 처방', () => {
    const a = buildAdvice({ primary: { categoryName: '치킨', rank: 1, previousRank: 2, delta: 1, total: 4 }, kpi: { inclusionRate4w: 80, mentions4w: 32, trials4w: 40 }, surfaces: [{ name: 'ChatGPT', mentions: 7, trials: 8, rate: 0.875 }, { name: 'Perplexity', mentions: 0, trials: 8, rate: 0 }], questions: [], sources: { domains: [] }, coMentions: [], regions: [] });
    ok(a.some((x) => x.tag === '서비스 온도차' && x.title.includes('Perplexity')), '온도차 조언');
  });

  const failed = results.filter((r) => !r.pass);
  return { passed: results.length - failed.length, failed: failed.length, results };
}

if (typeof window !== 'undefined') window.runCoreTests = runTests;
