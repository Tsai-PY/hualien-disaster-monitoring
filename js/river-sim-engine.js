/**
 * 花蓮縣 HEC-RAS 風格「未來 24 小時動態河川淹水模擬引擎」
 * 功能：
 * 1. 依使用者輸入的「未來 24 小時預估總雨量 (mm)」與降雨型態，建立 0~24h 逐時雨型 (Hyetograph)
 * 2. 透過 SCS 單位歷線 + Manning 曼寧水理公式，演算各河川 0~24h 逐時流量歷線 Q(t) (m³/s)
 * 3. 沿河川縱斷面 (River Chainage km) 計算河床高程、水面高程 W.S. Elev (m)、淹水深度 Depth (m) 與流速 Velocity (m/s)
 * 4. 在 TWD97 (EPSG:3826) 座標系下動態生成多層色帶洪氾區多邊形，支援三種 HEC-RAS 視覺模式：
 *    - depth: 淹水深度 (m)
 *    - velocity: 流速場 (m/s)
 *    - wse: 水面高程 W.S. Elev. (m)
 * 5. 提供高解析 Canvas 繪製「5. 縱斷面水面線」與「6. 24小時洪水歷線」
 */

import { wgs84ToTwd97, twd97ToWgs84 } from './projection.js';
import { HUALIEN_RIVERS } from './hualien-rivers.js';

// 各主要河川水理參數（集水區面積 km²、上游/下游河床高程 m、主槽深 m、主槽半寬 m、洪氾最大擴展半寬 m、曼寧糙率 n）
export const RIVER_HYDRAULIC_PROFILES = {
  'RV-02': {
    id: 'RV-02',
    name: '花蓮溪',
    basinAreaKm2: 1507,
    upBedElev: 126,
    downBedElev: 1.4,
    channelDepthM: 3.6,
    baseHalfWidthM: 185,
    maxFloodplainM: 1250,
    manningN: 0.032,
    lagHours: 4.5,
    baseFlowCms: 85,
  },
  'RV-03': {
    id: 'RV-03',
    name: '秀姑巒溪',
    basinAreaKm2: 1790,
    upBedElev: 162,
    downBedElev: 1.6,
    channelDepthM: 4.0,
    baseHalfWidthM: 210,
    maxFloodplainM: 1380,
    manningN: 0.034,
    lagHours: 5.5,
    baseFlowCms: 105,
  },
  'RV-15': {
    id: 'RV-15',
    name: '美崙溪',
    basinAreaKm2: 76,
    upBedElev: 48,
    downBedElev: 0.8,
    channelDepthM: 2.6,
    baseHalfWidthM: 65,
    maxFloodplainM: 580,
    manningN: 0.028,
    lagHours: 2.0,
    baseFlowCms: 8,
  },
  'RV-16': {
    id: 'RV-16',
    name: '吉安溪 (七腳川溪)',
    basinAreaKm2: 42,
    upBedElev: 32,
    downBedElev: 0.6,
    channelDepthM: 2.3,
    baseHalfWidthM: 48,
    maxFloodplainM: 540,
    manningN: 0.026,
    lagHours: 1.6,
    baseFlowCms: 5,
  },
  'RV-13': {
    id: 'RV-13',
    name: '立霧溪',
    basinAreaKm2: 616,
    upBedElev: 215,
    downBedElev: 1.2,
    channelDepthM: 4.5,
    baseHalfWidthM: 120,
    maxFloodplainM: 640,
    manningN: 0.038,
    lagHours: 3.0,
    baseFlowCms: 42,
  },
};

export const RAIN_PATTERNS = {
  'typhoon-center': { label: '單峰颱風型 (T+10h 達峰值)', peakHour: 10, spread: 4.2 },
  'front-loaded': { label: '前峰驟雨型 (T+5h 達峰值)', peakHour: 5, spread: 3.4 },
  'back-loaded': { label: '後峰滯留型 (T+16h 達峰值)', peakHour: 16, spread: 4.4 },
  'double-peak': { label: '雙峰對流型 (T+7h / T+16h)', peakHour: 7, peakHour2: 16, spread: 2.8 },
};

