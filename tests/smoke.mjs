import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const statsSource=fs.readFileSync(new URL('../stats.js',import.meta.url),'utf8');
const sw=fs.readFileSync(new URL('../sw.js',import.meta.url),'utf8');
const manifest=JSON.parse(fs.readFileSync(new URL('../manifest.webmanifest',import.meta.url),'utf8'));

// Inline application code must at least compile in a modern browser runtime.
const inlineScripts=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(m=>m[1]).filter(Boolean);
assert.equal(inlineScripts.length,1,'expected one inline application script');
new Function(inlineScripts[0]);
new Function(sw);

// Load the isolated snapshot without a DOM and validate every metric.
const context={window:{}};
vm.runInNewContext(statsSource,context,{filename:'stats.js'});
const meta=context.window.WR_STATS_META;
const stats=context.window.WR_ROLE_STATS;
const prevStats=context.window.WR_ROLE_STATS_PREV;
const rows=Object.values(stats).flatMap(roles=>Object.entries(roles));
const ROLES=['top','jug','mid','adc','sup'];
const isDate=s=>/^\d{4}-\d{2}-\d{2}$/.test(s||'');
// stats.js is regenerated daily by scripts/fetch-stats.mjs, so assert invariants
// and internal consistency rather than any particular patch's numbers.
assert.match(meta.patch,/^\d+\.\d+[a-z]?$/,'unexpected patch format');
assert.ok(isDate(meta.capturedAt),'capturedAt must be YYYY-MM-DD');
assert.equal(meta.source,'https://www.wildriftfire.com/stats');
assert.equal(meta.region,'CN');
assert.equal(Object.keys(stats).length,meta.champions,'champion count out of sync with meta');
assert.equal(rows.length,meta.rows,'row count out of sync with meta');
assert.ok(rows.length>=120,`suspiciously few role rows: ${rows.length}`);
assert.ok(Object.keys(prevStats).length>0,'trend baseline is empty');
assert.ok(isDate(meta.prevCapturedAt),'prevCapturedAt must be YYYY-MM-DD');
assert.ok(meta.prevCapturedAt<meta.capturedAt,'trend baseline must predate the snapshot');
const allRows=rows.concat(Object.values(prevStats).flatMap(roles=>Object.entries(roles)));
for(const [role,s] of allRows){
  assert.ok(ROLES.includes(role),`invalid role ${role}`);
  for(const metric of ['win','pick','ban'])
    assert.ok(Number.isFinite(s[metric])&&s[metric]>=0&&s[metric]<=100,`invalid ${metric} rate`);
}
// Win rates should straddle 50% — a one-sided table means the parse grabbed the wrong column.
assert.ok(rows.some(([,s])=>s.win>50)&&rows.some(([,s])=>s.win<50),'win rates are one-sided');
// Trend deltas must be computable for champions present in both snapshots.
let overlap=0;
for(const [name,roles] of Object.entries(stats))
  for(const role of Object.keys(roles))
    if(prevStats[name]&&prevStats[name][role]){
      overlap++;
      assert.ok(Number.isFinite(prevStats[name][role].win),`bad prev row ${name}/${role}`);
    }
assert.ok(overlap>=100,`too little trend overlap: ${overlap}`);

// The runtime payload must stay in step with the bundled fallback.
const latest=JSON.parse(fs.readFileSync(new URL('../data/latest.json',import.meta.url),'utf8'));
assert.equal(latest.patch,meta.patch);
assert.equal(latest.updated,meta.capturedAt);
assert.ok(latest.brackets&&latest.brackets.diamond,'latest.json missing the diamond bracket');
for(const [key,b] of Object.entries(latest.brackets)){
  assert.ok(b.stats&&Object.keys(b.stats).length,`bracket ${key} has no stats`);
  assert.equal(Object.values(b.stats).flatMap(r=>Object.keys(r)).length,b.rows,`bracket ${key} row count`);
  for(const roles of Object.values(b.stats))
    for(const role of Object.keys(roles))assert.ok(ROLES.includes(role),`bracket ${key} invalid role ${role}`);
}
assert.equal(
  Object.values(latest.brackets.diamond.stats).flatMap(r=>Object.keys(r)).length,
  rows.length,'bundled snapshot and latest.json disagree on Diamond+ rows');

// Evaluate the champion table, check stable identifiers and snapshot coverage.
const cStart=html.indexOf('const C=')+'const C='.length;
const cEnd=html.indexOf('\n];',cStart)+3;
assert.ok(cStart>0&&cEnd>cStart,'champion database block not found');
const champions=Function(`return ${html.slice(cStart,cEnd)}`)();
assert.equal(champions.length,144);   // [v16] 7.3 흐웨이·사일러스·렉사이 추가
const names=champions.map(row=>row[1]);
assert.equal(new Set(names).size,names.length,'duplicate champion name');
for(const name of Object.keys(stats))assert.ok(names.includes(name),`stats champion missing from DB: ${name}`);
const stableId=name=>{let h=0x811c9dc5;for(let i=0;i<name.length;i++){h^=name.charCodeAt(i);h=Math.imul(h,0x01000193);}return (h>>>0)||1;};
assert.equal(new Set(names.map(stableId)).size,names.length,'stable champion ID collision');

// Static app-shell integrity.
const ids=[...html.matchAll(/\sid="([^"]+)"/g)].map(m=>m[1]).filter(id=>!id.includes('$'));
assert.equal(new Set(ids).size,ids.length,'duplicate static HTML id');
assert.ok(!/user-scalable\s*=\s*no|maximum-scale\s*=\s*1/i.test(html),'viewport disables zoom');
assert.ok(html.includes('aria-live="polite"'));
assert.ok(html.includes("const APP_VERSION='24.4.0'"));
assert.ok(html.includes('function reliabilityOf(pick)'));
assert.ok(html.includes('function trendOf(c'));
assert.ok(html.includes('async function refreshStats()'),'runtime stat refresh missing');
assert.ok(html.includes("const DATA_ENDPOINT="),'data endpoint missing');
assert.ok(html.includes('id="decisionSummary"'));
assert.ok(html.includes('상대 칩 이름 탭'),'laner-mark hint missing');
assert.ok(html.includes('function banSuggestions()'),'ban advice engine missing');
assert.ok(html.includes('id="banAdvice"'),'ban advice container missing');
assert.ok(html.includes('id="bracketSel"'),'bracket selector missing');
assert.ok(html.includes("wr_bracket"),'bracket persistence missing');
assert.ok(html.includes('payload.prev.brackets[key]')&&!html.includes('payload.prev.brackets.diamond'),
  'trend baseline must be same-bracket only');
