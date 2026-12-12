// ============================================================
// 국내(코스피/코스닥) 데이터 소스
// - 종목 리스트(시가총액 상위): FinanceData/marcap 공개 데이터셋(GitHub, 한국거래소 공식
//   데이터 기반 - data.krx.co.kr)의 연도별 parquet 파일에서 최신 스냅샷을 읽어 시가총액
//   내림차순으로 추출함.
// - 개별 종목 OHLCV: api.stock.naver.com (아래 fetchOHLCV, 변경 없음)
//
// ⚠️ 2026-12-11: 원래 finance.naver.com/sise/sise_market_sum.naver를 cheerio로 크롤링해서
// 종목리스트를 만들었는데, 네이버가 이 페이지를 Next.js SPA로 전면 개편하면서 서버가
// 더 이상 정적 HTML 테이블을 내려주지 않게 됨(JS 번들만 응답, table.type_2 자체가 없음) -
// 네트워크 접근 여부와 무관하게 크롤링이 영구적으로 깨진 상태였음. 미국(usSource.js)이
// 이미 raw.githubusercontent.com의 공개 CSV 데이터셋(S&P500 등)으로 종목리스트를 가져오는
// 것과 같은 방식으로, 네이버 스크래핑 대신 FinanceData/marcap의 공개 parquet 데이터셋을
// 쓰도록 교체함 - 매일 업데이트되지만 다소 지연될 수 있어(실측 시점 기준 최신 스냅샷이
// 몇 개월 전일 수 있음) "오늘 시가총액"이 아니라 "최근 스냅샷 기준 대형주 유니버스"로
// 취급함 (US 쪽 S&P500/다우/나스닥100 구성종목 리스트도 마찬가지로 실시간 구성은 아님).
// ============================================================

const fetch = require('./proxySetup');
const { parquetReadObjects } = require('hyparquet');

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
};

const MARCAP_BASE_URL = 'https://raw.githubusercontent.com/FinanceData/marcap/master/data';
const MARCAP_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6시간 - 서버 프로세스가 재시작 없이 오래 떠있어도 과도하게 오래된 캐시를 계속 쓰지 않도록
let marcapCache = null; // { promise, timestamp }

async function fetchMarcapYear(year) {
  const url = `${MARCAP_BASE_URL}/marcap-${year}.parquet`;
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) return null;
  const buf = await res.arrayBuffer();
  return parquetReadObjects({ file: buf });
}

/**
 * marcap 데이터셋에서 가장 최근 날짜의 전종목 스냅샷을 가져옴 (연도 파일 하나를 통째로
 * 받으므로 같은 프로세스 안에서 여러 번 불려도 한 번만 받도록 캐시).
 */
async function loadLatestMarcapSnapshot() {
  const now = Date.now();
  if (marcapCache && now - marcapCache.timestamp < MARCAP_CACHE_TTL_MS) {
    return marcapCache.promise;
  }
  const promise = (async () => {
    const thisYear = new Date().getUTCFullYear();
    let rows = await fetchMarcapYear(thisYear);
    if (!rows || rows.length === 0) rows = await fetchMarcapYear(thisYear - 1); // 연초라 금년 파일이 아직 없을 수 있음
    if (!rows || rows.length === 0) {
      throw new Error(`marcap 데이터셋에서 ${thisYear}/${thisYear - 1}년 파일을 가져오지 못했습니다`);
    }

    let latestTime = 0;
    for (const r of rows) {
      const t = (r.Date instanceof Date ? r.Date : new Date(r.Date)).getTime();
      if (t > latestTime) latestTime = t;
    }
    const snapshot = rows.filter(r => (r.Date instanceof Date ? r.Date : new Date(r.Date)).getTime() === latestTime);
    if (snapshot.length === 0) throw new Error('marcap 데이터셋에서 최신 날짜 스냅샷을 찾지 못했습니다');

    return { snapshot, latestDate: new Date(latestTime).toISOString().slice(0, 10) };
  })();

  marcapCache = { promise, timestamp: now };
  try {
    return await promise;
  } catch (err) {
    marcapCache = null; // 실패는 캐시하지 않고 다음 호출에서 재시도
    throw err;
  }
}

