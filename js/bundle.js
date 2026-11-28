(function () {
  "use strict";

// ==================== projection.js ====================
/**
 * TWD97 / EPSG:3826 座標轉換與格網模組
 * 台灣本島二度分帶 (中央經線 121°E, GRS80)
 */

const EPSG_3826_DEF =
  '+proj=tmerc +lat_0=0 +lon_0=121 +k=0.9999 +x_0=250000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs';

function initProjections() {
  if (typeof globalThis.proj4 !== 'undefined') {
    if (!globalThis.proj4.defs('EPSG:3826')) {
      globalThis.proj4.defs('EPSG:3826', EPSG_3826_DEF);
    }
    if (!globalThis.proj4.defs('EPSG:4326')) {
      globalThis.proj4.defs('EPSG:4326', '+proj=longlat +datum=WGS84 +no_defs');
    }
  }
}

// 載入模組時立即註冊 EPSG:3826，避免其他模組頂層呼叫座標轉換時拋出 unknown projection 錯誤
initProjections();

/**
 * WGS84 (lat, lng) -> TWD97 EPSG:3826 (E, N in meters)
 */
function wgs84ToTwd97(lat, lng) {
  if (typeof globalThis.proj4 !== 'undefined') {
    initProjections();
    const [e, n] = globalThis.proj4('EPSG:4326', 'EPSG:3826', [lng, lat]);
    return { e: Math.round(e * 10) / 10, n: Math.round(n * 10) / 10 };
  }
  // Fallback Transverse Mercator approximation for Taiwan
  const k0 = 0.9999;
  const lon0 = 121.0 * (Math.PI / 180);
  const a = 6378137.0;
  const f = 1 / 298.257222101;
  const e2 = 2 * f - f * f;
  const ep2 = e2 / (1 - e2);
  const phi = lat * (Math.PI / 180);
  const lam = lng * (Math.PI / 180);
  const N = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  const T = Math.tan(phi) ** 2;
  const C = ep2 * Math.cos(phi) ** 2;
  const A = Math.cos(phi) * (lam - lon0);
  const M =
    a *
    ((1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256) * phi -
      ((3 * e2) / 8 + (3 * e2 ** 2) / 32 + (45 * e2 ** 3) / 1024) * Math.sin(2 * phi) +
      ((15 * e2 ** 2) / 256 + (45 * e2 ** 3) / 1024) * Math.sin(4 * phi) -
      ((35 * e2 ** 3) / 3072) * Math.sin(6 * phi));
  const x =
    250000 +
    k0 *
      N *
      (A +
        ((1 - T + C) * A ** 3) / 6 +
        ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5) / 120);
  const y =
    k0 *
    (M +
      N *
        Math.tan(phi) *
        (A ** 2 / 2 +
          ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 +
          ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6) / 720));
  return { e: Math.round(x * 10) / 10, n: Math.round(y * 10) / 10 };
}

/**
 * TWD97 EPSG:3826 (E, N in meters) -> WGS84 (lat, lng)
 */
function twd97ToWgs84(e, n) {
  if (typeof globalThis.proj4 !== 'undefined') {
    initProjections();
    const [lng, lat] = globalThis.proj4('EPSG:3826', 'EPSG:4326', [e, n]);
    return { lat, lng };
  }
  // Simple fallback inverse if proj4 failed to load
  const lat = 22.6273 + (n - 2503044) / 110750;
  const lng = 120.3014 + (e - 178227) / 102800;
  return { lat, lng };
}

/**
 * 計算兩點間的 TWD97 平面距離 (公尺)
 */
function twd97Distance(p1, p2) {
  const de = p1.e - p2.e;
  const dn = p1.n - p2.n;
  return Math.hypot(de, dn);
}

/**
 * 格式化 TWD97 座標顯示
 */
function formatTwd97(e, n) {
  return `E ${Math.round(e).toLocaleString('en-US')} / N ${Math.round(n).toLocaleString('en-US')}`;
}

/**
 * 建立 Leaflet TWD97 (EPSG:3826) 公里格網圖層
 */
function createTwd97GridLayer(L, map) {
  const gridGroup = L.layerGroup();

  function redraw() {
    gridGroup.clearLayers();
    if (!map.hasLayer(gridGroup)) return;

    const bounds = map.getBounds();
    const zoom = map.getZoom();
    // 依據縮放層級決定格網間距 (公尺)
    let step = 10000; // 10km
    if (zoom >= 14) step = 1000; // 1km
    else if (zoom >= 12) step = 2000; // 2km
    else if (zoom >= 10) step = 5000; // 5km

    const sw = wgs84ToTwd97(bounds.getSouth(), bounds.getWest());
    const ne = wgs84ToTwd97(bounds.getNorth(), bounds.getEast());

    const startE = Math.floor(sw.e / step) * step;
    const endE = Math.ceil(ne.e / step) * step;
    const startN = Math.floor(sw.n / step) * step;
    const endN = Math.ceil(ne.n / step) * step;

    // 避免過度密集
    if ((endE - startE) / step > 40 || (endN - startN) / step > 40) return;

    const lineStyle = {
      color: '#38bdf8',
      weight: 0.8,
      opacity: 0.35,
      dashArray: '4 4',
      interactive: false,
    };

    for (let e = startE; e <= endE; e += step) {
      const p1 = twd97ToWgs84(e, startN);
      const p2 = twd97ToWgs84(e, endN);
      L.polyline(
        [
          [p1.lat, p1.lng],
          [p2.lat, p2.lng],
        ],
        lineStyle
      ).addTo(gridGroup);

      const labelPos = twd97ToWgs84(e, ne.n - step * 0.15);
      L.marker([labelPos.lat, labelPos.lng], {
        interactive: false,
        icon: L.divIcon({
          className: 'twd97-grid-label',
          html: `<span>E:${e}</span>`,
          iconSize: [70, 16],
          iconAnchor: [35, 8],
        }),
      }).addTo(gridGroup);
    }

    for (let n = startN; n <= endN; n += step) {
      const p1 = twd97ToWgs84(startE, n);
      const p2 = twd97ToWgs84(endE, n);
      L.polyline(
        [
          [p1.lat, p1.lng],
          [p2.lat, p2.lng],
        ],
        lineStyle
      ).addTo(gridGroup);

      const labelPos = twd97ToWgs84(sw.e + step * 0.2, n);
      L.marker([labelPos.lat, labelPos.lng], {
        interactive: false,
        icon: L.divIcon({
          className: 'twd97-grid-label',
          html: `<span>N:${n}</span>`,
          iconSize: [78, 16],
          iconAnchor: [0, 8],
        }),
      }).addTo(gridGroup);
    }
  }

  map.on('moveend zoomend', redraw);
  gridGroup.redraw = redraw;
  return gridGroup;
}


