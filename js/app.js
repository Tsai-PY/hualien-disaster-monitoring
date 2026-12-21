/**
 * 高雄市防災監控系統 主控制器
 * 整合左側防災儀表板 + 右側 TGOS/NLSC WebGIS + TWD97 (EPSG:3826) + 15m DEM 淹水預估引擎
 */

import {
  initProjections,
  wgs84ToTwd97,
  twd97ToWgs84,
  formatTwd97,
  createTwd97GridLayer,
} from './projection.js';
import {
  HUALIEN_BOUNDARY_RINGS,
  HUALIEN_BOUNDS,
  HUALIEN_MAX_BOUNDS,
} from './hualien-boundary.js';
import { HUALIEN_RIVERS } from './hualien-rivers.js';
import {
  PUMPING_STATIONS,
  FLOOD_GATES,
  SIMULATION_PRESETS,
  getRainfallAlertLevel,
} from './kaohsiung-data.js';
import {
  DemElevationService,
  interpolateRainfallTwd97,
  runFloodSimulation,
  estimatePointFloodDepth,
} from './flood-engine.js';
import {
  RIVER_HYDRAULIC_PROFILES,
  computeRiver24hSimulation,
  getHecRasColor,
  buildSegmentQuad,
  drawLongitudinalProfileCanvas,
  drawDischargeHydrographCanvas,
} from './river-sim-engine.js';
import {
  getSavedCwaApiKey,
  saveCwaApiKey,
  fetchCwaKaohsiungRainfall,
  buildSimulatedRainfall,
} from './cwa-api.js';
import { fetchHualienEarthquakes } from './hazard-api.js';

initProjections();

// 應用程式狀態
const state = {
  mode: 'live', // 'live' | 'simulation'
  dataStatus: 'loading', // 'loading' | 'ok' | 'unavailable' | 'simulation'
  lastLiveUpdatedAt: null,
  stations: [],
  earthquakes: { status: 'loading', source: '', events: [], updatedAt: null },
  pumpingStations: PUMPING_STATIONS.map((p) => ({ ...p })),
  floodGates: FLOOD_GATES.map((g) => ({ ...g })),
  simParams: {
    rain1h: 45,
    rain24h: 120,
    forecast24h: 360,
    tideLevel: 1.0,
    pumpEfficiency: 95,
    riverId: 'ALL',
    patternId: 'typhoon-center',
    vizMode: 'depth', // 'depth' | 'velocity' | 'wse'
    is3dView: false,
  },
  riverSim: {
    activeHour: 10.0,
    isPlaying: false,
    speed: 1,
    rafId: null,
    lastFrameTs: 0,
    models: {}, // riverId -> simData
    particles: [],
  },
  lastResult: null,
  liveHourlySeries: null,
  activeInfraTab: 'pumps',
  sourceMessage: '初始化中...',
};

const demService = new DemElevationService();
let map;
let activeBaseLayer;
let baseLayers = {};
let layerGroups = {};
let jumpMarker = null;

// ================= 1. 初始化地圖與 TGOS / NLSC 圖磚 =================
function initMap() {
  const L = window.L;
  map = L.map('map', {
    center: [23.73, 121.42], // 花蓮縣中心
    zoom: 10,
    zoomControl: true,
    maxZoom: 18,
    minZoom: 9,
    maxBounds: HUALIEN_MAX_BOUNDS,
    maxBoundsViscosity: 0.95,
  });

  // 內政部國土測繪中心 (TGOS / NLSC) 官方 WMTS 圖磚服務
  baseLayers = {
    EMAP2: L.tileLayer(
      'https://wmts.nlsc.gov.tw/wmts/EMAP2/default/GoogleMapsCompatible/{z}/{y}/{x}',
      {
        attribution: '底圖：內政部國土測繪中心 TGOS / NLSC 臺灣通用電子地圖(灰階)',
        maxZoom: 18,
      }
    ),
    EMAP: L.tileLayer(
      'https://wmts.nlsc.gov.tw/wmts/EMAP/default/GoogleMapsCompatible/{z}/{y}/{x}',
      {
        attribution: '底圖：內政部國土測繪中心 TGOS / NLSC 臺灣通用電子地圖',
        maxZoom: 18,
      }
    ),
    PHOTO2: L.tileLayer(
      'https://wmts.nlsc.gov.tw/wmts/PHOTO2/default/GoogleMapsCompatible/{z}/{y}/{x}',
      {
        attribution: '底圖：內政部國土測繪中心 TGOS / NLSC 正射影像圖',
        maxZoom: 18,
      }
    ),
    EMAP5: L.tileLayer(
      'https://wmts.nlsc.gov.tw/wmts/EMAP5/default/GoogleMapsCompatible/{z}/{y}/{x}',
      {
        attribution: '底圖：內政部國土測繪中心 TGOS / NLSC 通用電子地圖(含等高線)',
        maxZoom: 18,
      }
    ),
    OSM: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 18,
    }),
  };

  activeBaseLayer = baseLayers.EMAP2.addTo(map);

  // 若 TGOS/NLSC 圖磚因網路環境受阻，自動提示並切換備援底圖
  let tileErrorCount = 0;
  baseLayers.EMAP2.on('tileerror', () => {
    tileErrorCount += 1;
    if (tileErrorCount === 6 && activeBaseLayer === baseLayers.EMAP2) {
      map.removeLayer(activeBaseLayer);
      activeBaseLayer = baseLayers.OSM.addTo(map);
      const sel = document.getElementById('basemap-select');
      if (sel) sel.value = 'OSM';
    }
  });

  // 僅顯示花蓮縣陸域底圖與淹水範圍：將縣界外深色反遮罩置於 overlayPane (400) 之上 (450)，
  // 讓紅色淹水區、橘黃色撤離區與 HEC-RAS 河川洪氾自動依海岸線與縣界精準裁切，絕不溢出到海面
  const maskPane = map.createPane('hualienMaskPane');
  maskPane.style.zIndex = '450';
  maskPane.style.pointerEvents = 'none';

  const worldOuterRing = [
    [90, -180],
    [90, 180],
    [-90, 180],
    [-90, -180],
  ];
  L.polygon([worldOuterRing, ...HUALIEN_BOUNDARY_RINGS], {
    pane: 'hualienMaskPane',
    fillColor: '#0b1120',
    fillOpacity: 1,
    stroke: false,
    interactive: false,
  }).addTo(map);

  L.polygon(HUALIEN_BOUNDARY_RINGS, {
    pane: 'hualienMaskPane',
    color: '#38bdf8',
    weight: 2.4,
    opacity: 0.92,
    fill: false,
    interactive: false,
  }).addTo(map);

  // 初始視角鎖定完整花蓮縣範圍
  map.fitBounds(HUALIEN_BOUNDS, { padding: [26, 26] });

  // 建立業務圖層群組（維持渲染順序：河川水系 -> HEC-RAS 動態洪氾 -> 橘黃撤離區 -> 紅色淹水區 -> 土石流預警 -> 設施標記）
  layerGroups = {
    rivers: L.layerGroup().addTo(map),
    hecras: L.layerGroup().addTo(map),
    evac: L.layerGroup().addTo(map),
    flood: L.layerGroup().addTo(map),
    debris: L.layerGroup().addTo(map),
    pumps: L.layerGroup().addTo(map),
    gates: L.layerGroup().addTo(map),
    rain: L.layerGroup().addTo(map),
    grid: createTwd97GridLayer(L, map, HUALIEN_BOUNDS).addTo(map),
  };

  layerGroups.grid.redraw();

  // 預載花蓮市、吉安、壽豐、光復與玉里 15m Terrarium DEM 圖磚
  demService.preloadTileForLatLng(23.97, 121.60, 12);
  demService.preloadTileForLatLng(23.70, 121.44, 12);
  demService.preloadTileForLatLng(23.34, 121.32, 12);

  // 滑鼠移動即時更新底部 TWD97 + 15m 高程 + 即時雨量 + 推估水深 HUD
  map.on('mousemove', (ev) => {
    const { lat, lng } = ev.latlng;
    const twd97 = wgs84ToTwd97(lat, lng);
    const dem = demService.getElevation(lat, lng);
    const rain = interpolateRainfallTwd97(twd97.e, twd97.n, state.stations);
    const depth = state.lastResult
      ? estimatePointFloodDepth(twd97.e, twd97.n, state.lastResult.zones)
      : 0;

    document.getElementById('hud-twd97').textContent = formatTwd97(twd97.e, twd97.n);
    document.getElementById('hud-elev').textContent = `${dem.elev.toFixed(1)} m (${dem.source})`;
    document.getElementById('hud-rain').textContent = `${rain.rain1h.toFixed(1)} mm/hr`;

    const depthEl = document.getElementById('hud-depth');
    depthEl.textContent = `${depth} cm`;
    depthEl.className = `mono-val ${depth >= 30 ? 'text-red' : depth >= 15 ? 'text-amber' : 'text-green'}`;
  });
}