/**
 * 依據使用者輸入的「未來 24 小時預估總雨量 (mm)」與雨型，產生 0~24h 逐時降雨陣列
 */
export function buildFuture24hHyetograph(totalRain24h, patternId = 'typhoon-center') {
  const pat = RAIN_PATTERNS[patternId] || RAIN_PATTERNS['typhoon-center'];
  const weights = [];
  for (let h = 0; h <= 24; h++) {
    let w = 0.04;
    if (patternId === 'double-peak') {
      w +=
        Math.exp(-0.5 * ((h - pat.peakHour) / pat.spread) ** 2) +
        0.92 * Math.exp(-0.5 * ((h - pat.peakHour2) / pat.spread) ** 2);
    } else {
      w += Math.exp(-0.5 * ((h - pat.peakHour) / pat.spread) ** 2);
    }
    weights.push(w);
  }
  const sumW = weights.reduce((a, b) => a + b, 0);
  const hourly = weights.map((w) => Math.round(((w / sumW) * totalRain24h) * 10) / 10);
  let acc = 0;
  const cumulative = hourly.map((r) => {
    acc += r;
    return Math.round(acc * 10) / 10;
  });
  return { hourly, cumulative, maxHourly: Math.max(...hourly, 0) };
}

/**
 * 將河川原始折線加密為均勻的縱斷面測站 (含 TWD97 座標、法向量與里程 km)
 */
function densifyRiverStations(riverObj, profile, targetCount = 26) {
  const pts = riverObj.coords.map(([lat, lng]) => {
    const t = wgs84ToTwd97(lat, lng);
    return { lat, lng, e: t.e, n: t.n };
  });

  // 計算累積距離
  const segLens = [0];
  let totalDist = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i].e - pts[i - 1].e, pts[i].n - pts[i - 1].n);
    totalDist += d;
    segLens.push(totalDist);
  }

  const stations = [];
  for (let k = 0; k < targetCount; k++) {
    const frac = k / (targetCount - 1);
    const targetD = frac * totalDist;
    let segIdx = 0;
    while (segIdx < segLens.length - 2 && segLens[segIdx + 1] < targetD) {
      segIdx++;
    }
    const segStart = segLens[segIdx];
    const segEnd = segLens[segIdx + 1] || segStart + 1;
    const localT = Math.min(1, Math.max(0, (targetD - segStart) / Math.max(1, segEnd - segStart)));
    const p0 = pts[segIdx];
    const p1 = pts[Math.min(pts.length - 1, segIdx + 1)];
    const e = p0.e + (p1.e - p0.e) * localT;
    const n = p0.n + (p1.n - p0.n) * localT;
    const { lat, lng } = twd97ToWgs84(e, n);

    // 河床縱坡曲線（上游陡、中下游緩，呈現自然凹面縱斷面）
    const elevCurve = (1 - frac) ** 1.38;
    const bedElev =
      Math.round((profile.downBedElev + (profile.upBedElev - profile.downBedElev) * elevCurve) * 10) / 10;
    const bankElev = Math.round((bedElev + profile.channelDepthM * (0.85 + 0.3 * (1 - frac))) * 10) / 10;
    const chainageKm = Math.round(frac * riverObj.lengthKm * 10) / 10;

    stations.push({
      idx: k,
      frac,
      chainageKm,
      e,
      n,
      lat,
      lng,
      bedElev,
      bankElev,
    });
  }

  // 計算每個測站的切線與單位法向量 (供左右岸洪氾寬度展開)
  for (let k = 0; k < stations.length; k++) {
    const prev = stations[Math.max(0, k - 1)];
    const next = stations[Math.min(stations.length - 1, k + 1)];
    const de = next.e - prev.e;
    const dn = next.n - prev.n;
    const len = Math.hypot(de, dn) || 1;
    stations[k].tx = de / len;
    stations[k].ty = dn / len;
    stations[k].nx = -dn / len; // 左岸法向量
    stations[k].ny = de / len;
  }

  return stations;
}