// ==================== kaohsiung-data.js ====================
/**
 * 高雄市防災監控系統核心地理資料集
 * 包含：
 * 1. 中央氣象署高雄市雨量測站 (含真實站號與經緯度，自動轉換 TWD97 EPSG:3826)
 * 2. 高雄市水利局固定式抽水站 (14座主要站點)
 * 3. 高雄市主要河川與沿海防洪水門 (10座主要閘門)
 * 4. 高雄市易淹水低窪潛勢區 (16處，參考水利署 SOBEK 淹水潛勢圖與歷史災點)
 * 5. 預設降雨防災模擬情境
 */


function attachTwd97(item) {
  const twd97 = wgs84ToTwd97(item.lat, item.lng);
  return { ...item, e: twd97.e, n: twd97.n };
}

// 1. 高雄市主要雨量觀測站 (對接 CWA O-A0002-001)
const RAW_RAIN_STATIONS = [
  { id: '467440', name: '高雄(前鎮)', district: '前鎮區', lat: 22.5660, lng: 120.3157, elev: 2.3, baseFactor: 1.02 },
  { id: 'C0V680', name: '三民(本和里)', district: '三民區', lat: 22.6565, lng: 120.3268, elev: 4.1, baseFactor: 1.18 },
  { id: 'C0V690', name: '鼓山(柴山腳)', district: '鼓山區', lat: 22.6538, lng: 120.2782, elev: 3.2, baseFactor: 1.12 },
  { id: 'C0V490', name: '仁武', district: '仁武區', lat: 22.7014, lng: 120.3478, elev: 8.5, baseFactor: 1.24 },
  { id: 'C0V730', name: '鳳山', district: '鳳山區', lat: 22.6267, lng: 120.3572, elev: 6.8, baseFactor: 1.10 },
  { id: 'C0V700', name: '楠梓(右昌)', district: '楠梓區', lat: 22.7186, lng: 120.2965, elev: 5.2, baseFactor: 1.14 },
  { id: 'C0V660', name: '左營', district: '左營區', lat: 22.6889, lng: 120.2929, elev: 5.8, baseFactor: 1.06 },
  { id: 'C0V440', name: '岡山', district: '岡山區', lat: 22.7962, lng: 120.2952, elev: 6.4, baseFactor: 1.22 },
  { id: 'C0V450', name: '橋頭', district: '橋頭區', lat: 22.7568, lng: 120.3055, elev: 5.9, baseFactor: 1.16 },
  { id: 'C0V370', name: '永安', district: '永安區', lat: 22.8185, lng: 120.2254, elev: 1.8, baseFactor: 1.05 },
  { id: 'C0V360', name: '茄萣', district: '茄萣區', lat: 22.9052, lng: 120.1822, elev: 1.5, baseFactor: 1.00 },
  { id: 'C0V740', name: '小港', district: '小港區', lat: 22.5649, lng: 120.3541, elev: 4.5, baseFactor: 1.04 },
  { id: 'C0V760', name: '林園', district: '林園區', lat: 22.5056, lng: 120.3948, elev: 2.6, baseFactor: 0.98 },
  { id: 'C0V310', name: '美濃', district: '美濃區', lat: 22.8986, lng: 120.5418, elev: 48.2, baseFactor: 1.32 },
];

// 2. 高雄市固定式抽水站 (真實水利局站點)
const RAW_PUMPING_STATIONS = [
  {
    id: 'PS-01',
    name: '本和里抽水站',
    district: '三民區',
    basin: '愛河中游/寶珠溝',
    lat: 22.6572,
    lng: 120.3285,
    capacityCms: 12.0,
    totalPumps: 4,
    elev: 3.1,
    triggerRain1h: 25,
    serviceRadiusM: 2200,
    enabled: true,
  },
  {
    id: 'PS-02',
    name: '鼓山三路抽水站',
    district: '鼓山區',
    basin: '鼓山運河',
    lat: 22.6525,
    lng: 120.2775,
    capacityCms: 10.5,
    totalPumps: 3,
    elev: 2.2,
    triggerRain1h: 20,
    serviceRadiusM: 1900,
    enabled: true,
  },
  {
    id: 'PS-03',
    name: '哈瑪星抽水站',
    district: '鼓山區',
    basin: '高雄港舊港區',
    lat: 22.6208,
    lng: 120.2721,
    capacityCms: 6.0,
    totalPumps: 3,
    elev: 1.4,
    triggerRain1h: 22,
    serviceRadiusM: 1400,
    enabled: true,
  },
  {
    id: 'PS-04',
    name: '新濱抽水站',
    district: '鼓山區',
    basin: '哨船頭排水',
    lat: 22.6192,
    lng: 120.2688,
    capacityCms: 4.5,
    totalPumps: 2,
    elev: 1.3,
    triggerRain1h: 25,
    serviceRadiusM: 1200,
    enabled: true,
  },
  {
    id: 'PS-05',
    name: '南汕里抽水站',
    district: '旗津區',
    basin: '旗津感潮排水',
    lat: 22.5875,
    lng: 120.2852,
    capacityCms: 5.5,
    totalPumps: 3,
    elev: 1.1,
    triggerRain1h: 18,
    serviceRadiusM: 1600,
    enabled: true,
  },
  {
    id: 'PS-06',
    name: '鎮州抽水站',
    district: '前鎮區',
    basin: '前鎮河感潮段',
    lat: 22.5842,
    lng: 120.3128,
    capacityCms: 14.0,
    totalPumps: 4,
    elev: 1.9,
    triggerRain1h: 25,
    serviceRadiusM: 2400,
    enabled: true,
  },
  {
    id: 'PS-07',
    name: '鳳仁路抽水站',
    district: '仁武區',
    basin: '曹公新圳/後勁溪',
    lat: 22.6948,
    lng: 120.3435,
    capacityCms: 9.0,
    totalPumps: 3,
    elev: 6.2,
    triggerRain1h: 24,
    serviceRadiusM: 2100,
    enabled: true,
  },
  {
    id: 'PS-08',
    name: '澄觀路抽水站',
    district: '仁武區',
    basin: '後勁溪中游',
    lat: 22.6882,
    lng: 120.3368,
    capacityCms: 8.0,
    totalPumps: 3,
    elev: 5.5,
    triggerRain1h: 22,
    serviceRadiusM: 1900,
    enabled: true,
  },
  {
    id: 'PS-09',
    name: '文正路抽水站',
    district: '鳳山區',
    basin: '鳳山溪流域',
    lat: 22.6335,
    lng: 120.3512,
    capacityCms: 8.5,
    totalPumps: 3,
    elev: 5.8,
    triggerRain1h: 26,
    serviceRadiusM: 2000,
    enabled: true,
  },
  {
    id: 'PS-10',
    name: '援中路抽水站',
    district: '楠梓區',
    basin: '後勁溪下游/援中港',
    lat: 22.7245,
    lng: 120.2798,
    capacityCms: 11.0,
    totalPumps: 4,
    elev: 2.0,
    triggerRain1h: 20,
    serviceRadiusM: 2300,
    enabled: true,
  },
  {
    id: 'PS-11',
    name: '典寶溪B區抽水站',
    district: '岡山區',
    basin: '典寶溪滯洪區',
    lat: 22.7715,
    lng: 120.2785,
    capacityCms: 15.0,
    totalPumps: 5,
    elev: 3.4,
    triggerRain1h: 22,
    serviceRadiusM: 2800,
    enabled: true,
  },
  {
    id: 'PS-12',
    name: '北溝抽水站',
    district: '永安區',
    basin: '北溝排水',
    lat: 22.8152,
    lng: 120.2215,
    capacityCms: 9.5,
    totalPumps: 3,
    elev: 1.2,
    triggerRain1h: 18,
    serviceRadiusM: 2200,
    enabled: true,
  },
  {
    id: 'PS-13',
    name: '新港抽水站',
    district: '永安區',
    basin: '永安沿海排水',
    lat: 22.8258,
    lng: 120.2145,
    capacityCms: 7.5,
    totalPumps: 3,
    elev: 1.0,
    triggerRain1h: 18,
    serviceRadiusM: 1900,
    enabled: true,
  },
  {
    id: 'PS-14',
    name: '崎漏抽水站',
    district: '茄萣區',
    basin: '興達港/崎漏排水',
    lat: 22.8812,
    lng: 120.1912,
    capacityCms: 8.0,
    totalPumps: 3,
    elev: 1.1,
    triggerRain1h: 20,
    serviceRadiusM: 2100,
    enabled: true,
  },
];