function formatTimeHHMM(date) {
  if (!date) return '—';
  return date.toLocaleTimeString('zh-TW', { hour12: false, hour: '2-digit', minute: '2-digit' });
}

function updateModeWatermark() {
  const wm = document.getElementById('map-mode-watermark');
  if (!wm) return;
  if (state.mode === 'simulation') {
    wm.className = 'map-mode-watermark sim';
    wm.textContent = `🧪 模擬演練模式・非即時災情（T+${state.riverSim.activeHour.toFixed(1)}h｜24h雨量 ${state.simParams.rain24h} mm）`;
  } else if (state.dataStatus === 'unavailable') {
    wm.className = 'map-mode-watermark error';
    wm.textContent = '⚠ 氣象連線失敗・資料無法取得（切勿視為安全）';
  } else {
    const tStr = formatTimeHHMM(state.lastLiveUpdatedAt);
    wm.className = 'map-mode-watermark live';
    wm.textContent = `📡 即時氣象驅動・水理模型推估（非現場實測｜更新 ${tStr}）`;
  }
}

function checkDataFreshness() {
  if (state.mode !== 'live' || state.dataStatus !== 'ok' || !state.lastLiveUpdatedAt) return;
  const ageMin = (Date.now() - state.lastLiveUpdatedAt.getTime()) / 60000;
  const banner = document.getElementById('data-alert-banner');
  const text = document.getElementById('data-alert-banner-text');
  if (ageMin >= 20) {
    banner?.classList.remove('hidden');
    if (text) {
      text.textContent = `⚠ 即時氣象資料已過期（最後更新於 ${formatTimeHHMM(state.lastLiveUpdatedAt)}，超過 20 分鐘），請重新同步`;
    }
  }
}

function renderUnavailableState(reason) {
  state.dataStatus = 'unavailable';
  state.stations = [];
  state.lastResult = null;

  const banner = document.getElementById('data-alert-banner');
  const bannerText = document.getElementById('data-alert-banner-text');
  banner?.classList.remove('hidden');
  if (bannerText) {
    const lastStr = state.lastLiveUpdatedAt ? `（上次成功：${formatTimeHHMM(state.lastLiveUpdatedAt)}）` : '';
    bannerText.textContent = `⚠ ${reason}${lastStr} — 無法取得即時資料，切勿視為無災情`;
  }

  document.getElementById('kpi-max-1h').textContent = '—';
  document.getElementById('kpi-max-1h-station').textContent = '無法取得';
  document.getElementById('kpi-max-24h').textContent = '—';
  document.getElementById('kpi-avg-24h').textContent = '無法取得';
  document.getElementById('kpi-max-fc').textContent = '—';
  document.getElementById('kpi-avg-fc').textContent = '無法取得';
  document.getElementById('station-count').textContent = '—';
  document.getElementById('station-list').innerHTML =
    '<div class="empty-state text-red">⚠ 無法連線取得測站雨量，請點擊上方「立即重試」</div>';

  const pill = document.getElementById('global-alert-pill');
  pill.style.color = '#fca5a5';
  pill.style.background = 'rgba(220,38,38,0.22)';
  pill.style.borderColor = '#ef4444';
  document.getElementById('global-alert-text').textContent = '資料無法取得';
  document.getElementById('data-source-badge').textContent = reason;

  document.getElementById('debris-occurred-pill').textContent = '紅戒 —';
  document.getElementById('debris-possible-pill').textContent = '黃戒 —';
  document.getElementById('debris-zone-list').innerHTML =
    '<div class="empty-state text-red">⚠ 缺少即時雨量資料，無法推估土石流警戒（非安全狀態）</div>';

  document.getElementById('flooded-count-pill').textContent = '—';
  document.getElementById('summary-flood-area').textContent = '—';
  document.getElementById('summary-max-depth').textContent = '無法取得';
  document.getElementById('flooded-zone-list').innerHTML =
    '<div class="empty-state text-red">⚠ 缺少即時雨量資料，無法推估積淹水範圍（切勿視為安全）</div>';

  document.getElementById('evac-count-pill').textContent = '—';
  document.getElementById('summary-evac-people').textContent = '—';
  document.getElementById('evac-zone-list').innerHTML =
    '<div class="empty-state text-red">⚠ 無法取得推估資料，請直接查閱花蓮縣政府與消防局公告</div>';

  document.getElementById('pump-active-count').textContent = '—';
  document.getElementById('gate-closed-count').textContent = '—';
  document.getElementById('summary-pump-cms').textContent = '—';
  document.getElementById('summary-closed-gates').textContent = '—';

  layerGroups.evac?.clearLayers();
  layerGroups.flood?.clearLayers();
  layerGroups.rain?.clearLayers();
  layerGroups.hecras?.clearLayers();
  updateModeWatermark();
  updateScreenReaderSummary();
}

function updateScreenReaderSummary() {
  const el = document.getElementById('sr-disaster-summary');
  if (!el) return;
  if (state.dataStatus === 'unavailable') {
    el.textContent = '警告：目前無法連線取得花蓮縣即時氣象資料，切勿視為安全狀態，請改看花蓮縣政府與消防局官方公告。';
    return;
  }
  const r = state.lastResult;
  if (!r) return;
  const modeTxt = state.mode === 'simulation' ? '模擬演練模式（非即時災情）' : '即時氣象驅動模型推估';
  el.textContent = `目前為${modeTxt}。花蓮縣模型推估積淹水區 ${r.summary.totalFloodedCount} 處，最大推估水深 ${r.summary.maxDepthCm} 公分，推估建議撤離區 ${r.summary.totalEvacCount} 處，土石流紅戒推估 ${r.summary.debrisOccurredCount} 處、黃戒推估 ${r.summary.debrisPossibleCount} 處。緊急救援請撥 119 或 110。`;
}

// ================= 2. 執行淹水預估運算並更新全系統 =================
function recomputeAndRender() {
  if (!state.stations.length) return;
  const maxRain24 = state.stations.reduce((m, s) => Math.max(m, s.rain24h || 0), 0);
  const liveTide = maxRain24 >= 200 ? 1.0 : maxRain24 >= 80 ? 0.65 : 0.4;
  const tideLevel = state.mode === 'simulation' ? state.simParams.tideLevel : liveTide;
  const pumpEff = state.mode === 'simulation' ? state.simParams.pumpEfficiency : 100;

  const result = runFloodSimulation({
    stations: state.stations,
    pumpingStations: state.pumpingStations,
    floodGates: state.floodGates,
    tideLevel,
    pumpEfficiency: pumpEff,
  });

  state.lastResult = result;

  renderRainfallDashboard();
  renderDebrisFlowDashboard(result);
  renderFloodedZones(result);
  renderEvacuationZones(result);
  renderInfraLists(result);
  renderMapLayers(result);
  updateModeWatermark();
  updateScreenReaderSummary();
}

