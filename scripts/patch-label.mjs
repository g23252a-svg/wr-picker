/* [v24] 패치 라벨 규칙을 한 곳에. 수집기·복구 워크플로·앱이 따로 정규식을 들고 있었다.
   SAFE  — 마크업에 그대로 들어가도 안전한 문자만(업스트림은 제3자라 무인 커밋 전에 거른다).
   COMPARABLE — 앱이 패치 순서를 비교할 수 있는 형태(7.3, 7.3g). 이 형태가 아니면 패치 노트·
   추세 비교가 조용히 꺼지므로, 수집기는 커밋은 하되 경고(exit 2)로 알린다. index.html 의
   sanitizeStatsPayload·cmpPatch 와 같은 정규식이다(tests/smoke.mjs 가 일치를 검사한다). */
export const SAFE_PATCH=/^[0-9A-Za-z.]{1,12}$/;
export const COMPARABLE_PATCH=/^\d+\.\d+[a-z]?$/;