/**
 * 執行單一河川未來 24 小時動態水理演算
 */
export function computeRiver24hSimulation(riverId, { forecast24h, patternId, tideLevel = 0.8 }) {
  const riverObj = HUALIEN_RIVERS.find((r) => r.id === riverId) || HUALIEN_RIVERS[1];
  const profile = RIVER_HYDRAULIC_PROFILES[riverObj.id] || RIVER_HYDRAULIC_PROFILES['RV-02'];
  const stations = densifyRiverStations(riverObj, profile, 26);
  const hyetograph = buildFuture24hHyetograph(forecast24h, patternId);

  // 1. 透過 SCS 單位歷線捲積計算 0~24h 河川出口洪水歷線 Q(t) (m³/s)
  const dischargeHydrograph = [];
  const runoffCoeff = 0.72;
  const lag = profile.lagHours;

  for (let t = 0; t <= 24; t++) {
    let stormQ = 0;
    for (let tau = 0; tau <= t; tau++) {
      const dt = t - tau;
      // Gamma-like Unit Hydrograph kernel
      const uh =
        dt === 0
          ? 0.08
          : Math.pow(dt / lag, 1.8) * Math.exp(1.8 * (1 - dt / lag)) * (0.45 / lag);
      const rainMmHr = hyetograph.hourly[tau];
      // Q (m³/s) = C * i (mm/hr) * A (km²) / 3.6
      stormQ += (runoffCoeff * rainMmHr * profile.basinAreaKm2) / 3.6 * uh;
    }
    const totalQ = Math.round((profile.baseFlowCms + stormQ) * 10) / 10;
    dischargeHydrograph.push(totalQ);
  }

  const peakDischarge = Math.max(...dischargeHydrograph, profile.baseFlowCms);
  const peakHour = dischargeHydrograph.indexOf(peakDischarge);

  /**
   * 取得任意連續時間點 hour (0.0 ~ 24.0) 的全斷面水深、水面高程、流速與洪氾寬度
   */
  function getStateAtHour(hour) {
    const clampedH = Math.max(0, Math.min(24, hour));
    const h0 = Math.floor(clampedH);
    const h1 = Math.min(24, h0 + 1);
    const alpha = clampedH - h0;

    const currentQ =
      dischargeHydrograph[h0] + (dischargeHydrograph[h1] - dischargeHydrograph[h0]) * alpha;
    const currentRain =
      hyetograph.hourly[h0] + (hyetograph.hourly[h1] - hyetograph.hourly[h0]) * alpha;
    const currentCumRain =
      hyetograph.cumulative[h0] + (hyetograph.cumulative[h1] - hyetograph.cumulative[h0]) * alpha;

    let maxDepthM = 0;
    let maxVelocityMs = 0;
    let overflowSegments = 0;

    const sectionStates = stations.map((st) => {
      // 洪水波由上游向下游傳遞微小時滯 (0 ~ 2.2 小時)
      const localH = Math.max(0, clampedH - st.frac * Math.min(2.4, lag * 0.45));
      const lh0 = Math.floor(localH);
      const lh1 = Math.min(24, lh0 + 1);
      const la = localH - lh0;
      const localQOutlet =
        dischargeHydrograph[lh0] + (dischargeHydrograph[lh1] - dischargeHydrograph[lh0]) * la;

      // 沿程流量由上游向匯流下游遞增 (0.38 ~ 1.0)
      const localQ = localQOutlet * (0.38 + 0.62 * Math.pow(st.frac, 0.75));
      const slope = Math.max(
        0.0012,
        ((profile.upBedElev - profile.downBedElev) / (riverObj.lengthKm * 1000)) *
          (1.65 - 1.15 * st.frac)
      );

      // Manning 近似水深 h = (Q * n / (B * S^0.5))^(3/5)
      const channelWidth = profile.baseHalfWidthM * 2 * (0.62 + 0.65 * st.frac);
      let depthM = Math.pow((localQ * profile.manningN) / (channelWidth * Math.sqrt(slope)), 0.6);

      // 河口感潮頂托增水 (近海最後 20% 河段)
      if (st.frac > 0.78) {
        const tidalInfluence = (st.frac - 0.78) / 0.22;
        depthM += Math.max(0, tideLevel * 0.72 * tidalInfluence);
      }
      depthM = Math.round(Math.min(8.5, Math.max(0.25, depthM)) * 100) / 100;

      const wsElev = Math.round((st.bedElev + depthM) * 100) / 100;
      const overbankM = Math.max(0, wsElev - st.bankElev);
      if (overbankM > 0.05) overflowSegments += 1;

      // Manning 流速 V = (1/n) * R^(2/3) * S^(1/2)
      const velocityMs =
        Math.round(
          Math.min(5.2, Math.max(0.2, (1 / profile.manningN) * Math.pow(depthM * 0.78, 0.667) * Math.sqrt(slope))) *
            100
        ) / 100;

      // 動態洪氾半寬：正常在主河槽內，溢堤後依超額水深向平緩中下游兩岸擴展
      const valleyFactor = 0.45 + 0.85 * Math.sin(st.frac * Math.PI * 0.88);
      const floodHalfWidthM =
        profile.baseHalfWidthM * (0.65 + 0.45 * st.frac) +
        (overbankM > 0
          ? Math.min(profile.maxFloodplainM, Math.pow(overbankM, 0.82) * profile.maxFloodplainM * 0.52 * valleyFactor)
          : 0);

      if (depthM > maxDepthM) maxDepthM = depthM;
      if (velocityMs > maxVelocityMs) maxVelocityMs = velocityMs;

      return {
        ...st,
        localQ: Math.round(localQ * 10) / 10,
        depthM,
        wsElev,
        overbankM: Math.round(overbankM * 100) / 100,
        velocityMs,
        floodHalfWidthM: Math.round(floodHalfWidthM),
      };
    });

    return {
      hour: clampedH,
      currentQ: Math.round(currentQ * 10) / 10,
      currentRain: Math.round(currentRain * 10) / 10,
      currentCumRain: Math.round(currentCumRain * 10) / 10,
      maxDepthM: Math.round(maxDepthM * 100) / 100,
      maxVelocityMs: Math.round(maxVelocityMs * 100) / 100,
      overflowSegments,
      sections: sectionStates,
    };
  }

  return {
    river: riverObj,
    profile,
    stations,
    hyetograph,
    dischargeHydrograph,
    peakDischarge,
    peakHour,
    getStateAtHour,
  };
}