// ================= 3. 渲染左側儀表板 =================
function renderRainfallDashboard() {
  const stations = state.stations;
  if (!stations.length) return;

  const max1hSt = stations.reduce((a, b) => (b.rain1h > a.rain1h ? b : a), stations[0]);
  const max24hSt = stations.reduce((a, b) => (b.rain24h > a.rain24h ? b : a), stations[0]);
  const maxFcSt = stations.reduce((a, b) => (b.forecast24h > a.forecast24h ? b : a), stations[0]);

  const avg1h = stations.reduce((s, x) => s + x.rain1h, 0) / stations.length;
  const avg24h = stations.reduce((s, x) => s + x.rain24h, 0) / stations.length;
  const avgFc = stations.reduce((s, x) => s + x.forecast24h, 0) / stations.length;

  document.getElementById('kpi-max-1h').textContent = max1hSt.rain1h.toFixed(1);
  document.getElementById('kpi-max-1h-station').textContent = max1hSt.name;
  document.getElementById('kpi-max-24h').textContent = max24hSt.rain24h.toFixed(0);
  document.getElementById('kpi-avg-24h').textContent = `${avg24h.toFixed(0)} mm`;
  document.getElementById('kpi-max-fc').textContent = maxFcSt.forecast24h.toFixed(0);
  document.getElementById('kpi-avg-fc').textContent = `${avgFc.toFixed(0)} mm`;

  // 更新頂部警戒燈號
  const alert = getRainfallAlertLevel(max1hSt.rain1h, max24hSt.rain24h);
  const pill = document.getElementById('global-alert-pill');
  pill.style.color = alert.color;
  pill.style.background = alert.bg;
  pill.style.borderColor = alert.border;
  document.getElementById('global-alert-text').textContent = `花蓮縣 ${alert.label}`;
  document.getElementById('data-source-badge').textContent = state.sourceMessage;

  // 更新測站明細
  document.getElementById('station-count').textContent = stations.length;
  const listEl = document.getElementById('station-list');
  const sorted = [...stations].sort((a, b) => b.rain24h - a.rain24h);
  listEl.innerHTML = sorted
    .map(
      (st) => `
      <div class="station-row" data-lat="${st.lat}" data-lng="${st.lng}">
        <span><strong>${st.name}</strong> <small class="text-dim">${st.district}</small></span>
        <span class="mono-val text-sky">${st.rain1h.toFixed(0)}/h</span>
        <span class="mono-val text-amber">${st.rain24h.toFixed(0)}/24h</span>
        <span class="mono-val text-orange">預${st.forecast24h.toFixed(0)}</span>
      </div>`
    )
    .join('');

  listEl.querySelectorAll('.station-row').forEach((row) => {
    row.addEventListener('click', () => {
      map.flyTo([Number(row.dataset.lat), Number(row.dataset.lng)], 14, { duration: 0.7 });
    });
  });
}

function renderDebrisFlowDashboard(result) {
  const { debrisOccurred, debrisPossible, debrisZones, summary } = result;
  document.getElementById('debris-occurred-pill').textContent = `紅戒 ${summary.debrisOccurredCount}`;
  document.getElementById('debris-possible-pill').textContent = `黃戒 ${summary.debrisPossibleCount}`;
  document.getElementById('summary-debris-total').textContent = debrisZones.length;

  const container = document.getElementById('debris-zone-list');
  const activeAlerts = [...debrisOccurred, ...debrisPossible];
  if (!activeAlerts.length) {
    container.innerHTML =
      '<div class="empty-state">模型推估：目前低於水保署警戒基準值（紅戒 0、黃戒 0）</div>';
    return;
  }

  container.innerHTML = activeAlerts
    .map((dz) => {
      const isOcc = dz.status === 'occurred';
      return `
      <div class="zone-item ${isOcc ? 'flood-item' : 'evac-item'}" data-lat="${dz.lat}" data-lng="${dz.lng}">
        <div class="zone-top">
          <span class="zone-name">▲ ${dz.name}</span>
          <span class="depth-tag ${isOcc ? 'red' : 'amber'}">${isOcc ? '推估紅戒' : '推估黃戒'}</span>
        </div>
        <div class="zone-meta">
          <span class="mono-val">${dz.id} · RT ${dz.rtMm}mm</span>
          <span class="mono-val">24h ${dz.effective24h}mm (${dz.ratioPct}%)</span>
          <span>收容：${dz.shelter}</span>
        </div>
      </div>`;
    })
    .join('');

  container.querySelectorAll('.zone-item').forEach((el) => {
    el.addEventListener('click', () => {
      map.flyTo([Number(el.dataset.lat), Number(el.dataset.lng)], 14, { duration: 0.7 });
    });
  });
}

function renderFloodedZones(result) {
  const { floodedZones, summary } = result;
  document.getElementById('flooded-count-pill').textContent = `${summary.totalFloodedCount} 處`;
  document.getElementById('summary-flood-area').textContent = summary.totalFloodAreaHa.toFixed(1);
  document.getElementById('summary-max-depth').textContent =
    summary.maxDepthCm > 0
      ? `${summary.maxDepthCm} cm (${Math.round(summary.maxDepthCm * 0.8)}–${Math.round(summary.maxDepthCm * 1.2)})`
      : '0 cm';

  const container = document.getElementById('flooded-zone-list');
  if (!floodedZones.length) {
    container.innerHTML =
      '<div class="empty-state">模型推估：目前各流域均低於積水門檻（&lt;15 cm；水利署警戒為 30 cm）</div>';
    return;
  }

  container.innerHTML = floodedZones
    .map(
      (z) => `
      <div class="zone-item flood-item" data-lat="${z.lat}" data-lng="${z.lng}">
        <div class="zone-top">
          <span class="zone-name">${z.name}</span>
          <span class="depth-tag red">推估 ${z.currentDepthCm}cm (${z.depthMinCm}–${z.depthMaxCm})</span>
        </div>
        <div class="zone-meta">
          <span>${z.hazardGrade}</span>
          <span>面積 ${z.floodAreaHa} ha (±20%)</span>
        </div>
        <div class="zone-meta mono-val">
          <span>TWD97: ${formatTwd97(z.e, z.n)}</span>
        </div>
      </div>`
    )
    .join('');

  container.querySelectorAll('.zone-item').forEach((el) => {
    el.addEventListener('click', () => {
      map.flyTo([Number(el.dataset.lat), Number(el.dataset.lng)], 14, { duration: 0.7 });
    });
  });
}

function renderEvacuationZones(result) {
  const { evacuationZones, summary } = result;
  document.getElementById('evac-count-pill').textContent = `${summary.totalEvacCount} 處`;
  document.getElementById('summary-evac-people').textContent =
    summary.totalEvacPeople.toLocaleString();

  const container = document.getElementById('evac-zone-list');
  if (!evacuationZones.length) {
    container.innerHTML =
      '<div class="empty-state">模型推估：目前無達水利署 ≥30cm 警戒之建議撤離區</div>';
    return;
  }

  container.innerHTML = evacuationZones
    .map(
      (z) => `
      <div class="zone-item evac-item" data-lat="${z.lat}" data-lng="${z.lng}">
        <div class="zone-top">
          <span class="zone-name">${z.name}</span>
          <span class="depth-tag amber">${z.evacLevel}</span>
        </div>
        <div class="zone-meta">
          <span>未來推估 ${z.futureDepthCm}cm (${z.futureMinCm}–${z.futureMaxCm})</span>
          <span>參考收容：${z.shelter} (${z.shelterDistM}m)</span>
        </div>
      </div>`
    )
    .join('');

  container.querySelectorAll('.zone-item').forEach((el) => {
    el.addEventListener('click', () => {
      map.flyTo([Number(el.dataset.lat), Number(el.dataset.lng)], 14, { duration: 0.7 });
    });
  });
}

function renderInfraLists(result) {
  const { pumps, gates, summary } = result;
  document.getElementById('pump-active-count').textContent = `${summary.activePumpStations}/${pumps.length}`;
  document.getElementById('gate-closed-count').textContent = `${summary.closedGatesCount}/${gates.length}`;
  document.getElementById('summary-pump-cms').textContent = summary.totalPumpCms.toFixed(1);
  document.getElementById('summary-closed-gates').textContent = summary.closedGatesCount;

  // 抽水站清單
  const pumpEl = document.getElementById('pump-list');
  pumpEl.innerHTML = pumps
    .map(
      (p) => `
      <div class="infra-item" data-lat="${p.lat}" data-lng="${p.lng}">
        <div class="infra-top">
          <span class="infra-name">${p.name} <small class="text-dim">(${p.district})</small></span>
          <span class="status-badge status-${p.status}">${p.statusText}</span>
        </div>
        <div class="infra-meta">
          <span class="mono-val">機組 ${p.activePumps}/${p.totalPumps} · ${p.currentCms}/${p.capacityCms} m³/s · 水位 ${p.waterLevelM}m</span>
          <button class="pump-toggle-btn" data-pump-id="${p.id}" type="button" title="模擬切換抽水站啟閉狀態">
            ${p.enabled ? '模擬停機' : '恢復運轉'}
          </button>
        </div>
      </div>`
    )
    .join('');

  pumpEl.querySelectorAll('.infra-item').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('.pump-toggle-btn')) return;
      map.flyTo([Number(el.dataset.lat), Number(el.dataset.lng)], 14, { duration: 0.7 });
    });
  });

  pumpEl.querySelectorAll('.pump-toggle-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.pumpId;
      const target = state.pumpingStations.find((x) => x.id === id);
      if (target) {
        target.enabled = !target.enabled;
        recomputeAndRender();
      }
    });
  });

  // 防洪水門清單
  const gateEl = document.getElementById('gate-list');
  gateEl.innerHTML = gates
    .map(
      (g) => `
      <div class="infra-item" data-lat="${g.lat}" data-lng="${g.lng}">
        <div class="infra-top">
          <span class="infra-name">${g.name} <small class="text-dim">(${g.river})</small></span>
          <span class="status-badge status-${g.status}">${g.statusText}</span>
        </div>
        <div class="infra-meta mono-val">
          <span>開度 ${g.openingPct}% · 閘門 ${g.gateCount} 扇</span>
          <span>外水 ${g.outerWaterLevel}m / 內水 ${g.innerWaterLevel}m</span>
        </div>
      </div>`
    )
    .join('');

  gateEl.querySelectorAll('.infra-item').forEach((el) => {
    el.addEventListener('click', () => {
      map.flyTo([Number(el.dataset.lat), Number(el.dataset.lng)], 14, { duration: 0.7 });
    });
  });
}

