/**
 * 中央氣象署 Open Data (O-A0002-001) + Open-Meteo 免金鑰即時氣象雨量串接模組
 * 專家安全規範：
 * 1. API 金鑰預設改存於 sessionStorage（關閉分頁即清除，降低 XSS 持久化風險）
 * 2. 連線失敗或離線時回傳 status: 'unavailable' 與空測站陣列，絕不回傳假 0 mm 誤導為安全
 * 3. 完整回傳資料更新時間 updatedAt，供前端判斷是否超過 20 分鐘過期
 */

import { RAIN_STATIONS } from './kaohsiung-data.js';
import { wgs84ToTwd97 } from './projection.js';

const STORAGE_KEY_CWA = 'hl_disaster_cwa_api_key';

export function getSavedCwaApiKey() {
  try {
    return sessionStorage.getItem(STORAGE_KEY_CWA) || '';
  } catch {
    return '';
  }
}

export function saveCwaApiKey(key) {
  try {
    // 清除舊版可能殘留於 localStorage 的金鑰，降低 XSS 持久暴露風險
    localStorage.removeItem(STORAGE_KEY_CWA);
    if (key && key.trim()) sessionStorage.setItem(STORAGE_KEY_CWA, key.trim());
    else sessionStorage.removeItem(STORAGE_KEY_CWA);
  } catch {
    // ignore storage errors
  }
}

function parseRainVal(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0; // CWA uses -998 / -999 for missing/no-rain
  return Math.round(n * 10) / 10;
}

/**
 * 透過免金鑰 Open-Meteo API 批次抓取花蓮縣 13 站真實過去 24h 與未來 24h 逐時降雨量
 */
async function fetchOpenMeteoKaohsiungRainfall(notePrefix = '') {
  const lats = RAIN_STATIONS.map((s) => s.lat.toFixed(4)).join(',');
  const lngs = RAIN_STATIONS.map((s) => s.lng.toFixed(4)).join(',');
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lngs}&hourly=precipitation&past_days=1&forecast_days=2&timezone=Asia%2FTaipei`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  const resp = await fetch(url, { signal: controller.signal });
  clearTimeout(timer);
  if (!resp.ok) {
    throw new Error(`Open-Meteo HTTP ${resp.status}`);
  }
  const raw = await resp.json();
  const list = Array.isArray(raw) ? raw : [raw];

  const now = new Date();
  const taipeiNowStr =
    new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
    })
      .format(now)
      .replace(' ', 'T') + ':00';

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

  return {
    status: 'ok',
    source: 'open-meteo-live',
    statusMessage: `${notePrefix}即時氣象觀測（Open-Meteo 花蓮 13 鄉鎮）`,
    updatedAt: now,
    stations,
  };
}

/**
 * 呼叫中央氣象署 O-A0002-001 自動雨量站 API（未設金鑰時改抓真實 Open-Meteo 即時雨量）
 * 若所有即時來源皆失敗，回傳 status: 'unavailable'（絕不偽造 0 mm）
 */
export async function fetchCwaKaohsiungRainfall(apiKey) {
  if (apiKey && apiKey.trim()) {
    const url = `https://opendata.cwa.gov.tw/api/v1/rest/datastore/O-A0002-001?Authorization=${encodeURIComponent(
      apiKey.trim()
    )}&format=JSON`;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      const resp = await fetch(url, { mode: 'cors', signal: controller.signal });
      clearTimeout(timer);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = await resp.json();
      const rawStations = json?.records?.Station || [];
      const hlStations = rawStations.filter((s) => s?.GeoInfo?.CountyName === '花蓮縣');

      if (hlStations.length === 0) {
        throw new Error('回傳資料中無花蓮縣測站');
      }

      const mapped = hlStations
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
        status: 'ok',
        source: 'cwa-live',
        statusMessage: `中央氣象署 O-A0002-001（花蓮 ${mapped.length} 站）`,
        updatedAt: new Date(),
        stations: mapped.slice(0, 42),
      };
    } catch (err) {
      try {
        return await fetchOpenMeteoKaohsiungRainfall(`氣象署異常(${err.message})，改用`);
      } catch {
        return buildUnavailableResult(`氣象署與備援氣象皆連線失敗（${err.message}）`);
      }
    }
  }

  try {
    return await fetchOpenMeteoKaohsiungRainfall('');
  } catch (err) {
    return buildUnavailableResult(
      `即時氣象連線失敗（${err.name === 'AbortError' ? '連線逾時' : err.message}）`
    );
  }
}

/**
 * 無法取得資料時之標準回傳（絕不回傳 0 mm 以免誤導為安全）
 */
export function buildUnavailableResult(statusMessage) {
  return {
    status: 'unavailable',
    source: 'unavailable',
    statusMessage,
    updatedAt: null,
    stations: [],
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
    status: 'simulation',
    source: 'simulation',
    statusMessage: `模擬模式（24h ${rain24h} mm / 預估 ${forecast24h} mm）`,
    updatedAt: now,
    stations,
  };
}