/**
 * 依據 HEC-RAS 2D 參考標準取得色碼
 * - depth: 0.0–0.5 (#dbeafe), 0.5–1.0 (#93c5fd), 1.0–3.0 (#38bdf8), 3.0–5.0 (#1d4ed8), >5.0 (#000080)
 * - velocity: 0.0–0.5 (#2563eb), 0.5–1.0 (#22c55e), 1.0–1.5 (#facc15), 1.5–2.0 (#f97316), >2.0 (#ef4444)
 * - wse: 下游低高程藍 → 綠 → 黃 → 上游橘紅
 */
export function getHecRasColor(vizMode, { depthM, velocityMs, wsElev }, minWs, maxWs) {
  if (vizMode === 'velocity') {
    if (velocityMs >= 2.0) return '#ef4444';
    if (velocityMs >= 1.5) return '#f97316';
    if (velocityMs >= 1.0) return '#facc15';
    if (velocityMs >= 0.5) return '#22c55e';
    return '#2563eb';
  }
  if (vizMode === 'wse') {
    const ratio = maxWs > minWs ? (wsElev - minWs) / (maxWs - minWs) : 0.5;
    if (ratio >= 0.8) return '#ea580c';
    if (ratio >= 0.6) return '#facc15';
    if (ratio >= 0.4) return '#84cc16';
    if (ratio >= 0.2) return '#22c55e';
    return '#2563eb';
  }
  // default: HEC-RAS 2D Flood Depth (m)
  if (depthM >= 5.0) return '#000080';
  if (depthM >= 3.0) return '#1d4ed8';
  if (depthM >= 1.0) return '#38bdf8';
  if (depthM >= 0.5) return '#93c5fd';
  return '#dbeafe';
}