// ================= 4. 渲染右側 WebGIS 圖層 =================
function getFloodStyle(depthCm) {
  if (depthCm >= 100) {
    return { color: '#7f1d1d', fillColor: '#991b1b', fillOpacity: 0.78, weight: 2.2 };
  }
  if (depthCm >= 50) {
    return { color: '#b91c1c', fillColor: '#dc2626', fillOpacity: 0.68, weight: 2 };
  }
  if (depthCm >= 30) {
    return { color: '#ef4444', fillColor: '#ef4444', fillOpacity: 0.56, weight: 1.8 };
  }
  return { color: '#f87171', fillColor: '#f87171', fillOpacity: 0.44, weight: 1.5 };
}

function renderRiversLayer() {
  const L = window.L;
  if (!layerGroups.rivers) return;
  layerGroups.rivers.clearLayers();

  for (const rv of HUALIEN_RIVERS) {
    const midPt = rv.coords[Math.floor(rv.coords.length / 2)];
    const midTwd97 = wgs84ToTwd97(midPt[0], midPt[1]);
    const basinRain = state.stations.length
      ? interpolateRainfallTwd97(midTwd97.e, midTwd97.n, state.stations)
      : { rain1h: 0, rain24h: 0, forecast24h: 0 };

    const isMajor = rv.tier === 'major';
    const isTrib = rv.tier === 'tributary';
    const weight = isMajor ? 4.4 : isTrib ? 3.0 : 2.5;
    const strokeColor =
      basinRain.rain1h >= 80 || basinRain.rain24h >= 350
        ? '#f97316'
        : isMajor
        ? '#0284c7'
        : isTrib
        ? '#0ea5e9'
        : '#06b6d4';

    const waterLevelStatus =
      basinRain.rain1h >= 80 || basinRain.rain24h >= 350
        ? '<strong class="text-red">高水位警戒（嚴防溢淹）</strong>'
        : basinRain.rain1h >= 40 || basinRain.rain24h >= 140
        ? '<strong class="text-amber">水位上升注意</strong>'
        : '<strong class="text-green">水位正常</strong>';

    const popupHtml = `<div class="popup-card">
      <h4 style="color:#38bdf8">🌊 ${rv.name}（${rv.category}）</h4>
      <div class="popup-grid">
        <span>所屬水系</span><strong>${rv.system}</strong>
        <span>河川長度</span><strong class="mono-val">${rv.lengthKm} km</strong>
        <span>流經鄉鎮</span><strong>${rv.towns}</strong>
        <span>流域即時雨量</span><strong class="mono-val">${basinRain.rain1h.toFixed(1)} mm/h · 24h ${basinRain.rain24h.toFixed(0)} mm</strong>
        <span>水情研判</span>${waterLevelStatus}
        <span>防洪重點</span><span>${rv.hazardNote}</span>
      </div>
    </div>`;

    // 外層柔光水暈
    L.polyline(rv.coords, {
      color: '#7dd3fc',
      weight: weight + 3.2,
      opacity: 0.35,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false,
    }).addTo(layerGroups.rivers);

    // 主河道線段（可點擊檢視水系詳情）
    L.polyline(rv.coords, {
      color: strokeColor,
      weight,
      opacity: 0.92,
      lineCap: 'round',
      lineJoin: 'round',
    })
      .bindPopup(popupHtml)
      .addTo(layerGroups.rivers);

    // 河川名稱標註（中點顯示，不阻擋點擊）
    L.marker(midPt, {
      interactive: false,
      icon: L.divIcon({
        className: 'river-label',
        html: `<span>${rv.name}</span>`,
        iconSize: [76, 18],
        iconAnchor: [38, 9],
      }),
    }).addTo(layerGroups.rivers);
  }
}

