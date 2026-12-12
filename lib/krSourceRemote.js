// ============================================================
// 국내(코스피/코스닥) 데이터 소스 - lib/krSource.js를 직접 쓰지 않고, 이미 배포된
// Railway 앱의 /api/raw/kr/* 엔드포인트를 경유해서 가져옴.
//
// 배경: paper_trade/daily_update.js가 실행되는 클라우드 세션(스케줄 작업)은 네트워크
// 정책상 finance.naver.com에 직접 접속할 수 없다(2026-12-11 발견 - 요청이 403으로
// 차단됨). 반면 Railway 배포 환경은 저 제약이 없어 krSource.js가 정상 동작하므로,
// 이미 배포된 서버를 프록시처럼 경유해서 같은 데이터를 얻는다. krSource.js와 동일한
// 함수 시그니처(fetchStockList, fetchOHLCV)를 제공해서 daily_update.js에서 그대로
// 드롭인 교체할 수 있게 함.
// ============================================================

const fetch = require('./proxySetup');
const { HISTORY_START, HISTORY_END_KR } = require('./krSource');

const BASE_URL = process.env.KR_SOURCE_BASE_URL || 'https://turtle-screener-production-8299.up.railway.app';
const TIMEOUT_MS = 30000;

async function fetchJson(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.json()).error || ''; } catch { /* ignore */ }
      throw new Error(`원격 KR 데이터 조회 실패 (${url}): 상태코드 ${res.status}${detail ? ' - ' + detail : ''}`);
    }
    return res.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchStockList(sosok, pages = 4) {
  return fetchJson(`${BASE_URL}/api/raw/kr/list?sosok=${sosok}&pages=${pages}`);
}

async function fetchOHLCV(symbol, since = HISTORY_START) {
  return fetchJson(`${BASE_URL}/api/raw/kr/ohlcv/${encodeURIComponent(symbol)}?since=${since}`);
}

module.exports = { fetchStockList, fetchOHLCV, HISTORY_START, HISTORY_END_KR };