/**
 * 確定性多頻地形擾動函數 (產生如 HEC-RAS 2D 貼合地形的樹枝狀洪氾瓣與低窪枝岔)
 */
function terrainLobeFactor(seed, frac, side) {
  const s = seed * 1.73 + side * 3.17;
  // 大尺度地形寬窄起伏 + 中尺度支流/窪地枝岔 + 細尺度微地形鋸齒邊界
  const macro = 0.78 + 0.48 * Math.sin(frac * 14.5 + s) + 0.34 * Math.cos(frac * 23.0 - s * 1.3);
  const meso = 0.26 * Math.sin(frac * 47.0 + s * 2.1) + 0.18 * Math.cos(frac * 79.0 - s * 0.8);
  const micro = 0.10 * Math.sin(frac * 131.0 + s * 3.7);
  // 首尾漸收避免生硬截斷
  const taper = Math.sin(Math.min(1, Math.max(0.04, frac)) * Math.PI);
  return Math.max(0.22, (macro + meso + micro) * (0.55 + 0.55 * taper));
}

/**
 * 建立 HEC-RAS 2D 風格「5 層同心有機樹枝狀洪氾多邊形」
 * 由最外層淺水 (0.0–0.5m / 0.0–0.5m/s) 層層疊向最內層深水蜿蜒主河槽 (>5.0m / >2.0m/s)
 */