function renderMapLayers(result) {
  const L = window.L;
  renderRiversLayer();
  layerGroups.evac.clearLayers();
  layerGroups.flood.clearLayers();
  layerGroups.debris.clearLayers();
  layerGroups.pumps.clearLayers();
  layerGroups.gates.clearLayers();
  layerGroups.rain.clearLayers();

  // 1. 橘黃色：建議撤離區域
  for (const z of result.evacuationZones) {
    if (!z.evacPolygon) continue;
    L.polygon(z.evacPolygon, {
      color: '#f59e0b',
      fillColor: '#fbbf24',
      fillOpacity: 0.28,
      weight: 2,
      dashArray: '6 5',
    })
      .bindPopup(
        `<div class="popup-card">
          <h4 style="color:#fbbf24">⚠ 建議撤離區域：${z.name}</h4>
          <div class="popup-grid">
            <span>撤離建議</span><strong>${z.evacLevel}</strong>
            <span>未來24h預估水深</span><strong class="mono-val">${z.futureDepthCm} cm</strong>
            <span>撤離警戒面積</span><strong class="mono-val">${z.evacAreaHa} 公頃</strong>
            <span>預估影響人口</span><strong class="mono-val">${z.evacPeople.toLocaleString()} 人</strong>
            <span>建議收容所</span><strong>${z.shelter} (${z.shelterDistM}m)</strong>
            <span>TWD97 座標</span><strong class="mono-val">${formatTwd97(z.e, z.n)}</strong>
          </div>
        </div>`
      )
      .addTo(layerGroups.evac);
  }

  // 2. 紅色：目前已淹水區域
  for (const z of result.floodedZones) {
    if (!z.floodPolygon) continue;
    L.polygon(z.floodPolygon, getFloodStyle(z.currentDepthCm))
      .bindPopup(
        `<div class="popup-card">
          <h4 style="color:#f87171">🚨 目前已淹水區域：${z.name}</h4>
          <div class="popup-grid">
            <span>推估最大水深</span><strong class="mono-val text-red">${z.currentDepthCm} cm</strong>
            <span>淹水範圍面積</span><strong class="mono-val">${z.floodAreaHa} 公頃</strong>
            <span>15m DEM 最低高程</span><strong class="mono-val">${z.minElev} m</strong>
            <span>區域即時/24h雨量</span><strong class="mono-val">${z.localRain1h} mm/h · ${z.localRain24h} mm</strong>
            <span>鄰近抽排削減</span><strong class="mono-val">${z.pumpReliefMmHr} mm/hr</strong>
            <span>TWD97 (3826)</span><strong class="mono-val">${formatTwd97(z.e, z.n)}</strong>
          </div>
        </div>`
      )
      .addTo(layerGroups.flood);
  }

  // 2.5 土石流預警標記（紅色▲ 已發生、橘黃▲ 可能發生、灰色小▲ 監控點）
  for (const dz of result.debrisZones || []) {
    const icon = L.divIcon({
      className: `marker-debris ${dz.status}`,
      html: '▲',
      iconSize: [20, 20],
      iconAnchor: [10, 10],
    });
    const titleColor =
      dz.status === 'occurred' ? '#f87171' : dz.status === 'possible' ? '#fbbf24' : '#94a3b8';
    L.marker([dz.lat, dz.lng], { icon })
      .bindPopup(
        `<div class="popup-card">
          <h4 style="color:${titleColor}">▲ 土石流預警：${dz.name}</h4>
          <div class="popup-grid">
            <span>警戒狀態</span><strong>${dz.statusText}</strong>
            <span>潛勢溪流編號</span><strong class="mono-val">${dz.id}</strong>
            <span>警戒基準值 RT</span><strong class="mono-val">${dz.rtMm} mm</strong>
            <span>實際 24h / 預估</span><strong class="mono-val">${dz.effective24h} mm / ${dz.projected24h} mm</strong>
            <span>建議收容所</span><strong>${dz.shelter}</strong>
            <span>說明</span><span>${dz.note}</span>
            <span>TWD97 (3826)</span><strong class="mono-val">${formatTwd97(dz.e, dz.n)}</strong>
          </div>
        </div>`
      )
      .addTo(layerGroups.debris);
  }

  // 3. 固定式抽水站標記
  for (const p of result.pumps) {
    const icon = L.divIcon({
      className: `custom-marker marker-pump ${p.status}`,
      html: '抽',
      iconSize: [24, 24],
      iconAnchor: [12, 12],
    });
    L.marker([p.lat, p.lng], { icon })
      .bindPopup(
        `<div class="popup-card">
          <h4 style="color:#60a5fa">⚙ 固定式抽水站：${p.name}</h4>
          <div class="popup-grid">
            <span>運作狀態</span><strong>${p.statusText}</strong>
            <span>所屬流域</span><strong>${p.basin}</strong>
            <span>運轉機組</span><strong class="mono-val">${p.activePumps} / ${p.totalPumps} 部</strong>
            <span>即時抽排量</span><strong class="mono-val">${p.currentCms} / ${p.capacityCms} m³/s</strong>
            <span>前池水位</span><strong class="mono-val">${p.waterLevelM} m</strong>
            <span>TWD97 (3826)</span><strong class="mono-val">${formatTwd97(p.e, p.n)}</strong>
          </div>
        </div>`
      )
      .addTo(layerGroups.pumps);
  }

  // 4. 防洪水門標記
  for (const g of result.gates) {
    const icon = L.divIcon({
      className: `custom-marker marker-gate ${g.status}`,
      html: '門',
      iconSize: [22, 22],
      iconAnchor: [11, 11],
    });
    L.marker([g.lat, g.lng], { icon })
      .bindPopup(
        `<div class="popup-card">
          <h4 style="color:#c084fc">🚧 防洪水門：${g.name}</h4>
          <div class="popup-grid">
            <span>啟閉狀態</span><strong>${g.statusText} (開度 ${g.openingPct}%)</strong>
            <span>所在河川</span><strong>${g.river}</strong>
            <span>外水 / 內水位</span><strong class="mono-val">${g.outerWaterLevel}m / ${g.innerWaterLevel}m</strong>
            <span>閘門數量</span><strong class="mono-val">${g.gateCount} 扇</strong>
            <span>TWD97 (3826)</span><strong class="mono-val">${formatTwd97(g.e, g.n)}</strong>
          </div>
        </div>`
      )
      .addTo(layerGroups.gates);
  }

  // 5. 氣象署雨量站標記
  for (const st of state.stations) {
    const icon = L.divIcon({
      className: 'marker-rain',
      html: `${st.rain24h.toFixed(0)}mm`,
      iconSize: [52, 19],
      iconAnchor: [26, 9],
    });
    L.marker([st.lat, st.lng], { icon })
      .bindPopup(
        `<div class="popup-card">
          <h4 style="color:#38bdf8">🌧 氣象署雨量站：${st.name} (${st.id})</h4>
          <div class="popup-grid">
            <span>行政區</span><strong>${st.district}</strong>
            <span>過去 10 分鐘</span><strong class="mono-val">${st.rain10m} mm</strong>
            <span>過去 1 小時</span><strong class="mono-val">${st.rain1h} mm/hr</strong>
            <span>24 小時累積</span><strong class="mono-val text-amber">${st.rain24h} mm</strong>
            <span>未來 24h 預估</span><strong class="mono-val text-orange">${st.forecast24h} mm</strong>
            <span>TWD97 (3826)</span><strong class="mono-val">${formatTwd97(st.e, st.n)}</strong>
          </div>
        </div>`
      )
      .addTo(layerGroups.rain);
  }
}

// ================= 4.5 HEC-RAS 未來 24 小時動態河川模擬渲染 =================
function rebuildRiverSimModels() {
  const targetIds =
    state.simParams.riverId === 'ALL'
      ? Object.keys(RIVER_HYDRAULIC_PROFILES)
      : [state.simParams.riverId];

  const models = {};
  for (const id of targetIds) {
    models[id] = computeRiver24hSimulation(id, {
      forecast24h: state.simParams.forecast24h,
      patternId: state.simParams.patternId,
      tideLevel: state.simParams.tideLevel,
    });
  }
  state.riverSim.models = models;
}

function updateHecRasLegend() {
  const block = document.getElementById('hecras-legend-block');
  const titleEl = document.getElementById('hecras-legend-title');
  const itemsEl = document.getElementById('hecras-legend-items');
  if (!block || !titleEl || !itemsEl) return;

  if (state.mode !== 'simulation') {
    block.classList.add('hidden');
    return;
  }
  block.classList.remove('hidden');

  const mode = state.simParams.vizMode;
  if (mode === 'velocity') {
    titleEl.textContent = 'HEC-RAS 流速場 Velocity (m/s)';
    itemsEl.innerHTML = [
      ['#dc2626', '> 2.0 m/s (急流沖刷)'],
      ['#f59e0b', '1.5 – 2.0 m/s'],
      ['#eab308', '1.0 – 1.5 m/s'],
      ['#22c55e', '0.5 – 1.0 m/s'],
      ['#2563eb', '0.0 – 0.5 m/s (緩流洪氾)'],
    ]
      .map(([c, txt]) => `<div class="legend-item"><span class="leg-box" style="background:${c}"></span> ${txt}</div>`)
      .join('');
  } else if (mode === 'wse') {
    titleEl.textContent = 'HEC-RAS 水面高程 W.S. Elev. (m)';
    itemsEl.innerHTML = [
      ['#ea580c', '上游高水位段 (>80%)'],
      ['#eab308', '中上游過渡段 (60–80%)'],
      ['#84cc16', '中游縱谷段 (40–60%)'],
      ['#22c55e', '中下游平緩段 (20–40%)'],
      ['#2563eb', '下游感潮出海口 (<20%)'],
    ]
      .map(([c, txt]) => `<div class="legend-item"><span class="leg-box" style="background:${c}"></span> ${txt}</div>`)
      .join('');
  } else {
    titleEl.textContent = 'HEC-RAS 淹水深度 Depth (m)';
    itemsEl.innerHTML = [
      ['#1e3a8a', '> 5.0 m (深水主河槽)'],
      ['#1d4ed8', '2.0 – 5.0 m (高危洪氾)'],
      ['#2563eb', '1.0 – 2.0 m (深淹洪氾)'],
      ['#60a5fa', '0.5 – 1.0 m (中度漫淹)'],
      ['#bfdbfe', '0.0 – 0.5 m (淺層漫流)'],
    ]
      .map(([c, txt]) => `<div class="legend-item"><span class="leg-box" style="background:${c}"></span> ${txt}</div>`)
      .join('');
  }
}

