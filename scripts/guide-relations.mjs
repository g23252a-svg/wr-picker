/* [v24.1] 가이드의 카운터/시너지 칸에서 (챔 링크, 라인 아이콘)을 카드 단위로 짝짓는다.
   v8~v23 은 링크 목록과 아이콘 목록을 순번으로 짝지었다 — 업스트림이 일부 카드에서 아이콘을 빼자
   (2026-10 말) 태그가 null 인 관계가 생겼고, '모든 관계에 라인 태그' 검사가 6주 동안 수집을
   통째로 막았다(10-26 ~ 11-30 매주 실패, 그 사이 나온 사일러스는 자료가 0건). v24 는 개수가
   다르면 그 칸의 태그를 전부 비웠는데, 그러면 아이콘 하나가 빠질 때 멀쩡한 태그까지 버린다.
   여기서는 링크 하나가 차지하는 구간 안의 아이콘만 그 링크의 것으로 본다.
   [v24.4] 아이콘이 링크 앞에 오는지 뒤에 오는지는 '첫 아이콘이 첫 링크보다 앞인가'로 정했었다 — 아이콘이
   앞에 오는 구조에서 첫 카드의 아이콘만 빠지면 방향이 뒤집혀 모든 태그가 한 칸씩 밀렸다. 이제 두 방향으로
   모두 나눠 보고, 아이콘이 정확히 하나씩 걸리는 링크가 더 많은 쪽을 고른다(같으면 아이콘이 둘 이상 걸리는
   구간이 적은 쪽, 그래도 같으면 아이콘이 링크에 더 가까이 붙은 쪽). */
function pairUp(section,hrefs,icons,iconFirst){
  const out=[], at=new Map(); let one=0, multi=0;
  hrefs.forEach((h,i)=>{
    const lo=iconFirst?(i?hrefs[i-1].index:0):h.index;
    const hi=iconFirst?h.index:(i+1<hrefs.length?hrefs[i+1].index:section.length);
    const mine=icons.filter(x=>x.index>=lo&&x.index<hi);
    const lane=mine.length===1?mine[0][1]:null;       // 한 구간에 아이콘이 둘 이상이면 어느 것인지 모른다
    if(mine.length===1)one++; else if(mine.length>1)multi++;
    // 같은 챔 링크가 한 카드에 두 번(그림·이름) 나오는 구조: 하나로 합치고, 태그는 있는 쪽을 쓴다.
    if(at.has(h[1])){const r=out[at.get(h[1])]; if(!r.lane&&lane)r.lane=lane; return;}
    at.set(h[1],out.length); out.push({slug:h[1],lane});
  });
  return {out,one,multi};
}
/* 한 칸을 두 방향으로 나눠 보고, 아이콘이 정확히 하나씩 걸리는 링크가 더 많은(같으면 둘 이상 걸리는 구간이
   적은) 쪽을 고른다. 맨 가장자리 카드 하나만 아이콘이 빠지면 두 방향이 똑같이 맞아 이 칸만으로는 정할 수
   없다 — 그때는 orient:null 을 돌려주고, 수집기가 같은 실행의 다른 칸들이 정한 방향을 쓴다(사이트 구조는
   한 가지다). */
export function relationsBoth(section){
  const hrefs=[...section.matchAll(/href="\/guide\/([a-z0-9-]+)"/g)];
  const icons=[...section.matchAll(/lanes\/white-([a-z]+)\.png/g)];
  if(!hrefs.length)return {before:[],after:[],orient:'after'};
  const b=pairUp(section,hrefs,icons,true), a=pairUp(section,hrefs,icons,false);
  const orient=(b.one!==a.one)?(b.one>a.one?'before':'after'):(b.multi!==a.multi)?(b.multi<a.multi?'before':'after'):null;
  return {before:b.out,after:a.out,orient};
}
export function parseRelations(section,hint){
  const r=relationsBoth(section);
  return r[r.orient||hint||'after'];
}