export function buildHecRas2DContourBands(simData, stateAtHour, vizMode) {
  const rawSecs = stateAtHour.sections;
  if (!rawSecs || rawSecs.length < 2) return [];

  // 加密至 72 個高解析斷面，讓有機樹枝狀邊界平滑自然
  const denseCount = 72;
  const dense = [];
  for (let k = 0; k < denseCount; k++) {
    const pos = (k / (denseCount - 1)) * (rawSecs.length - 1);
    const i0 = Math.floor(pos);
    const i1 = Math.min(rawSecs.length - 1, i0 + 1);
    const t = pos - i0;
    const a = rawSecs[i0];
    const b = rawSecs[i1];
    const e = a.e + (b.e - a.e) * t;
    const n = a.n + (b.n - a.n) * t;
    const nx = a.nx + (b.nx - a.nx) * t;
    const ny = a.ny + (b.ny - a.ny) * t;
    const nLen = Math.hypot(nx, ny) || 1;
    dense.push({
      frac: k / (denseCount - 1),
      e,
      n,
      nx: nx / nLen,
      ny: ny / nLen,
      depthM: a.depthM + (b.depthM - a.depthM) * t,
      velocityMs: a.velocityMs + (b.velocityMs - a.velocityMs) * t,
      wsElev: a.wsElev + (b.wsElev - a.wsElev) * t,
      floodHalfWidthM: a.floodHalfWidthM + (b.floodHalfWidthM - a.floodHalfWidthM) * t,
      baseHalfWidthM: simData.profile.baseHalfWidthM * (0.55 + 0.45 * (k / (denseCount - 1))),
    });
  }

  const seed = simData.river.id.charCodeAt(3) || 2;
  const maxD = stateAtHour.maxDepthM;
  const maxV = stateAtHour.maxVelocityMs;

  // 5 層 HEC-RAS 色階定義（由外而內繪製）
  const bands =
    vizMode === 'velocity'
      ? [
          { scale: 1.18, lobeAmp: 1.0, color: '#2563eb', opacity: 0.72, minRatio: 0.0, label: '0.0–0.5 m/s' },
          { scale: 0.80, lobeAmp: 0.82, color: '#22c55e', opacity: 0.78, minRatio: 0.18, label: '0.5–1.0 m/s' },
          { scale: 0.48, lobeAmp: 0.52, color: '#facc15', opacity: 0.84, minRatio: 0.32, label: '1.0–1.5 m/s' },
          { scale: 0.25, lobeAmp: 0.22, color: '#f97316', opacity: 0.90, minRatio: 0.48, label: '1.5–2.0 m/s' },
          { scale: 0.13, lobeAmp: 0.06, color: '#ef4444', opacity: 0.96, minRatio: 0.62, label: '> 2.0 m/s' },
        ]
      : vizMode === 'wse'
      ? [
          { scale: 1.16, lobeAmp: 1.0, color: '#2563eb', opacity: 0.65, minRatio: 0.0, label: '外緣低水位' },
          { scale: 0.82, lobeAmp: 0.80, color: '#22c55e', opacity: 0.72, minRatio: 0.15, label: '中低水位' },
          { scale: 0.54, lobeAmp: 0.55, color: '#84cc16', opacity: 0.78, minRatio: 0.30, label: '中段水位' },
          { scale: 0.32, lobeAmp: 0.28, color: '#facc15', opacity: 0.84, minRatio: 0.48, label: '中高水位' },
          { scale: 0.15, lobeAmp: 0.08, color: '#ea580c', opacity: 0.92, minRatio: 0.65, label: '主槽高水位' },
        ]
      : [
          { scale: 1.18, lobeAmp: 1.0, color: '#dbeafe', opacity: 0.74, minRatio: 0.0, label: '0.0–0.5 m' },
          { scale: 0.84, lobeAmp: 0.84, color: '#93c5fd', opacity: 0.80, minRatio: 0.12, label: '0.5–1.0 m' },
          { scale: 0.54, lobeAmp: 0.60, color: '#38bdf8', opacity: 0.85, minRatio: 0.24, label: '1.0–3.0 m' },
          { scale: 0.28, lobeAmp: 0.28, color: '#1d4ed8', opacity: 0.90, minRatio: 0.45, label: '3.0–5.0 m' },
          { scale: 0.13, lobeAmp: 0.06, color: '#000080', opacity: 0.96, minRatio: 0.62, label: '> 5.0 m' },
        ];

  const intensity =
    vizMode === 'velocity'
      ? Math.min(1, maxV / 2.4)
      : Math.min(1, maxD / 5.2);

  const resultPolygons = [];

  for (let bIdx = 0; bIdx < bands.length; bIdx++) {
    const band = bands[bIdx];
    // 依據當前時刻強度決定該高階色帶是否出現（保留最內層主河槽永遠可見）
    if (bIdx > 1 && bIdx < bands.length - 1 && intensity < band.minRatio * 0.75) continue;

    const leftPts = [];
    const rightPts = [];

    for (const s of dense) {
      // 主河槽寬度 + 動態洪氾寬度 * 樹枝狀地形擾動
      const excessFlood = Math.max(0, s.floodHalfWidthM - s.baseHalfWidthM);
      const lobeL = 1 + (terrainLobeFactor(seed, s.frac, 1) - 1) * band.lobeAmp;
      const lobeR = 1 + (terrainLobeFactor(seed, s.frac, -1) - 1) * band.lobeAmp;

      const coreW = s.baseHalfWidthM * (0.28 + 0.55 * band.scale);
      const halfL = Math.max(22, coreW + excessFlood * band.scale * lobeL);
      const halfR = Math.max(22, coreW + excessFlood * band.scale * lobeR);

      const pL = twd97ToWgs84(s.e + s.nx * halfL, s.n + s.ny * halfL);
      const pR = twd97ToWgs84(s.e - s.nx * halfR, s.n - s.ny * halfR);
      leftPts.push([pL.lat, pL.lng]);
      rightPts.push([pR.lat, pR.lng]);
    }

    const ring = [...leftPts, ...rightPts.reverse()];
    resultPolygons.push({
      coords: ring,
      color: band.color,
      opacity: band.opacity,
      isCore: bIdx === bands.length - 1,
      label: band.label,
    });
  }

  return resultPolygons;
}

/**
 * 繪製「河谷橫斷面水位剖面 (Water Surface Elevation Profile — U型河谷斷面，呼應 HEC-RAS 2D 參考圖)」
 */