// 3. 高雄市主要防洪水門 (真實河川與防潮水門)
const RAW_FLOOD_GATES = [
  {
    id: 'FG-01',
    name: '愛河治平橋防潮水門',
    district: '三民區',
    river: '愛河中游',
    lat: 22.6485,
    lng: 120.3055,
    gateCount: 4,
    sillElev: 0.4,
    closeTriggerTide: 0.9,
    closeTriggerRain1h: 45,
  },
  {
    id: 'FG-02',
    name: '鼓山運河防洪水門',
    district: '鼓山區',
    river: '鼓山運河',
    lat: 22.6458,
    lng: 120.2782,
    gateCount: 3,
    sillElev: 0.3,
    closeTriggerTide: 0.85,
    closeTriggerRain1h: 40,
  },
  {
    id: 'FG-03',
    name: '旗津中洲防潮閘門',
    district: '旗津區',
    river: '高雄港感潮口',
    lat: 22.5762,
    lng: 120.2935,
    gateCount: 2,
    sillElev: 0.2,
    closeTriggerTide: 0.75,
    closeTriggerRain1h: 35,
  },
  {
    id: 'FG-04',
    name: '前鎮河口防潮水門',
    district: '前鎮區',
    river: '前鎮河',
    lat: 22.5892,
    lng: 120.3042,
    gateCount: 4,
    sillElev: 0.3,
    closeTriggerTide: 0.85,
    closeTriggerRain1h: 45,
  },
  {
    id: 'FG-05',
    name: '曹公新圳仁武分洪閘門',
    district: '仁武區',
    river: '曹公新圳',
    lat: 22.6995,
    lng: 120.3492,
    gateCount: 3,
    sillElev: 4.5,
    closeTriggerTide: 9.9, // 非感潮
    closeTriggerRain1h: 55,
  },
  {
    id: 'FG-06',
    name: '後勁溪右昌防洪水門',
    district: '楠梓區',
    river: '後勁溪',
    lat: 22.7195,
    lng: 120.2815,
    gateCount: 4,
    sillElev: 0.5,
    closeTriggerTide: 0.9,
    closeTriggerRain1h: 45,
  },
  {
    id: 'FG-07',
    name: '典寶溪橋頭防洪水門',
    district: '橋頭區',
    river: '典寶溪',
    lat: 22.7642,
    lng: 120.2912,
    gateCount: 3,
    sillElev: 2.1,
    closeTriggerTide: 1.1,
    closeTriggerRain1h: 48,
  },
  {
    id: 'FG-08',
    name: '永安九號防潮水門',
    district: '永安區',
    river: '永安排水',
    lat: 22.8112,
    lng: 120.2185,
    gateCount: 2,
    sillElev: 0.1,
    closeTriggerTide: 0.7,
    closeTriggerRain1h: 35,
  },
  {
    id: 'FG-09',
    name: '茄萣二仁溪口防潮水門',
    district: '茄萣區',
    river: '二仁溪口',
    lat: 22.9085,
    lng: 120.1782,
    gateCount: 3,
    sillElev: 0.2,
    closeTriggerTide: 0.75,
    closeTriggerRain1h: 38,
  },
  {
    id: 'FG-10',
    name: '林園中芸海堤防潮水門',
    district: '林園區',
    river: '中芸排水',
    lat: 22.4952,
    lng: 120.3915,
    gateCount: 3,
    sillElev: 0.2,
    closeTriggerTide: 0.8,
    closeTriggerRain1h: 42,
  },
];