/**
 * 시가총액 상위 종목 리스트 가져오기 (페이지당 50개, pages장 만큼 = 최대 pages*50개)
 * sosok: 0 = 코스피, 1 = 코스닥(코스닥 글로벌 세그먼트 포함)
 */
async function fetchStockList(sosok, pages = 4) {
  if (sosok !== 0 && sosok !== 1) throw new Error(`알 수 없는 sosok 값: ${sosok}`);
  const market = sosok === 0 ? 'KOSPI' : 'KOSDAQ';
  const matchesMarket = sosok === 0
    ? (m) => m === 'KOSPI'
    : (m) => m === 'KOSDAQ' || m === 'KOSDAQ GLOBAL';

  const { snapshot, latestDate } = await loadLatestMarcapSnapshot();

  const count = pages * 50;
  const results = snapshot
    .filter(r => matchesMarket(r.Market) && r.Code && typeof r.Marcap === 'number' && r.Marcap > 0)
    .sort((a, b) => b.Marcap - a.Marcap)
    .slice(0, count)
    .map(r => ({ ticker: r.Code, name: r.Name, market }));

  if (results.length === 0) {
    throw new Error(`marcap 데이터셋(${latestDate} 기준)에서 ${market} 종목을 찾지 못했습니다`);
  }
  return results;
}

const HISTORY_START = '2010-01-01'; // 터틀 시스템(N/채널)이 전체 이력을 보고 계산하도록 기본 시작일을 2010년으로 고정

// 2025-11~2026년 상반기 코스피 버블+폭락(2600→9114→6300대) 구간이 N(변동성)을 비정상적으로
// 키우는 문제가 있어(2026-08-07 발견) 한동안 국내(KR) 조회 종료일을 2025-10-31로 고정해뒀었음.
// 2026-08-07에 사용자 지시로 다시 해제함(null = 컷오프 없음, 오늘까지 실시간).
// 버블구간 문제가 다시 걸리적거리면 '2025-10-31'처럼 날짜 문자열로 다시 설정하면 됨 - 이 상수
// 하나로 국내 전체(스크리너·백테스트·페이퍼트레이더)가 같이 얼거나 풀림.
const HISTORY_END_KR = null;

/**
 * 개별 종목 OHLCV 가져오기 (일봉, since일 ~ until일)
 * ⚠️ 예전에 쓰던 fchart.stock.naver.com/sise.nhn?count= 엔드포인트는 최대 3000봉으로
 * 잘려서(약 2014년 이후만 조회됨) 2010년부터의 전체 이력을 못 가져옴 - 대신
 * api.stock.naver.com의 날짜범위 지정 엔드포인트로 교체함 (실측: 삼성전자 2010-01-04 ~
 * 오늘까지 4086봉 전부 정상 수신 확인, 3000봉 제한 없음).
 * symbol: 종목코드(예: '005930')
 */
async function fetchOHLCV(symbol, since = HISTORY_START, until = HISTORY_END_KR || new Date().toISOString().slice(0, 10)) {
  const start = since.replace(/-/g, '');
  const end = until.replace(/-/g, '');
  const url = `https://api.stock.naver.com/chart/domestic/item/${symbol}/day?startDateTime=${start}&endDateTime=${end}`;
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) return { opens: [], highs: [], lows: [], closes: [], volumes: [], dates: [] };

  let rows;
  try {
    rows = await res.json();
  } catch {
    return { opens: [], highs: [], lows: [], closes: [], volumes: [], dates: [] };
  }
  if (!Array.isArray(rows)) return { opens: [], highs: [], lows: [], closes: [], volumes: [], dates: [] };

  const opens = [], highs = [], lows = [], closes = [], volumes = [], dates = [];
  for (const row of rows) {
    if (row.openPrice == null || row.closePrice == null) continue;
    opens.push(row.openPrice);
    highs.push(row.highPrice);
    lows.push(row.lowPrice);
    closes.push(row.closePrice);
    volumes.push(row.accumulatedTradingVolume || 0);
    const d = String(row.localDate);
    dates.push(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`);
  }
  return { opens, highs, lows, closes, volumes, dates };
}

module.exports = { fetchStockList, fetchOHLCV, HISTORY_START, HISTORY_END_KR };