function renderHecRasFrame(hour) {
  const L = window.L;
  if (!layerGroups.hecras) return;
  layerGroups.hecras.clearLayers();

  const drawer = document.getElementById('hecras-drawer');
  const legend = document.querySelector('.map-legend');
  if (state.mode !== 'simulation') {
    drawer?.classList.add('hidden');
    legend?.classList.remove('shifted-up');
    updateHecRasLegend();
    return;
  }

  drawer?.classList.remove('hidden');
  const chartsVisible = !document.getElementById('hecras-charts-grid')?.classList.contains('hidden');
  legend?.classList.toggle('shifted-up', chartsVisible);
  updateHecRasLegend();

  const models = state.riverSim.models;
  const modelList = Object.values(models);
  if (!modelList.length) return;

  const vizMode = state.simParams.vizMode;
  const phase = (hour * 2.5) % 1;

  for (const simData of modelList) {
    const st = simData.getStateAtHour(hour);
    const secs = st.sections;
    const minWs = Math.min(...secs.map((s) => s.wsElev));
    const maxWs = Math.max(...secs.map((s) => s.wsElev));

    // 雙層渲染：外圈低水深洪氾漫淹帶 + 內圈高流速主槽帶 (呼應 HEC-RAS 連續場視覺)
    for (let i = 0; i < secs.length - 1; i++) {
      const s0 = secs[i];
      const s1 = secs[i + 1];
      const avgDepth = (s0.depthM + s1.depthM) / 2;
      const avgVel = (s0.velocityMs + s1.velocityMs) / 2;
      const avgWs = (s0.wsElev + s1.wsElev) / 2;

      // 外圈洪氾區 (水深與流速較主槽緩和)
      const outerColor = getHecRasColor(
        vizMode,
        { depthM: avgDepth * 0.42, velocityMs: avgVel * 0.42, wsElev: avgWs },
        minWs,
        maxWs
      );
      L.polygon(buildSegmentQuad(s0, s1, 1.0), {
        color: outerColor,
        fillColor: outerColor,
        fillOpacity: 0.48,
        weight: 0.5,
        interactive: false,
      }).addTo(layerGroups.hecras);

      // 內圈主河槽核心 (高水深、高流速)
      const innerColor = getHecRasColor(
        vizMode,
        { depthM: avgDepth, velocityMs: avgVel, wsElev: avgWs },
        minWs,
        maxWs
      );
      L.polygon(buildSegmentQuad(s0, s1, 0.42), {
        color: innerColor,
        fillColor: innerColor,
        fillOpacity: 0.78,
        weight: 0.8,
      })
        .bindPopup(
          `<div class="popup-card">
            <h4 style="color:#38bdf8">🌊 ${simData.river.name} 里程 ${s0.chainageKm} km (T+${hour.toFixed(1)}h)</h4>
            <div class="popup-grid">
              <span>即時流量 Q</span><strong class="mono-val">${s0.localQ} m³/s</strong>
              <span>水深 Depth</span><strong class="mono-val text-sky">${s0.depthM} m</strong>
              <span>流速 Velocity</span><strong class="mono-val text-orange">${s0.velocityMs} m/s</strong>
              <span>水面高程 W.S.</span><strong class="mono-val">${s0.wsElev} m (床高 ${s0.bedElev} m)</strong>
              <span>溢堤狀態</span><strong class="${s0.overbankM > 0.05 ? 'text-red' : 'text-green'}">${s0.overbankM > 0.05 ? `溢堤 +${s0.overbankM} m` : '堤防安全內'}</strong>
            </div>
          </div>`
        )
        .addTo(layerGroups.hecras);

      // 動態流向流動標記 (模擬水流由上游奔流至出海口)
      if ((i + Math.floor(phase * 3)) % 3 === 0) {
        const t = phase;
        const pLat = s0.lat + (s1.lat - s0.lat) * t;
        const pLng = s0.lng + (s1.lng - s0.lng) * t;
        L.circleMarker([pLat, pLng], {
          radius: avgVel >= 1.5 ? 3.2 : 2.3,
          color: '#ffffff',
          fillColor: vizMode === 'velocity' ? '#fef08a' : '#e0f2fe',
          fillOpacity: 0.88,
          weight: 0.6,
          interactive: false,
        }).addTo(layerGroups.hecras);
      }
    }
  }

  // 更新底部 HEC-RAS 雙水理圖表 (預設顯示選取的河川，若為 ALL 則以花蓮溪作為代表圖表)
  const focusModel = models[state.simParams.riverId] || models['RV-02'] || modelList[0];
  const focusState = focusModel.getStateAtHour(hour);

  document.getElementById('hecras-time-label').textContent = `T+${hour.toFixed(1)}h`;
  document.getElementById('hecras-time-slider').value = hour;
  document.getElementById('hecras-river-name').textContent = focusModel.river.name;
  document.getElementById('hecras-m-q').textContent = Math.round(focusState.currentQ).toLocaleString();
  document.getElementById('hecras-m-depth').textContent = focusState.maxDepthM.toFixed(2);
  document.getElementById('hecras-m-vel').textContent = focusState.maxVelocityMs.toFixed(2);
  document.getElementById('hecras-m-over').textContent = focusState.overflowSegments;

  drawLongitudinalProfileCanvas(document.getElementById('chart-longitudinal'), focusModel, focusState);
  drawDischargeHydrographCanvas(document.getElementById('chart-hydrograph'), focusModel, hour);
}

function stopRiverPlayback() {
  state.riverSim.isPlaying = false;
  if (state.riverSim.rafId) {
    cancelAnimationFrame(state.riverSim.rafId);
    state.riverSim.rafId = null;
  }
  const btn = document.getElementById('btn-sim-play');
  if (btn) {
    btn.textContent = '▶ 播放 24h';
    btn.classList.remove('playing');
  }
}

function toggleRiverPlayback() {
  if (state.riverSim.isPlaying) {
    stopRiverPlayback();
    return;
  }
  state.riverSim.isPlaying = true;
  state.riverSim.lastFrameTs = performance.now();
  const btn = document.getElementById('btn-sim-play');
  if (btn) {
    btn.textContent = '⏸ 暫停';
    btn.classList.add('playing');
  }

  let lastDashboardSyncHour = -1;

  function step(now) {
    if (!state.riverSim.isPlaying || state.mode !== 'simulation') return;
    const dtSec = Math.min(0.1, (now - state.riverSim.lastFrameTs) / 1000);
    state.riverSim.lastFrameTs = now;

    // 1x 速度約 12 秒演完未來 24 小時 (2 hr/sec)
    state.riverSim.activeHour += dtSec * 2.0 * state.riverSim.speed;
    if (state.riverSim.activeHour > 24) {
      state.riverSim.activeHour = 0;
    }

    renderHecRasFrame(state.riverSim.activeHour);

    // 每推進 1 小時同步更新一次左側儀表板的即時/累積雨量與淹水區狀態
    const intHr = Math.floor(state.riverSim.activeHour);
    if (intHr !== lastDashboardSyncHour) {
      lastDashboardSyncHour = intHr;
      syncSimulationAtHour(state.riverSim.activeHour);
    }

    state.riverSim.rafId = requestAnimationFrame(step);
  }
  state.riverSim.rafId = requestAnimationFrame(step);
}

function syncSimulationAtHour(hour) {
  const models = Object.values(state.riverSim.models);
  if (!models.length) return;
  const focus = models[0];
  const st = focus.getStateAtHour(hour);
  // 以「前期雨量 + 至 T+Xh 累積預估雨量」更新全縣動態淹水、土石流與抽水站
  const dynamicParams = {
    rain1h: Math.round(Math.max(state.simParams.rain1h * (1 - hour / 24), st.currentRain) * 10) / 10,
    rain24h: Math.round((state.simParams.rain24h * 0.65 + st.currentCumRain) * 10) / 10,
    forecast24h: Math.round(Math.max(0, state.simParams.forecast24h - st.currentCumRain) * 10) / 10,
  };
  const data = buildSimulatedRainfall(dynamicParams);
  state.stations = data.stations;
  state.sourceMessage = `未來24h動態模擬 T+${hour.toFixed(1)}h（總預估 ${state.simParams.forecast24h} mm）`;
  recomputeAndRender();
}

// ================= 4.8 花蓮周邊即時地震與海嘯資訊 =================
async function loadEarthquakes() {
  const sumEl = document.getElementById('eq-summary-text');
  const listEl = document.getElementById('eq-list');
  if (sumEl) sumEl.textContent = '更新花蓮周邊地震資料中...';

  const res = await fetchHualienEarthquakes();
  state.earthquakes = res;

  if (res.status !== 'ok') {
    if (sumEl) sumEl.textContent = `⚠ ${res.source}（請查閱氣象署官網）`;
    if (listEl) {
      listEl.innerHTML =
        '<div class="empty-state text-red">⚠ 無法取得即時地震資訊，請點擊下方氣象署連結確認</div>';
    }
    return;
  }

  const latest = res.events[0];
  if (!latest) {
    if (sumEl) sumEl.textContent = `近期花蓮周邊無 M≥2.5 顯著地震（更新 ${formatTimeHHMM(res.updatedAt)}）`;
    if (listEl) listEl.innerHTML = '<div class="empty-state">近期無顯著有感地震記錄</div>';
    return;
  }

  if (sumEl) {
    sumEl.textContent = `最新 M${latest.mag} (${latest.depthKm}km)｜${latest.tsunamiAlert}`;
  }
  if (listEl) {
    listEl.innerHTML = res.events
      .slice(0, 3)
      .map((ev) => {
        const tStr = ev.time
          ? ev.time.toLocaleString('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
          : '—';
        const magClass = ev.mag >= 5 ? 'text-red' : ev.mag >= 4 ? 'text-amber' : 'text-sky';
        return `<div class="eq-item" data-lat="${ev.lat}" data-lng="${ev.lng}" style="cursor:pointer">
          <span><strong class="mono-val ${magClass}">M${ev.mag}</strong> ${ev.place}</span>
          <span class="mono-val text-dim">${ev.depthKm}km · ${tStr}</span>
        </div>`;
      })
      .join('');
    listEl.querySelectorAll('.eq-item').forEach((row) => {
      row.addEventListener('click', () => {
        const lat = Number(row.dataset.lat);
        const lng = Number(row.dataset.lng);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          map.flyTo([lat, lng], 11, { duration: 0.7 });
        }
      });
    });
  }
}