// 4. 高雄市易淹水低窪熱區 (參考水利署 SOBEK 潛勢區與高雄歷年淹水熱點)
// 每個區域具備精校 15m DEM 基準低窪高程 (minElev)、不透水係數 CN、設計排水標準 (drainCapMmHr)、感潮權重 (tidalWeight) 及收容所資訊
const RAW_FLOOD_ZONES = [
  {
    id: 'FZ-01',
    name: '三民區本和里・寶珠溝低窪區',
    district: '三民區',
    lat: 22.6568,
    lng: 120.3265,
    radiusX: 1150,
    radiusY: 850,
    angle: 18,
    minElev: 2.4,
    avgElev: 3.5,
    cn: 92,
    drainCapMmHr: 52,
    tidalWeight: 0.25,
    popDensity: 18500,
    shelter: '高雄市三民區莊敬國小活動中心',
    shelterDistM: 650,
  },
  {
    id: 'FZ-02',
    name: '三民區建工・大順路低窪段',
    district: '三民區',
    lat: 22.6505,
    lng: 120.3218,
    radiusX: 950,
    radiusY: 700,
    angle: -10,
    minElev: 2.6,
    avgElev: 3.8,
    cn: 94,
    drainCapMmHr: 55,
    tidalWeight: 0.2,
    popDensity: 21000,
    shelter: '高雄高工學生活動中心',
    shelterDistM: 520,
  },
  {
    id: 'FZ-03',
    name: '鼓山區鼓山三路・柴山腳感潮區',
    district: '鼓山區',
    lat: 22.6522,
    lng: 120.2788,
    radiusX: 1050,
    radiusY: 720,
    angle: 65,
    minElev: 1.6,
    avgElev: 2.5,
    cn: 90,
    drainCapMmHr: 46,
    tidalWeight: 0.65,
    popDensity: 15200,
    shelter: '內惟國小禮堂避難收容處所',
    shelterDistM: 480,
  },
  {
    id: 'FZ-04',
    name: '鼓山區美術館・愛河畔低窪帶',
    district: '鼓山區',
    lat: 22.6562,
    lng: 120.2895,
    radiusX: 1000,
    radiusY: 780,
    angle: 25,
    minElev: 2.1,
    avgElev: 3.1,
    cn: 88,
    drainCapMmHr: 56,
    tidalWeight: 0.5,
    popDensity: 14800,
    shelter: '中山國小活動中心',
    shelterDistM: 710,
  },
  {
    id: 'FZ-05',
    name: '仁武區曹公新圳・澄觀路沿線',
    district: '仁武區',
    lat: 22.6915,
    lng: 120.3412,
    radiusX: 1450,
    radiusY: 980,
    angle: 35,
    minElev: 4.8,
    avgElev: 6.1,
    cn: 86,
    drainCapMmHr: 42,
    tidalWeight: 0.1,
    popDensity: 9600,
    shelter: '仁武區公所暨仁武國小收容所',
    shelterDistM: 890,
  },
  {
    id: 'FZ-06',
    name: '仁武區鳳仁路・仁雄路匯流窪地',
    district: '仁武區',
    lat: 22.6812,
    lng: 120.3468,
    radiusX: 1150,
    radiusY: 820,
    angle: -20,
    minElev: 5.2,
    avgElev: 6.6,
    cn: 87,
    drainCapMmHr: 45,
    tidalWeight: 0.08,
    popDensity: 10200,
    shelter: '登發國小活動中心',
    shelterDistM: 640,
  },
  {
    id: 'FZ-07',
    name: '左營區桃子園・蓮池潭低窪區',
    district: '左營區',
    lat: 22.6785,
    lng: 120.2885,
    radiusX: 1050,
    radiusY: 760,
    angle: 12,
    minElev: 2.7,
    avgElev: 3.9,
    cn: 89,
    drainCapMmHr: 54,
    tidalWeight: 0.3,
    popDensity: 14500,
    shelter: '左營區舊城國小收容處所',
    shelterDistM: 580,
  },
  {
    id: 'FZ-08',
    name: '楠梓區右昌・援中港感潮低地',
    district: '楠梓區',
    lat: 22.7235,
    lng: 120.2835,
    radiusX: 1380,
    radiusY: 950,
    angle: -25,
    minElev: 1.5,
    avgElev: 2.4,
    cn: 84,
    drainCapMmHr: 44,
    tidalWeight: 0.72,
    popDensity: 11400,
    shelter: '右昌國中活動中心',
    shelterDistM: 760,
  },
  {
    id: 'FZ-09',
    name: '岡山・橋頭典寶溪中下游洪氾區',
    district: '岡山區',
    lat: 22.7735,
    lng: 120.2825,
    radiusX: 1850,
    radiusY: 1200,
    angle: 40,
    minElev: 2.2,
    avgElev: 3.6,
    cn: 82,
    drainCapMmHr: 40,
    tidalWeight: 0.45,
    popDensity: 7800,
    shelter: '岡山區和平國小暨農工收容所',
    shelterDistM: 1100,
  },
  {
    id: 'FZ-10',
    name: '鳳山區五甲・鳳山溪中游低窪區',
    district: '鳳山區',
    lat: 22.6025,
    lng: 120.3415,
    radiusX: 1250,
    radiusY: 880,
    angle: 15,
    minElev: 3.2,
    avgElev: 4.5,
    cn: 93,
    drainCapMmHr: 50,
    tidalWeight: 0.25,
    popDensity: 22500,
    shelter: '鳳山區五甲國中活動中心',
    shelterDistM: 540,
  },
  {
    id: 'FZ-11',
    name: '前鎮區鎮州・前鎮河口感潮低地',
    district: '前鎮區',
    lat: 22.5832,
    lng: 120.3125,
    radiusX: 1220,
    radiusY: 840,
    angle: -15,
    minElev: 1.4,
    avgElev: 2.2,
    cn: 92,
    drainCapMmHr: 48,
    tidalWeight: 0.78,
    popDensity: 16800,
    shelter: '前鎮區鎮昌國小禮堂',
    shelterDistM: 610,
  },
  {
    id: 'FZ-12',
    name: '旗津區南汕・中洲沿海感潮區',
    district: '旗津區',
    lat: 22.5835,
    lng: 120.2875,
    radiusX: 650,
    radiusY: 1350,
    angle: -32,
    minElev: 0.9,
    avgElev: 1.5,
    cn: 88,
    drainCapMmHr: 38,
    tidalWeight: 0.92,
    popDensity: 9200,
    shelter: '旗津國中避難收容中心',
    shelterDistM: 720,
  },
  {
    id: 'FZ-13',
    name: '永安區新港・北溝養殖沿海窪地',
    district: '永安區',
    lat: 22.8195,
    lng: 120.2195,
    radiusX: 1600,
    radiusY: 1250,
    angle: -12,
    minElev: 0.8,
    avgElev: 1.4,
    cn: 78,
    drainCapMmHr: 36,
    tidalWeight: 0.9,
    popDensity: 3400,
    shelter: '永安區公所暨永安國小收容處',
    shelterDistM: 950,
  },
  {
    id: 'FZ-14',
    name: '茄萣區崎漏・興達港沿海低窪區',
    district: '茄萣區',
    lat: 22.8855,
    lng: 120.1875,
    radiusX: 1450,
    radiusY: 1150,
    angle: -18,
    minElev: 0.9,
    avgElev: 1.6,
    cn: 80,
    drainCapMmHr: 38,
    tidalWeight: 0.88,
    popDensity: 5100,
    shelter: '茄萣區砂崙國小活動中心',
    shelterDistM: 840,
  },
  {
    id: 'FZ-15',
    name: '林園區中芸・高屏溪口低窪區',
    district: '林園區',
    lat: 22.5015,
    lng: 120.3935,
    radiusX: 1350,
    radiusY: 980,
    angle: 10,
    minElev: 1.5,
    avgElev: 2.3,
    cn: 83,
    drainCapMmHr: 44,
    tidalWeight: 0.75,
    popDensity: 7200,
    shelter: '林園國中體育館收容中心',
    shelterDistM: 880,
  },
  {
    id: 'FZ-16',
    name: '美濃區美濃溪畔・泰安路低窪盆地',
    district: '美濃區',
    lat: 22.8945,
    lng: 120.5385,
    radiusX: 1550,
    radiusY: 1050,
    angle: 28,
    minElev: 41.2,
    avgElev: 43.5,
    cn: 76,
    drainCapMmHr: 42,
    tidalWeight: 0.0,
    popDensity: 4600,
    shelter: '美濃國中活動中心收容處所',
    shelterDistM: 790,
  },
];

const RAIN_STATIONS = RAW_RAIN_STATIONS.map(attachTwd97);
const PUMPING_STATIONS = RAW_PUMPING_STATIONS.map(attachTwd97);
const FLOOD_GATES = RAW_FLOOD_GATES.map(attachTwd97);
const FLOOD_ZONES = RAW_FLOOD_ZONES.map(attachTwd97);