// v5.2 리뷰에서 확정된 결함의 회귀 가드
assert.ok(html.includes('function sanitizeStatsPayload('),'remote payload sanitizer missing');
assert.ok(html.includes('[hidden]{display:none!important}'),'[hidden] must beat author display:flex');
assert.ok(html.includes('mainIds.has(c.id)'),'ban advice must not suggest banning own mains');
assert.ok(!/bsel\.innerHTML/.test(html),'bracket selector must be DOM-built, not innerHTML');
assert.ok(html.includes('data-banid'),'ban advice focus restoration missing');
assert.ok(html.includes('class="chip.marked') || /chip\.marked|chip'\+\(marked/.test(html),'marked chip state missing');
assert.ok(sw.includes("pathname.includes('/data/')"),'service worker must bypass cache for stat data');
assert.equal(manifest.id,'./index.html');
assert.ok(manifest.display_override.includes('standalone'));
for(const asset of ['./index.html','./stats.js','./manifest.webmanifest','./icon.svg'])assert.ok(sw.includes(`'${asset}'`),`service worker missing ${asset}`);

// [v7] 개인 성과 학습 — 승패 단독 학습으로 되돌아가지 않도록 고정.
assert.ok(html.includes('const PERF='),'performance grade table missing');
assert.ok(html.includes('function perfValue('),'performance value fn missing');
assert.ok(/svp:\{[^}]*v:0\.\d+/.test(html),'SVP grade missing');
assert.ok(html.includes('function playCount('),'play count fn missing');
assert.ok(html.includes('id="perfBtns"'),'performance buttons missing');
assert.ok(html.includes('function parseKDA('),'KDA parser missing');
assert.ok(html.includes('const SCHEMA_VERSION=5'),'schema must be bumped for perf/kda');
// 메타 모드가 숙련을 완전히 0으로 만들면 매판 새 챔을 추천하게 된다(챔 churn 회귀).
assert.ok(!/recMode==='meta'\)\s*\?\s*0\s*:/.test(html),'meta mode must not zero out mastery weight');
assert.ok(/recMode==='meta'\)\s*\?\s*W\.comfort\*/.test(html),'meta mode comfort floor missing');
// [v8] 숙련도는 실측이 주도한다 — 수동 설정은 사전값일 뿐.
assert.ok(html.includes('function effectiveComfort('),'measured/manual comfort blend missing');
assert.ok(html.includes('function kdaValue('),'KDA signal missing');
assert.ok(/perfValue\(m\)\{[\s\S]{0,400}kdaValue/.test(html),'perfValue must use KDA');
/* 승리는 성과가 나빠도 깎이면 안 되고(하한 보장), 패배는 성과가 좋으면 올라가야 한다.
   문자열 매칭 대신 perfValue를 실제로 실행해서 확인한다 — v9.1까지는 정규식이
   통과하는데도 이긴 판의 '잘함'이 아무 효과가 없었다(하한이 상한 노릇을 했다). */
{
  const pvSrc=html.match(/function perfValue\(m\)\{[\s\S]*?\n\}/);
  assert.ok(pvSrc,'perfValue block not extractable');
  const perfSrc=html.match(/const PERF=\{[\s\S]*?\n\};/);
  const kdaSrc=html.match(/function kdaValue\(k\)\{[\s\S]*?\n\}/);
  const perfValue=Function('clamp',
    `${perfSrc[0]}\n${kdaSrc[0]}\n${pvSrc[0]}\nreturn perfValue;`)((v,a,b)=>Math.max(a,Math.min(b,v)));
  const plainWin=perfValue({won:true}), plainLoss=perfValue({won:false});
  assert.ok(plainWin>plainLoss,'a win must outrank a loss');
  for(const g of ['mvp','svp','good','ok','bad']){
    assert.ok(perfValue({won:true,perf:g})>=plainWin-1e-9,
      `grading a win as ${g} must never drop below a plain win`);
    assert.ok(perfValue({won:false,perf:g})<=perfValue({won:false,perf:'mvp'})+1e-9,
      `loss grade ${g} must not exceed the best grade`);
  }
  // 이긴 판에서도 '잘함' 이상은 반드시 점수를 올려야 한다 — 무효 입력 회귀 방지.
  for(const g of ['good','svp','mvp'])
    assert.ok(perfValue({won:true,perf:g})>plainWin+1e-6,
      `grading a win as ${g} must actually raise the score (it was a no-op through v9.1)`);
  // '보통'과 '부진'은 이긴 판을 깎지도 올리지도 않는다.
  for(const g of ['ok','bad'])
    assert.ok(Math.abs(perfValue({won:true,perf:g})-plainWin)<1e-9,
      `grading a win as ${g} must leave it unchanged`);
  // 진 판은 성과 등급이 단조롭게 반영돼야 한다.
  const losses=['bad','ok','good','svp','mvp'].map(g=>perfValue({won:false,perf:g}));
  for(let i=1;i<losses.length;i++)
    assert.ok(losses[i]>losses[i-1],'loss grades must be strictly ordered');
  assert.ok(losses[0]<plainLoss&&losses[2]>plainLoss,
    'a graded loss must move above/below an ungraded one');
}
// [v8.1] 라인전 사거리 — 와일드리프트는 라인전 비중이 커서 같은 원거리끼리도 갈린다.
assert.ok(html.includes('const REACH='),'reach table missing');
assert.ok(html.includes('function reachOf('),'reachOf missing');
assert.ok(/'Orianna':2/.test(html)&&/'Kennen':0/.test(html),'key reach entries missing');
/* [v24.1] 사거리·클래스·특성으로 라인 상성을 '추정'해 점수에 넣던 항목은 뺐다 — 전문가 카운터 420쌍에서 52% 적중. */
assert.ok(!html.includes('사거리 열세로 견제 손해')&&!html.includes('자료 없이 추정')&&!/mxAdv\(cand\.cls,laner\.cls\)/.test(html),'v24.1: the trait-based lane estimate must stay out of score()');
const reachSrc=html.match(/const REACH=\{[\s\S]*?\n\};/);
assert.ok(reachSrc,'REACH block not parseable');
const reach=Function(`return ${reachSrc[0].replace('const REACH=','').replace(/;$/,'')}`)();
for(const n of Object.keys(reach))assert.ok(names.includes(n),`REACH champion not in roster: ${n}`);
for(const v of Object.values(reach))assert.ok([0,1,2].includes(v),'reach tier must be 0/1/2');
// [v8.1] 팀 문제로 진 판은 챔피언 평가에서 중립 처리한다.
assert.ok(html.includes('function isUncontrolled('),'team-issue predicate missing');
assert.ok(html.includes('id="teamIssueBtn"'),'team-issue button missing');
assert.ok(/isUncontrolled\(m\)&&!m\.won/.test(html),'only losses may be neutralised');
assert.ok(html.includes('teamIssue'),'teamIssue must persist on records');
// [v8.2] 목표 설정 — '전 포지션 숙련'이면 라인을 버리라는 조언을 하지 않는다.
assert.ok(html.includes("next.goal='allround'"),'goal setting missing');
assert.ok(html.includes('function setGoal('),'goal toggle missing');
assert.ok(html.includes('다른 라인보다 확실히 낮습니다'),'allround advice missing');
// [v24] 라인 차이가 유의해도 '챔 문제'라는 원인은 그 비교에서 나오지 않는다.
assert.ok(!html.includes('라인이 아니라 챔 문제입니다'),'v24: lane gap must not be reported as a champion cause');
assert.ok(html.includes('에 챔이 흩어져 있습니다'),'lane-scatter fact missing');
// [v24] '주력을 좁히면 숙련이 쌓인다'는 4판째 이상 vs 2~3판째가 유의하게 위일 때만 말한다.
assert.ok(!/숙련이 (빨리 )?쌓입니다/.test(html),'v24: concentration advice must be gated on the measured experience gain');
assert.ok(html.includes('const topP=')&&html.includes('const subP='),'Korean particle helpers missing');
assert.ok(!/\$\{LANEKR\[[^\]]+\]\}(는|가) /.test(html),'hardcoded Korean particle after lane name');
// [v8.3] 전술 브리핑 — 가이드 원문 요약을 앱에서 보여준다.
assert.ok(html.includes('function tacticsPanel('),'tactics panel missing');
assert.ok(html.includes('async function loadGuides()'),'guide loader missing');
assert.ok(html.includes('function situationalTips('),'situational tips missing');
assert.ok(html.includes('GUIDE_BASE'),'guide link base missing');
// slug는 URL에 들어가므로 정제되어야 한다.
assert.ok(/\/\^\[a-z0-9-\]\{2,40\}\$\//.test(html),'guide slug must be validated');
const guides=JSON.parse(fs.readFileSync(new URL('../data/guides.json',import.meta.url),'utf8'));
assert.ok(guides.champions&&Object.keys(guides.champions).length>=100,'guides.json too small');
for(const [name,g] of Object.entries(guides.champions)){
  assert.ok(names.includes(name),`guide champion not in roster: ${name}`);
  assert.match(g.slug,/^[a-z0-9-]{2,40}$/,`bad guide slug: ${name}`);
  for(const rel of [].concat(g.counteredBy||[],g.synergy||[]))
    assert.match(rel.slug,/^[a-z0-9-]{2,40}$/,`bad related slug in ${name}`);
}
assert.ok(sw.includes("'./data/guides.json'"),'guides must be precached for offline');
// [v8.4] 가이드가 명시한 상성이 클래스 추정보다 우선한다.
assert.ok(html.includes('function guideMatchup('),'guide matchup missing');
assert.ok(html.includes('가이드 상성'),'guide matchup note missing');
// 가이드 카운터 데이터가 실제로 로스터 챔피언을 가리켜야 쓸모가 있다.
const slugToName={};
for(const [n,g] of Object.entries(guides.champions))slugToName[g.slug]=n;
let resolvable=0,total=0;
for(const g of Object.values(guides.champions))
  for(const rel of (g.counteredBy||[])){total++;if(slugToName[rel.slug])resolvable++;}
assert.ok(total>=200,`too few counter relations: ${total}`);
assert.ok(resolvable/total>=0.9,`counter slugs mostly unresolvable: ${resolvable}/${total}`);
// 수동 comfort가 실측을 덮어쓰는 옛 구조로 되돌아가면 안 된다.
assert.ok(!/const comfort = manualC \|\| autoC/.test(html),'manual comfort must not override measured');
assert.ok(/effectiveComfort\(cand\.id,state\.lane\)/.test(html),'score() must use lane-aware effectiveComfort');
/* [v24] 첫 픽 감점은 고정값이고, 내 첫 픽 손해가 유의할 때만 켠다. 탐색 부하(동시에 벌인 새 챔 수)로
   키우던 v9.1~v23 식은 398판에서 첫 픽 승률을 가르지 못해(42% vs 38%, p=0.76) 뺐다. */
assert.ok(/const FIRST_PICK_PENALTY=6;/.test(html),'v24: flat first-pick penalty (the old cap, not re-tuned)');
assert.ok(!/explorationLoad|FIRST_PICK_MAX_PENALTY/.test(html),'v24: the unmeasured exploration-load scaling must be gone');
assert.ok(/const familiarity = \(firstPick&&firstPickGateOn\(\)\) \? -FIRST_PICK_PENALTY/.test(html),
  'v24: the penalty must be gated on the measured first-pick fact');
assert.ok(!/한 번에 하나씩/.test(html),'v24: "one new champion at a time" was never measured');
assert.ok(html.includes('bd-first'),'first-pick badge should remain informational');
// 자동 백업 실패 원인을 구분해야 사용자가 빠져나올 수 있다.
assert.ok(html.includes('autoBackupError'),'auto-backup error cause missing');
assert.ok(html.includes("NotFoundError"),'file-missing case must be distinguished');
assert.ok(/resumeAutoBackup\(\)\{[\s\S]{0,500}enableAutoBackup\(\)/.test(html),
  'failed reconnect must offer picking a new file');
// 분석 탭 — 소표본 오진을 막는 유의성 판정이 핵심이므로 고정한다.
assert.ok(html.includes('function analysisModel()'),'analysis model missing');
assert.ok(html.includes('function renderAnalysis()'),'analysis renderer missing');
assert.ok(html.includes('function binomAtMost('),'significance test missing');
assert.ok(html.includes('id="tabAna"')&&html.includes('id="tabRec"'),'log tabs missing');
assert.ok(html.includes('MIN_BUCKET'),'small-sample gating missing');
assert.ok(!/expRows|staleBox|seenN/.test(html),'dead analysis code left in records tab');
// 자동 백업 — 전적이 기기에 갇히지 않도록 하는 경로
assert.ok(html.includes('async function autoBackupWrite('),'auto-backup writer missing');
assert.ok(html.includes('showSaveFilePicker'),'file handle picker missing');
assert.ok(html.includes('async function restoreAutoBackup('),'auto-backup handle restore missing');
assert.ok(html.includes('function backupPayload()'),'shared backup payload missing');
assert.ok(html.includes('async function copyBackup()'),'clipboard fallback missing');
assert.ok(/saveMatches\(\)\{[\s\S]{0,1200}autoBackupWrite/.test(html),'saveMatches must sync auto-backup');
/* 데이터 보호 — 과거 전적이 조용히 사라지는 경로를 막는 가드.
   각 항목은 실제로 존재했던 손실 경로에 대응한다. */
assert.ok(html.includes('function mergeMatches('),'match merge missing');
// 복원이 통째로 덮어쓰면 그 뒤에 쌓인 판이 전부 사라진다.
assert.ok(!/matches=d\.matches\.map\(migrateMatch\)/.test(html),'import must merge, not replace');
assert.ok(/const \{merged,added\}=mergeMatches\(matches,incoming\)/.test(html),'import must use merge');
// 챔피언 ID를 못 찾아도 판을 버리지 않는다.
assert.ok(/out\.pickRaw=raw;/.test(html),'unresolved picks must be preserved');  // [v20] 실행 검사는 v20 블록
assert.ok(!/const pick=toStableId\(m\.pick\);\s*if\(pick==null\)return null;/.test(html),
  'migrateMatch must not drop matches with unknown champions');
// 파괴적 작업 전 스냅샷 + 되돌리기
assert.ok(html.includes('async function snapshotBeforeDestructive('),'destructive snapshot missing');
assert.ok(html.includes('async function rollbackRestore('),'rollback missing');
assert.ok(/clearMatches\(\)\{[\s\S]{0,600}snapshotBeforeDestructive/.test(html),'clear must snapshot first');
// 저장 실패를 조용히 삼키면 안 된다.
assert.ok(html.includes('saveFailed=true'),'save failure must be surfaced');
assert.ok(html.includes('id="storageWarn"'),'storage warning banner missing');
// 시드는 병합만 한다.
assert.ok(/seedHistoryIfEmpty\(\)\{[\s\S]{0,900}mergeMatches/.test(html),'seed must merge, not overwrite');

// [v6] 상성 엔진 — 기동 메이지(아리류)의 암살자 역카운터 회귀 방지.
assert.ok(/'Ahri':\{[^}]*mob:2/.test(html),'Ahri mobility kit missing');
const pairSrc=html.match(/const PAIR=\{[\s\S]*?\n\};/);
assert.ok(pairSrc,'PAIR table missing');
const pair=Function(`return ${pairSrc[0].replace('const PAIR=','').replace(/;$/,'')}`)();
assert.ok((pair.Ahri||{}).Talon>=4,'Ahri>Talon famous matchup missing');
// PAIR의 모든 키·상대가 실제 로스터에 존재해야 함 (오타·삭제 챔 방지).
for(const [a,opps] of Object.entries(pair)){
  assert.ok(names.includes(a),`PAIR key not in roster: ${a}`);
  for(const b of Object.keys(opps))assert.ok(names.includes(b),`PAIR opponent not in roster: ${a}>${b}`);
}
// [v24.1] '상대 기동성에 접근 무효' 등 특성 기반 라인 추정 문구는 추정 제거와 함께 사라졌다.

/* [v9] 적 라인 배정 엔진.
   실사용 150판에서 적을 입력한 146판 중 42판은 라인 상대를 못 찾아 상성 축이
   죽었고, 21판은 폴백이 엉뚱한 챔을 상대로 세웠다. 한 명씩 찾는 방식으로
   되돌아가지 않도록 고정하고, 배정 자체를 실제로 실행해 검증한다. */
assert.ok(html.includes('function assignEnemyLanes('),'enemy lane assignment missing');
assert.ok(html.includes('function laneOpponent('),'lane opponent resolver missing');
assert.ok(html.includes('function laneFitConfidence('),'assignment confidence missing');
assert.ok(/const asg=currentAssign\(\)/.test(html),'score() must use the shared assignment');
assert.ok(!/find\(c=>c && primeLaneOf\(c\)===state\.lane\)/.test(html),
  'per-champion laner fallback must not come back');
assert.ok(/counter\+=Math\.round\(laneSum\*lanerConf\*laneMatchupScale\(state\.lane\)\)/.test(html),
  'lane matchup must be damped by assignment confidence and lane type');
assert.ok(/counter=clamp\(counter,-22,22\)/.test(html),'team-level counter must be capped');

// 배정 엔진을 실제로 실행한다 (DOM 없이 필요한 것만 주입).
{
  const dbSrc=html.slice(html.indexOf("const T={S:'S'"),html.indexOf('const LANES=['));
  const {byId,byEn}=Function(dbSrc+'\nreturn {byId,byEn};')();
  const asgSrc=html.slice(html.indexOf('const ASSIGN_LANES='),html.indexOf('/* 배정은 드래프트가 바뀔 때만'));
  assert.ok(asgSrc.includes('function assignEnemyLanes('),'assignment block not extractable');
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const statOf=(c,lane)=>(stats[c.en]&&stats[c.en][lane])||null;
  const {assignEnemyLanes,laneOpponent,laneFit}=
    Function('byId','clamp','statOf',asgSrc+'\nreturn {assignEnemyLanes,laneOpponent,laneFit};')(byId,clamp,statOf);
  const ids=(...en)=>en.map(n=>byEn[n].id);

  // 정석 조합 5명은 각자 제자리에 가야 한다.
  const team=ids('Lee Sin','Ahri','Darius','Jinx','Thresh');
  const full=assignEnemyLanes(team,'mid',null);
  const at=l=>full.byLane[l]&&full.byLane[l].en;
  assert.equal(at('jug'),'Lee Sin','jungler misassigned');
  assert.equal(at('mid'),'Ahri','mid laner misassigned');
  assert.equal(at('top'),'Darius','top laner misassigned');
  assert.equal(at('adc'),'Jinx','adc misassigned');
  assert.equal(at('sup'),'Thresh','support misassigned');
  assert.equal(laneOpponent(full,'mid').conf,1,'a clean assignment must be fully trusted');

  /* 다리우스는 탑·정글 둘 다 가능하다. 탑이 비어 있으면 탑으로 가야 하고,
     그때 정글을 묻는다면 '겸업 추정'으로만 답해야 한다 — 예전 폴백은 이걸
     구분하지 않고 정글 상대로 확정해버렸다. */
  const two=assignEnemyLanes(ids('Corki','Darius'),'jug',null);
  assert.equal(two.byLane.top&&two.byLane.top.en,'Darius','flex pick must take its main lane');
  const jugOpp=laneOpponent(two,'jug');
  assert.ok(jugOpp.alt&&jugOpp.conf>0&&jugOpp.conf<1,'off-lane guess must be flagged and discounted');

  // 그 라인에 설 수 있는 적이 아예 없으면 상대를 지어내지 않는다.
  const none=laneOpponent(assignEnemyLanes(ids('Malphite','Lee Sin'),'adc',null),'adc');
  assert.equal(none.c,null,'must not invent a laner when no candidate exists');
  assert.equal(none.conf,0,'unknown laner must carry zero confidence');

  // 🎯 지정은 배정을 이긴다.
  const pinned=assignEnemyLanes(team,'mid',byEn['Thresh'].id);
  assert.equal(pinned.byLane.mid.en,'Thresh','explicit lane mark must win');
  assert.equal(laneOpponent(pinned,'mid').conf,1,'explicit mark must be fully trusted');

  // 적합도는 실제 역할 통계를 따라야 한다(추측 금지).
  assert.ok(laneFit(byEn['Thresh'],'sup')>laneFit(byEn['Thresh'],'top'),'laneFit must follow role stats');
  assert.equal(laneFit(byEn['Thresh'],'adc'),0,'laneFit must be zero for impossible lanes');
}

/* [v9] 숙련도는 판이 쌓이면 수동 사전값을 완전히 버린다.
   실측: 15판 33%인 챔이 수동 70에 끌려 적용 53(중립 위)에 머물렀다. */
assert.ok(/const spread=60\+40\*Math\.min\(1,f\.n\/15\)/.test(html),'comfort spread must scale with sample size');
assert.ok(/const outcome=m\.won\?0\.74:0\.26/.test(html),'win/loss spread must stay wide enough to learn from');

/* [v9] 성과 입력은 기록 '이후'에 묻는다. 사전 선택 방식으로 되돌아가면
   실사용에서 그랬듯 등급 입력률이 28%로 주저앉는다. */
assert.ok(html.includes('function openPerfRow('),'post-log grading row missing');
assert.ok(html.includes('function patchGraded('),'in-place record patching missing');
assert.ok(/openPerfRow\(matches\.length-1\)/.test(html),'logMatch must open grading for the new record');
assert.ok(!/let pendingPerf/.test(html),'pre-log pending grade must be gone');
assert.ok(/id="perfRow"[^>]*hidden/.test(html),'grading row must start hidden');
assert.ok(html.includes('.perfrow[hidden]{display:none}'),'hidden grading row must actually hide');

/* [v9.1] 개인 실적이 메타를 이길 수 있어야 한다.
   v9까지는 숙련 값에 불확실성이 두 번 걸려(사전분포 + shrink) 실질 폭이 43~63인데
   메타 축은 28~84였고, 그래서 0승 5패인 챔이 원딜 1순위였다. */
assert.ok(!/\(posterior-\.5\)\*spread\*shrink/.test(html),'comfort must not double-shrink');
assert.ok(/\(posterior-\.5\)\*spread,25,78/.test(html),'comfort spread must reach the axis edges');
assert.ok(/const evidence=Math\.min\(1,\(cInfo\.games\|\|0\)\/10\)/.test(html),'comfort weight must scale with evidence');
assert.ok(/W\.comfort\*\(0\.35\+0\.5\*evidence\)/.test(html),'meta mode must widen comfort weight as evidence accrues');
assert.ok(/const shrink=clamp\(f\.n\/4,0,1\)/.test(html),'manual prior must hand over by 4 games');
// 라인별 실적 분리 — 케넨 미드 25% / 탑 43%처럼 갈리는 걸 뭉뚱그리면 안 된다.
assert.ok(/function famComfort\(id,lane\)/.test(html),'comfort must be lane-aware');
assert.ok(/const L=lane&&f\.lane\[lane\]/.test(html),'lane-specific record lookup missing');
assert.ok(/f\.lane\[m\.lane\]/.test(html),'computeFam must accumulate per-lane records');

// [v9] 엔진 자기 교정 리포트 — 점수가 승률과 어긋나면 숨기지 않고 말한다.
assert.ok(html.includes('추천 점수 → 실제 승률'),'engine calibration card missing');
assert.ok(html.includes('내 라인 상대를 알고 있었나'),'laner coverage card missing');
assert.ok(html.includes('out.calib='),'calibration model missing');
assert.ok(/out\.opp=oppB/.test(html),'laner coverage model missing');

/* ============ [v10] 엔진 자기 검증 ============
   v9의 성적표는 판마다 저장해둔 scoreSnapshot을 채점했다 — 그 값은 그 판을
   기록할 당시 엔진이 남긴 것이라, 실사용 111판에 일곱 개 엔진 버전이 섞여 있었다.
   저장값으로 되돌아가면 성적표가 다시 박물관을 채점하게 되므로 고정한다. */
assert.ok(html.includes('function replayPass('),'engine replay missing');
assert.ok(html.includes('function engineReplay('),'trusted replay entry missing');
assert.ok(/const rep=engineReplay\(\)/.test(html),'calibration must score the current engine');
assert.ok(!/const scored=M\.filter\(m=>m\.scoreSnapshot/.test(html),
  'calibration must not grade stored snapshots from older engines');
assert.ok(html.includes('function foldMatch('),'shared fam accumulator missing');
assert.ok(/matches\.forEach\(m=>foldMatch\(famMap,m\)\)/.test(html),
  'computeFam and the replay must share one accumulator');
// 채점은 그 판 직전까지의 전적만 봐야 한다. 전체 전적으로 채점하면 결과를 미리 아는 셈이다.
assert.ok(/famMap=acc;/.test(html)&&/foldMatch\(acc,m\)/.test(html),'replay must be prequential');  // [v20] 순서는 v20 블록이 실제로 돌려 본다
assert.ok(html.includes('function rankAgreement('),'axis rank agreement missing');
assert.ok(html.includes('function axisReport('),'axis report missing');
assert.ok(html.includes('function axisTrust('),'axis trust missing');
assert.ok(html.includes('축별 성적표'),'axis report card missing');
assert.ok(html.includes('function setAutoAxis('),'auto-axis toggle missing');
assert.ok(/next\.autoAxis=next\.autoAxis!==false/.test(html),'auto-axis must default on');
// 축 보정은 반드시 세 가중치 전부에 걸려야 한다(하나라도 빠지면 축끼리 눈금이 어긋난다).
for(const [k,re] of [['comfort',/\*TR\.comfort/],['tier',/const tierW=W\.tier\*TR\.tier/],
  ['team',/W\.team\*TR\.team/],['counter',/W\.counter\*TR\.counter/]])
  assert.ok(re.test(html),`axis trust not applied to ${k}`);

/* 축 보정 산식을 실제로 실행해서 경계를 확인한다. 문자열 매칭만으로는
   "보정이 걸려 있으나 언제나 1"인 상태를 잡을 수 없다(v9.2의 교훈).
   [v11] 불확실성 처리가 핵심이므로 완전 분리(SE=0) 대신 노이즈 섞인 데이터로 검증한다. */
{
  const src=html.slice(html.indexOf('const AXES=['),html.indexOf('let _axisNeutral='))
    +html.slice(html.indexOf('/* 순위 일치도(AUC)'),html.indexOf('/* score()가 쓰는 축별 발언권 배수'));
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  /* 관측 AUC 는 n 과 무관하게 일정하고 표본만 늘어나는 가짜 리플레이.
     10판 중 1판만 방향이 뒤집히므로 counter 는 확실히 0.5 아래, comfort 는 위. */
  const mkRows=n=>Array.from({length:n},(_,i)=>{
    const won=i%2===0, flip=(i%10===0);
    const good=(won!==flip)?60:40;
    return {won, base:good, tier:50, team:good, counter:100-good, hasAlly:true, hasEnemy:true};
  });
  const load=rows=>Function('clamp','replayPass',
    src+'\nreturn {rankAgreement,rankAgreementSE,shrinkAgreement,axisReport,AXIS_MIN_GAMES,AXIS_PRIOR_SD};')(clamp,()=>rows);
  const L=load(mkRows(200));
  const {rankAgreement,rankAgreementSE,shrinkAgreement,AXIS_MIN_GAMES,AXIS_PRIOR_SD}=L;

  assert.ok(AXIS_PRIOR_SD>0&&AXIS_PRIOR_SD<0.5,'axis prior SD must be a plausible spread');
  assert.equal(rankAgreement(mkRows(60).map(r=>({won:r.won,v:r.won?1:0})),'v'),1,'perfect axis must score 1');
  assert.equal(rankAgreement(mkRows(60).map(r=>({won:r.won,v:r.won?0:1})),'v'),0,'inverted axis must score 0');
  assert.equal(rankAgreement([],'v'),null,'must abstain without both outcomes');

  // 표준오차: 완전 분리면 0, 섞이면 양수, 표본이 커지면 작아진다.
  assert.equal(rankAgreementSE(1,50,50),0,'perfect separation has no sampling error');
  const seSmall=rankAgreementSE(0.6,20,20), seBig=rankAgreementSE(0.6,200,200);
  assert.ok(seSmall>0&&seBig>0,'mixed outcomes must carry sampling error');
  assert.ok(seBig<seSmall,'standard error must shrink as the sample grows');
  assert.equal(rankAgreementSE(0.6,0,10),null,'SE undefined without both outcomes');

  /* 축소: 오차가 크면 0.5 로 당겨지고, 오차가 작아지면 관측값을 그대로 믿는다.
     이게 v11 의 핵심 — v10 은 오차와 무관하게 점 추정을 그대로 썼다. */
  const noisy=shrinkAgreement(0.40,0.10), sharp=shrinkAgreement(0.40,0.005);
  assert.ok(Math.abs(noisy-0.5)<Math.abs(sharp-0.5),'a noisy estimate must be pulled toward 0.5');
  assert.ok(noisy>0.40&&noisy<0.5,'shrunk value must sit between the estimate and 0.5');
  assert.ok(Math.abs(sharp-0.40)<0.01,'a precise estimate must survive nearly intact');
  assert.equal(shrinkAgreement(null,0.05),null,'no estimate, no shrinkage');

  // 같은 관측 AUC 라도 표본이 크면 보정이 강해져야 한다.
  const small=Object.fromEntries(load(mkRows(40)).axisReport().map(a=>[a.k,a]));
  const big=Object.fromEntries(load(mkRows(400)).axisReport().map(a=>[a.k,a]));
  assert.ok(Math.abs(small.counter.auc-big.counter.auc)<0.02,'fixture must hold AUC steady across sizes');
  assert.ok(big.counter.trust<small.counter.trust,'more evidence must yield a stronger correction');
  assert.ok(big.counter.trust>=0.5&&big.comfort.trust<=1.15,'axis trust must stay inside its bounds');
  assert.ok(big.comfort.trust>1&&big.counter.trust<1,'a clearly split axis must move in the right direction');
  assert.equal(big.tier.trust,1,'an axis that tracks nothing must keep its configured weight');

  // 신뢰구간과 '단정 가능' 판정
  for(const a of Object.values(big)){
    assert.ok(a.se>=0,'every axis must report a standard error');
    assert.ok(a.lo<=a.auc&&a.hi>=a.auc,'interval must bracket the estimate');
    assert.equal(a.conclusive,a.lo>0.5||a.hi<0.5,'conclusive must mean the interval clears 0.50');
  }
  assert.equal(big.tier.conclusive,false,'a coin-flip axis must never be called conclusive');
  // 표본이 모자라면 아무리 뒤집혀 있어도 손대지 않는다.
  const tiny=Object.fromEntries(load(mkRows(AXIS_MIN_GAMES-2)).axisReport().map(a=>[a.k,a]));
  assert.equal(tiny.counter.trust,1,`axes under ${AXIS_MIN_GAMES} games must not be adjusted`);
  assert.equal(tiny.counter.active,false,'small samples must be reported as inactive');
}

/* [v11] 분석 탭 조언은 효과 크기가 아니라 유의성으로 갈라야 한다.
   199판 시점에 "상대 픽을 끝까지 입력하세요"(p=0.55)가 단정형으로 떠 있었다. */
assert.ok(html.includes('function propDiffP('),'two-proportion test missing');
assert.ok(html.includes('function normCdf('),'normal CDF missing');
assert.ok(/const SIG_P=0\.\d+/.test(html),'significance threshold missing');
assert.ok(/const solid=a\.insights\.filter\(x=>x\.kind==='fact'\|\|\(x\.p!=null&&x\.p<=SIG_P\)\)/.test(html),
  'insights must be split by significance');
/* fail-closed: 승률 추론인데 p 를 안 붙이면 조용히 단정형으로 승격되면 안 된다.
   v11 초안이 바로 이 구멍을 갖고 있었다 — p==null 을 '유의함'으로 취급했다. */
assert.ok(!/x\.p==null\|\|x\.p<=SIG_P/.test(html),'a missing p-value must never mean "significant"');
assert.ok(html.includes("kind:'fact'"),'descriptive insights must be tagged as facts');
{
  // 승률을 근거로 드는 인사이트에는 전부 p 가 붙어 있어야 한다.
  const chunks=html.split('ins.push({t:').slice(1);
  const pushes=chunks.map(c=>c.slice(0,900));
  assert.ok(pushes.length>=10,`expected the full insight set, found ${pushes.length}`);
  for(const p of pushes){
    const tagged=/kind:'fact'/.test(p)||/\bp:/.test(p);
    assert.ok(tagged,'every insight must declare kind:\'fact\' or carry a p-value: '+p.slice(0,80));
  }
}
assert.ok(html.includes('아직 판단할 수 없는 관찰'),'tentative observation section missing');
assert.ok(html.includes('.dx.tent{'),'tentative styling missing');
{
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const p=Function('clamp',html.match(/function normCdf\(z\)\{[\s\S]*?\n\}/)[0]
    +'\n'+html.match(/function propDiffP\(w1,n1,w2,n2\)\{[\s\S]*?\n\}/)[0]
    +'\nreturn propDiffP;')(clamp);
  // 같은 비율이면 p=1 에 가깝고, 크게 갈리고 표본이 크면 작아진다.
  assert.ok(p(50,100,50,100)>0.9,'identical rates must not look significant');
  assert.ok(p(90,100,10,100)<0.001,'a huge, well-sampled gap must be significant');
  // 작은 표본의 큰 차이는 유의하지 않아야 한다 — 이게 v10 까지 통과하던 구멍이다.
  assert.ok(p(6,10,2,10)>0.05,'a big gap on 10 games must not clear the bar');
  assert.ok(p(0,0,5,10)===1,'empty buckets must be inert');
}
/* [v11] 전적이 사라지는 경로들. 전부 실제로 재현했던 것이라 회귀로 고정한다. */
// (1) 저장값을 못 읽었을 때 '기록 없음'으로 오해하면 안 된다 — 200판이 0판이 됐었다.
assert.ok(html.includes('let loadFailed=null'),'load failure state missing');
assert.ok(html.includes('function salvageMatches('),'partial salvage missing');
assert.ok(/wr_matches_corrupt/.test(html),'corrupted payload must be quarantined');
assert.ok(!/catch\(e\)\{matches=\[\];\}/.test(html),'a read failure must not silently mean "no history"');
assert.ok(/if\(!loadFailed\)await saveMatches\(\)/.test(html),'boot must not overwrite an unreadable store');
assert.ok(/if\(loadFailed\)return false;/.test(html),'seeding must not treat a read failure as a new device');
assert.ok(/if\(loadFailed\)return;/.test(html),'auto-backup must pause while the store is unreadable');
assert.ok(html.includes('function downloadCorrupt('),'user must be able to retrieve the raw payload');
assert.ok(html.includes('function ackLoadFailure('),'user must be able to resume normal saving');
// (2) ISO 문자열 t 를 가진 백업이 한 판으로 붕괴하면 안 된다.
assert.ok(html.includes('function matchTime('),'timestamp parser missing');
assert.ok(!/const t=Number\(m\.t\)\|\|Date\.now\(\)/.test(html),
  'Number(t)||Date.now() collapses every ISO-timestamped record onto one id');
{
  const mt=Function('const T_MIN=946684800000;'+html.match(/function matchTime\(raw\)\{[\s\S]*?\n\}/)[0]
    .replace('_tSeq++','(globalThis.__s=(globalThis.__s||0)+1)')+'\nreturn matchTime;')();
  assert.equal(mt(1786525004064),1786525004064,'numeric timestamps must pass through');
  assert.equal(mt('2026-08-01T10:00:00.000Z'),Date.parse('2026-08-01T10:00:00.000Z'),'ISO timestamps must parse');
  assert.notEqual(mt(null),mt(null),'unknown timestamps must never collide');
}
// (3) 성과 입력 대상은 배열 위치가 아니라 판의 신원이어야 한다.
assert.ok(html.includes('let gradingT=null'),'grading target must be identity-based');
assert.ok(!/let gradingIdx/.test(html),'index-based grading target must be gone');
assert.ok(/matches\.find\(m=>m\.t===gradingT\)/.test(html),'grading must look the match up by time');
// (4) 되돌리기 스냅샷이 서로를 덮어쓰면 안 된다.
assert.ok(html.includes('const ROLLBACK_KEYS='),'rollback slots must be separated by reason');
assert.ok(html.includes('async function bestRollback('),'rollback must pick the most complete snapshot');
// (5) 해석 못 한 챔폭 항목을 조용히 버리지 않는다.
assert.ok(html.includes('poolOrphans'),'unresolved pool entries must be preserved');

/* [v11] 통계 세대가 바뀌면 적 라인 배정 캐시도 무효화돼야 한다.
   랭크 구간을 바꿔도 옛 통계로 계산한 배정을 계속 쓰고 있었다. */
assert.ok(/_asgKey.*_engineDataVersion|state\.enemy\.join\(','\)\+'\|'\+_engineDataVersion/.test(html),
  'assignment cache key must include the stats generation');
{
  const i=html.indexOf('function applyStatsPayload('), j=html.indexOf('function sanitizeStatsTable(');
  assert.ok(html.slice(i,j).includes('bumpEngineData()'),
    'the generation must bump where ROLE_STATS actually changes (bracket switches go through here)');
}

/* [v11] 적 5라인 배정 격자 — 빈 칸이 곧 '아직 모르는 라인'이다.
   실사용 199판에서 적을 입력한 195판 중 56판(29%)은 내 라인 상대가 안 들어와
   상성 계산이 꺼진 채였다. 문장 안내(v9.1)와 칩 배지(v10)로는 줄지 않았다. */
assert.ok(html.includes('id="enemyLaneGrid"'),'enemy lane grid container missing');
assert.ok(html.includes('function renderLaneGrid('),'lane grid renderer missing');
assert.ok(/renderLaneGrid\(asg\)/.test(html),'chips() must render the grid from the shared assignment');
assert.ok(/\.lanegrid\{display:grid;grid-template-columns:repeat\(5,1fr\)/.test(html),
  'lane grid must lay out all five lanes');
// 빈 칸은 버튼이어야 누를 수 있다(그냥 표시만 하면 v9.1 안내와 다를 게 없다).
assert.ok(/onclick="focusEnemyAdd\('\$\{l\}'\)"/.test(html),'empty lane slot must be tappable');
assert.ok(/function focusEnemyAdd\(lane\)/.test(html),'focusEnemyAdd must accept a lane');
assert.ok(html.includes('let addLaneHint=null'),'lane hint state missing');
// 빈 검색창에서도 그 라인 후보를 띄워야 한다.
assert.ok(/if\(!raw&&addLaneHint\)/.test(html),'lane hint must seed suggestions without a query');
assert.ok(/if\(!raw\.trim\(\)&&!addLaneHint\)/.test(html),'dropdown must stay open for a lane hint');
assert.ok(html.includes('ddhead'),'lane hint header missing');
// 힌트는 다른 쪽으로 가거나 추가하면 풀려야 한다(엉뚱한 목록이 계속 뜨면 안 된다).
assert.ok(/setAddSide\(s\)\{if\(s!=='enemy'\)addLaneHint=null/.test(html),'lane hint must clear when switching side');

/* [v11] 원딜 서폿 카드의 교란을 숨기지 않는다.
   '서폿류 없음'은 대체로 아군을 덜 입력한 판이었다(2명 이하 0승 8패). */
assert.ok(html.includes('out.duo.byAllyCount='),'duo card must break down by ally input count');
assert.ok(html.includes('out.duo.deep='),'duo card must control for input completeness');
assert.ok(html.includes('두 원인이 섞여 있습니다'),'duo card must disclose the confound');

/* [v10] 분석 탭 막대가 실제로 그려져야 한다.
   `.bf`는 span이라 display:block이 없으면 인라인이 되어 width·height가 통째로
   무시된다 — 분석 탭이 생긴 v7.1 이후 모든 막대가 트랙만 남은 채 비어 있었다. */
assert.ok(/\.bar \.bf\{display:block;/.test(html),
  'bar fill must be a block box or its width is ignored');
assert.ok(/\.bar\.axis \.bv\{flex:0 0 \d+px\}/.test(html),
  'axis rows need a wider value column or the numbers wrap mid-word');

/* [v10] 라인 상성 축의 과대주장 교정.
   라인 상성은 상한이 없어 실사용에서 +36까지 나왔고, 그 하나로 상성 축을
   포화시킬 수 있었다(팀 단위 항목은 v9에서 이미 ±22로 잘려 있었다). */
assert.ok(/const LANE_MATCHUP_CAP=\d+/.test(html),'lane matchup cap missing');
assert.ok(/laneSum=clamp\(laneSum,-LANE_MATCHUP_CAP,LANE_MATCHUP_CAP\)/.test(html),
  'lane matchup must be capped before it reaches the counter axis');
const laneCap=+html.match(/const LANE_MATCHUP_CAP=(\d+)/)[1];
assert.ok(laneCap>0&&laneCap<=22,'lane matchup cap must not exceed the team-level cap');
// 봇 듀오는 1v1 라인이 아니다 — 정글과 같은 이유로 감쇠한다.
assert.ok(/const BOT_DUO_DAMP=0\.\d+/.test(html),'bot-lane damping missing');
{
  const scale=Function(html.match(/const BOT_DUO_DAMP=0\.\d+;/)[0].replace('const','var')
    +'\n'+html.match(/const LANE_MATCHUP_SCALE=\{[^}]*\};/)[0].replace('const','var')
    +'\n'+html.match(/function laneMatchupScale\(lane\)\{[^}]*\}/)[0]
    +'\nreturn laneMatchupScale;')();
  assert.ok(scale('adc')<1&&scale('sup')<1,'bot duo lanes must be damped');
  assert.equal(scale('top'),1,'solo lanes must keep full lane matchup weight');
  assert.equal(scale('mid'),1,'solo lanes must keep full lane matchup weight');
  /* [v11] 정글 감쇠가 클래스 매트릭스 한 성분에만 걸려 실효 0.68이던 것을
     라인 상성 전체로 옮겼다. 감쇠는 이 표 한 곳에서만 결정돼야 한다. */
  assert.ok(scale('jug')<scale('adc'),'jungle must be damped at least as much as the bot duo');
  assert.ok(!/else a=Math\.round\(a\*0\.5\)/.test(html),
    'jungle damping must not be applied to only one matchup component');
  // [v24.1] v8.4 의 '자료가 있으면 추정을 절반으로' 규칙은 추정 자체가 빠져 필요 없어졌다.
}

/* [v10] 가이드 카운터 관계의 라인 태그를 쓴다.
   414건 전부에 태그가 달려 있는데 엔진은 그걸 버리고 있었다 — 서폿 럭스의
   카운터 목록이 미드 럭스 상대에도 그대로 적용됐다. */
assert.ok(html.includes('const GUIDE_LANE='),'guide lane map missing');
assert.ok(html.includes('function guideRelWeight('),'lane-aware guide relation missing');
assert.ok(/guideMatchup\(cand,laner,lane\)/.test(html),'guideMatchup must take a lane');
/* [v24] 태그가 없을 수도 있다 — 수집기는 링크·아이콘 개수가 어긋나면 태그를 비운다(밀린 태그보다 낫다).
   대신 대부분은 태그가 있어야 하고, 태그 없는 관계는 약한 가중치만 받아야 한다. */
{
  const rels=Object.values(guides.champions).flatMap(g=>[].concat(g.counteredBy||[],g.synergy||[]));
  /* [v24.1] 문턱을 90% → 50% 로. 이 검사는 주간 수집 워크플로 안에서도 돈다 — 업스트림이 아이콘을 조금 빼면
     수집이 통째로 막히는 일이 한 번 더 생기면 안 된다(10-26~11-30 6주 실패). 절반도 안 남으면 파서가 깨진 것이다. */
  assert.ok(rels.filter(r=>r.lane).length>=rels.length*0.5,'v24.1: at least half of the guide relations should carry a lane tag');
  const wsrc=html.slice(html.indexOf('function guideRelWeight('),html.indexOf('function guideMatchup('));
  const guideRelWeight=new Function('GUIDE_LANE',wsrc+'\nreturn guideRelWeight;')({mid:'mid',support:'sup'});
  assert.equal(guideRelWeight({counteredBy:[{slug:'x'}]},'x','mid'),5,'v24: an untagged relation is weak in every lane');
  assert.equal(guideRelWeight({counteredBy:[{slug:'x',lane:'mid'}]},'x','mid'),14);
  assert.equal(guideRelWeight({counteredBy:[{slug:'x',lane:'support'}]},'x','mid'),5);
}
{
  const laneMap=Function(`return ${html.match(/const GUIDE_LANE=\{[^}]*\}/)[0].replace('const GUIDE_LANE=','')}`)();
  const seen=new Set(Object.values(guides.champions)
    .flatMap(g=>[].concat(g.counteredBy||[],g.synergy||[])).map(r=>r.lane));
  // [v24.1] 모르는 라인 이름은 앱 정제기가 태그만 떼고 관계는 남긴다 — 수집을 막을 일이 아니다. 아는 이름이 하나는 있어야 한다.
  assert.ok([...seen].some(l=>laneMap[l]),'guide lane names no longer match the app map at all');
  const relWeight=Function('GUIDE_LANE',
    html.match(/function guideRelWeight\(g,slug,lane\)\{[\s\S]*?\n\}/)[0]+'\nreturn guideRelWeight;')(laneMap);
  // 럭스의 가이드는 서폿 기준이다 — 미드 럭스를 상대할 때 그대로 쓰면 안 된다.
  // [v24] 주간 가이드 갱신으로 실제 목록이 바뀌어도 규칙 검사가 깨지지 않도록 합성 자료로 잰다.
  const pyke={slug:'pyke'}, lux={counteredBy:[{slug:'pyke',lane:'support'}]};
  assert.equal(relWeight(lux,pyke.slug,'sup'),14,'same-lane guide counter must keep full weight');
  assert.equal(relWeight(lux,pyke.slug,'mid'),5,'off-lane guide counter must be damped');
  assert.ok(relWeight(lux,pyke.slug,'mid')>0,'off-lane guide counter must not be discarded');
  assert.equal(relWeight(lux,'not-a-champ','sup'),0,'unrelated champions must score zero');
}

/* 시드 전적은 새 기기에서 1회 적재되는 실사용 기록이고, README의 검증 수치가
   전부 이 데이터로 계산된다. 조용히 깨지면 두 곳이 동시에 거짓말을 하게 된다. */
{
  const seed=JSON.parse(fs.readFileSync(new URL('../data/seed-history.json',import.meta.url),'utf8'));
  const M=seed.matches;
  assert.ok(Array.isArray(M)&&M.length>=190,`seed history too small: ${M&&M.length}`);
  assert.equal(new Set(M.map(m=>m.t)).size,M.length,'duplicate match timestamp in seed');
  assert.ok(M.every((m,i)=>i===0||m.t>M[i-1].t),'seed history must be sorted by time');
  const GRADES=['mvp','svp','good','ok','bad'];
  const idOf=new Set(names.map(stableId));
  for(const m of M){
    assert.ok(ROLES.includes(m.lane),`seed: bad lane ${m.lane}`);
    assert.equal(typeof m.won,'boolean',`seed: won must be boolean at ${m.t}`);
    assert.ok(idOf.has(m.pick),`seed: unknown pick id ${m.pick} at ${m.t}`);
    // 픽·아군·상대·top3가 전부 실제 챔피언이어야 한다(전사 오타 방지).
    for(const id of [m.top,m.laneMark,m.lanerAuto,...(m.ally||[]),...(m.enemy||[]),...(m.top3||[])])
      if(id!=null)assert.ok(idOf.has(id),`seed: unknown champion id ${id} at ${m.t}`);
    assert.ok((m.ally||[]).length<=4&&(m.enemy||[]).length<=5,`seed: roster overflow at ${m.t}`);
    if(m.perf!=null)assert.ok(GRADES.includes(m.perf),`seed: bad perf grade ${m.perf} at ${m.t}`);
    // top3는 있으면 3개이고 첫 항목이 top이어야 한다.
    if(Array.isArray(m.top3)&&m.top3.length)
      assert.equal(m.top3[0],m.top,`seed: top3[0] must equal top at ${m.t}`);
    if(m.scoreSnapshot)for(const k of ['total','meta','team','counter','comfort','confidence'])
      assert.ok(Number.isFinite(m.scoreSnapshot[k]),`seed: bad scoreSnapshot.${k} at ${m.t}`);
  }
  // 챔폭(pool)도 실제 챔피언만 가리켜야 한다.
  for(const id of Object.keys(seed.pool||{}))assert.ok(idOf.has(+id),`seed pool: unknown id ${id}`);
}


/* [v12] "몇 판 더 있어야 아는가" — 검정력 계산.
   이 앱이 제일 자주 하는 말이 "아직 판단할 수 없습니다"라, 그 말에 기한을 붙이는
   숫자가 틀리면 사용자는 답이 안 나오는 질문을 몇 백 판씩 기다리게 된다. */
{
  const cut=(a,b)=>{const i=html.indexOf(a),j=html.indexOf(b,i);
    assert.ok(i>=0&&j>i,`v12: cannot extract ${a}`);return html.slice(i,j);};
  const src=cut('function normCdf(z){','function barRow(');
  const L=new Function('clamp',src+'\nreturn {normCdf,invNorm,propDiffP,selP,gamesToDecide,SIG_P,Z_POWER};')
    ((v,a,b)=>Math.min(b,Math.max(a,v)));
  const {invNorm,propDiffP,gamesToDecide,SIG_P}=L;

  // 역정규: 표준 임계값을 되돌려야 한다.
  assert.ok(Math.abs(invNorm(0.975)-1.959964)<0.002,'invNorm(0.975) must be ~1.96');
  assert.ok(Math.abs(invNorm(0.5))<0.002,'invNorm(0.5) must be ~0');
  assert.ok(invNorm(0.999)>invNorm(0.99),'invNorm must be increasing');

  // 차이가 없으면 답이 없다 — 무한대를 큰 정수로 위장해 내놓으면 안 된다.
  assert.equal(gamesToDecide(50,100,50,100,1),null,'no observed difference, no sample size');
  assert.equal(gamesToDecide(5,10,5,0,1),null,'empty group must abstain');

  // 관측 격차가 클수록 필요한 판수가 적어야 한다.
  const wide=gamesToDecide(35,50,15,50,1), narrow=gamesToDecide(27,50,23,50,1);
  assert.ok(wide>=0&&narrow>0,'both must return a usable count');
  assert.ok(wide<narrow,'a bigger observed gap must need fewer extra games');

  /* [v17] 이 앱을 따르면 실제로 이겼나. 판마다 top3 를 저장해 두고도 한 번도
   쓰지 않았다 — 가장 직접적인 자기 검증인데. 271판에서 1순위 50%(234판) vs
   이탈 80%(15판), p=0.022. 불편한 숫자라 더더욱 게이트와 교란 표시가 중요하다. */
{
  assert.ok(/out\.adhere=null;/.test(html),'v17: adherence must default to null');
  assert.ok(/if\(top1\.length>=MIN_BUCKET&&devi\.length>=MIN_BUCKET\)\{/.test(html),
    'v17: both sides need a real sample before the app says anything');
  assert.ok(/p:propDiffP\(w\(top1\),top1\.length,w\(devi\),devi\.length\)/.test(html),
    'v17: the adherence gap must be tested, not just shown');
  assert.ok(/need:gamesToDecide\(w\(top1\),top1\.length,w\(devi\),devi\.length,1\)/.test(html),
    'v17: an inconclusive adherence gap must say how many games would settle it');
  // 교란을 반드시 싣는다 — 이탈은 이유가 있을 때만 하는 행동이다.
  assert.ok(/famTop1:mean\(top1,m=>playedBefore\.get\(m\)\)/.test(html)
    &&/famDevi:mean\(devi,m=>playedBefore\.get\(m\)\)/.test(html),
    'v17: the familiarity confound must be measured alongside the claim');
  assert.ok(/앱을 무시하라/.test(html),
    'v17: a significant "deviation wins" result must carry its selection-bias caveat');
  assert.ok(/const solid=A\.p<=SIG_P;/.test(html),'v17: confident wording is gated on significance');
  // playedBefore 는 '그 판 시점까지'여야 한다 — 사후편향이 들어가면 교란 설명이 거짓이 된다.
  assert.ok(/M\.forEach\(m=>\{playedBefore\.set\(m,seenAt\[m\.pick\]\|\|0\);seenAt\[m\.pick\]=\(seenAt\[m\.pick\]\|\|0\)\+1;\}\);/.test(html),
    'v17: familiarity must be counted forward, without hindsight');
  assert.ok(/body\.innerHTML=verdict\+diagCard\+insights\+adhereCard\+/.test(html),
    'v17: the adherence card must be mounted');
}

/* [v17] 성과 축의 enough 게이트는 전체 기록 판수만 봤다. 연패 구간은 이긴 판이
   1~2판뿐이라 이긴 쪽 비교가 불가능한데도 "같은 결과의 판끼리" 양쪽을 다 본 것처럼
   말했다. 실제로 271판 시점에 이긴 판이 1판이었다. */
{
  assert.ok(/testedLost:fLost\.p!=null, testedWon:fWon\.p!=null,/.test(html),
    'v17: the card must know which side it could actually test');
  assert.ok(/f\.testedLost&&f\.testedWon/.test(html),
    'v17: the both-sides sentence must require both sides');
  assert.ok(/이긴 판이 \$\{f\.won\.recent\.n\}판뿐이라/.test(html),
    'v17: the count must come from the right field (the draft printed undefined)');
  assert.ok(!/\$\{f\.won\.n\}/.test(html),'v17: f.won.n does not exist');
}

/* [v16] 게임에 신챔이 나오면 통계엔 들어오는데 앱 DB 에 없어 sanitizeStatsTable 이
   통째로 버렸다 — 그것도 조용히. 고를 수도, 기록할 수도, 상대팀에 넣을 수도 없는데
   이유를 알 길이 없었다. 7.3(흐웨이·사일러스·렉사이)을 주입해 재현했다. */
{
  // 7.3 신챔이 DB 에 실제로 있어야 통계가 통과한다.
  // 문자열 매칭 대신 이미 파싱해 둔 champions 를 쓴다 — Rek'Sai 의 역슬래시 이스케이프에
  // 테스트가 걸려 정작 DB 는 멀쩡한데 실패했다.
  const byEnRow=Object.fromEntries(champions.map(r=>[r[1],r]));
  for(const [kr,en,lane,cls] of [['흐웨이','Hwei','mid','mage'],['사일러스','Sylas','mid','fighter'],['렉사이',"Rek'Sai",'jug','fighter']]){
    const row=byEnRow[en];
    assert.ok(row,`v16: ${kr}(${en}) must exist in the champion DB`);
    assert.equal(row[0],kr,`v16: ${en} must carry its Korean name`);
    assert.ok(row[2].includes(lane),`v16: ${en} must be playable in ${lane}`);
    assert.equal(row[3],cls,`v16: ${en} class`);
    // 티어는 비워 둔다 — 데이터가 오기 전에 확신을 지어내지 않는다.
    assert.deepEqual(row[7],{},`v16: ${en} must ship with no invented tier`);
  }

  // 모르는 이름은 여전히 버리되(원격 payload 는 신뢰 경계 밖), 세어서 알린다.
  assert.ok(/function sanitizeStatsTable\(raw,seenUnknown\)\{/.test(html),
    'v16: the sanitizer must be able to report what it dropped');
  assert.ok(/if\(seenUnknown&&typeof name==='string'&&\/\^\[A-Za-z' \.\]\{2,24\}\$\/\.test\(name\)\)seenUnknown\.add\(name\);/.test(html),
    'v16: dropped names go to the screen, so they must be length- and charset-limited');
  assert.ok(/unknown:\[\.\.\.unknown\]\.sort\(\)\.slice\(0,12\),/.test(html),
    'v16: the unknown list must be bounded');
  assert.ok(/statsUnknown=Array\.isArray\(payload\.unknown\)\?payload\.unknown:scanUnknownChamps\(bracket\.stats\);/.test(html),
    'v16: the bundled path must be scanned too, or an offline boot stays silent');
  assert.ok(/statsUnknown=scanUnknownChamps\(ROLE_STATS\);/.test(html),
    'v16: the bundled table must be scanned at boot');
  assert.ok(/앱이 모르는 챔 \$\{statsUnknown\.length\}종/.test(html),
    'v16: the status bar must say how many champions the app cannot represent');
  // 실행 검증: 모르는 이름은 걸러지고, 아는 이름은 남는다.
  const src=(()=>{const i=html.indexOf('function scanUnknownChamps(table){'),j=html.indexOf('statsUnknown=scanUnknownChamps',i);
    assert.ok(i>=0&&j>i,'v16: cannot extract scanUnknownChamps');return html.slice(i,j);})();
  const scan=new Function('byEn',src+'\nreturn scanUnknownChamps;')({Ahri:1,Hwei:1});
  assert.deepEqual(scan({Ahri:{},Hwei:{},Naafiri:{}}),['Naafiri'],'v16: only unknown names are reported');
  assert.deepEqual(scan({Ahri:{},'<script>':{}}),[],'v16: names that fail the charset must never reach the screen');
  assert.equal(scan({}).length,0,'v16: an empty table reports nothing');
}

/* [v15] 첫 픽의 실제 비용을 고르는 순간에 보여준다. 분석 탭은 v9부터 이걸 단정형으로
   올리고 있었는데(258판에서 40% vs 65%, p=0.012) 드래프트 화면은 '첫 픽' 두 글자뿐이었다.
   점수는 안 만진다 — 감점 4종을 A/B 했더니 전부 오차 안이었다(첫 픽은 사용자가 고르는 것이라
   엔진 1순위가 첫 픽인 경우가 4%뿐). 유의할 때만 말한다. */
{
  const cut=(a,b)=>{const i=html.indexOf(a),j=html.indexOf(b,i);assert.ok(i>=0&&j>i,`v15: cannot extract ${a}`);return html.slice(i,j);};
  const src=cut('let _fpfKey=null,_fpfVal=null;','/* 과거 전 판을 지금 엔진으로');
  const stats=cut('function normCdf(z){','function barRow(');
  const mk=(matches)=>new Function('matches','_engineDataVersion','MIN_BUCKET','clamp','byId',
    stats+'\n'+src+'\nreturn firstPickFact;')(matches,0,8,(v,a,b)=>Math.min(b,Math.max(a,v)),new Proxy({},{get:()=>({})}));
  // 첫 픽 20판 중 6승, 2~3판째 30판 중 21승 → 유의 → 사실이 나와야 한다
  const M=[]; let t=1;
  for(let i=0;i<20;i++)M.push({t:t++,pick:1000+i,won:i<6});
  for(let i=0;i<15;i++){M.push({t:t++,pick:1000+i,won:true});M.push({t:t++,pick:1000+i,won:i<6});}
  const f=mk(M)();
  assert.ok(f&&f.first.n===20&&f.first.w===6,'v15: first-pick bucket must count only the first game of each champion');
  assert.ok(f.early.n===30&&f.early.w===21,'v15: early bucket must be the 2nd and 3rd games only');
  assert.ok(f.p<=0.05&&f.gap>0,'v15: a real gap must be reported');
  // 차이가 없으면 사실이 아니다 — 배지는 예전 문구로 돌아가야 한다
  const N=[]; t=1;
  for(let i=0;i<20;i++)N.push({t:t++,pick:2000+i,won:i%2===0});
  for(let i=0;i<15;i++){N.push({t:t++,pick:2000+i,won:i%2===0});N.push({t:t++,pick:2000+i,won:i%2===1});}
  assert.equal(mk(N)(),null,'v15: no significant gap, no claim');
  // 표본이 모자라면 기권
  assert.equal(mk(M.slice(0,10))(),null,'v15: tiny samples must abstain');
  // 화면: 유의할 때만 hot 배지, 아니면 기존 배지. 사실은 사용자 숫자를 담아야 한다.
  assert.ok(/const fpf=firstPickFact\(\);/.test(html),'v15: the badge must consult the measured fact');
  assert.ok(/내 첫 픽 승률 \$\{Math\.round\(fpf\.first\.w\/fpf\.first\.n\*100\)\}%/.test(html),
    "v15: the badge must show the user's own first-pick win rate");
  assert.ok(/return \(gap>0&&p<=SIG_P\)\?\{first:F,early:Ea,gap,p\}:null;/.test(html),
    'v15: the fact must be gated on significance and direction');
  // 함수 본문에 `_replayCache={}` 가 있어 [^}]* 로는 못 잡는다 — 한 줄 함수라 줄 단위로 본다.
  assert.ok(/function invalidateSelfCheck\(\)\{[^\n]*_fpfKey=null;[^\n]*\}/.test(html)&&/function invalidateSelfCheck\(\)\{[^\n]*_laneFactsKey=null;[^\n]*\}/.test(html),'v15/v24: the first-pick and lane-fact caches must clear with engine data');
}

/* [v14] 카드가 '부진'만 말할 수 있었다. v13이 창을 훑어 가장 강한 구간을 고르는데,
   그 구간이 잘 나가는 구간일 수도 있다 — 실사용 258판에서 최근 16판 75%(+23%p)를
   골라 놓고 "이 정도 낙폭은…"이라고 말했다. 방향을 먼저 읽어야 한다. */
{
  assert.ok(/const dir=d\.recent\.r>d\.before\.r\?'up':d\.recent\.r<d\.before\.r\?'down':'flat';/.test(html),
    "v14: the card must read the direction before choosing its wording");
  assert.ok(/const realDrop=d\.dropP<=SIG_P&&dir==='down';/.test(html),
    'v14: a significant move is only a drop when it actually went down');
  assert.ok(/const realRise=d\.dropP<=SIG_P&&dir==='up';/.test(html),
    'v14: a significant upswing must be nameable');
  assert.ok(!/최근 부진 진단<\/span>/.test(html),
    'v14: the card title must not presume a slump');
  assert.ok(/이 상승폭은 우연으로 설명하기 어렵습니다/.test(html),
    'v14: an upswing needs its own sentence, not the slump one');
  // 조사: '상승폭는'처럼 깨지지 않게 낱말에 붙여 들고 다닌다.
  assert.ok(/const gapWord=dir==='up'\?'상승폭은':dir==='down'\?'낙폭은':'차이는';/.test(html),
    'v14: the particle must travel with the word');
  assert.ok(!/\$\{gapWord\}는/.test(html),'v14: no double particle');
  // 고른 창이 항상 최저는 아니다.
  assert.ok(!/가장 낮은 구간을 골라/.test(html),
    'v14: the chosen window is the most divergent one, not necessarily the lowest');
}

/* [v14] 라인 비중은 '늘면 나쁘다'로 못박혀 있었다. 258판에서 원딜 비중이 +36%p 늘어
   '나쁜 변화'로 올라왔는데 그 구간 원딜 전적은 7승 1패였다. 방향은 실제 성적으로 정한다. */
{
  assert.ok(/c\.worse=up&&c\.laneRec\.r!=null&&c\.laneRec\.r<rw\/R\.length;/.test(html),
    'v14: a lane shift is only bad when that lane underperforms in the same window');
  assert.ok(/c\.laneRec=\{n:inR\.length,w:rw2,r:inR\.length\?rw2\/inR\.length:null\};/.test(html),
    'v14: the lane record must be measured, not assumed');
  assert.ok(!/cmp\(`\$\{LANEKR\[L\]\} 비중`,m=>m\.lane===L,'behavior',\(a,b\)=>a>b/.test(html),
    'v14: the hard-coded "more of this lane is worse" rule must be gone');
  assert.ok(/x\.laneRec&&x\.laneRec\.n\?` 그 구간 /.test(html),
    'v14: a non-negative shift must still show the numbers behind it');
}

/* [v13] 적응형 슬럼프 창. 고정 창은 그 길이와 다른 슬럼프를 놓친다 —
   실사용 242판에서 고정 20%(40판)는 45%(-8%p)로 보고했는데 실제 바닥은
   최근 30판 37%(-17%p)였다. 여러 창을 훑되, 훑은 만큼 p를 보정해야 한다.
   보정을 빼먹으면 '가장 나쁜 구간 고르기'가 곧바로 가짜 유의성이 된다. */
{
  assert.ok(/const CANDS=\[10,12,16,20,24,30,40\]\.filter\(k=>k>=RECENT_MIN&&k<=Math\.floor\(n\*0\.4\)\);/.test(html),
    'v13: candidate windows must be bounded by the history size');
  assert.ok(/const pick=windows\.slice\(\)\.sort\(\(a,b\)=>a\.p-b\.p\|\|b\.k-a\.k\)\[0\];/.test(html),
    'v13: the strongest window wins, ties going to the larger sample');
  assert.ok(/dropP:selP\(propDiffP\(rw,R\.length,bw,B\.length\),WSCAN\)/.test(html),
    'v13: scanning many windows must be paid for with a multiple-comparison correction');
  assert.ok(/dropNeed:gamesToDecide\(rw,R\.length,bw,B\.length,WSCAN\)/.test(html),
    'v13: required sample must use the same window correction as p');
  assert.ok(/windows,wscan:WSCAN/.test(html),'v13: the window curve must reach the renderer');
  assert.ok(/\.wcurve\{/.test(html)&&/\.wcurve \.wbase\{/.test(html),'v13: window curve styles must exist');
  // 음수 마진으로 기준선을 끌어올리면 아래 문단을 덮는다(v13 초안이 그랬다).
  assert.ok(!/class="wbase" style="margin-top:\$\{-/.test(html),
    'v13: the baseline must be positioned inside the chart, not pulled up with a negative margin');
}

/* [v13] 성과 축. 승률만 보면 '내 플레이가 무너졌나'를 영영 못 묻는다.
   단 성과는 승패와 강하게 붙어 있어(실사용 242판 p=0.0001), 전체 평균을
   비교하면 '연패 중이니 성과도 낮다'는 동어반복이 된다 — v13 초안이 실제로
   그 함정에 빠져 p=0.041 로 '성과 하락'을 단정했다. 승/패로 나눠서만 판정한다. */
{
  assert.ok(/function meanDiffP\(A,B\)\{/.test(html),'v13: mean-difference test must exist');
  assert.ok(/if\(!A\|\|!B\|\|A\.length<MIN_BUCKET\|\|B\.length<MIN_BUCKET\)return null;/.test(html),
    'v13/v24: the mean test must abstain on small samples (MIN_BUCKET per group)');
  { /* [v24] 정규 근사 → Welch t. 교과서 임계값과 일치해야 하고, 6판짜리 묶음은 판정하지 않는다 */
    const {loadEngine}=await import('./engine.mjs'); const E=loadEngine();
    for(const [t,df] of [[2.228,10],[2.571,5],[12.706,1],[1.96,1e6]])assert.ok(Math.abs(E.tTwoSidedP(t,df)-0.05)<0.0005,`v24: t(${t}, df ${df}) two-sided p = 0.05`);
    assert.equal(E.meanDiffP([0.2,0.2,0.2,0.2,0.2,0.4],[0.5,0.6,0.4,0.5,0.6,0.5,0.4,0.6,0.5]),null,'v24: 6 games is below MIN_BUCKET');
    assert.equal(E.meanDiffP(Array(8).fill(0.2),Array(8).fill(0.2)),null,'v24: zero variance has no test');
    const p=E.meanDiffP([0.2,0.1,0.3,0.2,0.4,0.1,0.2,0.3],[0.5,0.6,0.4,0.7,0.5,0.6,0.5,0.4,0.6]);
    assert.ok(p>1e-5&&p<3e-5,'v24: Welch t p ≈ 1.8e-5 (normal approx would give ~5e-10): '+p);
  }
  assert.ok(!/진 판·이긴 판 안에서도<\/b> 성과가 내려갔습니다/.test(html)&&!/손에 익은 챔으로 좁히고 판수를 줄여 보세요/.test(html),'v24: the form card names only the group that declined and prescribes nothing it did not test');
  // perfValue() 는 승패(0.74/0.26)를 섞으므로 성과 비교에 쓰면 승률을 두 번 재게 된다.
  assert.ok(/const gradeOf=m=>PERF\[m\.perf\]\?PERF\[m\.perf\]\.v:null;/.test(html),
    'v13: the form axis must use the raw grade, not the outcome-blended perfValue');
  assert.ok(!/gradedOf=A=>A\.filter\(m=>m\.perf\)\.map\(m=>perfValue\(m\)\)/.test(html),
    'v13: perfValue blends the result in by design and must not drive the form axis');
  assert.ok(/const lostDown=dropped\(\{\.\.\.fLost,p:fLost\.p!=null\?selP\(fLost\.p,2\):null\}\),\s*wonDown=dropped\(\{\.\.\.fWon,p:fWon\.p!=null\?selP\(fWon\.p,2\):null\}\);\s*const declined=lostDown\|\|wonDown;/.test(html),
    'v13: the decline verdict must come from within-result comparisons, corrected for both');
  assert.ok(!/dropped\(fAll\)/.test(html),
    'v13: the confounded aggregate must never drive the verdict');
  assert.ok(/verdict:!enough\?'unknown':declined\?'decline':wrDown\?'held':'unknown'/.test(html),
    'v13: verdict must fall back to unknown rather than guessing');
  assert.ok(/\.formbox\{/.test(html),'v13: form verdict styles must exist');
}

/* [v12.1] 앱이 기록할 수 없던 시절의 판을 baseline 으로 쓰면 안 된다.
     '팀 문제' 표시는 v8.1 에 생겼고, 그 전 판은 정의상 전부 0 이다. 창을 안 좁히면
     실사용 218판에서 "팀 문제가 3%→18%로 급증(p=0.002)"이라는 가짜 신호가
     카드의 유일한 '달라진 것'이 된다. 실제로 v12.0 이 그걸 띄웠다. */
  assert.ok(/const cmp=\(label,f,kind,worse,note,eligible\)=>/.test(html),
    'v12.1: cmp must accept an eligibility window');
  assert.ok(/const R2=eligible\?R\.filter\(eligible\):R, B2=eligible\?B\.filter\(eligible\):B;/.test(html),
    'v12.1: both windows must be narrowed, not just the recent one');
  assert.ok(/if\(eligible&&\(R2\.length<6\|\|B2\.length<12\)\)return null;/.test(html),
    'v12.1: a narrowed comparison must abstain when either side is too small');
  assert.ok(/'표시가 늘었다면[^']*',canFlagTeam\)/.test(html),
    'v12.1: the team-issue item must be gated to versions that could record it');
  assert.ok(/const canFlagTeam=m=>verNum\(m\.modelVersion\)>=TEAM_ISSUE_SINCE;/.test(html)
    &&/const TEAM_ISSUE_SINCE=verNum\('8\.1\.0'\);/.test(html),
    'v12.1: capability must be decided by the recorded model version');
  assert.ok(/\]\.filter\(Boolean\);/.test(html),'v12.1: abstained items must be dropped, not left as null');

  // 다중 비교를 보정하면 문턱이 올라가므로 더 많이 필요하다.
  assert.ok(gamesToDecide(27,50,23,50,5)>narrow,'Bonferroni correction must raise the required sample');

  /* '앞으로 더' 판수여야지 '총' 판수면 안 된다. 이미 충분히 갈린 관측에까지
     수백 판을 더 요구하면 사용자는 답이 나온 질문을 계속 기다리게 된다. */
  assert.equal(gamesToDecide(45,50,5,50,1),0,'an already decisive gap needs no further games');
  assert.ok(gamesToDecide(30,50,20,50,1)<gamesToDecide(28,50,22,50,1),
    'the returned count must be additional games, shrinking as evidence strengthens');

  /* 화면이 기대는 불변식: 아직 유의하지 않은 관찰은 반드시 '앞으로 더' 필요하다.
     여기가 깨지면 "우연일 확률 20%"라면서 "이미 판단 가능"이라고 말하게 된다. */
  for(const [w1,n1,w2,n2] of [[27,50,23,50],[12,20,10,25],[60,120,55,130],[9,15,14,30]]){
    const pv=propDiffP(w1,n1,w2,n2), k=gamesToDecide(w1,n1,w2,n2,1);
    if(pv>SIG_P)assert.ok(k>0,`p=${pv.toFixed(3)} is inconclusive but asks for ${k} more games`);
  }
  // 정수·유한이어야 화면에 그대로 찍을 수 있다.
  assert.ok(Number.isInteger(narrow)&&Number.isFinite(narrow),'required sample must be a finite integer');
}

/* [v12] 최근 부진 진단. 슬럼프에 없는 원인을 만들어 붙이는 게 제일 나쁜 조언이라,
   '달라진 것'으로 올라가는 조건이 느슨해지지 않았는지 소스에서 지킨다. */
{
  assert.ok(/out\.diag=null;/.test(html),'v12: diag must default to null');
  assert.ok(/changed:items\.filter\(x=>x\.p<=SIG_P&&x\.worse\)/.test(html),
    'v12: only significant AND worse items may be reported as changed');
  assert.ok(/shifted:items\.filter\(x=>x\.p<=SIG_P&&!x\.worse\)/.test(html),
    'v12: significant improvements must be surfaced, not filed under "no change"');
  // 유의하게 달라졌는데 나쁜 방향이 아닌 항목이 '이상 없음' 목록에 섞이면 안 된다.
  assert.ok(/const shown=d\.changed\.concat\(d\.shifted\|\|\[\]\);/.test(html)
    &&/const rest=d\.items\.filter\(x=>!shown\.includes\(x\)\);/.test(html),
    'v12: the "no change" list must exclude everything already shown');
  // 패치 항목은 방향을 실제로 재야 한다(v12 초안은 worse:true 고정이었다).
  assert.ok(/worse:ow\/on\.length<fw\/off\.length,isWinrate:true/.test(html),
    'v12: patch item must derive its direction from the data');
  assert.ok(!/worse:true,isWinrate:true/.test(html),'v12: no hard-coded "worse" direction');
  // 카드가 실제로 화면에 붙어 있어야 한다(v8.4의 .bf 사고 재발 방지).
  assert.ok(/body\.innerHTML=verdict\+diagCard\+insights\+/.test(html),
    'v12: diagnosis card must be mounted in the analysis tab');
  assert.ok(/\.dgrow\{/.test(html)&&/\.dgok\{/.test(html),'v12: diagnosis card styles must exist');
  // 다중 비교 보정을 p 에만 걸고 need 에 안 걸면 두 숫자가 서로 어긋난다.
  assert.ok(/x\.need=gamesToDecide\(x\.recent\.k,x\.recent\.n,x\.base\.k,x\.base\.n,fam\);/.test(html),   // [v20] 가족 크기 fam 으로 통일
    'v12: required-sample must use the same multiple-comparison correction as p');
}


/* [v18] '손에 익은 픽 우선'. 사용자가 실제로 이겼을 때 한 행동(점수를 조금
   손해 보고 더 익숙한 챔을 고르는 것)을 옮긴 기능인데, 근거는 약하다 —
   숙련 판수만으로는 승패가 안 갈린다(일치도 0.4988). 그래서 이 기능이
   '추천'을 '내 챔폭 정렬'로 바꿔버리지 않도록 경계를 소스에서 못박는다. */
{
  const band=Number(/const FAMILIAR_BAND=(\d+(?:\.\d+)?);/.exec(html)?.[1]);
  assert.ok(Number.isFinite(band),'v18: FAMILIAR_BAND must be a literal number');
  /* 폭이 넓어지면 점수는 의미를 잃고 '많이 해본 순'이 된다. 실측 이탈 비용
     평균이 2.4점이었으므로 그 근처를 넘어서면 근거가 사라진다. */
  assert.ok(band>0&&band<=4,`v18: FAMILIAR_BAND ${band} is outside the measured deviation cost`);

  // 기본은 꺼짐. 근거가 없는 기능을 전원에게 켜면 노이즈를 가중하는 짓이다.
  assert.ok(/let weights=\{[^}]*familiarFirst:false\}/.test(html),
    'v18: familiar-first must default to OFF');
  assert.ok(/const next=\{[^}]*familiarFirst:false[,}]/.test(html)
    &&/next\.familiarFirst=!!next\.familiarFirst;/.test(html),
    'v18: the sanitizer must supply and coerce familiarFirst');
  // 초기화가 이 설정을 말없이 꺼버리면 사용자는 켠 줄 알고 계속 쓴다.
  assert.ok(/const \{recMode,goal,autoAxis,familiarFirst\}=weights;/.test(html)
    &&/sanitizeWeights\(\{[^}]*familiarFirst,/.test(html),
    'v18: resetting the sliders must preserve the familiar-first choice');

  /* 재정렬 블록을 실제로 돌려서 경계를 확인한다. 소스 문자열만 보면
     '밴드 밖도 같이 정렬해버리는' 종류의 사고를 잡을 수 없다. */
  const ffSrc=html.slice(html.indexOf('let familiarBumped=null;'),html.indexOf('lastCands=cands;'));
  assert.ok(ffSrc.includes('weights.familiarFirst'),'v18: re-rank block not extractable');
  const runFF=new Function('weights','cands','FAMILIAR_BAND','playCount','famMap','state',
    'const sameTier=()=>true;\n'+ffSrc+'\nreturn {order:cands.map(x=>x.c.id),totals:cands.map(x=>x.s.total),familiarBumped};');
  // [v20] 이 라인 판수(ln)가 먼저, 같으면 전체 판수(n)
  const mk=(id,total,n,ln=0)=>({c:{id,kr:id},s:{total},n,ln});
  const run=(on,list)=>{
    const games=Object.fromEntries(list.map(o=>[o.c.id,o.n]));
    const famMap=Object.fromEntries(list.map(o=>[o.c.id,{n:o.n,lane:{mid:{n:o.ln}}}]));
    return runFF({familiarFirst:on},list.map(o=>({c:o.c,s:{total:o.s.total}})),band,id=>games[id]||0,famMap,{lane:'mid'});
  };
  {
    const r=run(true,[mk('A',61,1,1),mk('B',60,99,0)]);
    assert.deepEqual(r.order,['A','B'],'v20: familiarity is counted in THIS lane first — 99 games elsewhere do not outrank 1 game here');
    const r2=run(true,[mk('A',61,30,3),mk('B',60,10,8)]);
    assert.deepEqual(r2.order,['B','A']); assert.equal(r2.familiarBumped.games,8); assert.equal(r2.familiarBumped.total,10);
  }

  // 꺼져 있으면 아무것도 건드리지 않는다.
  {
    const r=run(false,[mk('A',61,1),mk('B',60,99)]);
    assert.deepEqual(r.order,['A','B'],'v18: disabled must not re-order');
    assert.equal(r.familiarBumped,null,'v18: disabled must not claim a bump');
  }
  // 밴드 안이면 더 많이 해본 챔이 올라가고, 감수한 점수 손해를 그대로 들고 온다.
  {
    const r=run(true,[mk('A',61,1),mk('B',60,99)]);
    assert.deepEqual(r.order,['B','A'],'v18: the more familiar in-band pick must lead');
    assert.ok(r.familiarBumped,'v18: a re-order must be disclosed');
    assert.equal(r.familiarBumped.over,'A');
    assert.ok(Math.abs(r.familiarBumped.cost-1)<1e-9,'v18: cost must be the real score gap');
    assert.equal(r.familiarBumped.total,99,"v18: the disclosed game count must be the promoted pick");
  }
  /* 밴드 밖은 절대 올라오면 안 된다. 여기가 뚫리면 이 기능은 추천이 아니라
     '많이 해본 순 정렬'이 되고, 점수는 장식이 된다. */
  {
    const r=run(true,[mk('A',70,0),mk('B',70-band-0.01,999)]);
    assert.deepEqual(r.order,['A','B'],'v18: a pick outside the band must never be promoted');
    assert.equal(r.familiarBumped,null);
  }
  // 경계값은 포함한다(<=). 안 그러면 설정 문구 '이내'가 거짓말이 된다.
  {
    const r=run(true,[mk('A',70,0),mk('B',70-band,5)]);
    assert.deepEqual(r.order,['B','A'],'v18: the band edge must be inclusive, as the UI says');
  }
  // 점수는 손대지 않는다 — 순서만 바꾸는 기능이다.
  {
    const r=run(true,[mk('A',61,1),mk('B',60,99),mk('C',40,500)]);
    assert.deepEqual(r.totals.slice().sort((a,b)=>b-a),[61,60,40],'v18: scores must be untouched');
    assert.equal(r.order[2],'C','v18: below-band candidates must keep their place');
  }
  // 판수가 같으면 점수가 높은 쪽이 앞이다(동점에서 순서가 흔들리면 안 된다).
  {
    const r=run(true,[mk('A',61,7),mk('B',60,7)]);
    assert.deepEqual(r.order,['A','B'],'v18: equal familiarity must fall back to score');
    assert.equal(r.familiarBumped,null,'v18: no bump means no badge');
  }
  // 1순위가 이미 제일 익숙하면 배지를 바꿀 이유가 없다.
  {
    const r=run(true,[mk('A',61,99),mk('B',60,1)]);
    assert.deepEqual(r.order,['A','B']);
    assert.equal(r.familiarBumped,null);
  }

  /* 재정렬해 놓고 '종합 1순위'라고 적으면 화면이 거짓말을 한다.
     v18 이전의 무조건 배지가 남아 있으면 안 된다. */
  assert.ok(/if\(i===0\)badge\+=familiarBumped/.test(html),
    'v18: the top badge must branch on whether it was re-ranked');
  assert.ok(!/if\(i===0\)badge\+=`<span class="bd-type">종합 1순위<\/span>`/.test(html),
    'v18: the unconditional "top pick" badge must be gone');
  assert.ok(/손에 익은 픽 · −\$\{familiarBumped\.cost\.toFixed\(1\)\}점/.test(html),
    'v18: the re-ranked badge must show the score it cost');
  assert.ok(/\.bd-type\.fam\{/.test(html),'v18: the re-ranked badge needs its own style');
  /* 카드 리본도 CSS 로 'BEST' 라고 적혀 있었다. 배지만 고치면 같은 카드가
     두 가지 말을 한다. */
  assert.ok(/\.rec\.top1\.bumped::before\{content:"MY PICK"\}/.test(html),
    'v18: the gold ribbon must stop saying BEST on a re-ranked pick');
  assert.ok(/i===0\?'top1'\+\(familiarBumped\?' bumped':''\)/.test(html)&&/\.rec\.top1\.lanefirst::before\{content:"LANE"\}/.test(html),
    'v18: the ribbon class must follow the re-rank');

  /* 기록에 남기지 않으면 v17 순응도 분석에서 '1순위'의 뜻이 판마다 말없이
     달라진다. 남기고, 섞인 판수를 카드에서 밝혀야 한다. */
  assert.ok(/familiarFirst:lastFamiliarBumped\?1:undefined,/.test(html),   // [v20] 켜진 판이 아니라 실제로 재정렬된 판
    'v18: each match must record whether its top3 was re-ranked');
  assert.ok(/reranked:T\.filter\(m=>m\.familiarFirst\|\|m\.lanePri\|\|m\.teamPri\)\.length,/.test(html)&&/lanePri:lastLaneFirstMoved\?1:undefined,/.test(html),
    'v18: the adherence model must count re-ranked matches');
  assert.ok(/\$\{A\.reranked\?/.test(html),
    'v18: the adherence card must disclose the mixed sample');

  // 근거가 약하다는 사실을 설정 화면에서 숨기면 안 된다.
  assert.ok(/class="poolnote ffwarn"/.test(html)&&/근거가 확실해서 넣은 기능이 아닙니다/.test(html),
    'v18: the settings screen must state that the evidence is weak');
  assert.ok(/\$\{ffAxisLine\(\)\}/.test(html)&&!/1순위 50% vs 이탈 80%/.test(html),
    'v24: the settings warning must show the AUC measured now, not numbers frozen from one past dataset');
}


/* [v19] 추세 기준선과 자기 채점의 시점. 두 결함 모두 '이름과 다른 것을 재고 있던' 경우다.
   - "직전 패치 대비"가 실은 '어제 대비'였고, 그 하루 변화는 다음 날 되돌아간다(−0.27).
   - 엔진 자기 검증이 7월 판을 10월 통계로 채점해 메타 축이 실제보다 좋아 보였다
     (0.544 → 그 판 당시 통계로 0.497). 자동 보정이 그걸 믿고 메타 발언권을 올렸다. */
{
  const {patchBaseline}=await import('../scripts/trend-baseline.mjs');
  const {buildByPatch}=await import('../scripts/patch-history.mjs');
  const row=(win,pick=5,ban=1,extra={})=>({win,pick,ban,...extra});
  const arc=(patch,updated,stats,extra={})=>({patch,updated,brackets:{diamond:{stats},...extra}});

  // 같은 패치 아카이브만 있으면 기준선은 없다 — '어제'로 대신하지 않는다.
  assert.equal(patchBaseline([arc('7.3a','2026-10-01',{A:{mid:row(50)}})],'7.3a'),null,
    'v19: no previous patch means no trend, not a day-over-day one');
  // 현재 패치는 건너뛰고, 직전 패치의 마지막 3일만 평균한다.
  {
    const A=[arc('7.2e','2026-09-18',{A:{mid:row(40)}}),arc('7.2e','2026-09-19',{A:{mid:row(50)}}),
      arc('7.2e','2026-09-20',{A:{mid:row(52)}}),arc('7.2e','2026-09-21',{A:{mid:row(54)}}),
      arc('7.3','2026-09-22',{A:{mid:row(99)}})];
    const b=patchBaseline(A,'7.3');
    assert.equal(b.patch,'7.2e','v19: baseline must come from the previous patch');
    assert.equal(b.days,3);assert.equal(b.from,'2026-09-19');assert.equal(b.updated,'2026-09-21');
    assert.equal(b.brackets.diamond.stats.A.mid.win,52,'v19: baseline is the mean of the last 3 days');
  }
  // 그 사흘 중 하루라도 빠진 행은 평균하지 않는다. 픽률은 최솟값(앱의 1% 문턱을 보수적으로).
  {
    const A=[arc('7.2e','2026-09-19',{A:{mid:row(50,3)},B:{top:row(50)}}),arc('7.2e','2026-09-20',{A:{mid:row(52,0.8)}}),
      arc('7.2e','2026-09-21',{A:{mid:row(54,4)},B:{top:row(50)}})];
    const s=patchBaseline(A,'7.3').brackets.diamond.stats;
    assert.ok(!s.B,'v19: a row missing on any baseline day must be dropped');
    assert.equal(s.A.mid.pick,0.8,'v19: baseline pick rate must be the minimum');
  }

  // 배포 데이터가 실제로 그렇게 만들어졌는지(정기 수집 봇도 이 검사를 통과해야 커밋된다).
  assert.ok(!latest.prev||latest.prev.patch!==latest.patch,
    `v19: latest.json trend baseline is the same patch (${latest.patch}) — that is day-over-day noise`);
  assert.ok(!meta.prevPatch||meta.prevPatch!==meta.patch,'v19: stats.js trend baseline must be a previous patch');

  /* 패치별 통계 묶음. 앱이 옛 판을 그 판 당시 통계로 채점하는 근거 자료다. */
  const byPatch=JSON.parse(fs.readFileSync(new URL('../data/by-patch.json',import.meta.url),'utf8'));
  const bpRaw=fs.readFileSync(new URL('../data/by-patch.json',import.meta.url));
  /* [v20] 패치마다 ~25KB 씩 자란다. 고정 400KB 는 열 패치 뒤 봇 자신의 검사를 넘겨 매일의 커밋을
     영영 막았을 것이다. 패치 수에 비례하는 상한으로 두고, 행 하나가 비정상적으로 커지는 것만 잡는다. */
  assert.ok(bpRaw.length<120*1024+40*1024*Object.keys(byPatch.patches).length,`v19: by-patch.json grew to ${bpRaw.length} bytes for ${Object.keys(byPatch.patches).length} patches`);
  assert.equal(byPatch.updated,latest.updated,'v19: by-patch.json must be regenerated with latest.json');
  assert.ok(byPatch.patches[latest.patch],'v19: by-patch.json must include the current patch');
  for(const [p,v] of Object.entries(byPatch.patches)){
    assert.match(p,/^[0-9A-Za-z.]{1,12}$/);
    assert.ok(isDate(v.from)&&isDate(v.to)&&v.from<=v.to,`v19: ${p} date range`);
    assert.ok(v.brackets.diamond,`v19: ${p} must carry Diamond+`);
    for(const roles of Object.values(v.brackets.diamond))for(const a of Object.values(roles))
      assert.ok(Array.isArray(a)&&(a.length===3||(a.length===4&&a[3]===1)),`v19: ${p} compact row shape`);
  }
  // 절반 규칙과 주 라인 다수결, 그리고 앱이 고를 수 없는 구간은 싣지 않는다.
  {
    const A=[arc('7.2b','2026-08-01',{A:{mid:row(50,3,1,{main:1})},B:{top:row(40)}},{apex:{stats:{A:{mid:row(1)}}}}),
      arc('7.2b','2026-08-02',{A:{mid:row(52,3,1,{main:1})}}),arc('7.2b','2026-08-03',{A:{mid:row(54,3,1)}})];
    const out=buildByPatch(A,['diamond']).patches['7.2b'];
    assert.deepEqual(out.brackets.diamond.A.mid,[52,3,1,1],'v19: per-patch mean with majority main flag');
    assert.ok(!out.brackets.diamond.B,'v19: a row seen on under half the days is chance, not an average');
    assert.ok(!out.brackets.apex,'v19: brackets the app cannot select must be dropped');
    assert.equal(out.days,3);
  }

  /* 앱 쪽 — 원격 payload 는 신뢰 경계 밖이고, v18 시절 캐시가 남아 있을 수 있다.
     같은 패치 기준선은 받지 않는다. 정제기를 실제로 돌려서 확인한다. */
  const fnSrc=name=>{
    const i=html.indexOf(`function ${name}(`);assert.ok(i>=0,`v19: cannot find ${name}`);
    let d=0,j=html.indexOf('{',i);
    for(;j<html.length;j++){if(html[j]==='{')d++;else if(html[j]==='}'&&--d===0)break;}
    return html.slice(i,j+1);
  };
  const byEnStub=Object.fromEntries(champions.map(r=>[r[1],true]));
  const S=new Function('byEn','ROLE_KEYS',
    ['isPatchBaseline','sanitizeStatsTable','sanitizeStatsPayload','sanitizeByPatch'].map(fnSrc).join('\n')
    +'\nreturn {isPatchBaseline,sanitizeStatsPayload,sanitizeByPatch};')(byEnStub,['top','jug','mid','adc','sup']);
  const okRow={Ahri:{mid:{win:51,pick:4,ban:1}}};
  const pay=(patch,prevPatch)=>({patch,updated:'2026-10-05',brackets:{diamond:{stats:okRow}},
    prev:{patch:prevPatch,updated:'2026-10-04',brackets:{diamond:{stats:okRow}}}});
  assert.equal(S.sanitizeStatsPayload(pay('7.3a','7.3a')).prev,undefined,
    'v19: a same-patch (day-over-day) baseline must be refused, even from cache');
  assert.equal(S.sanitizeStatsPayload(pay('7.3a','7.3')).prev.patch,'7.3','v19: a previous-patch baseline is kept');
  assert.equal(S.isPatchBaseline('7.3a',null),false);
  // 실제 배포 파일이 앱 정제기를 통과하고, 압축 행이 앱 형식으로 펼쳐지는지.
  const bp=S.sanitizeByPatch(byPatch);
  assert.ok(bp&&bp[latest.patch]&&Object.keys(bp[latest.patch].brackets.diamond).length>=100,
    'v19: the shipped by-patch table must survive the app sanitizer');
  const anyMain=Object.values(bp).some(p=>Object.values(p.brackets.diamond).some(r=>Object.values(r).some(x=>x.main===1)));
  assert.ok(anyMain,'v19: main-lane flags must survive (enemy lane assignment uses them)');
  assert.equal(S.sanitizeByPatch({patches:{'<x>':{from:'2026-01-01',to:'2026-01-02',brackets:{diamond:okRow}}}}),null,
    'v19: unsafe patch labels must be dropped');

  // 자기 채점은 판마다 그 판 당시 패치의 표로 바꿔 끼우고, 반드시 되돌린다.
  assert.ok(/const hist=statsForMatch\(m\), tbl=hist\?hist\.tbl:savedStats;/.test(html),
    'v19: replay must score each game with the stats of its own patch');
  assert.ok(/if\(ROLE_STATS!==savedStats\|\|ROLE_STATS_PREV!==savedPrev\)\{ROLE_STATS=savedStats;ROLE_STATS_PREV=savedPrev;_asgKey=null;\}/.test(html),
    'v19: replay must restore the live stats (and drop the lane-assignment cache) in finally');
  assert.ok(/asOf:hist\?hist\.how:'today',/.test(html),'v19: each replayed game records what it was scored with');
  assert.ok(/out\.asOf=\{n:R\.length,exact:c\('exact'\)/.test(html)&&/class="dxs asofwarn"/.test(html),
    'v19: the axis card must say which stats it scored with, and warn when it used today’s');
  assert.ok(/loadStatsByPatch\(\);\n  loadPatchNotes\(\);\n\}\)\(\);/.test(html),'v19/v21: the per-patch table and the patch notes must be loaded at startup');
  assert.ok(/STATS_BY_PATCH=t;\n\s*_byPatchOrder=[^\n]*\n\s*bumpEngineData\(\);/.test(html),
    'v19: adopting the table must invalidate the self-check caches');

  // 추세는 사실로만: 점수 반영 0, 판 전체 이동은 빼고, '상승세/하락세'라고 부르지 않는다.
  assert.ok(/const MOMENTUM_K=0;/.test(html),'v19: trend must not be extrapolated into the score');
  assert.ok(/clamp\(trend\*MOMENTUM_K,/.test(html)&&!/trend\*1\.2/.test(html),'v19: the 1.2x momentum must be gone');
  assert.ok(!/score\+=Math\.min\(t,3\)\*2/.test(html),'v19: ban threat must not add the trend either');
  assert.ok(/return \+\(now\.win-prev\.win-trendOffset\(\)\)\.toFixed\(2\);/.test(html),
    'v19: trend must be relative to the field');
  assert.ok(!/패치 상승세|패치 하락세/.test(html.replace(/\/\*[\s\S]*?\*\//g,'')),
    'v19: "상승세/하락세" implies it will continue — it did not');
  assert.ok(!/메타\(\+패치 추세\)/.test(html),'v19: the legend must not claim the trend is in the score');
  assert.ok(/let ROLE_STATS_PREV=\(window\.WR_STATS_META&&isPatchBaseline\(/.test(html),
    'v19: the bundled snapshot must not show a same-patch trend either');
}


/* ============ [v20] 실제로 돌려 보는 검사 ============
   v19 까지의 검사는 대부분 소스 정규식이었다. 감사에서 확인된 사실: replayPass 가 옛 판을
   오늘 통계로 채점하는 한 토큰 돌연변이, 채점 전에 결과를 famMap 에 섞는(사후편향)
   돌연변이, trendOffset 을 0 으로 만드는 돌연변이가 전부 통과했다. 아래는 엔진을 vm 에
   올려 놓고 실제 값을 본다. */
{
  const {loadEngine}=await import('./engine.mjs');
  const fresh=()=>loadEngine();
  const NOW=Date.now();
  const E=fresh();
  const ahri=E.byEn['Ahri'], lux=E.byEn['Lux'], zed=E.byEn['Zed'], shen=E.byEn['Shen'], galio=E.byEn['Galio'];
  assert.ok(ahri&&lux&&zed&&shen&&galio,'v20: fixture champions must exist');
  const mk=(o)=>E.migrateMatch(Object.assign({lane:'mid',ally:[],enemy:[],won:true},o));

  /* --- 신뢰 경계: 조회표 프로토타입, 가져온 백업, 가중치, 가이드 --- */
  assert.equal(E.byEn['constructor'],undefined,'v20: lookup tables must not expose Object.prototype names');
  assert.equal(E.hasOwn(E.sanitizeStatsTable({constructor:{mid:{win:50,pick:5,ban:1}}}),'constructor'),false,
    'v20: a remote champion named "constructor" must not become a stats row');
  {
    const w=E.sanitizeWeights(JSON.parse('{"__proto__":{"evil":1},"comfort":50,"junk":1}'));
    assert.equal(w.evil,undefined,'v20: a "__proto__" key in stored weights must not re-point the prototype');
    assert.ok(!('evil' in w),'v20: nothing from the hostile key may be reachable through the prototype chain');
    assert.equal(w.junk,undefined,'v20: unknown weight keys must be dropped');
    assert.equal(w.comfort,50);
  }
  {
    const m=mk({pick:ahri.id,t:1e20,patch:'7.3a<b>',sourcePatch:'7.3a',modelVersion:'<img src=x>',junk:'x'.repeat(50),
      scoreSnapshot:{total:'77',meta:NaN,comfort:140},bracket:'master'});
    assert.ok(m.t>946684800000&&m.t<=NOW+86400000,'v20: an out-of-range timestamp must be replaced, not kept');
    assert.equal(m.patch,undefined,'v20: a patch label with markup must be dropped (it is rendered)');
    assert.equal(m.sourcePatch,'7.3a');
    assert.equal(m.modelVersion,undefined,'v20: modelVersion must be validated — it is rendered into innerHTML');
    assert.equal(m.junk,undefined,'v20: unknown backup fields must not be persisted');
    assert.equal(JSON.stringify(m.scoreSnapshot),'{"total":77,"comfort":100}','v20: scoreSnapshot fields must be numeric and clamped');
    assert.equal(m.bracket,'master','v20: the bracket in use must survive migration');
    assert.equal(mk({pick:ahri.id,modelVersion:'19.0.0-asof-replay'}).modelVersion,'19.0.0-asof-replay');
  }
  {
    const m1=mk({pick:'NoSuchChamp'}); assert.equal(m1.pick,null); assert.equal(m1.pickRaw,'NoSuchChamp');
    const m2=E.migrateMatch(JSON.parse(JSON.stringify(m1)));
    assert.equal(m2.pickRaw,'NoSuchChamp','v20: pickRaw must survive re-migration (it was deleted on the first boot)');
    const m3=E.migrateMatch({pick:null,pickRaw:ahri.key,lane:'mid',t:NOW-5e6});
    assert.equal(m3.pick,ahri.id,'v20: a repaired DB must restore the pick from pickRaw');
    assert.equal(m3.pickRaw,undefined);
    assert.equal(mk({pick:'<img src=x onerror=1>'}).pickRaw,undefined,'v20: pickRaw is shown on screen — unsafe strings are not kept');
  }
  {
    const g=E.sanitizeGuides({champions:{
      Ahri:{slug:'ahri" onclick="x',summaryKo:['<img src=x onerror=1>','ok'],chapters:[{t:'Early',tKo:'초반',ko:['<b>x</b>']}],
            counteredBy:[{slug:'zed',lane:'mid'},{slug:'bad slug'}],synergy:'nope'},
      Nobody:{slug:'nobody'}, constructor:{slug:'abc'}}});
    assert.ok(g&&g.Ahri,'v20: known champions survive the guide sanitizer');
    assert.equal(g.Nobody,undefined,'v20: unknown guide champions are dropped');
    assert.equal(E.hasOwn(g,'constructor'),false);
    assert.equal(g.Ahri.slug,undefined,'v20: a slug that is not /^[a-z0-9-]+$/ must be dropped (it goes into href)');
    // vm 영역의 배열은 strict deepEqual 로 호스트 배열과 비교할 수 없다 — JSON 으로 견준다.
    assert.equal(JSON.stringify(g.Ahri.summaryKo),'["img src=x onerror=1","ok"]','v20: angle brackets are stripped from guide text');
    assert.equal(JSON.stringify(g.Ahri.counteredBy),'[{"slug":"zed","lane":"mid"}]');
    assert.equal(JSON.stringify(g.Ahri.synergy),'[]');
    assert.equal(g.Ahri.chapters[0].ko[0],'bx/b');
  }
  assert.ok(/const raw=await res\.json\(\), g=sanitizeGuides\(raw\);/.test(html)&&/const raw=JSON\.parse\(cached\.value\), g=sanitizeGuides\(raw\);/.test(html)
    &&!/GUIDES=(?!g[; ]|null)/.test(html.replace('let GUIDES=null','')),
    'v20: both guide paths (network and cache) must go through the sanitizer');
  assert.ok(/<li>\$\{esc\(x\)\}<\/li>/.test(html)&&/href="\$\{esc\(url\)\}"/.test(html),'v20: tactics panel must escape guide strings');
  assert.ok(/<span class="nm">\$\{esc\(k\)\}/.test(html),'v20: the version table must escape the stored modelVersion');
  assert.equal(E.sanitizeStatsPayload({patch:'7.3a',updated:'2026-99-99',brackets:{diamond:{stats:{Ahri:{mid:{win:50,pick:5,ban:1}}}}}}),null,
    'v20: "updated" must be a real date, not just date-shaped');

  /* --- 패치별 통계로 채점한다는 말이 사실인지 — statsForMatch 와 replayPass 를 실제로 돌린다 --- */
  {
    const R=fresh();
    const A=R.byEn['Ahri'];
    const base=t=>({lane:'mid',pick:A.id,ally:[],enemy:[],won:true,t});
    const ms=[
      R.migrateMatch(Object.assign(base(NOW-9e6),{patch:'9.1'})),                      // exact, diamond
      R.migrateMatch(Object.assign(base(NOW-8e6),{patch:'9.2'})),                      // exact, diamond
      R.migrateMatch(Object.assign(base(NOW-7e6),{patch:'9.2',bracket:'master'})),     // exact, master table
      R.migrateMatch(Object.assign(base(NOW-6e6),{patch:'9.1',bracket:'master'})),     // 9.1 has no master → bracket fallback
      R.migrateMatch(Object.assign(base(Date.parse('2026-01-15T00:00:00Z')),{})),      // no patch → by date → 9.2
      R.migrateMatch(Object.assign(base(Date.parse('2025-12-01T00:00:00Z')),{})),      // before any archive
    ];
    ms.forEach(m=>R.live.matches.push(m)); R.computeFam();
    const today=R.replayPass(false);
    assert.equal(today.length,6); assert.ok(today.every(r=>r.asOf==='today'),'v20: without a per-patch table every row is scored with today');
    const liveBefore=R.live.ROLE_STATS;
    assert.ok(R.adoptByPatch({v:1,patches:{
      // 메타 축은 28~84 로 잘리므로 극단값(70/30/90)을 쓰면 위에서 같아진다 — 구간 안의 값으로 둔다.
      '9.1':{from:'2026-01-01',to:'2026-01-10',days:10,brackets:{diamond:{Ahri:{mid:[56,10,1,1]}}}},
      '9.2':{from:'2026-01-11',to:'2026-01-20',days:10,brackets:{diamond:{Ahri:{mid:[48,10,1,1]}},master:{Ahri:{mid:[60,10,1,1]}}}}}}),
      'v20: fixture by-patch table must be adopted');
    const how=ms.map(m=>R.statsForMatch(m));
    assert.deepEqual(how.map(h=>h&&h.how),['exact','exact','exact','bracket','date','before'],'v20: statsForMatch must say how each table was chosen');
    assert.deepEqual(how.map(h=>h&&h.patch),['9.1','9.2','9.2','9.1','9.2','9.1']);
    assert.deepEqual(how.map(h=>h&&h.bracket),['diamond','diamond','master','diamond','diamond','diamond']);
    assert.equal(how[2].tbl.Ahri.mid.win,60,'v20: a game logged on Master+ is scored with the Master+ table of its patch');
    assert.doesNotThrow(()=>R.statsForMatch({patch:'constructor',t:NOW,lane:'mid'}),'v20: hostile patch names must not throw');
    assert.doesNotThrow(()=>R.statsForMatch({patch:'9.1',t:1e20,lane:'mid'}),'v20: an invalid date must not throw');
    // replayPass 는 시간순으로 돌리므로 행을 판의 t 로 찾는다.
    const byT=new Map(R.replayPass(false).map(r=>[r.m.t,r])), rows=ms.map(m=>byT.get(m.t));
    assert.deepEqual(rows.map(r=>r.asOf),['exact','exact','exact','bracket','date','before'],'v20: replay rows must carry the class, not a boolean');
    assert.ok(rows[0].tier>rows[1].tier,'v20: the 9.1 game (56%) must score higher than the 9.2 game (48%) — the stats really were swapped');
    assert.ok(rows[2].tier>rows[0].tier,'v20: the Master+ game (60%) must score highest');
    assert.strictEqual(R.live.ROLE_STATS,liveBefore,'v20: replay must restore the live stats table');
    const A2=R.analysisModel();
    assert.deepEqual([A2.asOf.exact,A2.asOf.bracket,A2.asOf.date,A2.asOf.before,A2.asOf.today],[3,1,1,1,0],'v20: the axis card counts every class');
  }
  assert.ok(/기록된 패치·구간의 통계/.test(html)&&/그 패치에 기록된 구간 표가 없어 Diamond\+ 표/.test(html),
    'v20: the card must say when a table was substituted');
  assert.ok(/bracket:appliedBracket,familiarFirst:lastFamiliarBumped\?1:undefined,/.test(html),
    'v20: each game must record the bracket in use, and the re-rank flag only when a re-rank happened');

  /* --- 사후편향: 그 판의 결과를 그 판의 채점에 섞지 않는다 --- */
  {
    const P=fresh(), Q=fresh(); const A=P.byEn['Ahri'];
    const g=(i,won)=>({lane:'mid',pick:A.id,ally:[],enemy:[],won,t:NOW-(10-i)*1e6,patch:'7.3a'});
    [g(1,false),g(2,false),g(3,false),g(4,true)].forEach(m=>P.live.matches.push(P.migrateMatch(m))); P.computeFam();
    [g(1,false),g(2,false),g(3,false)].forEach(m=>Q.live.matches.push(Q.migrateMatch(m))); Q.computeFam();
    /* 행마다 '그 판 이전까지만' 접은 엔진의 값과 같아야 한다. 마지막 행만 보면 3패+1승(40)이
       3패(40)와 우연히 같아 사후편향 돌연변이가 살아남았다 — 네 행을 전부 본다. */
    const expected=[0,1,2,3].map(k=>{const Z=fresh();for(let i=1;i<=k;i++)Z.live.matches.push(Z.migrateMatch(g(i,false)));Z.computeFam();Z.state.lane='mid';Z.state.ally=[];Z.state.enemy=[];return Z.score(A).base;});
    const rows=P.replayPass(false);
    // rows 는 vm 영역 배열이라 .map 결과도 vm Array 다 — 호스트 배열로 옮겨 비교한다.
    assert.deepEqual(Array.from(rows,r=>r.base),expected,`v20: each replayed game must be scored from the games before it only (got ${Array.from(rows,r=>r.base)}, expected ${expected})`);
    assert.ok(expected[0]>expected[3],'sanity: three losses must lower comfort');
  }

  /* --- 추세: 판 전체 이동을 뺀 값, 픽률 가중, 저픽률 제외 --- */
  {
    const T=fresh();
    const pay=(cur,prev)=>({patch:'9.2',updated:'2026-01-20',url:'https://x.y/z',source:'t',
      brackets:{diamond:{label:'Diamond+',stats:cur}},prev:{patch:'9.1',updated:'2026-01-10',brackets:{diamond:{stats:prev}}}});
    const row=(w,p)=>({mid:{win:w,pick:p,ban:1}});
    assert.ok(T.applyStatsPayload(T.sanitizeStatsPayload(pay({Ahri:row(52,5),Lux:row(52,5),Zed:row(52,0.5)},{Ahri:row(50,5),Lux:row(50,5),Zed:row(40,0.5)})),'t'));
    assert.ok(Math.abs(T.trendOffset()-2)<1e-9,'v20: when every champion rose 2%p the field offset is 2');
    assert.equal(T.trendOf(T.byEn['Ahri'],'mid'),0,'v20: a champion that moved with the field has no trend');
    assert.equal(T.trendOf(T.byEn['Zed'],'mid'),null,'v20: rows under 1% pick get no trend and must not enter the offset');
    assert.ok(T.applyStatsPayload(T.sanitizeStatsPayload(pay({Ahri:row(54,9),Lux:row(50,1)},{Ahri:row(50,9),Lux:row(50,1)})),'t'));
    assert.ok(Math.abs(T.trendOffset()-3.6)<1e-9,'v20: the offset is pick-weighted (4@9 and 0@1 → 3.6)');
    assert.ok(Math.abs(T.trendOf(T.byEn['Ahri'],'mid')-0.4)<1e-9);
  }
  assert.equal(E.TREND_BADGE,1,'v20: one trend threshold');
  assert.ok(!/s\.trend<=-1\.5\)/.test(html)&&!/t<=-1\?' ▼'/.test(html)&&!/s\.trend>=0\.75\?'up'/.test(html),
    'v20: every trend cut-off must use TREND_BADGE');
  assert.ok(/\$\{META_SNAPSHOT\.prevPatch\} 대비 \$\{s\.trend>0\?'▲'/.test(html),'v20: the card chip must name the patch it compares with');
  assert.ok(/판 전체가 같이 움직인/.test(html),'v20: the chip tooltip must disclose the field offset');

  /* --- 밴 추천의 '내 주력'은 엔진이 쓰는 숙련값으로 --- */
  {
    const B=fresh(); const S=B.byEn['Shen'], G=B.byEn['Galio'];
    B.live.pool[S.id]={comfort:80};
    for(let i=0;i<6;i++)B.live.matches.push(B.migrateMatch({lane:'top',pick:S.id,won:false,ally:[],enemy:[],t:NOW-(20-i)*1e6}));
    for(let i=0;i<12;i++)B.live.matches.push(B.migrateMatch({lane:'mid',pick:G.id,won:true,perf:'good',ally:[],enemy:[],t:NOW-(13-i)*1e6}));
    B.computeFam();
    const mains=B.myMains().map(c=>c.en);
    assert.ok(!mains.includes('Shen'),'v20: a champion with 6 recorded losses is not a "main" just because the pool says 80');
    assert.ok(mains.includes('Galio'),'v20: a champion the engine rates ≥60 from results is a main even with no pool entry');
    // [v21] 자주 쓰는 챔(8판 이상·숙련 50 이상)은 주력이 아니어도 밴 추천에서 뺀다.
    {
      const M=B.byEn['Malphite'];
      for(let i=0;i<10;i++)B.live.matches.push(B.migrateMatch({lane:'top',pick:M.id,won:i%3!==0,ally:[],enemy:[],t:NOW-(60-i)*1e6}));   // 6승 4패
      B.computeFam();
      const eff=B.effectiveComfort(M.id,null).value;
      assert.ok(eff>=50&&eff<60,`fixture: Malphite must sit between 50 and 60 (got ${eff})`);
      assert.ok(B.myRegulars().some(c=>c.en==='Malphite'),'v21: 10 games at comfort 50+ is a regular');
      B.state.lane='top';B.state.ally=[];B.state.enemy=[];B.state.bans=[];
      assert.ok(!B.banSuggestions().some(x=>x.c&&x.c.en==='Malphite'),'v21: the app must not tell the user to ban a champion they play regularly');
      /* [v24] 위 검사는 말파이트가 원래 밴 상위 3위 밖이라 제외 로직을 빼도 통과했다(돌연변이 생존).
         지금 통계에서 실제 밴 1위인 챔(X)을 골라, 자주 쓰게 되면 목록에서 빠지는지 본다. */
      const X=B.banSuggestions()[0].c;
      assert.ok(!B.myRegulars().some(c=>c.id===X.id),'fixture: the current #1 ban is not yet a regular');
      for(let i=0;i<10;i++)B.live.matches.push(B.migrateMatch({lane:'top',pick:X.id,won:i%3!==0,ally:[],enemy:[],t:NOW-(90-i)*1e6}));
      B.computeFam();
      assert.ok(B.myRegulars().some(c=>c.id===X.id),'fixture: 10 games at 6-4 makes it a regular');
      assert.ok(!B.banSuggestions().some(x=>x.c&&x.c.id===X.id),'v24: the #1 ban disappears once the user plays it regularly ('+X.en+')');
    }
    // 챔폭을 바꾸면 자기 채점 키가 바뀌어야 한다(캐시가 옛 챔폭으로 남는 사고)
    const k1=B.selfCheckKey(); B.live.pool[G.id]={comfort:70}; const k2=B.selfCheckKey();
    assert.notEqual(k1,k2,'v20: editing the pool must invalidate the self-check cache key');
  }

  /* --- 분석 탭: 능력 창, 양측 꼬리, 성과 정의 --- */
  {
    const C=fresh(); const A=C.byEn['Ahri'];
    for(let i=0;i<10;i++)C.live.matches.push(C.migrateMatch({lane:'mid',pick:A.id,won:i%2===0,modelVersion:'7.0.0',ally:[],enemy:[],t:NOW-(40-i)*1e6}));
    for(let i=0;i<10;i++)C.live.matches.push(C.migrateMatch({lane:'mid',pick:A.id,won:i%2===0,modelVersion:'8.4.0',teamIssue:(i===1||i===3)?1:undefined,ally:[],enemy:[],t:NOW-(20-i)*1e6}));
    C.computeFam();
    const M=C.analysisModel();
    assert.deepEqual([M.teamIssue.n,M.teamIssue.capable,M.teamIssue.all,M.teamIssue.rest],[2,10,20,8],
      'v20: the team-issue share must be taken over games that could carry the flag (v8.1+)');
  }
  {
    const D=fresh(); const A=D.byEn['Ahri'];
    const wins=[...Array(30)].map((_,i)=>i%2===0).concat([true,true,false,false,false,false,false,false,false,false]);
    wins.forEach((w,i)=>D.live.matches.push(D.migrateMatch({lane:'mid',pick:A.id,won:w,ally:[],enemy:[],t:NOW-(50-i)*1e6})));
    D.computeFam();
    const M=D.analysisModel();
    const binomAtMost=(k,n,p)=>{let s=0;for(let i=0;i<=k;i++){let c=1;for(let j=0;j<i;j++)c=c*(n-j)/(j+1);s+=c*Math.pow(p,i)*Math.pow(1-p,n-i);}return s;};
    const base=Math.max(0.35,Math.min(0.65,17/40)), lo=binomAtMost(2,10,base), hi=1-binomAtMost(1,10,base);
    assert.ok(Math.abs(M.last10P-Math.min(1,2*Math.min(lo,hi)))<1e-9,'v20: the banner probability must be two-sided like the diagnosis card');
  }
  assert.ok(/f\.gsum\+=PERF\[m\.perf\]\.v;/.test(html)&&/성과 \$\{Math\.round\(fm\.gsum\/fm\.graded\*100\)\}/.test(html)
    &&/성과 \$\{Math\.round\(r\.p\/r\.g\*100\)\}/.test(html)&&/avg:graded\.length\?graded\.reduce\(\(a,m\)=>a\+PERF\[m\.perf\]\.v,0\)/.test(html),
    'v20: "성과" must be one definition everywhere — the mean of entered grades, without the win/loss blend');
  {
    const F=fresh(); const A=F.byEn['Ahri'];
    [{won:true,perf:'mvp'},{won:false},{won:false,perf:'bad'}].forEach((o,i)=>F.live.matches.push(F.migrateMatch(Object.assign({lane:'mid',pick:A.id,ally:[],enemy:[],t:NOW-(9-i)*1e6},o))));
    F.computeFam();
    const f=F.live.famMap[A.id];   // famMap 은 computeFam 때 새 객체로 바뀐다 — 라이브 바인딩으로 본다
    assert.equal(f.graded,2); assert.ok(Math.abs(f.gsum-(F.PERF.mvp.v+F.PERF.bad.v))<1e-9,'v20: gsum is the sum of raw grades');
  }
  // 같은 가족, 같은 보정 — 라인 항목 이중 보정과 패치 항목 무보정이 함께 사라져야 한다
  assert.ok(!/selP\(laneShift\.p,lanesSeen\.length\)/.test(html),'v20: the lane item must not be pre-corrected');
  assert.ok(/const fam=items\.length\+\(laneShift\?Math\.max\(0,lanesSeen\.length-1\):0\);/.test(html)
    &&/items\.forEach\(x=>\{x\.p=selP\(x\.p,fam\);/.test(html),'v20: one family size for p and need, patch row included');
  assert.ok(!/if\(x\.isWinrate\)return;/.test(html),'v20: the patch row is one of the searched hypotheses');
  // 기록 탭: top3 이전 판은 '이탈'이 아니라 분류 불가
  assert.ok(/\?'pre':\(m\.top!=null&&m\.pick===m\.top\)\?'f'/.test(html)&&/추천 기록 전/.test(html),
    'v20: games recorded before top3 existed must not be counted as deviations');
  // 순응도 카드의 문장은 계산에서 나온다
  assert.ok(/scoreTop1:mean\(snap\(top1\),m=>m\.scoreSnapshot\.total\),scoreDevi:mean\(snap\(devi\)/.test(html),
    'v20: the adherence card must compute the score comparison it states');
  assert.ok(!/이 앱의 유일한 단정형 조언/.test(html),'v20: no hard-coded README conclusions in cards');
  // 메타 중심 모드 문구가 score() 와 맞는지
  assert.ok(!/숙련 제외'/.test(html)&&!/숙련도는 메타 중심 모드에서 제외/.test(html)&&!/메타 중심 모드에서는 사용하지 않습니다/.test(html),
    'v20: meta mode applies comfort at 35–85% — the copy must not say it is excluded');
  assert.ok(/W\.comfort\*\(0\.35\+0\.5\*evidence\)/.test(html),'v20: (anchor) the 35–85% rule the copy now describes');
  // 통제 불가 / 첫 픽 / 스파크라인 문구
  assert.ok(!/챔피언 평가에서 제외됩니다/.test(html)&&!/챔피언 평가에서 제외돼/.test(html),'v20: a team-issue loss is neutral (0.5), not excluded');
  assert.ok(/vs 2~3판째 \$\{Math\.round\(fpf\.early\.w/.test(html),'v20: the first-pick badge must name the bucket it compares with');
  assert.ok(/<span>최근 \$\{a\.n\}판<\/span>/.test(html),'v20: sparkline axis must show the real count');
  // 배지 포화
  assert.ok(/const uniqTop=key=>/.test(html)&&/topConfidence!=null&&s\.confidence===topConfidence/.test(html)
    &&/const topConfidence=uniqTop\('confidence'\);/.test(html)&&/const topCounter=uniqTop\('counterAxis'\);/.test(html),
    'v20: 안전픽/카운터픽 only for a unique leader');
  // '성과'라는 이름으로 승패 섞인 perfValue 평균을 찍는 곳이 남아 있으면 안 된다(기록 탭 통계 카드 포함)
  assert.ok(!/reduce\(\(a,m\)=>a\+perfValue\(m\),0\)/.test(html),'v20: no on-screen "성과" average may use the outcome-blended perfValue');
  assert.ok(/g\.reduce\(\(a,m\)=>a\+PERF\[m\.perf\]\.v,0\)\/g\.length\*100\)\}<small>\/100 \(\$\{g\.length\}판 · 등급만\)/.test(html),
    'v20: the records-tab average uses grades only and says so');
  // 가져오기 되돌리기는 빼기
  assert.ok(/const undoImport=s\.reason==='import';/.test(html)&&/const kept=matches\.filter\(m=>m\.t>since\);/.test(html),
    'v20: rolling back an import must remove the imported games and keep later ones');
  // 자동 백업은 첫 저장 뒤에만 '켜짐'
  assert.ok(!/autoBackupHandle=h;autoBackupState='ready';/.test(html)&&/const ok=await autoBackupWrite\(false\);/.test(html),
    'v20: auto-backup must not report success before the first write succeeded');
  assert.ok(/_skipAutoBackupOnce=true;/.test(html)&&/if\(_skipAutoBackupOnce\)\{_skipAutoBackupOnce=false;return;\}/.test(html),
    'v20: clearing all games must not overwrite the backup file with an empty list');
  assert.ok(/if\(matches\.length\)\{try\{await window\.storage\.set\('wr_seeded','1'\);\}catch\(e\)\{\} return false;\}/.test(html),
    'v20: a device with records is marked seeded so a cleared history is not resurrected');
  // [v24] 라인 '확실히 잘 됨/안 됨' 꼬리표는 라인 나머지와 비교해 보정 후에도 유의할 때만.
  {
    const X=fresh(); await new Promise(r=>setTimeout(r,20));
    const ids=X.DB.map(c=>c.id), M=X.live.matches; let t=NOW-500*1e6;
    const push=(id,won)=>M.push(X.migrateMatch({schema:5,lane:'mid',pick:id,top:id,top3:[],ally:[],enemy:[],won,t:t+=1e6}));
    push(ids[0],true);push(ids[0],true);push(ids[0],false);           // 3판 2승 — 예전엔 '유지'
    for(let i=0;i<30;i++)push(ids[1],i<26);                           // 30판 26승
    for(let i=0;i<30;i++)push(ids[2],i<6);                            // 30판 6승
    X.computeFam(); X.invalidateSelfCheck();
    const L=X.analysisModel().lanes.find(l=>l.k==='mid');
    assert.ok(!L.keep.some(c=>c.id===ids[0])&&!L.drop.some(c=>c.id===ids[0])&&L.plain.some(c=>c.id===ids[0]),
      'v24: 2 wins in 3 games is not a keep/drop verdict');
    assert.ok(L.keep.some(c=>c.id===ids[1]),'v24: a large significant gap still earns the keep label');
    assert.ok(L.drop.some(c=>c.id===ids[2]),'v24: and the drop label');
  }
  // [v24] 경험도 이득(4판째+ vs 2~3판째)이 유의하지 않으면 '주력을 좁히라'는 근거 문장이 붙지 않는다.
  {
    const X=fresh(); await new Promise(r=>setTimeout(r,20));
    const ids=X.DB.map(c=>c.id), M=X.live.matches; let t=NOW-700*1e6;
    const push=(id,won)=>M.push(X.migrateMatch({schema:5,lane:'mid',pick:id,top:id,top3:[],ally:[],enemy:[],won,t:t+=1e6}));
    for(let k=0;k<4;k++)for(let i=0;i<6;i++)push(ids[k],i%2===0);    // 4종 × 6판, 반반
    for(let k=4;k<34;k++)push(ids[k],k%2===0);                         // 30종 × 1판 — 흩어진 라인
    X.computeFam(); X.invalidateSelfCheck();
    const a=X.analysisModel();
    assert.ok(a.expGain&&!a.expGain.up,'v24: flat experience curve is not an experience gain');
    const sc=a.insights.find(x=>/챔이 흩어져 있습니다/.test(x.t));
    assert.ok(sc&&!/주력 수를 줄이는/.test(sc.d),'v24: the scatter fact must not carry unmeasured advice');
  }
  // [v24] 첫 픽 감점: 손해가 유의할 때만, 고정값. 못 읽은 픽은 첫 픽 묶음에 들어가지 않는다.
  {
    const X=fresh(); await new Promise(r=>setTimeout(r,20));
    const ids=X.DB.map(c=>c.id), M=X.live.matches; let t=NOW-400*1e6;
    const push=(id,won)=>M.push(X.migrateMatch({schema:5,lane:'mid',pick:id,top:id,top3:[],ally:[],enemy:[],won,t:t+=1e6}));
    X.state.lane='mid'; X.state.ally=[]; X.state.enemy=[]; X.state.bans=[];
    const fresh0=ids[ids.length-1];
    X.computeFam(); X.invalidateSelfCheck();
    assert.equal(X.score(X.byId[fresh0]).familiarity,0,'v24: no record, no measured first-pick loss, no penalty');
    for(let i=0;i<20;i++)push(ids[i],i<6);                          // 첫 판 20판 6승
    for(let i=0;i<15;i++){push(ids[i],true);push(ids[i],i<6);}      // 2~3판째 30판 21승
    X.computeFam(); X.invalidateSelfCheck();
    assert.ok(X.firstPickFact(),'v24: fixture must make the first-pick loss significant');
    assert.equal(X.score(X.byId[fresh0]).familiarity,-6,'v24: a measured first-pick loss gives the flat penalty');
    assert.equal(X.score(X.byId[ids[0]]).familiarity,0,'v24: champions already played are not first picks');
    const f0=X.firstPickFact().first.n;
    push('Ghost',false); X.computeFam(); X.invalidateSelfCheck();
    assert.equal(X.firstPickFact().first.n,f0,'v24: an unresolved pick is not a first pick');
    // 채점 재연은 그 판까지의 판만으로 감점을 켠다 — 초반 판에서 오늘의 사실을 미리 쓰면 안 된다.
    push(fresh0,false); X.computeFam(); X.invalidateSelfCheck();
    const rows=X.replayPass(false);
    assert.ok(rows.slice(0,20).every(r=>r.fp===0),'v24: replay must not apply today\'s first-pick fact to early games');
    assert.equal(rows[rows.length-1].fp,-6,'v24: once the loss was measured at that point, replay applies the penalty');
  }
  // 필요 판수는 p 와 같은 양측 검정에서 나온다(한쪽 꼬리로 바꾸면 46판처럼 2.7배 작게 나온다)
  {
    const g=E.gamesToDecide(27,50,23,50,1);
    assert.ok(Math.abs(g-1127)/1127<0.03,`v20: two-sided games-to-decide anchor (got ${g}, expect ≈1127)`);
  }
}

/* [v20] 파이프라인: 구간별 기준선, 단조 보호, 모르는 챔의 행 보존, by-patch 성장 */
{
  const {patchBaseline}=await import('../scripts/trend-baseline.mjs');
  const row=(win,pick=5)=>({win,pick,ban:1});
  const arc=(patch,updated,br)=>({patch,updated,brackets:Object.fromEntries(Object.entries(br).map(([k,st])=>[k,{stats:st}]))});
  const A=[
    arc('7.2e','2026-09-17',{diamond:{A:{mid:row(40)}},challenger:{A:{mid:row(60)}}}),
    arc('7.2e','2026-09-18',{diamond:{A:{mid:row(42)}},challenger:{A:{mid:row(62)}}}),
    arc('7.2e','2026-09-19',{diamond:{A:{mid:row(50)}}}),
    arc('7.2e','2026-09-20',{diamond:{A:{mid:row(52)}}}),
    arc('7.2e','2026-09-21',{diamond:{A:{mid:row(54)}}}),
    arc('7.3','2026-09-22',{diamond:{A:{mid:row(99)}},challenger:{A:{mid:row(99)}}}),
  ];
  const b=patchBaseline(A,'7.3');
  assert.equal(b.patch,'7.2e'); assert.equal(b.brackets.diamond.days,3); assert.equal(b.brackets.diamond.stats.A.mid.win,52);
  assert.ok(b.brackets.challenger,'v20: a bracket missing from the last days must still get a baseline from the days that have it');
  assert.deepEqual([b.brackets.challenger.days,b.brackets.challenger.from,b.brackets.challenger.updated,b.brackets.challenger.stats.A.mid.win],
    [2,'2026-09-17','2026-09-18',61]);
  /* [v24] 기대 구간을 하드코딩하지 않고 아카이브에서 다시 계산한다 — 업스트림이 구간을 늘리거나 줄여도
     '배포된 기준선이 직전 패치 자료가 있는 모든 구간을 덮는가'만 검사한다. */
  {
    const hist=new URL('../data/history/',import.meta.url);
    const arcs=fs.readdirSync(hist).filter(f=>/^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort()
      .map(f=>JSON.parse(fs.readFileSync(new URL(f,hist),'utf8'))).filter(a=>a.updated<latest.updated);
    const want=patchBaseline(arcs,latest.patch);
    if(want){
      assert.ok(latest.prev,'v20: a previous-patch baseline exists in the archives but was not shipped');
      assert.deepEqual(Object.keys(latest.prev.brackets).sort(),Object.keys(want.brackets).sort(),
        'v20: shipped baseline must cover every bracket that has previous-patch data');
    }
  }
  const fetchSrc=fs.readFileSync(new URL('../scripts/fetch-stats.mjs',import.meta.url),'utf8');
  assert.ok(/if\(!rebuild&&newestArchived&&updated<newestArchived\)\{/.test(fetchSrc),'v20: an older upstream "updated" must not rewind the data');
  assert.ok(/const knownOnly=\(stats,known\)=>/.test(fetchSrc)&&/stats:knownOnly\(b\.stats,known\)/.test(fetchSrc),
    'v20: outputs are filtered to known champions while the archive keeps unknown rows');
  const yml=fs.readFileSync(new URL('../.github/workflows/update-stats.yml',import.meta.url),'utf8');
  assert.ok(/git rebase origin\/main/.test(yml)&&/upload-artifact/.test(yml)&&/fetch-depth: 0/.test(yml),
    'v20: a rejected push must retry after rebasing and keep the snapshot as an artifact');
}


/* [v21] 패치 노트 레이어 — 통계와 별개의 층. 점수에는 넣지 않고, 통계 패치보다 오래된 노트는 숨긴다. */
{
  const {loadEngine}=await import('./engine.mjs');
  const E=loadEngine();
  const notes=JSON.parse(fs.readFileSync(new URL('../data/patch-notes.json',import.meta.url),'utf8'));
  // 배포 파일: 형식과 내용
  assert.match(notes.patch,/^\d+\.\d+[a-z]?$/,'v21: patch label format');
  assert.ok(isDate(notes.released),'v21: release date');
  assert.ok(notes.champions.length>=1&&notes.champions.every(c=>E.hasOwn(E.byEn,c.en)),'v21: every champion in the notes must exist in the DB');
  assert.ok(notes.champions.every(c=>['buff','nerf','adjust'].includes(c.dir)),'v21: dir enum');
  assert.ok(new Set(notes.champions.map(c=>c.en)).size===notes.champions.length,'v21: no duplicate champions');
  /* [v22] 여기서 '배포된 노트가 통계 패치보다 오래되면 실패'를 검사했었다. 그 검사가 봇을 죽였다:
     통계가 7.3e 로 넘어간 11-04 부터 8일 동안 매일 npm test 가 떨어져 스냅샷이 한 장도 커밋되지
     않았다(노트는 사람이 손으로 올리고 통계는 매일 자동으로 넘어간다). 앱은 오래된 노트를 스스로
     숨기므로(patchNotesApply) 그건 실패가 아니라 정상 상태다 — 아래에서 '숨긴다'를 실행으로 확인한다. */
  assert.ok(sw.includes("'./data/patch-notes.json'"),'v21: patch notes must be precached for offline');
  // 순서 비교
  assert.ok(E.cmpPatch('7.3d','7.3c')>0&&E.cmpPatch('7.4','7.3d')>0&&E.cmpPatch('8.0','7.9z')>0&&E.cmpPatch('7.3','7.3')===0&&E.cmpPatch('7.3','7.3a')<0,'v21: patch ordering');
  assert.equal(E.cmpPatch('x','7.3'),null,'v24: unparseable labels cannot be compared (not "equal")');
  assert.equal(E.cmpPatch('7.3.1','7.3g'),null); assert.equal(E.cmpPatch('7.3G','7.3g'),null);
  // 비교할 수 없는 라벨의 노트는 정제기에서 버리고, 설령 들어와도 '현재 패치'로 적용되지 않는다
  for(const bad of ['7.3.1','7.3G','7.3g2','x'])assert.equal(E.sanitizePatchNotes({patch:bad,champions:[{en:'Ahri',dir:'buff'}]}),null,'v24: rejects '+bad);
  // 정제기: 모르는 챔·잘못된 방향·마크업
  const p=E.sanitizePatchNotes({patch:'9.9a',released:'2026-11-01',source:'javascript:alert(1)',
    champions:[{en:'Ahri',dir:'buff',note:'<b>x</b> '+'y'.repeat(300)},{en:'Nobody',dir:'nerf'},{en:'Lux',dir:'sideways'},{en:'Ahri',dir:'nerf'},{en:'constructor',dir:'buff'}],
    items:[{name:'Thing',dir:'nerf',note:'<img>'},{name:'',dir:'buff'}]});
  assert.ok(p,'v21: sanitizer must keep a valid payload');
  assert.equal(p.champions.length,1,'v21: unknown champions, bad dirs and duplicates are dropped');
  assert.equal(p.champions[0].note.length,200,'v21: notes are length-capped');
  assert.ok(!/[<>]/.test(p.champions[0].note),'v21: markup stripped from notes');
  assert.equal(p.source,null,'v21: only https sources survive (it goes into href)');
  assert.equal(JSON.stringify(p.items),'[{"name":"Thing","dir":"nerf","note":"img"}]');
  assert.equal(E.sanitizePatchNotes({patch:'<7.3>',champions:[{en:'Ahri',dir:'buff'}]}),null,'v21: a bad patch label rejects the file');
  // 통계보다 오래된 노트는 적용되지 않는다
  assert.ok(E.adoptPatchNotes({patch:'1.0',champions:[{en:'Ahri',dir:'buff'}]}));
  assert.equal(E.patchNotesApply(),false,'v21: notes older than the stats patch must be hidden');
  assert.equal(E.patchNoteOf(E.byEn['Ahri']),null);
  assert.ok(E.adoptPatchNotes({patch:'99.9',champions:[{en:'Ahri',dir:'nerf',note:'n'}]}));
  assert.equal(E.patchNotesApply(),true);
  assert.equal(E.patchNoteOf(E.byEn['Ahri']).dir,'nerf');
  assert.equal(E.patchNoteOf(E.byEn['Lux']),null);
  // 화면: 배지·카드·진단 주석은 있고, 점수 경로에는 없다
  assert.ok(/const pn=patchNoteOf\(c\);\n    if\(pn\)badge\+=`<span class="bd-type pn \$\{pn\.dir\}"/.test(html),'v21: card badge from the notes');
  assert.ok(/renderAppMeta\(\);renderPatchCard\(\);/.test(html),'v21: the patch card renders with the board');
  assert.ok(/patchNotesMine\(\)\.map\(x=>esc\(byId\[x\.id\]\.kr\)\+PN_MARK\[x\.dir\]\)/.test(html),'v21: the diagnosis patch row names my changed champions');
  const scoreSrc=html.slice(html.indexOf('function score('),html.indexOf('function score(')+html.slice(html.indexOf('function score(')).indexOf('\n}\n'));
  assert.ok(!/patchNote|PATCH_NOTES/.test(scoreSrc),'v21: the notes must not enter score()');
}


/* [v21.1] scripts/trend-report.mjs — "새 패치에서 달라졌나"를 답하는 보고서.
   앱 배지와 같은 기준선(직전 패치 마지막 3일)·같은 보정(픽 가중 평균)을 쓰고,
   3일 미만이거나 직전 패치의 하루 폭 안이면 변화라고 말하지 않는다. */
{
  const {trendReport,fieldOffset,averageStats,noiseTable,formatReport}=await import('../scripts/trend-report.mjs');
  const row=(win,pick=5,ban=1)=>({win,pick,ban});
  const arc=(patch,updated,stats)=>({patch,updated,brackets:{diamond:{stats}}});
  const prev=[[50,50],[50.6,50.2],[49.4,49.8]].map(([a,b],i)=>arc('7.3c',`2026-10-2${i+2}`,{A:{top:row(a)},B:{mid:row(b)}}));
  const cur=(days)=>days.map(([a,b],i)=>arc('7.3d',`2026-10-3${i}`,{A:{top:row(a)},B:{mid:row(b)}}));
  // 보정 = 픽 가중 평균 변화 (A −3, B +0.1, 같은 픽률 → −1.45)
  assert.equal(+fieldOffset(averageStats(cur([[47,50.1]]).map(a=>a.brackets.diamond.stats)),averageStats(prev.map(a=>a.brackets.diamond.stats))).toFixed(2),-1.45);
  // 노이즈: 행별 SD·범위와 pooled SD
  const nz=noiseTable(prev.map(a=>a.brackets.diamond.stats));
  assert.equal(+nz.per.A.top.sd.toFixed(2),0.6); assert.equal(nz.per.A.top.min,49.4); assert.equal(+nz.pooledSd.toFixed(2),0.45);
  // 3일 미만이면 아무리 커도 판정하지 않는다
  let rep=trendReport([...prev,...cur([[47,50.1],[47,50.1]])],['A','B']);
  assert.equal(rep.prevPatch,'7.3c'); assert.equal(rep.days.length,2);
  assert.ok(/2일 — 3일 미만/.test(rep.rows[0].verdict),'trend-report: two archives is not a trend');
  // 3일: A 는 띠(±1.2) 밖이고 범위 밖 → 하락. B 는 보정 변화가 띠보다 커도 7.3c 하루 폭 안 → 변화 아님
  rep=trendReport([...prev,...cur([[47,50.1],[47,50.1],[47,50.1]])],['A','B']);
  const A=rep.rows.find(r=>r.name==='A'), Bm=rep.rows.find(r=>r.name==='B');
  assert.equal(A.delta.win,-3); assert.equal(A.centered,-1.55); assert.equal(A.band,1.2); assert.ok(A.outsideRange);
  assert.equal(A.verdict,'노이즈 밖 — 하락'); assert.equal(A.pct,0);
  assert.ok(!Bm.outsideRange&&/노이즈 안/.test(Bm.verdict),'trend-report: inside the previous patch daily range is not a change');
  // 픽률 1% 미만은 보류. 직전 패치가 없으면 보고서가 아니라 오류 문장
  const low=trendReport([...prev,...cur([[47,50.1],[47,50.1],[47,50.1]]).map(a=>{a.brackets.diamond.stats.A.top.pick=0.5;return a;})],['A']);
  assert.ok(/픽률 1% 미만/.test(low.rows[0].verdict));
  assert.ok(/직전 패치/.test(trendReport(cur([[47,50.1]]),['A']).error));
  const txt=formatReport(rep,n=>n==='A'?'에이(A)':n);
  assert.ok(/패치 추세 — 7\.3d \(아카이브 3일/.test(txt)&&/에이\(A\) top  승률 50\.00 → 47\.00 \(-3\.00, 보정 -1\.55\)/.test(txt)&&/판정: 노이즈 밖 — 하락/.test(txt),'trend-report: the text says what it measured');
}


/* [v21.1] '맨날 같은 챔' — 표시만 바꾸고 점수는 그대로. 동률권·자료 없음·상성만 본 줄. */
{
  const {loadEngine}=await import('./engine.mjs');
  const E=loadEngine(); await new Promise(r=>setTimeout(r,30));
  const st=E.state, M=E.byEn['Malphite'];
  // 자료 없음: 탱커 vs 전사, 가이드·유명 상성 없음, 추정 항목 모두 0 → 'none' 과 문구, 점수 기여 0
  st.lane='top'; st.ally=[]; st.enemy=[E.byEn['Darius'].id]; st.bans=[]; st.laneMark=E.byEn['Darius'].id;
  let s=E.score(M);
  assert.equal(s.lanerEvidence,'none','v21.1: tank vs fighter with no data is "no data", not neutral');
  assert.ok(s.cNotes.some(n=>/라인 상성 자료 없음 — 0점으로 계산/.test(n)),'v21.1: the card says the matchup is unknown');
  // 유명 상성 표에 있는 쌍은 'data'
  st.enemy=[E.byEn['Yasuo'].id]; st.laneMark=E.byEn['Yasuo'].id;
  assert.equal(E.score(M).lanerEvidence,'data');
  // 상대가 없으면 판단 자체가 없다
  st.enemy=[]; st.laneMark=null;
  assert.equal(E.score(M).lanerEvidence,null);
  // 동률권: 최고점과 TIE_BAND 미만 차이만, 최대 3명, 점수 순
  assert.equal(E.TIE_BAND,2);
  const fake=(kr,total,counterAxis=50,extra={})=>({c:{id:kr,kr},s:{total,counterAxis,...extra}});
  const g=E.tieGroup([fake('B',59.5),fake('A',60),fake('C',58.1),fake('D',57.9),fake('E',59.9)]);
  assert.deepEqual(Array.from(g,x=>x.c.kr),['A','E','B'],'v21.1: tie group is top-3 within the band, by score');
  assert.equal(E.tieGroup([fake('A',60),fake('B',57.5)]).length,1,'v21.1: a 2.5-point lead is a real #1');
  // 손에 익은 픽 우선으로 순서가 바뀌어도 동률권은 점수로 잰다
  assert.deepEqual(Array.from(E.tieGroup([fake('B',58.5),fake('A',60)]),x=>x.c.kr),['A','B']);
  // 상성만 본 줄: 적이 없으면 없음, 1순위가 최고면 그렇게, 아니면 최고 상성 챔과 두 값
  st.enemy=[]; assert.equal(E.counterLine([fake('A',60,55)],fake('A',60,55)),'');
  st.enemy=[E.byEn['Darius'].id];
  const P=fake('A',60,52,{laner:{kr:'다리우스'},lanerEvidence:'none'});
  let t=E.counterLine([P,fake('B',58,70)],P).replace(/<[^>]+>/g,'');
  assert.ok(/상성만 보면 B \(상성 70 vs 1순위 52\)/.test(t)&&/1순위의 상대 다리우스 라인 상성은 자료 없음\(0점 처리\)/.test(t),'v21.1: counter-only line names the best and flags no-data');
  t=E.counterLine([fake('A',60,70),fake('B',58,52)],fake('A',60,70)).replace(/<[^>]+>/g,'');
  assert.ok(/상성만 봐도 A가 가장 유리 \(상성 70\)/.test(t));
  st.enemy=[]; st.laneMark=null;
  // 화면 연결: 요약 줄과 카드 배지
  assert.ok(/const tie=tieGroup\(cands\.filter\(x=>sameTier\(x,primary\)\),primary\);/.test(html)&&/사실상 동률/.test(html)&&/아직 픽 정보 없음 — <b>숙련·메타만으로<\/b> 정렬했습니다/.test(html),'v21.1: summary shows ties and the empty-draft note');
  assert.ok(/const cl=counterLine\(cands,primary\);/.test(html),'v21.1: summary shows the counter-only line');
  assert.ok(/else if\(tieIds\.has\(c\.id\)\)\{const d=Math\.round\(\(s\.total-tieRef\.s\.total\)\*10\)\/10/.test(html)&&/const tieRef=cands\[0\], tieIds=new Set\(tieGroup\(cands\.filter\(x=>sameTier\(x,tieRef\)\),tieRef\)/.test(html),'v24: tied cards are measured against the displayed #1');
  { /* [v24] 기준은 화면의 1순위. 손에 익은 픽 우선으로 B(58.5)가 1순위가 되면 A(60)는 '+1.5', 동률 줄에 B 가 빠지지 않는다 */
    const tg=E.tieGroup([fake('B',58.5),fake('A',60),fake('C',57.0)],fake('B',58.5));
    assert.deepEqual(Array.from(tg,x=>x.c.kr),['B','A','C'],'v24: the reference (displayed #1) leads the tie group');
    // 경계: 화면에 찍는 소수 한 자리로 판정 — 1.96 은 '2.0'으로 찍히므로 동률권이 아니고, 1.94 는 동률권
    assert.equal(E.tieGroup([fake('A',60),fake('B',58.04)]).length,1,'v24: 1.96 rounds to 2.0 → not tied');
    assert.equal(E.tieGroup([fake('A',60),fake('B',58.06)]).length,2,'v24: 1.94 rounds to 1.9 → tied');
  }
  { // [v24] 전원 같은 상성 값이면 '가장 유리'라고 말하지 않는다
    st.enemy=[E.byEn['Darius'].id];
    assert.equal(E.counterLine([fake('A',60,50),fake('B',59,50)],fake('A',60,50)),'','v24: all-tied counter values make no claim');
    st.enemy=[];
  }
  { // [v24.1] 자료가 없는 쌍은 '자료 없음' 하나뿐이다 — 추정 문장도, 추정 점수도 없다 (제리 vs 애쉬)
    st.lane='adc'; st.enemy=[E.byEn['Ashe'].id]; st.laneMark=E.byEn['Ashe'].id;
    const z=E.score(E.byEn['Zeri']);
    assert.equal(z.lanerEvidence,'none','v24.1: a pair with no guide/famous-matchup data is "none"');
    assert.ok(z.laneData===0&&z.laneTier===0&&z.cNotes.some(n=>/자료 없음/.test(n)),'v24.1: no data → zero lane points and it says so');
    st.lane='top'; st.enemy=[]; st.laneMark=null;
  }
  // 점수 경로에는 동률·상성 줄이 들어가지 않는다
  const scoreSrc=html.slice(html.indexOf('function score('),html.indexOf('/* [v21.1] 1순위(점수 최고)'));
  assert.ok(/return \{laneData,laneTier,laneMine,teamTier,enemyData,enemyTier,total,base/.test(scoreSrc)&&!/tieGroup|counterLine|TIE_BAND/.test(scoreSrc),'v21.1: display-only helpers stay out of score()');
}


/* [v21.2] 상대 탑 야스오에 워윅(정글 챔) 1순위 — 라인 첫 판 감점, 추정 상성 표기, 익숙한 대안. */
{
  const {loadEngine}=await import('./engine.mjs');
  const E=loadEngine(); await new Promise(r=>setTimeout(r,30));
  const W=E.byEn['Warwick'], Mal=E.byEn['Malphite'], Y=E.byEn['Yasuo'], st=E.state;
  const mk=(lane,pick,won,i)=>E.migrateMatch({schema:5,t:1790000000000+i*1e6,lane,pick,top:pick,top3:[],ally:[],enemy:[],won});
  const M=E.live.matches; M.length=0;
  for(let i=0;i<6;i++)M.push(mk('jug',W.id,i%2===0,i));
  for(let i=0;i<6;i++)M.push(mk('top',Mal.id,i<4,10+i));
  E.computeFam(); E.invalidateSelfCheck();
  st.lane='top'; st.ally=[]; st.enemy=[Y.id]; st.bans=[]; st.laneMark=Y.id;
  let s=E.score(W);
  assert.ok(s.laneFirst&&!s.firstPick,'v21.2: six jungle games do not make a top laner');
  assert.equal(s.familiarity,0,'v23: lane-first is a badge, not a score penalty (the penalty lowered self-check agreement)');
  assert.equal(s.lanerEvidence,'none','v24.1: Warwick vs Yasuo has no matchup data — not an estimated edge');
  assert.ok(s.cNotes.some(n=>/라인 상성 자료 없음/.test(n))&&s.laneData===0);
  const sm=E.score(Mal);
  assert.ok(!sm.laneFirst&&sm.familiarity===0&&sm.lanerEvidence==='data');
  assert.ok(sm.laneData>0&&sm.laneTier===1,'v24.1: a famous-matchup edge against a marked laner is a lane verdict');
  st.lane='jug'; assert.ok(!E.score(W).laneFirst,'v21.2: no penalty in the lane actually played'); st.lane='top';
  // [v23] 대안 줄: 1순위가 이 라인 첫 판일 때만(근거가 남은 경우), 이 라인 5판 이상·승률 절반 이상인 최고 점수 후보
  const row=(c)=>({c,s:E.score(c)});
  let t=E.familiarAlt([row(W),row(Mal)],row(W)).replace(/<[^>]+>/g,'');
  assert.ok(/워윅은 탑에서 처음입니다/.test(t)&&/이 라인 기록이 많은 챔 말파이트\(탑 6판 4승\)/.test(t)&&/상성 자료 있음/.test(t)&&!/%/.test(t),'v23: alternative is surfaced, with no win-rate claim the data cannot back: '+t);
  assert.equal(E.familiarAlt([row(Mal),row(W)],row(Mal)),'','v21.2: a lane main needs no alternative');
  assert.ok(/이 화면에 이 라인 기록이 많은 챔은 없습니다/.test(E.familiarAlt([row(W)],row(W))));
  { // 이 라인을 한 판이라도 해봤으면 줄을 띄우지 않는다 — 픽 시점 5판 미만이 더 진다는 근거가 없다
    M.push(mk('top',W.id,false,20)); E.computeFam();
    assert.equal(E.familiarAlt([row(W),row(Mal)],row(W)),'','v23: one prior lane game is enough to drop the line');
    M.pop(); E.computeFam();
  }
  { // 그 라인에서 지는 챔은 대안이 아니다
    const K=E.byEn['Kennen']; for(let i=0;i<7;i++)M.push(mk('top',K.id,i<3,30+i)); E.computeFam();
    const t2=E.familiarAlt([row(W),row(K),row(Mal)],row(W)).replace(/<[^>]+>/g,'');
    assert.ok(/기록이 많은 챔 말파이트/.test(t2),'v21.2: a 3-of-7 champion is skipped as the alternative: '+t2);
  }
  // 상성 값이 다른 후보를 하나 더 둔다 — 전원 같은 값이면 v24 부터 줄 자체가 없다
  const other=E.DB.map(c=>row(c)).find(r=>r.s.counterAxis!==row(W).s.counterAxis&&E.statOf(r.c,'top'));
  const p0=E.counterLine([row(W),row(Mal),other],row(W)).replace(/<[^>]+>/g,'');
  assert.ok(/1순위의 상대 야스오 라인 상성은 자료 없음/.test(p0),'v24.1: counter line says the primary pick has no lane data: '+p0);
  assert.ok(/const fa=familiarAlt\(cands,primary\);/.test(html)&&/\$\{LANEKR\[state\.lane\]\} 첫 판<\/span>/.test(html)&&!/LANE_FIRST_PENALTY/.test(html),'v23: summary line and a penalty-free lane-first badge are wired');
  M.length=0; E.computeFam(); E.invalidateSelfCheck(); st.enemy=[]; st.laneMark=null;
}


/* [v22] 화면 문구의 전적 숫자는 전적에서 센다(고정 숫자 금지). 7.3f 노트 파일. */
{
  const {loadEngine}=await import('./engine.mjs');
  const E=loadEngine(); await new Promise(r=>setTimeout(r,30));
  const M=E.live.matches; M.length=0; E.invalidateSelfCheck();
  assert.equal(E.laneMainSentence(),'','v22: no history, no claim'); assert.equal(E.laneFirstSentence(),'');
  const ids=E.DB.slice(0,40).map(c=>c.id); let t=1790000000000;
  const mk=(lane,pick,won)=>M.push(E.migrateMatch({schema:5,t:(t+=1e6),lane,pick,top:pick,top3:[],ally:[],enemy:[],won}));
  // 2챔 × 15판(앞 10판 승), 30챔 × 1판(9승)
  for(let i=0;i<15;i++){mk('mid',ids[0],i<10);mk('top',ids[1],i<10);}
  for(let i=0;i<30;i++)mk('jug',ids[2+i],i<9);
  E.invalidateSelfCheck();
  let f=E.laneFacts();
  /* [v23] 묶음은 '픽하던 시점의 판수'로 나눈다. 최종 판수로 나누면 두 챔의 30판(20승)이 전부
     '주력'이 되어 67% 대 30%가 나온다 — 초반에 이겨서 계속한 챔에 이긴 판이 몰리는 생존 편향이다.
     픽 시점 기준이면 6판째부터만 주력: 20판 10승. */
  assert.deepEqual([f.main.w,f.main.n,f.off.w,f.off.n],[10,20,19,40],'v23: main/off are counted by games played BEFORE the pick, not by final totals');
  assert.deepEqual([f.first.w,f.first.n,f.early.w,f.early.n],[11,32,4,4],'v22: lane first/early counts');
  assert.equal(f.mainSig,false); assert.equal(E.laneMainSentence(),'','v23: 50% vs 48% is not a finding');
  assert.equal(f.firstSig,false); assert.equal(E.laneFirstSentence(),'','v23: a 4-game bucket says nothing');
  // 첫 판은 지고 2·3판째는 이기는 10챔 → 첫 판 사실만 유의해진다
  for(let i=0;i<10;i++){const id=E.DB[60+i].id; mk('sup',id,false); mk('sup',id,true); mk('sup',id,true);}
  E.invalidateSelfCheck(); f=E.laneFacts();
  assert.deepEqual([f.first.w,f.first.n,f.early.w,f.early.n],[11,42,24,24]);
  assert.equal(f.firstSig,true); assert.equal(f.champNewSig,true);
  assert.ok(/처음 잡는 챔 26%\(42판\) vs 그 라인 2~3판째 100%\(24판\)/.test(E.laneFirstSentence('champ')),'v24: champ-new sentence quotes its own group: '+E.laneFirstSentence('champ'));
  /* [v24] '라인 첫 판' 배지용(해본 챔·새 라인)은 자기 묶음이 비어 있으므로 말하지 않는다 — v23 은 여기에
     위의 26%(전부 챔 자체가 처음인 판)를 그대로 붙였다 */
  assert.deepEqual([f.laneNew.w,f.laneNew.n],[0,0]); assert.equal(E.laneFirstSentence('lane'),'','v24: no lane-new claim from champ-new games');
  // 해본 챔을 새 라인에서 처음 잡아 지는 판 10개 → 그 묶음만으로 유의해지면 그때 말한다
  for(let i=0;i<10;i++)mk('adc',E.DB[60+i].id,false);
  E.invalidateSelfCheck(); f=E.laneFacts();
  assert.deepEqual([f.laneNew.w,f.laneNew.n],[0,10]); assert.equal(f.laneNewSig,true);
  assert.ok(/해본 챔을 새 라인에서 처음 잡은 판 0%\(10판\)/.test(E.laneFirstSentence('lane')),'v24: lane-new sentence quotes lane-new games only');
  assert.equal(f.mainSig,false,'v23: still nothing to say about 5+ games');
  assert.ok(!/그 미만 42%|첫 판 42% vs|5판 이상 챔 5\d%/.test(html.replace(/\/\*[\s\S]*?\*\//g,'')),'v22: no hard-coded win rates in UI strings');
  M.length=0; E.invalidateSelfCheck();
  // 배포된 전적과 노트
  const seed=JSON.parse(fs.readFileSync(new URL('../data/seed-history.json',import.meta.url),'utf8'));
  /* [v23] 손으로 올리는 파일의 '내용'(몇 판, 어느 패치)을 여기 못박지 않는다 — 올릴 때마다 검사를
     고쳐야 하고, 못 고치면 봇이 선다(v22 의 8일 정지와 같은 종류). 형식과 정합성만 본다. */
  assert.ok(seed.matches.length>=385,'v23: bundled history has the 2026-11-29 backup');
  assert.equal(seed.matches.map(E.migrateMatch).filter(Boolean).length,seed.matches.length,'v22: every seeded match survives migration');
  assert.equal(new Set(seed.matches.map(m=>m.t)).size,seed.matches.length,'v23: no duplicate matches in the seed');
  const notes=JSON.parse(fs.readFileSync(new URL('../data/patch-notes.json',import.meta.url),'utf8'));
  const p=E.sanitizePatchNotes(notes);
  assert.ok(p&&p.source,'v22: shipped notes pass the sanitizer with an https source');
  assert.equal(p.champions.length,notes.champions.length,'v22: every champion in the shipped notes is in the DB');
  assert.equal(p.items.length,(notes.items||[]).length); assert.equal(p.systems.length,(notes.systems||[]).length);
  assert.ok(notes.champions.every(c=>c.note.length<=200)&&[...notes.items,...notes.systems].every(x=>x.note.length<=200),'v22: no note is silently truncated');
}


/* [v23] 오래된 노트는 '없다'고 말한다. 보고서는 지난 패치와 기준 패치를 지정할 수 있다. */
{
  assert.ok(/if\(!patchNotesApply\(\)\)\{\n    if\(!PATCH_NOTES\)\{el\.hidden=true;el\.innerHTML='';return;\}\n    el\.hidden=false;/.test(html)&&/패치 노트 없음/.test(html)&&/가진 노트는 \$\{esc\(PATCH_NOTES\.patch\)\}까지입니다/.test(html),
    'v23: when the notes lag the stats patch the card says so instead of vanishing');
  const {trendReport}=await import('../scripts/trend-report.mjs');
  const row=(win,pick=5,ban=1)=>({win,pick,ban});
  const arc=(patch,updated,a)=>({patch,updated,brackets:{diamond:{stats:{A:{top:row(a)},B:{mid:row(50)}}}}});
  const A=[arc('1.0','2026-01-01',50),arc('1.0','2026-01-02',50.4),arc('1.0','2026-01-03',49.6),
           arc('1.1','2026-01-04',60),                                   // 하루짜리 패치 — 기준선으로 쓰기엔 얇다
           arc('1.2','2026-01-05',46),arc('1.2','2026-01-06',46),arc('1.2','2026-01-07',46),
           arc('1.3','2026-01-08',55)];
  assert.equal(trendReport(A,['A']).patch,'1.3','default is still the newest patch');
  let r=trendReport(A,['A'],{patch:'1.2'});
  assert.equal(r.patch,'1.2'); assert.equal(r.prevPatch,'1.1'); assert.equal(r.days.length,3);
  assert.equal(r.rows.find(x=>x.role==='top').delta.win,-14,'v23: without base, the previous patch is the baseline');
  r=trendReport(A,['A'],{patch:'1.2',base:'1.0'});
  assert.equal(r.prevPatch,'1.0'); assert.equal(r.baseline.days,3);
  const x=r.rows.find(q=>q.role==='top');
  assert.equal(x.delta.win,-4,'v23: base skips the one-day patch in between'); assert.ok(/노이즈 밖 — 하락/.test(x.verdict));
  assert.ok(/1\.9 아카이브가 없음/.test(trendReport(A,['A'],{patch:'1.9'}).error));
  assert.ok(/기준 패치 0\.9 아카이브가 없음/.test(trendReport(A,['A'],{patch:'1.2',base:'0.9'}).error));
  assert.ok(/기준 패치 1\.3 가 대상 패치 1\.2 보다 새것/.test(trendReport(A,['A'],{patch:'1.2',base:'1.3'}).error),'v24: a newer base is reported as such');
}



/* [v24] 패치 라벨 규칙은 한 곳(scripts/patch-label.mjs)에서 — 앱의 정규식과 어긋나면 수집기는 통과시킨
   라벨을 앱이 버리거나, 비교할 수 없는 라벨이 경고 없이 들어온다. */
{
  const {SAFE_PATCH,COMPARABLE_PATCH}=await import('../scripts/patch-label.mjs');
  assert.ok(html.includes(`/${SAFE_PATCH.source}/.test(raw.patch||'')`),'v24: app and collector must share the safe patch regex');
  assert.ok(html.includes(`/${COMPARABLE_PATCH.source}/.test(String(raw.patch||''))`),'v24: app and collector must share the comparable patch regex');
  const fsrc=fs.readFileSync(new URL('../scripts/fetch-stats.mjs',import.meta.url),'utf8');
  assert.ok(/SAFE_PATCH\.test\(payload\.patch/.test(fsrc)&&/COMPARABLE_PATCH\.test\(payload\.patch\)\)unknown\.add/.test(fsrc),
    'v24: an incomparable patch label must surface as a warning (exit 2)');
  assert.ok(/known\.has\(name\)&&r\.slug/.test(fsrc),'v24: the guide roster is limited to champions the app knows');
  const gsrc=fs.readFileSync(new URL('../scripts/fetch-guides.mjs',import.meta.url),'utf8');
  assert.ok(/const r=relationsBoth\(m\[1\]\);/.test(gsrc)&&/updated:new Date\(\)\.toISOString\(\)\.slice\(0,10\)/.test(gsrc),'v24.1: lane tags are paired per card and the collection date is written');
  for(const wf of ['update-stats.yml','update-guides.yml']){
    const y=fs.readFileSync(new URL('../.github/workflows/'+wf,import.meta.url),'utf8');
    assert.ok(/timeout-minutes:/.test(y)&&/for i in 1 2 3 4/.test(y),`v24: ${wf} needs a timeout and push retries`);
  }
  const ys=fs.readFileSync(new URL('../.github/workflows/update-stats.yml',import.meta.url),'utf8');
  assert.ok(/\| tee fetch\.log \|\| code=\$\{PIPESTATUS\[0\]\}/.test(ys),'v24: exit 2 must survive bash -e');
}

/* [v24.1] 라인전 우선 — 발단: 미드 사일러스 상대로 오리아나를 1순위로 추천했고 라인전에서 졌다.
   사일러스는 가이드 수집이 6주째 실패해 자료가 0건이었는데, 엔진은 '메이지 > 전사, 원거리 > 근접'
   추정으로 '상성 우위'를 만들어 냈다. 추정은 전문가 카운터 420쌍에서 52% 적중이라 뺐고, 라인 판정은
   자료(가이드·유명 상성·내 라인전 기록)가 있을 때만 생기며, 그 판정이 정렬의 첫 번째 키다. */
{
  const {parseRelations}=await import('../scripts/guide-relations.mjs');
  const card=(slug,lane,iconFirst)=>{
    const ic=lane?`<img src="/images/lanes/white-${lane}.png">`:'', a=`<a href="/guide/${slug}"><img src="/c/${slug}.png"></a>`;
    return `<div class="c">${iconFirst?ic+a:a+ic}</div>`;};
  for(const iconFirst of [false,true]){
    const sec=card('yasuo','mid',iconFirst)+card('irelia',null,iconFirst)+card('syndra','mid',iconFirst)+card('pyke','support',iconFirst);
    assert.deepEqual(parseRelations(sec),[{slug:'yasuo',lane:'mid'},{slug:'irelia',lane:null},{slug:'syndra',lane:'mid'},{slug:'pyke',lane:'support'}],
      `v24.1: a card without an icon loses only its own tag (iconFirst=${iconFirst}) — the old index pairing shifted every later tag`);
  }
  // 한 카드에 같은 링크가 두 번(그림·이름) 나오는 구조
  assert.deepEqual(parseRelations('<a href="/guide/zed">i</a><a href="/guide/zed">Zed</a><img src="lanes/white-mid.png"><a href="/guide/ahri">i</a><a href="/guide/ahri">Ahri</a><img src="lanes/white-mid.png">'),
    [{slug:'zed',lane:'mid'},{slug:'ahri',lane:'mid'}],'v24.1: duplicate links in one card are merged');
  assert.deepEqual(parseRelations('<p>none</p>'),[]);
  { // [v24.4] 아이콘이 앞에 오는 구조에서 첫 카드 아이콘만 빠지면 그 칸만으로는 방향을 못 정한다 — 보류 후 다수결 방향
    const {relationsBoth}=await import('../scripts/guide-relations.mjs');
    const sec=card('ahri',null,true)+card('zed','mid',true)+card('lux','support',true);
    const r=relationsBoth(sec);
    assert.equal(r.orient,null,'v24.4: an edge card without an icon leaves the orientation undecided');
    assert.deepEqual(parseRelations(sec,'before'),[{slug:'ahri',lane:null},{slug:'zed',lane:'mid'},{slug:'lux',lane:'support'}],'v24.4: the run-wide orientation fixes it');
    assert.equal(relationsBoth(card('a','top',true)+card('b',null,true)+card('c','support',true)+card('d','mid',true)).orient,'before');
    const fg=fs.readFileSync(new URL('../scripts/fetch-guides.mjs',import.meta.url),'utf8');
    assert.ok(/if\(r\.orient\)\{orientVotes\[r\.orient\]\+\+;return r\[r\.orient\];\}/.test(fg)&&/for\(const u of undecided\)\{u\.arr\.length=0;u\.arr\.push\(\.\.\.u\.r\[o\]\);\}/.test(fg),'v24.4: the collector resolves undecided sections by majority');
  }
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(guides.updated||''),'v24.1: guides.json carries its collection date');

  const {loadEngine}=await import('./engine.mjs');
  const fakeGuides={updated:'2026-10-06',champions:{
    Orianna:{slug:'orianna',counteredBy:[{slug:'yasuo',lane:'mid'},{slug:'pyke',lane:'support'}]},
    Yasuo:{slug:'yasuo',counteredBy:[]},Pyke:{slug:'pyke',counteredBy:[]},Ahri:{slug:'ahri',counteredBy:[]},Galio:{slug:'galio',counteredBy:[]}}};
  const E=loadEngine({patch:s=>s+`;GUIDES=sanitizeGuides(${JSON.stringify(fakeGuides)});GUIDES_UPDATED=guidesDate(${JSON.stringify(fakeGuides)});`});
  await new Promise(r=>setTimeout(r,30));
  const st=E.state, C=n=>E.byEn[n], T0=1790000000000;
  const set=(lane,enemy,mark)=>{st.lane=lane;st.ally=[];st.enemy=enemy.map(c=>c.id);st.bans=[];st.laneMark=mark?mark.id:null;};
  // 1) 자료 없는 쌍: 사일러스는 가이드에 없다 — 오리아나에게 우위도 열세도 만들어 내지 않는다
  set('mid',[C('Sylas')],C('Sylas'));
  for(const n of ['Orianna','Ahri','Galio']){const s=E.score(C(n));
    assert.ok(s.lanerEvidence==='none'&&s.laneData===0&&s.laneTier===0&&s.cNotes.some(x=>/사일러스\(지정\): 라인 상성 자료 없음/.test(x)),`v24.1: ${n} vs Sylas must be "no data", not an invented edge`);}
  // 2) 같은 라인 가이드 카운터 → 판정 ±1, 다른 라인 자료(±5)·불확실한 배정 → 판정 없음
  set('mid',[C('Orianna')],C('Orianna'));
  let y=E.score(C('Yasuo')); assert.ok(y.laneData===14&&y.laneTier===1&&y.lanerEvidence==='data','v24.1: a same-lane guide counter is a lane verdict');
  let pk=E.score(C('Pyke')); assert.ok(pk.laneData===5&&pk.laneTier===0,'v24.1: an off-lane relation scores weakly and does not reorder');
  set('mid',[C('Yasuo')],C('Yasuo'));
  assert.equal(E.score(C('Orianna')).laneTier,-1,'v24.1: being on the losing side of a same-lane counter is a negative verdict');
  set('mid',[C('Orianna')],null);
  const sure=E.score(C('Yasuo')); assert.equal(sure.laneTier, sure.lanerConf>=E.LANE_SURE_CONF?1:0,'v24.1: verdicts need a confident lane assignment');
  // 3) 요약 줄: 누가 유리/불리한지, 자료가 얼마나 묵었는지. 자료가 없으면 그렇다고 먼저 말한다.
  set('mid',[C('Orianna')],C('Orianna'));
  const all=E.DB.filter(c=>c.lanes.includes('mid')).map(c=>({c,s:E.score(c)}));
  let info=E.laneFirstInfo(all), line=E.laneLine(info).replace(/<[^>]+>/g,'');
  assert.ok(info.on&&!info.nodata&&info.up.some(x=>x.c.en==='Yasuo'),'v24.1: lane info lists the data-backed counters');
  assert.ok(/라인전 우선 · 상대 오리아나 — 유리 .*야스오/.test(line)&&/나머지 \d+명은 자료 없음/.test(line)&&/상성 자료가 \d+일째 갱신되지 않았습니다\(10-06 기준\)/.test(line),'v24.1: summary names the favoured picks and the age of the data: '+line);
  set('mid',[C('Sylas')],C('Sylas'));
  info=E.laneFirstInfo(E.DB.filter(c=>c.lanes.includes('mid')).map(c=>({c,s:E.score(c)}))); line=E.laneLine(info).replace(/<[^>]+>/g,'');
  assert.ok(info.nodata&&/사일러스 상대 라인 상성 자료가 없습니다 — 이 순서는 라인전을 반영하지 못했습니다/.test(line),'v24.1: with no data the summary says the order ignores the lane: '+line);
  set('mid',[],null); assert.equal(E.laneFirstInfo(E.DB.filter(c=>c.lanes.includes('mid')).map(c=>({c,s:E.score(c)}))),null,'v24.1: no lane opponent, no lane line');
  // 4) 내 라인전 기록: 한 판 졌다고 적으면 그 쌍은 '불리'로 내려간다. 점수는 그대로다.
  set('mid',[C('Sylas')],C('Sylas'));
  const before=E.score(C('Orianna')).total;
  const M=E.live.matches; M.length=0;
  M.push(E.migrateMatch({schema:5,t:T0,lane:'mid',pick:C('Orianna').id,top:C('Orianna').id,top3:[],ally:[],enemy:[C('Sylas').id],laneMark:C('Sylas').id,won:false,laneRes:-1}));
  assert.equal(M[0].laneRes,-1,'v24.1: the lane result survives migration');
  assert.equal(E.migrateMatch({schema:5,t:T0+1,lane:'mid',pick:C('Ahri').id,ally:[],enemy:[],won:true,laneRes:'<b>'}).laneRes,undefined,'v24.1: junk lane results are dropped');
  E.computeFam(); E.invalidateSelfCheck();
  const o=E.score(C('Orianna'));
  assert.deepEqual({...o.laneMine},{w:0,l:1,d:0}); assert.equal(o.laneTier,-1,'v24.1: my own lost lane is a negative verdict');
  assert.ok(o.cNotes.some(x=>/내 라인전 기록 — 사일러스 상대 0승 1패/.test(x)),'v24.1: the card shows my own lane record');
  assert.equal(E.score(C('Ahri')).laneTier,0,'v24.1: the record is per (my champion, opponent)');
  M.length=0; E.computeFam(); E.invalidateSelfCheck();
  const fp=E.score(C('Orianna'));           // 기록을 지운 뒤(전적 0판)와 같은 조건에서 비교
  M.push(E.migrateMatch({schema:5,t:T0,lane:'mid',pick:C('Orianna').id,top:C('Orianna').id,top3:[],ally:[],enemy:[C('Sylas').id],laneMark:C('Sylas').id,won:false}));
  E.computeFam(); E.invalidateSelfCheck(); const noRes=E.score(C('Orianna')).total;
  M[0].laneRes=-1; E.computeFam(); E.invalidateSelfCheck();
  assert.equal(E.score(C('Orianna')).total,noRes,'v24.1: a one-game lane record reorders but never changes the score');
  assert.ok(Number.isFinite(before)&&Number.isFinite(fp.total));
  // 라인 상대: 🎯 지정이 먼저, 자동 배정은 확신이 있을 때만
  assert.equal(E.lanerOfMatch({laneMark:7,lanerAuto:9,lanerConf:1}),7);
  assert.equal(E.lanerOfMatch({laneMark:null,lanerAuto:9,lanerConf:0.8}),9);
  assert.equal(E.lanerOfMatch({laneMark:null,lanerAuto:9,lanerConf:0.4}),null,'v24.1: an unsure auto assignment is not a lane opponent');
  // 5) 분석: 라인전 결과별 승률 — 묶음당 8판 전에는 판정하지 않는다
  M.length=0;
  for(let i=0;i<10;i++)M.push(E.migrateMatch({schema:5,t:T0+i*1e6,lane:'mid',pick:C('Ahri').id,ally:[],enemy:[],won:i<8,laneRes:1}));
  for(let i=0;i<5;i++)M.push(E.migrateMatch({schema:5,t:T0+(20+i)*1e6,lane:'mid',pick:C('Ahri').id,ally:[],enemy:[],won:i<1,laneRes:-1}));
  E.computeFam(); E.invalidateSelfCheck();
  let lr=E.analysisModel().laneRes;
  assert.ok(lr.win.n===10&&lr.win.w===8&&lr.lose.n===5&&lr.lose.w===1&&lr.p===null,'v24.1: lane-result buckets are counted and not judged below 8 games each');
  for(let i=0;i<5;i++)M.push(E.migrateMatch({schema:5,t:T0+(40+i)*1e6,lane:'mid',pick:C('Ahri').id,ally:[],enemy:[],won:false,laneRes:-1}));
  E.computeFam(); E.invalidateSelfCheck(); lr=E.analysisModel().laneRes;
  assert.ok(lr.p!=null&&lr.p<0.05,'v24.1: with enough games the lane-result gap is tested');
  M.length=0; E.computeFam(); E.invalidateSelfCheck(); set('mid',[],null);
  // 6) 설정·기본값·화면 연결
  assert.equal(E.sanitizeWeights({}).lanePriority,true,'v24.1: lane priority is on by default — the user set this order');
  assert.equal(E.sanitizeWeights({lanePriority:false}).lanePriority,false);
  assert.ok(/scored\.sort\(\(x,y\)=>\(laneOn\?\(y\.s\.laneTier-x\.s\.laneTier\):0\)\|\|\(enemyOn\?\(y\.s\.enemyTier-x\.s\.enemyTier\):0\)\|\|\(teamOn\?\(y\.s\.teamTier-x\.s\.teamTier\):0\)\|\|byTotal\(x,y\)\);/.test(html)
    &&/teamOn=!laneKnown&&/.test(html)&&/const enemyOn=laneOn&&state\.enemy\.length>1;/.test(html)
    &&html.indexOf('scored.sort((x,y)=>(laneOn?')<html.indexOf('const cands=scored.slice(0,8);'),'v24.2: lane verdict, then team verdict, then score — applied before the list is cut to 8');
  assert.ok(/&&sameTier\(x,best\)\)/.test(html),'v24.1: familiar-first never crosses a lane/team verdict tier');
  assert.ok(/id="laneResBtns"/.test(html)&&/onclick="editMatch\(\$\{m\.t\}\)"/.test(html)&&/id="laneOppSel"/.test(html),'v24.1: lane result can be recorded, and fixed later from the record tab');
  assert.ok(/const laneResCard=/.test(html)&&/\$\{lanePriorityNote\(\)\}/.test(html),'v24.1: the analysis and settings show whether lane-first is paying off in my own games');
  const note=E.lanePriorityNote().replace(/<[^>]+>/g,'');
  assert.ok(/사용자가 정한 순서/.test(note)&&/아직 비교할 만큼 쌓이지 않았습니다/.test(note),'v24.1: with no games the settings note makes no claim: '+note);
  assert.ok(!/상성 우위`\);break;\}/.test(html),'v24.1: ban advice no longer cites a class-matrix "advantage"');
}

/* [v24.2] 처음 잡는 챔도 라인 판정으로 올린다(사용자 결정 — 안 해보면 실력이 늘지 않는다).
   첫 픽 손해가 실측된 전적이어도 마찬가지다. 첫 판의 손해는 점수 감점(−6)과 '첫 픽' 배지로만 남는다. */
{
  const {loadEngine}=await import('./engine.mjs');
  const fakeGuides={updated:'2026-12-07',champions:{
    Orianna:{slug:'orianna',counteredBy:[{slug:'yasuo',lane:'mid'},{slug:'syndra',lane:'mid'}]},
    Yasuo:{slug:'yasuo',counteredBy:[]},Syndra:{slug:'syndra',counteredBy:[]}}};
  const E=loadEngine({patch:s=>s+`;GUIDES=sanitizeGuides(${JSON.stringify(fakeGuides)});GUIDES_UPDATED=guidesDate(${JSON.stringify(fakeGuides)});`});
  await new Promise(r=>setTimeout(r,30));
  const st=E.state, C=n=>E.byEn[n], M=E.live.matches; let t=1790000000000;
  const push=(id,won,extra={})=>M.push(E.migrateMatch({schema:5,t:t+=1e6,lane:'top',pick:id,top:id,top3:[],ally:[],enemy:[],won,...extra}));
  const pool=E.DB.filter(c=>!c.lanes.includes('mid')).slice(0,20).map(c=>c.id);
  for(let i=0;i<20;i++)push(pool[i],i<6);
  for(let i=0;i<15;i++){push(pool[i],true);push(pool[i],i<6);}
  push(C('Syndra').id,true,{lane:'mid'});
  E.computeFam(); E.invalidateSelfCheck();
  assert.ok(E.firstPickFact(),'fixture: the first-pick loss must be significant');
  st.lane='mid'; st.ally=[]; st.enemy=[C('Orianna').id]; st.bans=[]; st.laneMark=C('Orianna').id;
  const y=E.score(C('Yasuo')), sy=E.score(C('Syndra'));
  assert.ok(y.firstPick&&y.laneData===14&&y.laneTier===1,'v24.2: a never-played counter is still promoted — you only get better by playing it');
  assert.equal(y.familiarity,-6,'v24.2: the measured first-pick loss stays as the score penalty (within-tier order only)');
  assert.ok(!('laneHeld' in y)&&!('teamHeld' in y),'v24.2: no hold flags');
  assert.ok(!sy.firstPick&&sy.laneTier===1);
  const all=E.DB.filter(c=>c.lanes.includes('mid')).map(c=>({c,s:E.score(c)}));
  const line=E.laneLine(E.laneFirstInfo(all)).replace(/<[^>]+>/g,'');
  assert.ok(/유리 .*신드라/.test(line)&&/유리 .*야스오/.test(line)&&!/올리지 않음/.test(line),'v24.2: both counters are listed as favoured: '+line);
  st.enemy=[C('Yasuo').id]; st.laneMark=C('Yasuo').id;
  assert.ok(E.score(C('Orianna')).laneTier===-1,'an unfavourable verdict still applies');
  assert.ok(!/bd-type laneheld|첫 판이라 올리지 않음/.test(html),'v24.2: the hold badge and summary text are gone');
  M.length=0; E.computeFam(); E.invalidateSelfCheck(); st.enemy=[]; st.laneMark=null;
}
{ // [v24.2] 아티팩트가 전부 만료된 일회성 복구 워크플로는 남겨 두지 않는다
  assert.ok(!fs.existsSync(new URL('../.github/workflows/recover-archives.yml',import.meta.url)),'v24.2: the expired recovery workflow is removed');
  const pn=JSON.parse(fs.readFileSync(new URL('../data/patch-notes.json',import.meta.url),'utf8'));
  const latest2=JSON.parse(fs.readFileSync(new URL('../data/latest.json',import.meta.url),'utf8'));
  const cmp=(a,b)=>{const x=/^(\d+)\.(\d+)([a-z]?)$/.exec(a),y=/^(\d+)\.(\d+)([a-z]?)$/.exec(b);return (+x[1]-+y[1])||(+x[2]-+y[2])||x[3].localeCompare(y[3]);};
  assert.ok(cmp(pn.patch,'7.3h')>=0,'v24.2: patch notes cover 7.3h');
  assert.ok(pn.champions.every(c=>/^[A-Za-z' .&]+$/.test(c.en)),'patch-note champion names are English DB keys');
}

/* [v24.2] 조합 다음 — 라인 상대 다음 키. 선픽이라 상대를 모르고 우리 팀 사전 지정만 알 때 맨 앞 키가 된다.
   근거는 팀 조합 축(414판 순위 일치도 0.576, 95% 0.520~0.631; 팀 점수 55 이상 57% vs 미만 42%). */
{
  const {loadEngine}=await import('./engine.mjs');
  const E=loadEngine(); await new Promise(r=>setTimeout(r,30));
  const st=E.state, C=n=>E.byEn[n], M=E.live.matches;
  assert.equal(E.TEAM_TIER_MIN,55);
  // 서폿, 아군 원딜 진·미드 아리만 예고됨(탱·이니시 없음), 상대 모름
  st.lane='sup'; st.ally=[C('Jinx').id,C('Ahri').id]; st.enemy=[]; st.bans=[]; st.laneMark=null;
  const all=E.DB.filter(c=>c.lanes.includes('sup')&&!st.ally.includes(c.id)).map(c=>({c,s:E.score(c)}));
  const up=all.filter(x=>x.s.teamTier===1);
  assert.ok(up.length>0&&up.length<all.length,'v24.2: the team verdict splits the candidates');
  assert.ok(all.every(x=>x.s.teamTier===(x.s.teamAxis>=55?1:0)),'v24.2: team verdict = team score ≥ TEAM_TIER_MIN');
  assert.ok(up.some(x=>x.c.cls==='tank'),'v24.2: with no tank declared, a tank fills the team');
  const info=E.teamFirstInfo(all); let line=E.teamLine(info,false).replace(/<[^>]+>/g,'');
  assert.ok(info.on&&/^조합 우선 · 우리 팀 징크스·아리 \(상대 라이너 미공개\) — 조합을 채우는 /.test(line),'v24.2: with no lane opponent the team line leads: '+line);
  st.ally=[]; assert.equal(E.teamFirstInfo(E.DB.filter(c=>c.lanes.includes('sup')).map(c=>({c,s:E.score(c)}))),null,'v24.2: no allies, no team line');
  assert.ok(E.DB.filter(c=>c.lanes.includes('sup')).every(c=>E.score(c).teamTier===0),'v24.2: no allies, no team verdict');
  // 첫 픽 손해가 실측되면 한 번도 안 해본 챔은 조합으로도 올리지 않는다
  let t=1790000000000; const push=(id,won)=>M.push(E.migrateMatch({schema:5,t:t+=1e6,lane:'top',pick:id,top:id,top3:[],ally:[],enemy:[],won}));
  const pool=E.DB.filter(c=>!c.lanes.includes('sup')).slice(0,20).map(c=>c.id);
  for(let i=0;i<20;i++)push(pool[i],i<6); for(let i=0;i<15;i++){push(pool[i],true);push(pool[i],i<6);}
  E.computeFam(); E.invalidateSelfCheck(); st.ally=[C('Jinx').id,C('Ahri').id];
  const fits=E.DB.filter(c=>c.lanes.includes('sup')&&!st.ally.includes(c.id)).map(c=>({c,s:E.score(c)})).filter(x=>x.s.teamAxis>=55);
  assert.ok(fits.length&&fits.every(x=>x.s.firstPick&&x.s.teamTier===1),'v24.2: never-played champions that fit the team are promoted too');
  const note=E.teamPriorityNote().replace(/<[^>]+>/g,'');
  assert.ok(/사용자가 정한 순서/.test(note),'v24.2: settings note explains the order: '+note);
  M.length=0; E.computeFam(); E.invalidateSelfCheck(); st.ally=[];
  // 설정·기록·화면
  assert.equal(E.sanitizeWeights({}).teamPriority,true); assert.equal(E.sanitizeWeights({teamPriority:false}).teamPriority,false);
  assert.equal(E.migrateMatch({schema:5,t:1,lane:'mid',pick:C('Ahri').id,ally:[],enemy:[],won:true,teamPri:1}).teamPri,1,'v24.2: the team re-rank flag survives migration');
  assert.ok(/\.rec\.top1\.teamfirst::before\{content:"TEAM"\}/.test(html)&&/teamPri:lastTeamFirstMoved\?1:undefined,/.test(html),'v24.2: a team-promoted #1 is labelled and recorded');
  assert.ok(/사전 지정\(예고\) 픽도 넣으세요/.test(html),'v24.2: the ally box asks for declared picks');
}

/* [v24.2] 상대 라이너가 열리면: 라인 판정 → 열린 나머지 상대(가이드 자료) → 점수. 안 열리면: 우리 팀 조합 → 점수. */
{
  const {loadEngine}=await import('./engine.mjs');
  const fg={updated:'2026-12-07',champions:{
    Orianna:{slug:'orianna',counteredBy:[{slug:'syndra',lane:'mid'}]},
    Zed:{slug:'zed',counteredBy:[{slug:'lissandra',lane:'mid'}]},          // 리산드라가 제드를 잡는다
    Lissandra:{slug:'lissandra',counteredBy:[{slug:'lee-sin',lane:'jungle'}]}, // 리 신이 리산드라를 잡는다
    'Lee Sin':{slug:'lee-sin',counteredBy:[]},Syndra:{slug:'syndra',counteredBy:[]}}};
  const E=loadEngine({patch:s=>s+`;GUIDES=sanitizeGuides(${JSON.stringify(fg)});`}); await new Promise(r=>setTimeout(r,30));
  const st=E.state, C=n=>E.byEn[n];
  st.lane='mid'; st.ally=[]; st.bans=[];
  // 라이너 오리아나 + 열린 상대 제드(탑 가정): 리산드라는 제드 카운터 → +1
  st.enemy=[C('Orianna').id,C('Zed').id]; st.laneMark=C('Orianna').id;
  let l=E.score(C('Lissandra')); assert.ok(l.enemyData===1&&l.enemyTier===1&&l.cNotes.some(n=>/열린 상대 가이드 자료\(라인 무관\): 제드 카운터/.test(n)),'v24.2: a guide counter against an open non-laner enemy counts');
  assert.equal(E.score(C('Syndra')).enemyTier,0,'v24.2: the laner is not counted twice');
  // 리 신이 열리면 리산드라는 +1 −1 = 0
  st.enemy=[C('Orianna').id,C('Zed').id,C('Lee Sin').id];
  l=E.score(C('Lissandra')); assert.ok(l.enemyData===0&&l.enemyTier===0,'v24.2: counters both ways cancel');
  // 요약 줄
  st.enemy=[C('Orianna').id,C('Zed').id];
  const all=E.DB.filter(c=>c.lanes.includes('mid')).map(c=>({c,s:E.score(c)}));
  const line=E.enemyLine(all,true).replace(/<[^>]+>/g,'');
  assert.ok(/^그다음 상대 조합 · 제드 — 자료상 유리 리산드라/.test(line),'v24.2: the second line names the open enemies: '+line);
  assert.equal(E.enemyLine(all,false),'','v24.2: off → no line');
  st.enemy=[C('Orianna').id]; assert.equal(E.enemyLine(E.DB.filter(c=>c.lanes.includes('mid')).map(c=>({c,s:E.score(c)})),true),'','v24.2: only the laner open → no enemy line');
  st.enemy=[]; st.laneMark=null;
}

/* [v24.3] 게임이 끝난 뒤 실제 라인 상대를 전체 챔에서 고른다 — 드래프트 때 상대가 한 명만 열렸으면
   라이너를 고를 수 없었다. 고른 값은 laneOpp 에 따로 두고, 픽 시점 필드(laneMark·enemy)는 건드리지 않는다. */
{
  const {loadEngine}=await import('./engine.mjs');
  const E=loadEngine(); await new Promise(r=>setTimeout(r,30));
  const C=n=>E.byEn[n];
  const m=E.migrateMatch({schema:5,t:1790000000000,lane:'mid',pick:C('Galio').id,ally:[C('Amumu').id,C('Jinx').id],enemy:[C('Lee Sin').id],won:true,laneOpp:C('Syndra').id,laneRes:1});
  assert.equal(m.laneOpp,C('Syndra').id,'v24.3: the post-game lane opponent survives migration');
  assert.equal(E.migrateMatch({schema:5,t:1,lane:'mid',pick:C('Galio').id,ally:[],enemy:[],won:true,laneOpp:'<b>'}).laneOpp,undefined,'v24.3: junk opponents are dropped');
  assert.equal(E.lanerOfMatch(m),C('Syndra').id,'v24.3: the post-game opponent wins over the draft-time guess');
  assert.equal(E.lanerOfMatch({...m,laneOpp:undefined,laneMark:C('Lee Sin').id}),C('Lee Sin').id);
  // 목록: 입력한 상대 → 미드 챔 → 그 외, 내 픽 제외, 드래프트에 없던 상대도 들어 있다
  const html2=E.laneOppOptions(m,m.laneOpp);
  const groups=[...html2.matchAll(/<optgroup label="([^"]+)">/g)].map(x=>x[1]);
  assert.deepEqual(groups,['드래프트에서 입력한 상대','미드 챔','그 외'],'v24.3: grouped options');
  assert.ok(new RegExp(`value="${C('Syndra').id}" selected>vs 신드라`).test(html2),'v24.3: an opponent that was not open at draft time can be chosen and is shown selected');
  assert.ok(!html2.includes(`value="${C('Galio').id}"`),'v24.3: my own pick is not offered');
  assert.equal((html2.match(/<option value="\d+"/g)||[]).length,E.DB.length-1,'v24.3: every other champion is offered once');
  // 라인전 기록은 실제 상대에 쌓인다
  const M=E.live.matches; M.length=0; M.push(m); E.computeFam();
  assert.deepEqual({...E.laneRecOf(C('Galio').id,C('Syndra').id)},{w:1,l:0,d:0});
  // 자기 채점은 픽 시점 정보만 — laneOpp 를 보지 않는다
  E.invalidateSelfCheck(); const rows=E.replayPass(false);
  assert.ok(rows.length===1&&(!rows[0].laner||rows[0].laner.id!==C('Syndra').id),'v24.3: replay never sees the post-game opponent');
  assert.ok(/patchGraded\(x=>\{if\(id==null\)delete x\.laneOpp;else x\.laneOpp=id;\}\)/.test(html)&&!/patchGraded\(x=>\{x\.laneMark=id;\}\)/.test(html),'v24.3: choosing the opponent writes laneOpp, not the draft-time laneMark');
  M.length=0; E.computeFam(); E.invalidateSelfCheck();
}

/* [v24.3.1] 라인별 원탭 격자(v24.3)는 사용자가 더 불편하다고 해 뺐다 — 다시 들어오면 안 된다. */
assert.ok(!/id="qtabs"|id="qgrid"|function quickTap\(/.test(html),'v24.3.1: the quick lane grid was removed at the user\'s request');

/* [v24.4] 1순위를 바꾼 이유를 정확히 적는다 — 열린 상대 자료가 바꾼 것을 '조합(TEAM)'으로 적지 않는다. */
{
  const {loadEngine}=await import('./engine.mjs');
  const fg={updated:'2026-12-14',champions:{Zed:{slug:'zed',counteredBy:[{slug:'lissandra',lane:'mid'}]},Lissandra:{slug:'lissandra',counteredBy:[]},Orianna:{slug:'orianna',counteredBy:[]}}};
  const E=loadEngine({patch:s=>s+`;GUIDES=sanitizeGuides(${JSON.stringify(fg)});`}); await new Promise(r=>setTimeout(r,30));
  const L=E.live, C=n=>E.byEn[n];
  Object.assign(L.state,{lane:'mid',ally:[C('Amumu').id],enemy:[C('Orianna').id,C('Zed').id],bans:[],laneMark:C('Orianna').id});
  E.render();
  const top=L.lastCands[0];
  assert.equal(top.c.en,'Lissandra','fixture: the open-enemy counter moves to #1');
  assert.ok(top.s.laneTier===0&&top.s.enemyTier===1);
  assert.ok(L.lastLaneFirstMoved&&!L.lastTeamFirstMoved,'v24.4: an open-enemy reorder counts under lane priority, not as TEAM');
  // 라이너 미공개 + 아군만: 조합 키가 바꾼 것만 TEAM
  Object.assign(L.state,{lane:'sup',ally:[C('Jinx').id,C('Ahri').id],enemy:[],laneMark:null});
  E.render();
  assert.ok(!L.lastLaneFirstMoved,'v24.4: no lane key without an open laner');
  assert.ok(!L.lastTeamFirstMoved||L.lastCands[0].s.teamTier===1,'v24.4: the TEAM flag is set only when the team key moved #1');
  Object.assign(L.state,{ally:[],enemy:[],laneMark:null});
}

/* [v24.4] 백업 병합은 게임 후에 적는 필드(라인전 결과·실제 라인 상대·팀 문제)도 채운다 — 이 기기의 값은 덮지 않는다. */
{
  const {loadEngine}=await import('./engine.mjs');
  const E=loadEngine(); await new Promise(r=>setTimeout(r,20));
  const C=n=>E.byEn[n], base={schema:5,lane:'sup',pick:C('Blitzcrank').id,ally:[],enemy:[C('Lux').id],won:true};
  const cur=[E.migrateMatch({...base,t:1}),E.migrateMatch({...base,t:2,laneRes:-1})];
  const inc=[E.migrateMatch({...base,t:1,laneRes:1,laneOpp:C('Lux').id,teamIssue:1}),E.migrateMatch({...base,t:2,laneRes:1})];
  const {merged,added}=E.mergeMatches(cur,inc);
  assert.equal(added,0);
  assert.ok(merged[0].laneRes===1&&merged[0].laneOpp===C('Lux').id&&merged[0].teamIssue===1,'v24.4: post-game fields are backfilled from the backup');
  assert.equal(merged[1].laneRes,-1,'v24.4: a value already on this device is not overwritten');
}

console.log(`WR Picker smoke tests passed: ${champions.length} champions, ${rows.length} role rows.`);
