/**
 * 中央氣象署 Open Data (O-A0002-001) + Open-Meteo 免金鑰即時氣象雨量串接模組
 * 優先順序：
 * 1. 若使用者已設定中央氣象署 Open Data API Authorization Key -> 直接連線氣象署 O-A0002-001
 * 2. 若未設定金鑰 -> 自動連線免金鑰之 Open-Meteo 即時氣象觀測與未來 24h 預報（真實反映高雄當下有無下雨）
 * 3. 若完全離線無法連線 -> 顯示 0 mm 正常待命，不在即時模式偽造假淹水
 */

import { RAIN_STATIONS } from './kaohsiung-data.js';
import { wgs84ToTwd97 } from './projection.js';

const STORAGE_KEY_CWA = 'hl_disaster_cwa_api_key';

export function getSavedCwaApiKey() {
  try {
    return localStorage.getItem(STORAGE_KEY_CWA) || '';
  } catch {
    return '';
  }
}

export function saveCwaApiKey(key) {
  try {
    if (key) localStorage.setItem(STORAGE_KEY_CWA, key.trim());
    else localStorage.removeItem(STORAGE_KEY_CWA);
  } catch {
    // ignore storage quota errors
  }
}

function parseRainVal(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0; // CWA uses -998 / -999 for missing/no-rain
  return Math.round(n * 10) / 10;
}

/**
 * 透過免金鑰 Open-Meteo API 批次抓取高雄市 14 站真實過去 24h 與未來 24h 逐時降雨量
 */
async function fetchOpenMeteoKaohsiungRainfall(notePrefix = '') {
  const lats = RAIN_STATIONS.map((s) => s.lat.toFixed(4)).join(',');
  const lngs = RAIN_STATIONS.map((s) => s.lng.toFixed(4)).join(',');
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lngs}&hourly=precipitation&past_days=1&forecast_days=2&timezone=Asia%2FTaipei`;

  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Open-Meteo HTTP ${resp.status}`);
  }
  const raw = await resp.json();
  const list = Array.isArray(raw) ? raw : [raw];

  // 以台灣時間 (Asia/Taipei) 找最接近當下整點索引
  const now = new Date();
  const taipeiNowStr = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
  })
    .format(now)
    .replace(' ', 'T') + ':00';

  let avgSeries = null;
  const pastSumByHour = new Array(24).fill(0);
  const futureSumByHour = new Array(24).fill(0);

  const stations = RAIN_STATIONS.map((st, idx) => {
    const item = list[idx] || list[0];
    const times = item?.hourly?.time || [];
    const precips = item?.hourly?.precipitation || [];

    let nowIdx = times.indexOf(taipeiNowStr);
    if (nowIdx < 0) nowIdx = Math.min(times.length - 25, 24 + now.getHours());
    nowIdx = Math.max(23, Math.min(precips.length - 25, nowIdx));

    const past24 = precips.slice(nowIdx - 23, nowIdx + 1).map((v) => Number(v) || 0);
    const future24 = precips.slice(nowIdx + 1, nowIdx + 25).map((v) => Number(v) || 0);

    for (let i = 0; i < 24; i++) {
      pastSumByHour[i] += past24[i] || 0;
      futureSumByHour[i] += future24[i] || 0;
    }

    const rain1h = Math.round((past24[23] || 0) * 10) / 10;
    const rain10m = Math.round((rain1h / 6) * 10) / 10;
    const rain3h =
      Math.round(((past24[21] || 0) + (past24[22] || 0) + (past24[23] || 0)) * 10) / 10;
    const rain24h = Math.round(past24.reduce((a, b) => a + b, 0) * 10) / 10;
    const forecast24h = Math.round(future24.reduce((a, b) => a + b, 0) * 10) / 10;

    return {
      ...st,
      rain10m,
      rain1h,
      rain3h,
      rain24h,
      forecast24h,
      obsTime: times[nowIdx] || now.toISOString(),
      isLiveCwa: false,
      isLiveWeather: true,
    };
  });

  // 建立真實的過去 24h + 未來 24h 逐時平均序列供圖表直接繪製
  const labels = [];
  const pastHourly = [];
  const futureHourly = [];
  const n = stations.length || 1;
  for (let i = -23; i <= 24; i++) {
    if (i === 0) labels.push('現在');
    else if (i < 0) labels.push(`${i}h`);
    else labels.push(`+${i}h`);

    if (i <= 0) {
      const val = Math.round((pastSumByHour[i + 23] / n) * 10) / 10;
      pastHourly.push(val);
      futureHourly.push(i === 0 ? val : null);
    } else {
      const val = Math.round((futureSumByHour[i - 1] / n) * 10) / 10;
      pastHourly.push(null);
      futureHourly.push(val);
    }
  }
  avgSeries = { labels, pastHourly, futureHourly };

  return {
    source: 'open-meteo-live',
    statusMessage: `${notePrefix}已連線即時氣象觀測（花蓮 13 鄉鎮真實即時雨量）`,
    updatedAt: now,
    stations,
    hourlySeries: avgSeries,
  };
}