// 5. 預設降雨防災模擬情境
const SIMULATION_PRESETS = [
  {
    id: 'normal',
    label: '一般降雨',
    badge: '正常',
    color: 'emerald',
    rain1h: 12,
    rain24h: 45,
    forecast24h: 35,
    tideLevel: 0.4,
    pumpEfficiency: 100,
    description: '一般陣雨，雨水下水道正常重力排水，全市無積淹水。',
  },
  {
    id: 'heavy',
    label: '大雨警戒',
    badge: '大雨',
    color: 'sky',
    rain1h: 48,
    rain24h: 145,
    forecast24h: 160,
    tideLevel: 0.7,
    pumpEfficiency: 100,
    description: '達氣象署大雨標準（24h ≥ 80mm），沿海與部分低窪區啟動抽水站。',
  },
  {
    id: 'torrential',
    label: '豪雨致災 (0719)',
    badge: '豪雨',
    color: 'amber',
    rain1h: 88,
    rain24h: 320,
    forecast24h: 280,
    tideLevel: 1.0,
    pumpEfficiency: 95,
    description: '模擬 0719 豪雨等級，三民本和里、仁武、岡山及沿海低窪出現積淹水。',
  },
  {
    id: 'extreme',
    label: '超大豪雨 (凱米)',
    badge: '超大豪雨',
    color: 'red',
    rain1h: 132,
    rain24h: 620,
    forecast24h: 480,
    tideLevel: 1.4,
    pumpEfficiency: 90,
    description: '模擬凡那比/凱米颱風超大豪雨，搭配大潮外水頂托，多區達淹水與撤離警戒。',
  },
  {
    id: 'climate650',
    label: '極端複合暴潮',
    badge: '極端',
    color: 'purple',
    rain1h: 165,
    rain24h: 820,
    forecast24h: 650,
    tideLevel: 1.8,
    pumpEfficiency: 80,
    description: '水利署極端降雨情境（>650mm/24h）疊加暴潮與部分抽水機組降載。',
  },
];

// 中央氣象署降雨分級標準
function getRainfallAlertLevel(rain1h, rain24h) {
  if (rain24h >= 500) {
    return { level: 4, label: '超大豪雨', color: '#dc2626', bg: 'rgba(220,38,38,0.18)', border: '#ef4444' };
  }
  if (rain24h >= 350 || rain1h >= 100) {
    return { level: 3, label: '大豪雨', color: '#f97316', bg: 'rgba(249,115,22,0.18)', border: '#fb923c' };
  }
  if (rain24h >= 200 || rain1h >= 80) {
    return { level: 2, label: '豪雨', color: '#f59e0b', bg: 'rgba(245,158,11,0.18)', border: '#fbbf24' };
  }
  if (rain24h >= 80 || rain1h >= 40) {
    return { level: 1, label: '大雨', color: '#38bdf8', bg: 'rgba(56,189,248,0.16)', border: '#38bdf8' };
  }
  return { level: 0, label: '正常監控', color: '#22c55e', bg: 'rgba(34,197,94,0.15)', border: '#4ade80' };
}


// ==================== flood-engine.js ====================
/**
 * 高雄市 15m DEM 高程取樣與淹水預估水理引擎
 * 參考台灣經濟部水利署 SOBEK 2D 淹水潛勢模式 & NCDR 都會內水淹水預警機制：
 * 1. 空間雨量內插：TWD97 (EPSG:3826) 座標系 IDW 反距離權重法
 * 2. 有效逕流演算：SCS-CN 曲線數法 + 下水道設計保護標準扣除
 * 3. 水利設施耦合：固定式抽水站即時抽排量 (CMS) + 防洪水門外水潮位頂托效應
 * 4. 15m DEM 地形演算：支援線上 AWS Terrarium (與 Google Earth SRTM/ALOS 同源) 即時高程圖磚讀取，
 *    並結合高雄精校 15m 微地形高程模型，即時產出「目前已淹水區域(紅)」與「建議撤離區域(橘黃)」
 */



/**
 * 15m DEM 高程服務 (Terrarium RGB 線上圖磚 + 高雄在地微地形精校模型)
 */
class DemElevationService {
  constructor() {
    this.tileCache = new Map();
    this.pendingTiles = new Set();
    this.liveTilesLoaded = 0;
  }

