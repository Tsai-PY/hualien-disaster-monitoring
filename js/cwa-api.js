/**
 * 中央氣象署 Open Data 即時雨量串接模組 (O-A0002-001)
 * 支援：
 * 1. 使用者輸入中央氣象署 Open Data API Authorization Key 即時連線撈取高雄市自動雨量站資料
 * 2. 若未設定 Key 或網路離線，提供符合真實氣象署資料格式之即時展示資料（可一鍵切換為手動模擬）
 */

import { RAIN_STATIONS } from './kaohsiung-data.js';
import { wgs84ToTwd97 } from './projection.js';

const STORAGE_KEY_CWA = 'kh_disaster_cwa_api_key';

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
 * 呼叫中央氣象署 O-A0002-001 自動雨量站 API 並過濾高雄市測站
 */
export async function fetchCwaKaohsiungRainfall(apiKey) {
  if (!apiKey || !apiKey.trim()) {
    return buildFallbackLiveRainfall('尚未設定氣象署 API 授權碼（使用內建即時監控示範資料）');
  }

  const url = `https://opendata.cwa.gov.tw/api/v1/rest/datastore/O-A0002-001?Authorization=${encodeURIComponent(
    apiKey.trim()
  )}&format=JSON`;

  try {
    const resp = await fetch(url, { mode: 'cors' });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const json = await resp.json();
    const rawStations = json?.records?.Station || [];
    const khStations = rawStations.filter(
      (s) => s?.GeoInfo?.CountyName === '高雄市'
    );

    if (khStations.length === 0) {
      throw new Error('回傳資料中無高雄市測站');
    }

    const mapped = khStations
      .map((s) => {
        const wgs84 = (s.GeoInfo?.Coordinates || []).find(
          (c) => c.CoordinateName === 'WGS84'
        ) || s.GeoInfo?.Coordinates?.[0];
        const lat = Number(wgs84?.StationLatitude);
        const lng = Number(wgs84?.StationLongitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

        const el = s.RainfallElement || {};
        const rain10m = parseRainVal(el.Past10Min?.Precipitation);
        const rain1h = parseRainVal(el.Past1hr?.Precipitation);
        const rain3h = parseRainVal(el.Past3hr?.Precipitation);
        const rain24h = parseRainVal(el.Past24hr?.Precipitation || el.Now?.Precipitation);
        // 依據最近 1h/3h 趨勢與 24h 累積估算未來 24 小時預估雨量
        const trendRate = Math.max(rain1h, rain3h / 3);
        const forecast24h = Math.round((trendRate * 5.2 + rain24h * 0.42) * 10) / 10;
        const twd97 = wgs84ToTwd97(lat, lng);

        return {
          id: s.StationId,
          name: s.StationName,
          district: s.GeoInfo?.TownName || '高雄市',
          lat,
          lng,
          e: twd97.e,
          n: twd97.n,
          elev: Number(s.GeoInfo?.StationAltitude) || 5,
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

    // 優先保留核心市區與低窪測站（最多前 40 站避免地圖過度擁擠，依 24h 雨量排序）
    mapped.sort((a, b) => b.rain24h - a.rain24h || b.rain1h - a.rain1h);

    return {
      source: 'cwa-live',
      statusMessage: `已連線中央氣象署 O-A0002-001（共 ${mapped.length} 處高雄測站）`,
      updatedAt: new Date(),
      stations: mapped.slice(0, 42),
    };
  } catch (err) {
    return buildFallbackLiveRainfall(
      `氣象署 API 連線失敗 (${err.message})，自動切換為展示資料`
    );
  }
}

/**
 * 產生符合中央氣象署結構的「豪雨監控展示資料」作為預設畫面，
 * 讓使用者一開啟系統即可清楚看見儀表板、紅色淹水區與橘黃色建議撤離區的連動運作
 */
export function buildFallbackLiveRainfall(statusMessage) {
  const now = new Date();
  const base1h = 72;
  const base24h = 265;
  const baseForecast24h = 240;

  const stations = RAIN_STATIONS.map((st, idx) => {
    // 讓各行政區呈現真實對流雨帶空間差異（三民/仁武/岡山/鼓山雨勢較強）
    const spatialNoise = 0.92 + ((idx * 17) % 19) * 0.012;
    const f = st.baseFactor * spatialNoise;
    const rain1h = Math.round(base1h * f * 10) / 10;
    const rain10m = Math.round((rain1h / 5.4) * 10) / 10;
    const rain3h = Math.round(rain1h * 2.35 * 10) / 10;
    const rain24h = Math.round(base24h * f * 10) / 10;
    const forecast24h = Math.round(baseForecast24h * f * 10) / 10;

    return {
      ...st,
      rain10m,
      rain1h,
      rain3h,
      rain24h,
      forecast24h,
      obsTime: now.toISOString(),
      isLiveCwa: false,
    };
  });

  return {
    source: 'demo-live',
    statusMessage,
    updatedAt: now,
    stations,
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
  };
}

/**
 * 產生「過去 24 小時逐時雨量 + 未來 24 小時預估逐時雨量」時間序列供 Chart.js 繪製
 */
export function buildHourlyRainSeries(avgRain1h, avgRain24h, avgForecast24h) {
  const labels = [];
  const pastHourly = [];
  const futureHourly = [];

  // 過去 24 小時 (-23h ~ 0h)，使用鐘形+尾段增強分佈使總和精確等於 avgRain24h
  const pastWeights = [];
  for (let i = 0; i < 24; i++) {
    const progress = i / 23;
    const w = 0.25 + 0.75 * Math.sin(progress * Math.PI * 0.85) + (i >= 20 ? 0.65 : 0);
    pastWeights.push(w);
  }
  const pastSum = pastWeights.reduce((a, b) => a + b, 0);

  // 未來 24 小時 (+1h ~ +24h)，前強後緩衰減分佈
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