/**
 * 呼叫中央氣象署 O-A0002-001 自動雨量站 API（未設金鑰時改抓真實 Open-Meteo 即時雨量）
 */
export async function fetchCwaKaohsiungRainfall(apiKey) {
  if (apiKey && apiKey.trim()) {
    const url = `https://opendata.cwa.gov.tw/api/v1/rest/datastore/O-A0002-001?Authorization=${encodeURIComponent(
      apiKey.trim()
    )}&format=JSON`;

    try {
      const resp = await fetch(url, { mode: 'cors' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = await resp.json();
      const rawStations = json?.records?.Station || [];
      const khStations = rawStations.filter(
        (s) => s?.GeoInfo?.CountyName === '花蓮縣'
      );

      if (khStations.length === 0) {
        throw new Error('回傳資料中無花蓮縣測站');
      }

      const mapped = khStations
        .map((s) => {
          const wgs84 =
            (s.GeoInfo?.Coordinates || []).find((c) => c.CoordinateName === 'WGS84') ||
            s.GeoInfo?.Coordinates?.[0];
          const lat = Number(wgs84?.StationLatitude);
          const lng = Number(wgs84?.StationLongitude);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

          const el = s.RainfallElement || {};
          const rain10m = parseRainVal(el.Past10Min?.Precipitation);
          const rain1h = parseRainVal(el.Past1hr?.Precipitation);
          const rain3h = parseRainVal(el.Past3hr?.Precipitation);
          const rain24h = parseRainVal(el.Past24hr?.Precipitation || el.Now?.Precipitation);
          const trendRate = Math.max(rain1h, rain3h / 3);
          const forecast24h = Math.round((trendRate * 5.2 + rain24h * 0.42) * 10) / 10;
          const twd97 = wgs84ToTwd97(lat, lng);

          return {
            id: s.StationId,
            name: s.StationName,
            district: s.GeoInfo?.TownName || '花蓮縣',
            lat,
            lng,
            e: twd97.e,
            n: twd97.n,
            elev: Number(s.GeoInfo?.StationAltitude) || 15,
            rain10m,
            rain1h,
            rain3h,
            rain24h,
            forecast24h,
            obsTime: s.ObsTime?.DateTime || new Date().toISOString(),
            isLiveCwa: true,
          };
        })
        .filter(Boolean);

      mapped.sort((a, b) => b.rain24h - a.rain24h || b.rain1h - a.rain1h);

      return {
        source: 'cwa-live',
        statusMessage: `已連線中央氣象署 O-A0002-001（共 ${mapped.length} 處花蓮測站）`,
        updatedAt: new Date(),
        stations: mapped.slice(0, 42),
        hourlySeries: null,
      };
    } catch (err) {
      // 氣象署 API 失敗時嘗試免金鑰即時氣象，避免偽造假淹水
      try {
        return await fetchOpenMeteoKaohsiungRainfall(`氣象署連線異常(${err.message})，改用`);
      } catch {
        return buildZeroDryFallback(`無法連線氣象服務 (${err.message})，顯示無雨待命`);
      }
    }
  }

  // 未設定氣象署金鑰時，自動抓取免金鑰即時氣象觀測資料（真實反映高雄目前是否下雨）
  try {
    return await fetchOpenMeteoKaohsiungRainfall('');
  } catch {
    return buildZeroDryFallback('離線模式（目前顯示無雨待命，可切換模擬模式測試）');
  }
}

/**
 * 離線備援：顯示 0 mm 正常無雨狀態，不在即時模式虛構淹水資料
 */
export function buildZeroDryFallback(statusMessage) {
  const now = new Date();
  const stations = RAIN_STATIONS.map((st) => ({
    ...st,
    rain10m: 0,
    rain1h: 0,
    rain3h: 0,
    rain24h: 0,
    forecast24h: 0,
    obsTime: now.toISOString(),
    isLiveCwa: false,
  }));

  return {
    source: 'offline-dry',
    statusMessage,
    updatedAt: now,
    stations,
    hourlySeries: null,
  };
}

/**
 * 依據使用者模擬輸入的雨量參數，產生各測站空間降雨分佈
 */
export function buildSimulatedRainfall({ rain1h, rain24h, forecast24h }) {
  const now = new Date();
  const stations = RAIN_STATIONS.map((st, idx) => {
    const f = st.baseFactor * (0.94 + ((idx * 13) % 11) * 0.012);
    const s1h = Math.round(rain1h * f * 10) / 10;
    const s24h = Math.round(rain24h * f * 10) / 10;
    const sFc = Math.round(forecast24h * f * 10) / 10;
    return {
      ...st,
      rain10m: Math.round((s1h / 5.5) * 10) / 10,
      rain1h: s1h,
      rain3h: Math.round(Math.min(s24h, s1h * 2.4) * 10) / 10,
      rain24h: s24h,
      forecast24h: sFc,
      obsTime: now.toISOString(),
      isLiveCwa: false,
    };
  });

  return {
    source: 'simulation',
    statusMessage: `降雨模擬模式（時雨量 ${rain1h} mm / 24h ${rain24h} mm / 預估 ${forecast24h} mm）`,
    updatedAt: now,
    stations,
    hourlySeries: null,
  };
}

/**
 * 產生「過去 24 小時逐時雨量 + 未來 24 小時預估逐時雨量」時間序列供 Chart.js 繪製
 */
export function buildHourlyRainSeries(avgRain1h, avgRain24h, avgForecast24h) {
  const labels = [];
  const pastHourly = [];
  const futureHourly = [];

  const pastWeights = [];
  for (let i = 0; i < 24; i++) {
    const progress = i / 23;
    const w = 0.25 + 0.75 * Math.sin(progress * Math.PI * 0.85) + (i >= 20 ? 0.65 : 0);
    pastWeights.push(w);
  }
  const pastSum = pastWeights.reduce((a, b) => a + b, 0);

  const futureWeights = [];
  for (let i = 0; i < 24; i++) {
    const progress = i / 23;
    const w = 1.2 * Math.exp(-progress * 1.4) + 0.25 * Math.sin(progress * Math.PI);
    futureWeights.push(w);
  }
  const futureSum = futureWeights.reduce((a, b) => a + b, 0);

  for (let i = -23; i <= 24; i++) {
    if (i === 0) labels.push('現在');
    else if (i < 0) labels.push(`${i}h`);
    else labels.push(`+${i}h`);

    if (i <= 0) {
      const idx = i + 23;
      const val =
        idx === 23
          ? Math.round(avgRain1h * 10) / 10
          : Math.round(((pastWeights[idx] / pastSum) * avgRain24h) * 10) / 10;
      pastHourly.push(val);
      futureHourly.push(idx === 23 ? val : null);
    } else {
      const idx = i - 1;
      const val = Math.round(((futureWeights[idx] / futureSum) * avgForecast24h) * 10) / 10;
      pastHourly.push(null);
      futureHourly.push(val);
    }
  }

  return { labels, pastHourly, futureHourly };
}