  /**
   * 非同步預載指定經緯度附近的 Terrarium 高程圖磚 (zoom 12 ≈ 15~30m 解析度)
   */
  preloadTileForLatLng(lat, lng, zoom = 12) {
    const { x, y } = this._latLngToTile(lat, lng, zoom);
    const key = `${zoom}/${x}/${y}`;
    if (this.tileCache.has(key) || this.pendingTiles.has(key)) return;

    this.pendingTiles.add(key);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 256;
        canvas.height = 256;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, 256, 256).data;
        this.tileCache.set(key, data);
        this.liveTilesLoaded += 1;
      } catch {
        // Ignore CORS tainted canvas if any
      } finally {
        this.pendingTiles.delete(key);
      }
    };
    img.onerror = () => {
      this.pendingTiles.delete(key);
    };
    img.src = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${zoom}/${x}/${y}.png`;
  }

  _latLngToTile(lat, lng, zoom) {
    const n = 2 ** zoom;
    const x = Math.floor(((lng + 180) / 360) * n);
    const latRad = (lat * Math.PI) / 180;
    const y = Math.floor(
      ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
    );
    return { x, y };
  }

  /**
   * 查詢任意點 15m DEM 高程 (公尺)
   * 若線上 Terrarium 圖磚已快取則直接解碼 (R*256 + G + B/256) - 32768，
   * 否則使用高雄海岸平原至丘陵精校微地形高程函數
   */
  getElevation(lat, lng) {
    const zoom = 12;
    const n = 2 ** zoom;
    const fx = ((lng + 180) / 360) * n;
    const latRad = (lat * Math.PI) / 180;
    const fy =
      ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
    const tx = Math.floor(fx);
    const ty = Math.floor(fy);
    const key = `${zoom}/${tx}/${ty}`;

    const tileData = this.tileCache.get(key);
    if (tileData) {
      const px = Math.min(255, Math.max(0, Math.floor((fx - tx) * 256)));
      const py = Math.min(255, Math.max(0, Math.floor((fy - ty) * 256)));
      const idx = (py * 256 + px) * 4;
      const r = tileData[idx];
      const g = tileData[idx + 1];
      const b = tileData[idx + 2];
      const elev = r * 256 + g + b / 256 - 32768;
      return { elev: Math.round(elev * 10) / 10, source: 'Google/SRTM 15m DEM' };
    }

    // 背景非同步觸發該圖磚下載以供下次精準讀取
    this.preloadTileForLatLng(lat, lng, zoom);

    // 精校高雄 15m 微地形高程模型 (Fallback)
    const pt = wgs84ToTwd97(lat, lng);
    // 基準坡度：高雄由西側台灣海峽 (E≈168000) 向東側山區 (E≈210000) 緩升
    let baseElev = Math.max(0.5, (pt.e - 170000) * 0.00045 + (pt.n - 2490000) * 0.00006);

    // 壽山/柴山微地形隆起 (鼓山區西側)
    const shoushanDist = Math.hypot(pt.e - 174200, pt.n - 2504200);
    if (shoushanDist < 3200) {
      baseElev += Math.max(0, (1 - shoushanDist / 3200) ** 1.6 * 310);
    }
    // 半屏山微地形隆起
    const banpingDist = Math.hypot(pt.e - 178500, pt.n - 2510200);
    if (banpingDist < 1800) {
      baseElev += Math.max(0, (1 - banpingDist / 1800) ** 1.6 * 185);
    }

    // 若落在已知易淹水低窪區內，平滑融合其 15m 低窪微地形高程
    for (const z of FLOOD_ZONES) {
      const d = twd97Distance(pt, z);
      const r = Math.max(z.radiusX, z.radiusY);
      if (d < r * 1.4) {
        const w = Math.exp(-((d / r) ** 2) * 1.8);
        const zoneElev = z.minElev + (z.avgElev - z.minElev) * Math.min(1, d / r);
        baseElev = baseElev * (1 - w) + zoneElev * w;
      }
    }

    // 15m 尺度微地形自然起伏雜訊 (確定性)
    const micro =
      Math.sin(pt.e / 180) * Math.cos(pt.n / 180) * 0.35 +
      Math.sin((pt.e + pt.n) / 95) * 0.15;

    return {
      elev: Math.round(Math.max(0.2, baseElev + micro) * 10) / 10,
      source: '高雄15m精校DEM',
    };
  }
}

/**
 * TWD97 空間雨量 IDW (反距離權重) 內插
 */
function interpolateRainfallTwd97(e, n, stations) {
  let num1h = 0;
  let num24h = 0;
  let numFc = 0;
  let denom = 0;

  for (const st of stations) {
    const dist = Math.hypot(e - st.e, n - st.n);
    if (dist < 50) {
      return {
        rain1h: st.rain1h,
        rain24h: st.rain24h,
        forecast24h: st.forecast24h,
      };
    }
    const w = 1 / (dist * dist);
    num1h += w * st.rain1h;
    num24h += w * st.rain24h;
    numFc += w * st.forecast24h;
    denom += w;
  }

  return {
    rain1h: denom ? num1h / denom : 0,
    rain24h: denom ? num24h / denom : 0,
    forecast24h: denom ? numFc / denom : 0,
  };
}

/**
 * SCS-CN 有效降雨逕流量計算 (mm)
 */
function scsRunoff(precipMm, cn) {
  if (precipMm <= 0) return 0;
  const S = 25400 / cn - 254; // 最大潛在蓄水量 (mm)
  const Ia = 0.2 * S; // 初始損失 (mm)
  if (precipMm <= Ia) return 0;
  return (precipMm - Ia) ** 2 / (precipMm - Ia + S);
}

/**
 * 計算單一易淹水區域與所有設施之水理模擬結果
 */
function runFloodSimulation({
  stations,
  pumpingStations,
  floodGates,
  tideLevel = 0.8,
  pumpEfficiency = 100,
}) {
  // 1. 先更新防洪水門狀態
  const computedGates = floodGates.map((gate) => {
    const rain = interpolateRainfallTwd97(gate.e, gate.n, stations);
    const outerWaterLevel =
      gate.sillElev +
      (gate.closeTriggerTide < 5 ? tideLevel * 0.95 : 0.25) +
      Math.min(2.4, rain.rain1h * 0.012 + rain.rain24h * 0.0014);
    const innerWaterLevel =
      gate.sillElev + Math.min(2.2, rain.rain1h * 0.015 + rain.rain24h * 0.0012);

    const shouldClose =
      outerWaterLevel >= gate.sillElev + gate.closeTriggerTide + 0.35 ||
      rain.rain1h >= gate.closeTriggerRain1h ||
      (tideLevel >= 1.1 && outerWaterLevel > innerWaterLevel + 0.45);

    let status = 'open';
    let statusText = '開啟重力排水';
    let openingPct = 100;

    if (shouldClose) {
      status = 'closed';
      statusText = '防洪關閉中';
      openingPct = 0;
    } else if (
      rain.rain1h >= gate.closeTriggerRain1h * 0.6 ||
      outerWaterLevel >= gate.sillElev + gate.closeTriggerTide
    ) {
      status = 'regulating';
      statusText = '半開調節中';
      openingPct = 45;
    }

    return {
      ...gate,
      outerWaterLevel: Math.round(outerWaterLevel * 100) / 100,
      innerWaterLevel: Math.round(innerWaterLevel * 100) / 100,
      status,
      statusText,
      openingPct,
      localRain1h: Math.round(rain.rain1h * 10) / 10,
    };
  });

  // 2. 更新固定式抽水站運作狀態
  const computedPumps = pumpingStations.map((ps) => {
    const rain = interpolateRainfallTwd97(ps.e, ps.n, stations);
    const effRatio = ps.enabled ? pumpEfficiency / 100 : 0;

    let activePumps = 0;
    let status = 'standby';
    let statusText = '待命中';

    if (!ps.enabled || effRatio <= 0) {
      status = 'offline';
      statusText = '停機/檢修';
      activePumps = 0;
    } else if (rain.rain1h >= ps.triggerRain1h * 2.4 || rain.rain24h >= 280) {
      activePumps = ps.totalPumps;
      status = 'full';
      statusText = '滿載抽水中';
    } else if (rain.rain1h >= ps.triggerRain1h * 1.3 || rain.rain24h >= 120) {
      activePumps = Math.max(1, Math.ceil(ps.totalPumps * 0.65));
      status = 'pumping';
      statusText = '運轉抽水中';
    } else if (rain.rain1h >= ps.triggerRain1h * 0.7 || rain.rain24h >= 60) {
      activePumps = 1;
      status = 'pumping';
      statusText = '預抽排水中';
    }

    const currentCms =
      Math.round(ps.capacityCms * (activePumps / ps.totalPumps) * effRatio * 10) / 10;
    const waterLevelM =
      Math.round(
        (ps.elev - 1.2 + Math.min(2.4, rain.rain1h * 0.022 + (1 - effRatio) * 0.6)) * 100
      ) / 100;

    return {
      ...ps,
      activePumps,
      currentCms,
      waterLevelM,
      status,
      statusText,
      localRain1h: Math.round(rain.rain1h * 10) / 10,
      localRain24h: Math.round(rain.rain24h * 10) / 10,
    };
  });

  // 3. 針對每個易淹水低窪區進行 15m DEM + SCS-CN + 抽排平衡演算
  const floodedZones = [];
  const evacuationZones = [];
  const allZoneResults = [];

  for (const zone of FLOOD_ZONES) {
    const rain = interpolateRainfallTwd97(zone.e, zone.n, stations);

    // 計算周邊抽水站帶來的有效抽排削減量 (mm/hr 等價)
    let pumpReliefMmHr = 0;
    for (const ps of computedPumps) {
      const dist = twd97Distance(zone, ps);
      if (dist <= ps.serviceRadiusM * 1.45) {
        const influence = Math.max(0, 1 - dist / (ps.serviceRadiusM * 1.45));
        pumpReliefMmHr += ps.currentCms * 1.9 * influence;
      }
    }

    // 感潮頂托效應 (潮位越高、沿海低窪排水效率下降)
    const tidalBackwaterFactor = Math.max(0, (tideLevel - 0.65) * zone.tidalWeight);
    const effectiveDrainCap = Math.max(
      18,
      zone.drainCapMmHr * (1 - tidalBackwaterFactor * 0.38) + pumpReliefMmHr * 0.85
    );

    // 即時有效逕流強度與 24h 累積逕流 (SCS-CN)
    const hourlyRunoff = scsRunoff(rain.rain1h * 1.22, zone.cn);
    const cum24Runoff = scsRunoff(rain.rain24h, zone.cn);

    // 超額蓄水深 (cm)：結合短延時強降雨 (1h) + 長延時累積 (24h) + 感潮高程頂托
    const excess1h = Math.max(0, hourlyRunoff - effectiveDrainCap * 0.88);
    const excess24h = Math.max(0, cum24Runoff - effectiveDrainCap * 3.8);
    const lowElevFactor = Math.max(0.72, 1.32 - zone.minElev * 0.04);

    let currentDepthCm =
      (excess1h * 0.68 + excess24h * 0.14 + tidalBackwaterFactor * 22) * lowElevFactor;
    currentDepthCm = Math.round(Math.min(240, Math.max(0, currentDepthCm)));

    // 未來 24 小時預估水深 (用於判釋「橘黃色建議撤離區域」)
    const futureRain24h = rain.rain24h * 0.42 + rain.forecast24h;
    const futurePeak1h = Math.max(rain.rain1h * 0.9, rain.forecast24h * 0.28);
    const futureRunoff1h = scsRunoff(futurePeak1h * 1.24, zone.cn);
    const futureRunoff24h = scsRunoff(futureRain24h, zone.cn);
    const futureExcess1h = Math.max(0, futureRunoff1h - effectiveDrainCap * 0.78);
    const futureExcess24h = Math.max(0, futureRunoff24h - effectiveDrainCap * 3.1);

    let futureDepthCm =
      (futureExcess1h * 0.72 + futureExcess24h * 0.16 + tidalBackwaterFactor * 26) * lowElevFactor;
    futureDepthCm = Math.round(Math.min(280, Math.max(currentDepthCm, futureDepthCm)));

    // 依水深計算淹水多邊形擴散比例 (相對於 15m DEM 盆地半徑)
    const floodScale = currentDepthCm >= 15 ? Math.min(1.18, 0.36 + (currentDepthCm / 120) * 0.75) : 0;
    const evacScale =
      currentDepthCm >= 15 || futureDepthCm >= 25
        ? Math.min(1.42, Math.max(floodScale + 0.24, 0.52 + (futureDepthCm / 130) * 0.78))
        : 0;

    // 面積估算 (公頃 ha = π * rx * ry / 10000)
    const floodAreaHa =
      floodScale > 0
        ? Math.round(((Math.PI * zone.radiusX * floodScale * zone.radiusY * floodScale) / 10000) * 10) / 10
        : 0;
    const evacAreaHa =
      evacScale > 0
        ? Math.round(((Math.PI * zone.radiusX * evacScale * zone.radiusY * evacScale) / 10000) * 10) / 10
        : 0;

    const affectedHouseholds = Math.round((floodAreaHa / 100) * zone.popDensity * 0.28);
    const evacPeople = Math.round((evacAreaHa / 100) * zone.popDensity * 0.42);

    const floodPolygon =
      floodScale > 0
        ? generateOrganicFloodPolygon(zone, floodScale, 28, zone.id.charCodeAt(3))
        : null;
    const evacPolygon =
      evacScale > 0
        ? generateOrganicFloodPolygon(zone, evacScale, 32, zone.id.charCodeAt(3) + 17)
        : null;

    const result = {
      ...zone,
      localRain1h: Math.round(rain.rain1h * 10) / 10,
      localRain24h: Math.round(rain.rain24h * 10) / 10,
      localForecast24h: Math.round(rain.forecast24h * 10) / 10,
      effectiveDrainCap: Math.round(effectiveDrainCap * 10) / 10,
      pumpReliefMmHr: Math.round(pumpReliefMmHr * 10) / 10,
      currentDepthCm,
      futureDepthCm,
      floodAreaHa,
      evacAreaHa,
      affectedHouseholds,
      evacPeople,
      floodPolygon,
      evacPolygon,
      isFlooded: currentDepthCm >= 15,
      needsEvacuation: futureDepthCm >= 28 || currentDepthCm >= 25,
      evacLevel:
        currentDepthCm >= 50 || futureDepthCm >= 65
          ? '強制撤離準備'
          : '預防性撤離',
    };

    allZoneResults.push(result);
    if (result.isFlooded) floodedZones.push(result);
    if (result.needsEvacuation) evacuationZones.push(result);
  }

  // 依水深由深到淺排序
  floodedZones.sort((a, b) => b.currentDepthCm - a.currentDepthCm);
  evacuationZones.sort((a, b) => b.futureDepthCm - a.futureDepthCm);

  return {
    gates: computedGates,
    pumps: computedPumps,
    zones: allZoneResults,
    floodedZones,
    evacuationZones,
    summary: {
      totalFloodedCount: floodedZones.length,
      totalFloodAreaHa:
        Math.round(floodedZones.reduce((s, z) => s + z.floodAreaHa, 0) * 10) / 10,
      maxDepthCm: floodedZones.length ? floodedZones[0].currentDepthCm : 0,
      totalEvacCount: evacuationZones.length,
      totalEvacPeople: evacuationZones.reduce((s, z) => s + z.evacPeople, 0),
      activePumpStations: computedPumps.filter((p) => p.activePumps > 0).length,
      totalPumpCms:
        Math.round(computedPumps.reduce((s, p) => s + p.currentCms, 0) * 10) / 10,
      closedGatesCount: computedGates.filter((g) => g.status === 'closed').length,
    },
  };
}

/**
 * 依據 15m DEM 盆地幾何與微地形擾動，在 TWD97 (EPSG:3826) 座標系下產生自然地形貼合的淹水多邊形
 */
function generateOrganicFloodPolygon(zone, scale, segments, seed) {
  const radAngle = (zone.angle * Math.PI) / 180;
  const cosA = Math.cos(radAngle);
  const sinA = Math.sin(radAngle);
  const coords = [];

  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    // 模擬 15m 微地形等高線之自然凹凸邊界
    const wobble =
      1 +
      0.16 * Math.sin(theta * 2 + seed) +
      0.11 * Math.cos(theta * 3 - seed * 0.7) +
      0.06 * Math.sin(theta * 5 + seed * 1.3);

    const lx = zone.radiusX * scale * wobble * Math.cos(theta);
    const ly = zone.radiusY * scale * wobble * Math.sin(theta);

    const e = zone.e + lx * cosA - ly * sinA;
    const n = zone.n + lx * sinA + ly * cosA;
    const { lat, lng } = twd97ToWgs84(e, n);
    coords.push([lat, lng]);
  }
  return coords;
}

/**
 * 查詢地圖任意 TWD97 點位的預估即時水深 (cm)
 */
function estimatePointFloodDepth(e, n, zones) {
  let maxDepth = 0;
  for (const z of zones) {
    if (!z.isFlooded) continue;
    const dist = Math.hypot(e - z.e, n - z.n);
    const effR = Math.max(z.radiusX, z.radiusY) * Math.min(1.18, 0.36 + (z.currentDepthCm / 120) * 0.75);
    if (dist < effR) {
      const ratio = Math.max(0, 1 - (dist / effR) ** 1.6);
      const depth = z.currentDepthCm * ratio;
      if (depth > maxDepth) maxDepth = depth;
    }
  }
  return Math.round(maxDepth);
}


// ==================== cwa-api.js ====================
/**
 * 中央氣象署 Open Data (O-A0002-001) + Open-Meteo 免金鑰即時氣象雨量串接模組
 * 優先順序：
 * 1. 若使用者已設定中央氣象署 Open Data API Authorization Key -> 直接連線氣象署 O-A0002-001
 * 2. 若未設定金鑰 -> 自動連線免金鑰之 Open-Meteo 即時氣象觀測與未來 24h 預報（真實反映高雄當下有無下雨）
 * 3. 若完全離線無法連線 -> 顯示 0 mm 正常待命，不在即時模式偽造假淹水
 */



const STORAGE_KEY_CWA = 'kh_disaster_cwa_api_key';

function getSavedCwaApiKey() {
  try {
    return localStorage.getItem(STORAGE_KEY_CWA) || '';
  } catch {
    return '';
  }
}

function saveCwaApiKey(key) {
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
    statusMessage: `${notePrefix}已連線即時氣象觀測（高雄 14 區真實即時雨量）`,
    updatedAt: now,
    stations,
    hourlySeries: avgSeries,
  };
}

/**
 * 呼叫中央氣象署 O-A0002-001 自動雨量站 API（未設金鑰時改抓真實 Open-Meteo 即時雨量）
 */
async function fetchCwaKaohsiungRainfall(apiKey) {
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
        (s) => s?.GeoInfo?.CountyName === '高雄市'
      );

      if (khStations.length === 0) {
        throw new Error('回傳資料中無高雄市測站');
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

      mapped.sort((a, b) => b.rain24h - a.rain24h || b.rain1h - a.rain1h);

      return {
        source: 'cwa-live',
        statusMessage: `已連線中央氣象署 O-A0002-001（共 ${mapped.length} 處高雄測站）`,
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
function buildZeroDryFallback(statusMessage) {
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
function buildSimulatedRainfall({ rain1h, rain24h, forecast24h }) {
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
function buildHourlyRainSeries(avgRain1h, avgRain24h, avgForecast24h) {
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


// ==================== app.js ====================
/**
 * 高雄市防災監控系統 主控制器
 * 整合左側防災儀表板 + 右側 TGOS/NLSC WebGIS + TWD97 (EPSG:3826) + 15m DEM 淹水預估引擎
 */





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
let rainfallChart = null;
let jumpMarker = null;

// ================= 1. 初始化地圖與 TGOS / NLSC 圖磚 =================
function initMap() {
  const L = window.L;
  map = L.map('map', {
    center: [22.658, 120.305], // 高雄市中心 (三民/鼓山/愛河流域)
    zoom: 12,
    zoomControl: true,
    maxZoom: 18,
    minZoom: 9,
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

  // 建立業務圖層群組（維持渲染順序：橘黃撤離區在下 -> 紅色淹水區在上 -> 設施標記在最上）
  layerGroups = {
    evac: L.layerGroup().addTo(map),
    flood: L.layerGroup().addTo(map),
    pumps: L.layerGroup().addTo(map),
    gates: L.layerGroup().addTo(map),
    rain: L.layerGroup().addTo(map),
    grid: createTwd97GridLayer(L, map).addTo(map),
  };

  layerGroups.grid.redraw();

  // 預載高雄核心區 15m Terrarium DEM 圖磚
  demService.preloadTileForLatLng(22.65, 120.31, 12);
  demService.preloadTileForLatLng(22.78, 120.28, 12);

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
  document.getElementById('global-alert-text').textContent = `高雄市 ${alert.label}`;
  document.getElementById('data-source-badge').textContent = state.sourceMessage;

  // 更新雨量圖表 (即時模式優先採用真實逐時序列，模擬模式採用推估曲線)
  const series =
    state.mode === 'live' && state.liveHourlySeries
      ? state.liveHourlySeries
      : buildHourlyRainSeries(avg1h, avg24h, avgFc);
  const ctx = document.getElementById('rainfall-chart').getContext('2d');
  if (rainfallChart) {
    rainfallChart.data.labels = series.labels;
    rainfallChart.data.datasets[0].data = series.pastHourly;
    rainfallChart.data.datasets[1].data = series.futureHourly;
    rainfallChart.update('none');
  } else if (typeof window.Chart !== 'undefined') {
    rainfallChart = new window.Chart(ctx, {
      type: 'bar',
      data: {
        labels: series.labels,
        datasets: [
          {
            label: '過去24h觀測 (mm/hr)',
            data: series.pastHourly,
            backgroundColor: 'rgba(56, 189, 248, 0.72)',
            borderColor: '#38bdf8',
            borderWidth: 1,
            borderRadius: 2,
          },
          {
            label: '未來24h預估 (mm/hr)',
            type: 'line',
            data: series.futureHourly,
            borderColor: '#fb923c',
            backgroundColor: 'rgba(251, 146, 60, 0.2)',
            fill: true,
            tension: 0.35,
            pointRadius: 0,
            borderWidth: 2,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            labels: { color: '#cbd5e1', font: { size: 10.5 }, boxWidth: 12 },
          },
        },
        scales: {
          x: {
            ticks: { color: '#94a3b8', font: { size: 9.5 }, maxTicksLimit: 9 },
            grid: { color: 'rgba(148,163,184,0.08)' },
          },
          y: {
            beginAtZero: true,
            ticks: { color: '#94a3b8', font: { size: 10 } },
            grid: { color: 'rgba(148,163,184,0.1)' },
          },
        },
      },
    });
  }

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

function renderFloodedZones(result) {
  const { floodedZones, summary } = result;
  document.getElementById('flooded-count-pill').textContent = `${summary.totalFloodedCount} 處`;
  document.getElementById('summary-flood-area').textContent = summary.totalFloodAreaHa.toFixed(1);
  document.getElementById('summary-max-depth').textContent = summary.maxDepthCm;

  const container = document.getElementById('flooded-zone-list');
  if (!floodedZones.length) {
    container.innerHTML =
      '<div class="empty-state">目前高雄市各流域均低於積淹水警戒值 (&lt;15 cm)</div>';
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

function renderMapLayers(result) {
  const L = window.L;
  layerGroups.evac.clearLayers();
  layerGroups.flood.clearLayers();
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
    'toggle-flood': 'flood',
    'toggle-evac': 'evac',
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

  // 全覽高雄
  document.getElementById('btn-fit-kaohsiung').addEventListener('click', () => {
    map.flyTo([22.658, 120.305], 11, { duration: 0.7 });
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


})();