export function drawLongitudinalProfileCanvas(canvas, simData, stateAtHour) {
  if (!canvas || !stateAtHour) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(130, rect.width || 156);
  const h = Math.max(58, rect.height || 64);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const pad = { top: 6, right: 6, bottom: 14, left: 26 };
  const pw = w - pad.left - pad.right;
  const ph = h - pad.top - pad.bottom;

  // 取中下游代表斷面 (65% 里程處) 建立 U 型河谷橫斷面地形剖面
  const secs = stateAtHour.sections;
  const rep = secs[Math.floor(secs.length * 0.65)] || secs[0];
  const valleyHalfM = Math.max(600, Math.round(simData.profile.maxFloodplainM * 1.15));
  const totalSpanM = valleyHalfM * 2;
  const bankH = Math.max(6, simData.profile.channelDepthM * 2.4);

  // 建立 19 個橫斷面測點 (左高地 → 左洪氾平原 → 深主河槽 → 右洪氾平原 → 右高地)
  const crossPts = [];
  for (let i = 0; i <= 18; i++) {
    const u = (i / 18) * 2 - 1; // -1 ~ +1
    const absU = Math.abs(u);
    let relElev = 0;
    if (absU < 0.16) {
      // 深主河槽
      relElev = (absU / 0.16) ** 1.6 * (simData.profile.channelDepthM * 0.85);
    } else if (absU < 0.72) {
      // 緩升洪氾平原
      const t = (absU - 0.16) / 0.56;
      relElev = simData.profile.channelDepthM * 0.85 + t * (bankH * 0.48) + Math.sin(u * 9) * 0.35;
    } else {
      // 兩岸山麓／高灘台地
      const t = (absU - 0.72) / 0.28;
      relElev = simData.profile.channelDepthM * 0.85 + bankH * 0.48 + t * (bankH * 0.55);
    }
    crossPts.push({
      stationM: Math.round((i / 18) * totalSpanM),
      elev: rep.bedElev + relElev,
    });
  }

  const maxElev = Math.max(...crossPts.map((p) => p.elev), rep.wsElev + 1.5);
  const minElev = Math.max(0, rep.bedElev - 1.5);

  const xOf = (m) => pad.left + (m / totalSpanM) * pw;
  const yOf = (el) => pad.top + ph - ((el - minElev) / Math.max(1, maxElev - minElev)) * ph;

  // 網格與 Y 軸高程
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#94a3b8';
  ctx.font = '8.5px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  for (let i = 0; i <= 2; i++) {
    const val = minElev + ((maxElev - minElev) * i) / 2;
    const y = yOf(val);
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(w - pad.right, y);
    ctx.stroke();
    ctx.fillText(`${Math.round(val)}m`, pad.left - 3, y + 3);
  }

  // X 軸橫斷面距 (m)
  ctx.textAlign = 'center';
  ctx.fillText('0', xOf(0), h - 3);
  ctx.fillText(`${Math.round(valleyHalfM)}m`, xOf(valleyHalfM), h - 3);
  ctx.fillText(`${totalSpanM}`, xOf(totalSpanM), h - 3);

  // 填滿水位以下藍色水體
  const wsY = yOf(rep.wsElev);
  ctx.save();
  ctx.beginPath();
  crossPts.forEach((p, i) => {
    const x = xOf(p.stationM);
    const y = Math.max(wsY, yOf(p.elev));
    if (i === 0) ctx.moveTo(x, wsY);
    ctx.lineTo(x, y);
  });
  ctx.lineTo(xOf(totalSpanM), wsY);
  ctx.closePath();
  ctx.fillStyle = 'rgba(56, 189, 248, 0.42)';
  ctx.fill();
  ctx.restore();

  // 水面水平線 (亮藍虛線)
  ctx.beginPath();
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 1.4;
  ctx.moveTo(pad.left, wsY);
  ctx.lineTo(w - pad.right, wsY);
  ctx.stroke();

  // U型河谷地形剖面線 + 節點 (呼應參考圖藍點折線)
  ctx.beginPath();
  ctx.strokeStyle = '#2563eb';
  ctx.lineWidth = 1.8;
  crossPts.forEach((p, i) => {
    const x = xOf(p.stationM);
    const y = yOf(p.elev);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  crossPts.forEach((p, i) => {
    if (i % 2 !== 0) return;
    ctx.beginPath();
    ctx.arc(xOf(p.stationM), yOf(p.elev), 2, 0, Math.PI * 2);
    ctx.fillStyle = p.elev < rep.wsElev ? '#38bdf8' : '#60a5fa';
    ctx.fill();
  });
}

/**
 * 繪製「6. 未來 24 小時洪水歷線 (Discharge Hydrograph)」Canvas 圖表
 */
export function drawDischargeHydrographCanvas(canvas, simData, currentHour) {
  if (!canvas || !simData) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(130, rect.width || 156);
  const h = Math.max(58, rect.height || 64);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const pad = { top: 6, right: 6, bottom: 14, left: 28 };
  const pw = w - pad.left - pad.right;
  const ph = h - pad.top - pad.bottom;

  const qs = simData.dischargeHydrograph;
  const rains = simData.hyetograph.hourly;
  const maxQ = Math.max(100, simData.peakDischarge * 1.15);
  const maxRain = Math.max(20, simData.hyetograph.maxHourly * 1.25);

  const xOf = (hr) => pad.left + (hr / 24) * pw;
  const yOfQ = (q) => pad.top + ph - (q / maxQ) * ph;

  // 背景格線 + Y 軸流量標籤
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#94a3b8';
  ctx.font = '8.5px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  for (let i = 0; i <= 2; i++) {
    const val = (maxQ * i) / 2;
    const y = yOfQ(val);
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(w - pad.right, y);
    ctx.stroke();
    const label = val >= 1000 ? `${(val / 1000).toFixed(1)}k` : `${Math.round(val)}`;
    ctx.fillText(label, pad.left - 3, y + 3);
  }

  // X 軸時間刻度 (0 / 12 / 24h)
  ctx.textAlign = 'center';
  for (let hr = 0; hr <= 24; hr += 12) {
    ctx.fillText(`+${hr}h`, xOf(hr), h - 3);
  }

  // 背景降雨柱狀圖 (由上往下淡藍色 Hyetograph)
  const barW = Math.max(3, pw / 28);
  ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
  for (let hr = 0; hr <= 24; hr++) {
    const bh = (rains[hr] / maxRain) * (ph * 0.42);
    ctx.fillRect(xOf(hr) - barW / 2, pad.top, barW, bh);
  }

  // 洪水流量面積填充
  ctx.beginPath();
  qs.forEach((q, hr) => {
    const x = xOf(hr);
    const y = yOfQ(q);
    if (hr === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.lineTo(xOf(24), pad.top + ph);
  ctx.lineTo(xOf(0), pad.top + ph);
  ctx.closePath();
  ctx.fillStyle = 'rgba(37, 99, 235, 0.28)';
  ctx.fill();

  // 洪水歷線主曲線
  ctx.beginPath();
  ctx.strokeStyle = '#60a5fa';
  ctx.lineWidth = 2.4;
  qs.forEach((q, hr) => {
    const x = xOf(hr);
    const y = yOfQ(q);
    if (hr === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  // 即時播放游標線 (紅色垂直線 + 圓點)
  const cx = xOf(currentHour);
  const h0 = Math.floor(currentHour);
  const h1 = Math.min(24, h0 + 1);
  const a = currentHour - h0;
  const curQ = qs[h0] + (qs[h1] - qs[h0]) * a;
  const cy = yOfQ(curQ);

  ctx.beginPath();
  ctx.strokeStyle = '#ef4444';
  ctx.lineWidth = 1.8;
  ctx.moveTo(cx, pad.top);
  ctx.lineTo(cx, pad.top + ph);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, 4, 0, Math.PI * 2);
  ctx.fillStyle = '#ef4444';
  ctx.fill();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1.3;
  ctx.stroke();
}
