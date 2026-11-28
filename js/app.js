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
  getSavedCwaApiKey,
  saveCwaApiKey,
  fetchCwaKaohsiungRainfall,
  buildSimulatedRainfall,
  buildHourlyRainSeries,
} from './cwa-api.js';

initProjections();

// 應用程式狀態
const state = {
  mode: 'live', // 'live' | 'simulation'
  stations: [],
  pumpingStations: PUMPING_STATIONS.map((p) => ({ ...p })),
  floodGates: FLOOD_GATES.map((g) => ({ ...g })),
  simParams: {
    rain1h: 88,
    rain24h: 320,
    forecast24h: 280,
    tideLevel: 1.0,
    pumpEfficiency: 95,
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

  // 僅顯示花蓮縣底圖：建立縣界外深色反遮罩 (Inverse Mask) 與花蓮縣界高亮外框
  const maskPane = map.createPane('hualienMaskPane');
  maskPane.style.zIndex = '350';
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

  // 建立業務圖層群組（維持渲染順序：河川水系 -> 橘黃撤離區 -> 紅色淹水區 -> 土石流預警 -> 設施標記）
  layerGroups = {
    rivers: L.layerGroup().addTo(map),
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

// ================= 2. 執行淹水預估運算並更新全系統 =================
function recomputeAndRender() {
  const maxRain24 = state.stations.reduce((m, s) => Math.max(m, s.rain24h || 0), 0);
  // 即時模式依實際天氣決定正常潮位 (晴朗正常潮位 0.4m，豪雨時才計入暴潮增水)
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
  document.getElementById('debris-occurred-pill').textContent = `已發生 ${summary.debrisOccurredCount}`;
  document.getElementById('debris-possible-pill').textContent = `可能 ${summary.debrisPossibleCount}`;
  document.getElementById('summary-debris-total').textContent = debrisZones.length;

  const container = document.getElementById('debris-zone-list');
  const activeAlerts = [...debrisOccurred, ...debrisPossible];
  if (!activeAlerts.length) {
    container.innerHTML =
      '<div class="empty-state">目前花蓮縣各土石流潛勢溪流均低於警戒基準值（已發生 0 處、可能發生 0 處）</div>';
    return;
  }

  container.innerHTML = activeAlerts
    .map((dz) => {
      const isOcc = dz.status === 'occurred';
      return `
      <div class="zone-item ${isOcc ? 'flood-item' : 'evac-item'}" data-lat="${dz.lat}" data-lng="${dz.lng}">
        <div class="zone-top">
          <span class="zone-name">▲ ${dz.name}</span>
          <span class="depth-tag ${isOcc ? 'red' : 'amber'}">${isOcc ? '已發生' : '可能發生'}</span>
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
  document.getElementById('summary-max-depth').textContent = summary.maxDepthCm;

  const container = document.getElementById('flooded-zone-list');
  if (!floodedZones.length) {
    container.innerHTML =
      '<div class="empty-state">目前花蓮縣各流域均低於積淹水警戒值 (&lt;15 cm)</div>';
    return;
  }

  container.innerHTML = floodedZones
    .map(
      (z) => `
      <div class="zone-item flood-item" data-lat="${z.lat}" data-lng="${z.lng}">
        <div class="zone-top">
          <span class="zone-name">${z.name}</span>
          <span class="depth-tag red">水深 ${z.currentDepthCm} cm</span>
        </div>
        <div class="zone-meta">
          <span>面積 ${z.floodAreaHa} ha</span>
          <span>最低高程 ${z.minElev} m</span>
          <span>影響約 ${z.affectedHouseholds.toLocaleString()} 戶</span>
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
      '<div class="empty-state">目前無須啟動預防性撤離之低窪警戒區域</div>';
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
          <span>未來預估水深 ${z.futureDepthCm} cm</span>
          <span>建議收容：${z.shelter} (${z.shelterDistM}m)</span>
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
          <span class="mono-val">機組 ${p.activePumps}/${p.totalPumps} · ${p.currentCms}/${p.capacityCms} CMS · 水位 ${p.waterLevelM}m</span>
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
            <span>即時抽排量</span><strong class="mono-val">${p.currentCms} / ${p.capacityCms} CMS</strong>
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

// ================= 5. 資料載入與事件綁定 =================
async function loadLiveRainfall() {
  state.mode = 'live';
  document.getElementById('btn-mode-live').classList.add('active');
  document.getElementById('btn-mode-sim').classList.remove('active');
  document.getElementById('sim-panel').classList.add('hidden');
  document.getElementById('data-source-badge').textContent = '連線氣象署中...';

  const key = getSavedCwaApiKey();
  const data = await fetchCwaKaohsiungRainfall(key);
  state.stations = data.stations;
  state.liveHourlySeries = data.hourlySeries || null;
  state.sourceMessage = data.statusMessage;
  recomputeAndRender();
}

function applySimulationMode() {
  state.mode = 'simulation';
  document.getElementById('btn-mode-sim').classList.add('active');
  document.getElementById('btn-mode-live').classList.remove('active');
  document.getElementById('sim-panel').classList.remove('hidden');

  const data = buildSimulatedRainfall(state.simParams);
  state.stations = data.stations;
  state.liveHourlySeries = null;
  state.sourceMessage = data.statusMessage;
  recomputeAndRender();
}

function syncSimInputsToUi() {
  const { rain1h, rain24h, forecast24h, tideLevel, pumpEfficiency } = state.simParams;
  document.getElementById('input-sim-1h').value = rain1h;
  document.getElementById('val-sim-1h').textContent = rain1h;
  document.getElementById('input-sim-24h').value = rain24h;
  document.getElementById('val-sim-24h').textContent = rain24h;
  document.getElementById('input-sim-fc').value = forecast24h;
  document.getElementById('val-sim-fc').textContent = forecast24h;
  document.getElementById('input-sim-tide').value = tideLevel;
  document.getElementById('val-sim-tide').textContent = tideLevel.toFixed(1);
  document.getElementById('input-sim-pump').value = pumpEfficiency;
  document.getElementById('val-sim-pump').textContent = pumpEfficiency;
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
        rain1h: preset.rain1h,
        rain24h: preset.rain24h,
        forecast24h: preset.forecast24h,
        tideLevel: preset.tideLevel,
        pumpEfficiency: preset.pumpEfficiency,
      };
      syncSimInputsToUi();
      applySimulationMode();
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
      state.simParams[key] = parser(e.target.value);
      syncSimInputsToUi();
      applySimulationMode();
    });
  }

  document.getElementById('btn-reset-sim').addEventListener('click', () => {
    state.simParams = { rain1h: 88, rain24h: 320, forecast24h: 280, tideLevel: 1.0, pumpEfficiency: 95 };
    state.pumpingStations.forEach((p) => { p.enabled = true; });
    syncSimInputsToUi();
    applySimulationMode();
  });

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
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