// ================= 5. 資料載入與事件綁定 =================
async function loadLiveRainfall() {
  stopRiverPlayback();
  state.mode = 'live';
  document.getElementById('btn-mode-live').classList.add('active');
  document.getElementById('btn-mode-sim').classList.remove('active');
  document.getElementById('sim-panel').classList.add('hidden');
  document.getElementById('map')?.classList.remove('view-3d');
  document.getElementById('btn-toggle-3d')?.classList.remove('active');
  state.simParams.is3dView = false;
  document.getElementById('data-source-badge').textContent = '連線即時氣象中...';

  const key = getSavedCwaApiKey();
  const data = await fetchCwaKaohsiungRainfall(key);
  if (data.status !== 'ok' || !data.stations.length) {
    renderUnavailableState(data.statusMessage);
    renderHecRasFrame(0);
    return;
  }

  document.getElementById('data-alert-banner')?.classList.add('hidden');
  state.dataStatus = 'ok';
  state.lastLiveUpdatedAt = data.updatedAt || new Date();
  state.stations = data.stations;
  state.sourceMessage = `${data.statusMessage}（更新 ${formatTimeHHMM(state.lastLiveUpdatedAt)}）`;
  recomputeAndRender();
  renderHecRasFrame(0);
}

function applySimulationMode(autoFocusRiver = false) {
  state.mode = 'simulation';
  state.dataStatus = 'simulation';
  document.getElementById('data-alert-banner')?.classList.add('hidden');
  document.getElementById('btn-mode-sim').classList.add('active');
  document.getElementById('btn-mode-live').classList.remove('active');
  document.getElementById('sim-panel').classList.remove('hidden');

  rebuildRiverSimModels();
  syncSimulationAtHour(state.riverSim.activeHour);
  renderHecRasFrame(state.riverSim.activeHour);

  if (autoFocusRiver && state.simParams.riverId !== 'ALL') {
    const model = state.riverSim.models[state.simParams.riverId];
    if (model?.river?.coords?.length) {
      map.fitBounds(model.river.coords, { padding: [50, 50], maxZoom: 12 });
    }
  }
}

function syncSimInputsToUi() {
  const { rain1h, rain24h, forecast24h, tideLevel, pumpEfficiency, riverId, patternId } = state.simParams;
  document.getElementById('input-sim-1h').value = rain1h;
  document.getElementById('val-sim-1h').textContent = rain1h;
  document.getElementById('input-sim-24h').value = rain24h;
  const num24 = document.getElementById('input-sim-24h-num');
  if (num24) num24.value = rain24h;
  document.getElementById('input-sim-fc').value = forecast24h;
  document.getElementById('input-sim-fc-num').value = forecast24h;
  document.getElementById('input-sim-tide').value = tideLevel;
  document.getElementById('val-sim-tide').textContent = tideLevel.toFixed(1);
  document.getElementById('input-sim-pump').value = pumpEfficiency;
  document.getElementById('val-sim-pump').textContent = pumpEfficiency;
  document.getElementById('select-sim-river').value = riverId;
  document.getElementById('select-sim-pattern').value = patternId;
  document.querySelectorAll('#rain-24h-quick .rain-chip').forEach((chip) => {
    chip.classList.toggle('active', Number(chip.dataset.mm) === Math.round(rain24h));
  });
}

