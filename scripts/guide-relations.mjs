/* [v24.1] 가이드의 카운터/시너지 칸에서 (챔 링크, 라인 아이콘)을 카드 단위로 짝짓는다.
   v8~v23 은 링크 목록과 아이콘 목록을 순번으로 짝지었다 — 업스트림이 일부 카드에서 아이콘을 빼자
   (2026-10 말) 태그가 null 인 관계가 생겼고, '모든 관계에 라인 태그' 검사가 6주 동안 수집을
   통째로 막았다(10-26 ~ 11-30 매주 실패, 그 사이 나온 사일러스는 자료가 0건). v24 는 개수가
   다르면 그 칸의 태그를 전부 비웠는데, 그러면 아이콘 하나가 빠질 때 멀쩡한 태그까지 버린다.
   여기서는 링크 하나가 차지하는 구간 안의 아이콘만 그 링크의 것으로 본다. 아이콘이 링크보다
   앞에 오는 구조와 뒤에 오는 구조를 모두 받는다(첫 아이콘과 첫 링크의 순서로 판단). */
export function parseRelations(section){
  const hrefs=[...section.matchAll(/href="\/guide\/([a-z0-9-]+)"/g)];
  const icons=[...section.matchAll(/lanes\/white-([a-z]+)\.png/g)];
  if(!hrefs.length)return [];
  const iconFirst=icons.length>0&&icons[0].index<hrefs[0].index;
  const out=[], at=new Map();
  hrefs.forEach((h,i)=>{
    const lo=iconFirst?(i?hrefs[i-1].index:0):h.index;
    const hi=iconFirst?h.index:(i+1<hrefs.length?hrefs[i+1].index:section.length);
    const mine=icons.filter(x=>x.index>=lo&&x.index<hi);
    const lane=mine.length===1?mine[0][1]:null;       // 한 구간에 아이콘이 둘 이상이면 어느 것인지 모른다
    // 같은 챔 링크가 한 카드에 두 번(그림·이름) 나오는 구조: 하나로 합치고, 태그는 있는 쪽을 쓴다.
    if(at.has(h[1])){const r=out[at.get(h[1])]; if(!r.lane&&lane)r.lane=lane; return;}
    at.set(h[1],out.length); out.push({slug:h[1],lane});
  });
  return out;
}