function bindEvents() {
  // 模式切換
  document.getElementById('btn-mode-live').addEventListener('click', loadLiveRainfall);
  document.getElementById('btn-mode-sim').addEventListener('click', applySimulationMode);
  document.getElementById('btn-sync-cwa').addEventListener('click', () => {
    if (state.mode === 'live') loadLiveRainfall();
    else applySimulationMode();
  });

  // 模擬情境快選按鈕
  const presetBox = document.getElementById('preset-buttons');
  presetBox.innerHTML = SIMULATION_PRESETS.map(
    (p) => `<button type="button" class="preset-btn" data-preset="${p.id}" title="${p.description}">${p.label}</button>`
  ).join('');
  presetBox.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = SIMULATION_PRESETS.find((x) => x.id === btn.dataset.preset);
      if (!preset) return;
      presetBox.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.simParams = {
        ...state.simParams,
        rain1h: preset.rain1h,
        rain24h: preset.rain24h,
        forecast24h: preset.forecast24h,
        tideLevel: preset.tideLevel,
        pumpEfficiency: preset.pumpEfficiency,
      };
      syncSimInputsToUi();
      applySimulationMode(false);
    });
  });

  // 模擬滑桿即時聯動
  const sliderBindings = [
    ['input-sim-1h', 'rain1h', Number],
    ['input-sim-24h', 'rain24h', Number],
    ['input-sim-fc', 'forecast24h', Number],
    ['input-sim-tide', 'tideLevel', Number],
    ['input-sim-pump', 'pumpEfficiency', Number],
  ];
  for (const [elId, key, parser] of sliderBindings) {
    document.getElementById(elId).addEventListener('input', (e) => {
      const val = parser(e.target.value);
      state.simParams[key] = val;
      if (key === 'rain24h') {
        state.simParams.forecast24h = val;
        state.simParams.rain1h = Math.min(200, Math.round(val * 0.26));
      }
      syncSimInputsToUi();
      applySimulationMode(false);
    });
  }

  document.getElementById('btn-reset-sim').addEventListener('click', () => {
    stopRiverPlayback();
    state.simParams = {
      ...state.simParams,
      rain1h: 45,
      rain24h: 120,
      forecast24h: 360,
      tideLevel: 1.0,
      pumpEfficiency: 95,
      riverId: 'ALL',
      patternId: 'typhoon-center',
    };
    state.riverSim.activeHour = 10.0;
    state.pumpingStations.forEach((p) => { p.enabled = true; });
    syncSimInputsToUi();
    applySimulationMode(false);
  });

  // 24 小時降雨量數字框直接輸入與快選按鈕 (同步聯動未來 24h 河川水理模型)
  document.getElementById('input-sim-24h-num')?.addEventListener('input', (e) => {
    const v = Math.max(0, Math.min(1000, Number(e.target.value) || 0));
    state.simParams.rain24h = v;
    state.simParams.forecast24h = v;
    state.simParams.rain1h = Math.min(200, Math.round(v * 0.26));
    syncSimInputsToUi();
    applySimulationMode(false);
  });

  document.querySelectorAll('#rain-24h-quick .rain-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const v = Number(chip.dataset.mm) || 0;
      state.simParams.rain24h = v;
      state.simParams.forecast24h = v;
      state.simParams.rain1h = Math.min(200, Math.round(v * 0.26));
      syncSimInputsToUi();
      applySimulationMode(false);
    });
  });

  // 未來 24h 預估總雨量數字框直接輸入
  document.getElementById('input-sim-fc-num').addEventListener('input', (e) => {
    const v = Math.max(0, Math.min(1000, Number(e.target.value) || 0));
    state.simParams.forecast24h = v;
    document.getElementById('input-sim-fc').value = v;
    applySimulationMode(false);
  });

  // 模擬河川與降雨型態切換
  document.getElementById('select-sim-river').addEventListener('change', (e) => {
    state.simParams.riverId = e.target.value;
    applySimulationMode(true);
  });
  document.getElementById('select-sim-pattern').addEventListener('change', (e) => {
    state.simParams.patternId = e.target.value;
    applySimulationMode(false);
  });

  // HEC-RAS 視覺模式切換 (Depth / Velocity / W.S. Elev.)
  document.querySelectorAll('.viz-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.viz-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.simParams.vizMode = btn.dataset.viz;
      renderHecRasFrame(state.riverSim.activeHour);
    });
  });

  // 3D 鳥瞰透視視角切換
  document.getElementById('btn-toggle-3d').addEventListener('click', (e) => {
    state.simParams.is3dView = !state.simParams.is3dView;
    e.currentTarget.classList.toggle('active', state.simParams.is3dView);
    document.getElementById('map')?.classList.toggle('view-3d', state.simParams.is3dView);
  });

  // HEC-RAS 24h 播放器控制
  document.getElementById('btn-sim-play').addEventListener('click', toggleRiverPlayback);
  document.getElementById('btn-sim-speed').addEventListener('click', (e) => {
    const speeds = [1, 2, 4];
    const next = speeds[(speeds.indexOf(state.riverSim.speed) + 1) % speeds.length];
    state.riverSim.speed = next;
    e.currentTarget.textContent = `${next}x`;
  });
  document.getElementById('hecras-time-slider').addEventListener('input', (e) => {
    stopRiverPlayback();
    state.riverSim.activeHour = Number(e.target.value);
    syncSimulationAtHour(state.riverSim.activeHour);
    renderHecRasFrame(state.riverSim.activeHour);
  });
  document.getElementById('btn-hecras-collapse').addEventListener('click', (e) => {
    const grid = document.getElementById('hecras-charts-grid');
    const isHidden = grid.classList.toggle('hidden');
    e.currentTarget.textContent = isHidden ? '▲ 圖表' : '▼ 圖表';
    document.querySelector('.map-legend')?.classList.toggle('shifted-up', !isHidden);
    if (!isHidden) renderHecRasFrame(state.riverSim.activeHour);
  });

  // iPhone 單手底部導覽切換
  const dashPanel = document.querySelector('.dashboard-panel');
  const mapSec = document.querySelector('.map-section');
  const setMobView = (tab) => {
    document.querySelectorAll('.mob-tab').forEach((b) => b.classList.remove('active'));
    if (tab === 'dash') {
      document.getElementById('mob-tab-dash')?.classList.add('active');
      dashPanel?.classList.remove('mob-hidden');
      mapSec?.classList.add('mob-hidden');
    } else if (tab === 'sim') {
      document.getElementById('mob-tab-sim')?.classList.add('active');
      dashPanel?.classList.add('mob-hidden');
      mapSec?.classList.remove('mob-hidden');
      applySimulationMode(false);
      setTimeout(() => map.invalidateSize(), 120);
    } else {
      document.getElementById('mob-tab-map')?.classList.add('active');
      dashPanel?.classList.add('mob-hidden');
      mapSec?.classList.remove('mob-hidden');
      setTimeout(() => map.invalidateSize(), 120);
    }
  };
  document.getElementById('mob-tab-dash')?.addEventListener('click', () => setMobView('dash'));
  document.getElementById('mob-tab-map')?.addEventListener('click', () => setMobView('map'));
  document.getElementById('mob-tab-sim')?.addEventListener('click', () => setMobView('sim'));

  // 重試連線、更新地震與高對比無障礙切換
  document.getElementById('btn-retry-live')?.addEventListener('click', loadLiveRainfall);
  document.getElementById('btn-sync-eq')?.addEventListener('click', loadEarthquakes);
  document.getElementById('btn-high-contrast')?.addEventListener('click', (e) => {
    const enabled = document.body.classList.toggle('high-contrast');
    e.currentTarget.setAttribute('aria-pressed', String(enabled));
    e.currentTarget.textContent = enabled ? '標準配色' : '高對比';
  });

  // 每 30 秒檢查即時資料是否超過 20 分鐘過期
  setInterval(checkDataFreshness, 30000);

  // PWA 離線提示與 Service Worker 註冊
  const updateOfflineStatus = () => {
    document.getElementById('offline-banner')?.classList.toggle('hidden', navigator.onLine);
  };
  window.addEventListener('online', updateOfflineStatus);
  window.addEventListener('offline', updateOfflineStatus);
  updateOfflineStatus();
  if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // 抽水站 / 水門分頁
  document.getElementById('tab-pumps').addEventListener('click', () => {
    document.getElementById('tab-pumps').classList.add('active');
    document.getElementById('tab-gates').classList.remove('active');
    document.getElementById('pump-list').classList.remove('hidden');
    document.getElementById('gate-list').classList.add('hidden');
  });
  document.getElementById('tab-gates').addEventListener('click', () => {
    document.getElementById('tab-gates').classList.add('active');
    document.getElementById('tab-pumps').classList.remove('active');
    document.getElementById('gate-list').classList.remove('hidden');
    document.getElementById('pump-list').classList.add('hidden');
  });

  // TGOS / NLSC 底圖切換
  document.getElementById('basemap-select').addEventListener('change', (e) => {
    const selected = baseLayers[e.target.value];
    if (!selected) return;
    if (activeBaseLayer) map.removeLayer(activeBaseLayer);
    activeBaseLayer = selected.addTo(map);
  });

  // 圖層開關
  const toggleMap = {
    'toggle-rivers': 'rivers',
    'toggle-flood': 'flood',
    'toggle-evac': 'evac',
    'toggle-debris': 'debris',
    'toggle-pumps': 'pumps',
    'toggle-gates': 'gates',
    'toggle-rain': 'rain',
    'toggle-grid': 'grid',
  };
  for (const [chkId, layerKey] of Object.entries(toggleMap)) {
    document.getElementById(chkId).addEventListener('change', (e) => {
      const grp = layerGroups[layerKey];
      if (e.target.checked) {
        grp.addTo(map);
        if (grp.redraw) grp.redraw();
      } else {
        map.removeLayer(grp);
      }
    });
  }

  // TWD97 (EPSG:3826) 座標定位搜尋
  document.getElementById('twd97-jump-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const eVal = Number(document.getElementById('jump-e').value);
    const nVal = Number(document.getElementById('jump-n').value);
    if (!Number.isFinite(eVal) || !Number.isFinite(nVal)) return;
    const { lat, lng } = twd97ToWgs84(eVal, nVal);
    const dem = demService.getElevation(lat, lng);
    const depth = state.lastResult
      ? estimatePointFloodDepth(eVal, nVal, state.lastResult.zones)
      : 0;

    if (jumpMarker) map.removeLayer(jumpMarker);
    jumpMarker = window.L.circleMarker([lat, lng], {
      radius: 8,
      color: '#38bdf8',
      fillColor: '#0284c7',
      fillOpacity: 0.7,
      weight: 2.5,
    })
      .addTo(map)
      .bindPopup(
        `<div class="popup-card">
          <h4>📍 TWD97 (EPSG:3826) 座標查詢</h4>
          <div class="popup-grid">
            <span>TWD97 E / N</span><strong class="mono-val">${formatTwd97(eVal, nVal)}</strong>
            <span>WGS84 經緯度</span><strong class="mono-val">${lat.toFixed(5)}, ${lng.toFixed(5)}</strong>
            <span>15m DEM 高程</span><strong class="mono-val">${dem.elev.toFixed(1)} m</strong>
            <span>預估淹水深度</span><strong class="mono-val">${depth} cm</strong>
          </div>
        </div>`
      )
      .openPopup();
    map.flyTo([lat, lng], 14, { duration: 0.7 });
  });

  // 全覽花蓮縣
  document.getElementById('btn-fit-kaohsiung').addEventListener('click', () => {
    map.fitBounds(HUALIEN_BOUNDS, { padding: [26, 26], animate: true });
  });

  // 氣象署 API 設定對話框
  const dlgCwa = document.getElementById('dialog-cwa');
  document.getElementById('btn-cwa-config').addEventListener('click', () => {
    document.getElementById('cwa-api-key-input').value = getSavedCwaApiKey();
    dlgCwa.showModal();
  });
  document.getElementById('btn-save-cwa-key').addEventListener('click', () => {
    saveCwaApiKey(document.getElementById('cwa-api-key-input').value);
    dlgCwa.close();
    loadLiveRainfall();
  });
  document.getElementById('btn-clear-cwa-key').addEventListener('click', () => {
    document.getElementById('cwa-api-key-input').value = '';
    saveCwaApiKey('');
    dlgCwa.close();
    loadLiveRainfall();
  });

  // 模式說明對話框
  const dlgModel = document.getElementById('dialog-model');
  document.getElementById('btn-model-info').addEventListener('click', () => {
    dlgModel.showModal();
  });
}

// 即時電子時鐘
function startClock() {
  const el = document.getElementById('live-clock');
  const tick = () => {
    const now = new Date();
    el.textContent = now.toLocaleString('zh-TW', {
      hour12: false,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };
  tick();
  setInterval(tick, 1000);
}

// 啟動系統
function bootstrap() {
  initMap();
  bindEvents();
  syncSimInputsToUi();
  startClock();
  loadLiveRainfall();
  loadEarthquakes();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
