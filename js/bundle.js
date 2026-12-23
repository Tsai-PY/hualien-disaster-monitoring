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
 * 建立 Leaflet TWD97 (EPSG:3826) 公里格網圖層 (僅繪製格網線於花蓮縣界內，不顯示多餘文字標籤)
 */
function createTwd97GridLayer(L, map, clipBounds = null) {
  const gridGroup = L.layerGroup();

  // 建立位於縣界反遮罩 (zIndex 350) 之下的格網 Pane，讓格網線僅呈現在花蓮縣內
  let gridPane = map.getPane('twd97GridPane');
  if (!gridPane) {
    gridPane = map.createPane('twd97GridPane');
    gridPane.style.zIndex = '320';
    gridPane.style.pointerEvents = 'none';
  }

  function redraw() {
    gridGroup.clearLayers();
    if (!map.hasLayer(gridGroup)) return;

    const mapBounds = map.getBounds();
    const south = clipBounds ? Math.max(mapBounds.getSouth(), clipBounds[0][0]) : mapBounds.getSouth();
    const west = clipBounds ? Math.max(mapBounds.getWest(), clipBounds[0][1]) : mapBounds.getWest();
    const north = clipBounds ? Math.min(mapBounds.getNorth(), clipBounds[1][0]) : mapBounds.getNorth();
    const east = clipBounds ? Math.min(mapBounds.getEast(), clipBounds[1][1]) : mapBounds.getEast();
    if (south >= north || west >= east) return;

    const zoom = map.getZoom();
    // 依據縮放層級決定格網間距 (公尺)
    let step = 10000; // 10km
    if (zoom >= 14) step = 1000; // 1km
    else if (zoom >= 12) step = 2000; // 2km
    else if (zoom >= 10) step = 5000; // 5km

    const sw = wgs84ToTwd97(south, west);
    const ne = wgs84ToTwd97(north, east);

    const startE = Math.floor(sw.e / step) * step;
    const endE = Math.ceil(ne.e / step) * step;
    const startN = Math.floor(sw.n / step) * step;
    const endN = Math.ceil(ne.n / step) * step;

    // 避免過度密集
    if ((endE - startE) / step > 40 || (endN - startN) / step > 40) return;

    const lineStyle = {
      pane: 'twd97GridPane',
      color: '#38bdf8',
      weight: 0.75,
      opacity: 0.28,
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
    }
  }

  map.on('moveend zoomend', redraw);
  gridGroup.redraw = redraw;
  return gridGroup;
}


// ==================== hualien-boundary.js ====================
/**
 * 花蓮縣官方行政區界線多邊形 (WGS84 [lat, lng])
 * 用於地圖縣界遮罩 (僅顯示花蓮縣底圖) 與視角範圍鎖定
 */

const HUALIEN_BOUNDARY_RINGS = [[[23.296721,121.02807],[23.328613,121.039078],[23.360505,120.986692],[23.41306,121.026172],[23.434621,121.014404],[23.450343,121.046671],[23.472802,121.039078],[23.517271,121.072105],[23.515025,121.13512],[23.585098,121.157138],[23.598125,121.209524],[23.622381,121.22319],[23.709523,121.240273],[23.747704,121.232681],[23.767917,121.206108],[23.906716,121.274438],[23.9705,121.274438],[23.98712,121.260772],[24.058541,121.288484],[24.079204,121.317334],[24.114689,121.326824],[24.134453,121.285067],[24.177126,121.292659],[24.198687,121.339352],[24.223842,121.342388],[24.264268,121.384525],[24.284482,121.386044],[24.321764,121.433116],[24.364886,121.450578],[24.343774,121.490437],[24.334341,121.549657],[24.31323,121.601664],[24.328951,121.59521],[24.338384,121.632412],[24.367132,121.623681],[24.328053,121.706816],[24.314128,121.772869],[24.250344,121.73263],[24.195094,121.663161],[24.127266,121.657846],[24.083695,121.617607],[24.057193,121.617228],[24.010478,121.646458],[23.955228,121.605839],[23.936362,121.610774],[23.862246,121.597488],[23.801606,121.572433],[23.742314,121.5656],[23.718058,121.550416],[23.574767,121.524602],[23.553206,121.510936],[23.490769,121.509038],[23.491668,121.509038],[23.491668,121.511316],[23.490769,121.511316],[23.490769,121.512075],[23.434621,121.495752],[23.437765,121.443745],[23.38566,121.39933],[23.359158,121.422487],[23.300764,121.377692],[23.18128,121.335176],[23.161965,121.318093],[23.126928,121.32151],[23.097282,121.27254],[23.126928,121.255457],[23.146243,121.211422],[23.201044,121.190544],[23.201044,121.140435],[23.220359,121.129806],[23.232936,121.078178],[23.299865,121.039078],[23.296721,121.02807]]];

const HUALIEN_BOUNDS = [
  [23.09728, 120.98669],
  [24.36713, 121.77287],
];

const HUALIEN_MAX_BOUNDS = [
  [22.97728, 120.80669],
  [24.48713, 121.95287],
];


// ==================== hualien-rivers.js ====================
/**
 * 花蓮縣主要河川及相關水系向量圖層 (WGS84 [lat, lng])
 * 涵蓋經濟部水利署第九河川分署中央管河川、花蓮縣管河川及市區主要防洪排水水系
 */

const HUALIEN_RIVERS = [
  // ==================== 中央管河川（幹線） ====================
  {
    id: 'RV-01',
    name: '和平溪',
    system: '和平溪水系',
    category: '中央管河川',
    tier: 'major',
    lengthKm: 50.7,
    towns: '秀林鄉（花蓮宜蘭交界）',
    hazardNote: '山區強降雨易引發高含砂洪流與橋梁沖刷',
    coords: [
      [24.338, 121.520],
      [24.332, 121.575],
      [24.324, 121.628],
      [24.318, 121.682],
      [24.311, 121.725],
      [24.306, 121.758],
    ],
  },
  {
    id: 'RV-02',
    name: '花蓮溪',
    system: '花蓮溪水系（主幹）',
    category: '中央管河川',
    tier: 'major',
    lengthKm: 57.3,
    towns: '光復鄉、鳳林鎮、壽豐鄉、吉安鄉',
    hazardNote: '中下游縱谷匯流木瓜、壽豐、萬里、馬太鞍四支流，出海口受太平洋潮位頂托',
    coords: [
      [23.672, 121.452],
      [23.715, 121.468],
      [23.758, 121.488],
      [23.802, 121.508],
      [23.848, 121.528],
      [23.888, 121.548],
      [23.918, 121.578],
      [23.932, 121.604],
    ],
  },
  {
    id: 'RV-03',
    name: '秀姑巒溪',
    system: '秀姑巒溪水系（主幹）',
    category: '中央管河川',
    tier: 'major',
    lengthKm: 81.2,
    towns: '富里鄉、玉里鎮、瑞穗鄉、豐濱鄉',
    hazardNote: '東部最大水系，玉里至瑞穗縱谷段易受支流洪峰疊加溢淹，下游經奇美切穿海岸山脈出海',
    coords: [
      [23.135, 121.235],
      [23.185, 121.258],
      [23.245, 121.285],
      [23.298, 121.308],
      [23.338, 121.326],
      [23.392, 121.348],
      [23.448, 121.368],
      [23.495, 121.392],
      [23.492, 121.425],
      [23.485, 121.462],
      [23.472, 121.498],
      [23.465, 121.508],
    ],
  },

  // ==================== 中央管河川（主要支流） ====================
  {
    id: 'RV-04',
    name: '木瓜溪',
    system: '花蓮溪水系',
    category: '中央管支流',
    tier: 'tributary',
    lengthKm: 42.2,
    towns: '秀林鄉、吉安鄉、壽豐鄉',
    hazardNote: '上游銅門坡陡流急，仁壽與初英段須防範暴雨洪峰',
    coords: [
      [24.002, 121.395],
      [23.982, 121.445],
      [23.965, 121.488],
      [23.945, 121.525],
      [23.928, 121.558],
      [23.918, 121.578],
    ],
  },
  {
    id: 'RV-05',
    name: '壽豐溪',
    system: '花蓮溪水系',
    category: '中央管支流',
    tier: 'tributary',
    lengthKm: 37.5,
    towns: '萬榮鄉、壽豐鄉',
    hazardNote: '舊稱知亞干溪，溪口與平林段豪雨時河道水位上升迅速',
    coords: [
      [23.858, 121.362],
      [23.842, 121.418],
      [23.838, 121.465],
      [23.842, 121.502],
      [23.848, 121.528],
    ],
  },
  {
    id: 'RV-06',
    name: '萬里溪',
    system: '花蓮溪水系',
    category: '中央管支流',
    tier: 'tributary',
    lengthKm: 53.0,
    towns: '萬榮鄉、鳳林鎮',
    hazardNote: '明利與長橋沖積扇低地易受高濁度洪水威脅',
    coords: [
      [23.768, 121.325],
      [23.748, 121.375],
      [23.732, 121.425],
      [23.725, 121.458],
      [23.715, 121.468],
    ],
  },
  {
    id: 'RV-07',
    name: '馬太鞍溪',
    system: '花蓮溪水系',
    category: '中央管支流',
    tier: 'tributary',
    lengthKm: 31.8,
    towns: '萬榮鄉、光復鄉',
    hazardNote: '光復大馬與馬太鞍濕地沖積扇低窪區為重點防洪警戒段',
    coords: [
      [23.692, 121.318],
      [23.678, 121.368],
      [23.674, 121.415],
      [23.672, 121.452],
    ],
  },
  {
    id: 'RV-08',
    name: '拉庫拉庫溪',
    system: '秀姑巒溪水系',
    category: '中央管支流',
    tier: 'tributary',
    lengthKm: 54.0,
    towns: '卓溪鄉、玉里鎮',
    hazardNote: '又稱樂樂溪，為秀姑巒溪最大支流，南安與卓樂段豪雨流量龐大',
    coords: [
      [23.345, 121.115],
      [23.332, 121.168],
      [23.318, 121.225],
      [23.315, 121.275],
      [23.325, 121.318],
    ],
  },
  {
    id: 'RV-09',
    name: '紅葉溪',
    system: '秀姑巒溪水系',
    category: '中央管支流',
    tier: 'tributary',
    lengthKm: 19.6,
    towns: '萬榮鄉、瑞穗鄉',
    hazardNote: '瑞美及瑞穗市區匯流口為短延時強降雨易淹水點',
    coords: [
      [23.515, 121.298],
      [23.504, 121.342],
      [23.495, 121.378],
      [23.495, 121.392],
    ],
  },
  {
    id: 'RV-10',
    name: '富源溪',
    system: '秀姑巒溪水系',
    category: '中央管支流',
    tier: 'tributary',
    lengthKm: 28.4,
    towns: '萬榮鄉、瑞穗鄉',
    hazardNote: '又稱白川，瑞北至富源段須防範山區豪雨暴漲',
    coords: [
      [23.605, 121.315],
      [23.582, 121.355],
      [23.555, 121.375],
      [23.518, 121.388],
      [23.495, 121.392],
    ],
  },
  {
    id: 'RV-11',
    name: '豐坪溪',
    system: '秀姑巒溪水系',
    category: '中央管支流',
    tier: 'tributary',
    lengthKm: 37.2,
    towns: '卓溪鄉、玉里鎮',
    hazardNote: '立山至玉里三民匯流口河床寬闊，豪雨期間水位變化快',
    coords: [
      [23.458, 121.238],
      [23.442, 121.288],
      [23.428, 121.335],
      [23.418, 121.358],
    ],
  },
  {
    id: 'RV-12',
    name: '鱉溪',
    system: '秀姑巒溪水系',
    category: '中央管支流',
    tier: 'tributary',
    lengthKm: 18.5,
    towns: '富里鄉',
    hazardNote: '羅山至明里農聚落低窪區為富里鄉重點防汛水系',
    coords: [
      [23.168, 121.325],
      [23.185, 121.292],
      [23.204, 121.268],
      [23.212, 121.262],
    ],
  },

  // ==================== 縣管河川與市區重點防洪排水水系 ====================
  {
    id: 'RV-13',
    name: '立霧溪',
    system: '立霧溪水系（獨立出海）',
    category: '縣管河川',
    tier: 'county',
    lengthKm: 55.0,
    towns: '秀林鄉、新城鄉',
    hazardNote: '流經太魯閣峽谷，上游堰塞或豪雨極易造成下游崇德段洪峰驟升',
    coords: [
      [24.185, 121.455],
      [24.182, 121.495],
      [24.172, 121.545],
      [24.162, 121.588],
      [24.155, 121.622],
      [24.142, 121.652],
    ],
  },
  {
    id: 'RV-14',
    name: '三棧溪',
    system: '三棧溪水系（獨立出海）',
    category: '縣管河川',
    tier: 'county',
    lengthKm: 24.5,
    towns: '秀林鄉、新城鄉',
    hazardNote: '三棧聚落至新城康樂出海口，颱風期須防溪水暴漲',
    coords: [
      [24.115, 121.535],
      [24.102, 121.575],
      [24.095, 121.615],
      [24.092, 121.642],
    ],
  },
  {
    id: 'RV-15',
    name: '美崙溪',
    system: '美崙溪水系（獨立出海）',
    category: '縣管河川',
    tier: 'county',
    lengthKm: 16.5,
    towns: '秀林鄉、花蓮市',
    hazardNote: '貫穿花蓮市區核心防洪河川，沿線配置萬壽、國盛、國強抽水站與美崙溪口水門',
    coords: [
      [24.018, 121.545],
      [24.002, 121.575],
      [23.994, 121.594],
      [23.988, 121.606],
      [23.985, 121.614],
      [23.981, 121.618],
    ],
  },
  {
    id: 'RV-16',
    name: '吉安溪 (七腳川溪)',
    system: '吉安溪水系（獨立出海）',
    category: '縣管河川',
    tier: 'county',
    lengthKm: 11.4,
    towns: '吉安鄉、花蓮市',
    hazardNote: '流經慶豐、仁里、東昌榮光社區，下游銜接南濱與化仁防潮系統',
    coords: [
      [23.982, 121.535],
      [23.974, 121.562],
      [23.965, 121.584],
      [23.960, 121.598],
      [23.957, 121.608],
    ],
  },
  {
    id: 'RV-17',
    name: '三仙溪',
    system: '北濱區域排水水系',
    category: '市區重點水系',
    tier: 'county',
    lengthKm: 4.8,
    towns: '花蓮市（美崙／北濱）',
    hazardNote: '感潮區段逢漲潮與短延時強降雨須啟動三仙溪抽水站',
    coords: [
      [24.006, 121.604],
      [24.001, 121.615],
      [23.997, 121.625],
    ],
  },
  {
    id: 'RV-18',
    name: '須美基溪',
    system: '新城北埔排水水系',
    category: '市區重點水系',
    tier: 'county',
    lengthKm: 6.2,
    towns: '新城鄉（北埔／七星潭）',
    hazardNote: '北埔低窪區主要排水幹線，豪雨期易受下游出水口頂托',
    coords: [
      [24.032, 121.585],
      [24.026, 121.604],
      [24.022, 121.622],
    ],
  },
  {
    id: 'RV-19',
    name: '鳳林溪',
    system: '花蓮溪水系',
    category: '縣管支流',
    tier: 'county',
    lengthKm: 14.2,
    towns: '鳳林鎮',
    hazardNote: '貫穿鳳林市區與鳳信、北林，配置北林防洪水門調節',
    coords: [
      [23.752, 121.415],
      [23.748, 121.445],
      [23.755, 121.468],
      [23.758, 121.488],
    ],
  },
  {
    id: 'RV-20',
    name: '豐濱溪',
    system: '海岸山脈獨立水系',
    category: '縣管河川',
    tier: 'county',
    lengthKm: 13.8,
    towns: '豐濱鄉',
    hazardNote: '海岸山脈東側獨立出海河川，颱風迎風面短時降雨量極高',
    coords: [
      [23.628, 121.472],
      [23.612, 121.495],
      [23.600, 121.515],
      [23.595, 121.524],
    ],
  },
];


// ==================== kaohsiung-data.js ====================
/**
 * 花蓮縣防災監控系統核心地理資料集
 * 包含：
 * 1. 中央氣象署花蓮縣雨量測站 (含真實站號與經緯度，自動轉換 TWD97 EPSG:3826)
 * 2. 花蓮縣政府與第九河川分署固定式抽水站 (12座主要站點)
 * 3. 花蓮縣主要河川與沿海防洪水門 (10座主要閘門)
 * 4. 花蓮縣易淹水低窪潛勢區 (14處，參考水利署 SOBEK 淹水潛勢圖與歷史災點)
 * 5. 預設降雨防災模擬情境
 */


function attachTwd97(item) {
  const twd97 = wgs84ToTwd97(item.lat, item.lng);
  return { ...item, e: twd97.e, n: twd97.n };
}

// 1. 花蓮縣主要雨量觀測站 (對接 CWA O-A0002-001，CountyName === '花蓮縣')
const RAW_RAIN_STATIONS = [
  { id: '466990', name: '花蓮(市區)', district: '花蓮市', lat: 23.9751, lng: 121.6133, elev: 16.0, baseFactor: 1.08 },
  { id: 'C0T870', name: '吉安', district: '吉安鄉', lat: 23.9628, lng: 121.5635, elev: 28.5, baseFactor: 1.14 },
  { id: 'C0T9G0', name: '新城', district: '新城鄉', lat: 24.0278, lng: 121.6012, elev: 18.2, baseFactor: 1.10 },
  { id: 'C0T820', name: '太魯閣', district: '秀林鄉', lat: 24.1585, lng: 121.6215, elev: 65.0, baseFactor: 1.28 },
  { id: 'C0T9H0', name: '鯉魚潭(壽豐)', district: '壽豐鄉', lat: 23.9242, lng: 121.5112, elev: 142.0, baseFactor: 1.18 },
  { id: 'C0T9M0', name: '豐濱', district: '豐濱鄉', lat: 23.5978, lng: 121.5185, elev: 24.0, baseFactor: 1.05 },
  { id: 'C0T9F0', name: '鳳林', district: '鳳林鎮', lat: 23.7458, lng: 121.4485, elev: 118.0, baseFactor: 1.15 },
  { id: 'C0T9E0', name: '光復', district: '光復鄉', lat: 23.6665, lng: 121.4228, elev: 125.0, baseFactor: 1.22 },
  { id: 'C0T9I0', name: '瑞穗', district: '瑞穗鄉', lat: 23.4975, lng: 121.3768, elev: 115.0, baseFactor: 1.16 },
  { id: 'C0T9D0', name: '玉里', district: '玉里鎮', lat: 23.3365, lng: 121.3162, elev: 138.0, baseFactor: 1.12 },
  { id: 'C0T9A0', name: '富里', district: '富里鄉', lat: 23.1792, lng: 121.2505, elev: 192.0, baseFactor: 1.06 },
  { id: 'C0T9B0', name: '萬榮', district: '萬榮鄉', lat: 23.7135, lng: 121.4112, elev: 168.0, baseFactor: 1.25 },
  { id: 'C0T9C0', name: '卓溪', district: '卓溪鄉', lat: 23.3468, lng: 121.2945, elev: 210.0, baseFactor: 1.20 },
];

// 2. 花蓮縣固定式抽水站 (花蓮縣政府水利科與第九河川分署重點站點)
const RAW_PUMPING_STATIONS = [
  {
    id: 'PS-01',
    name: '南濱抽水站(新/舊站)',
    district: '花蓮市',
    basin: '自由/和平/南濱排水分區',
    lat: 23.9682,
    lng: 121.6105,
    capacityCms: 24.0,
    totalPumps: 6,
    elev: 2.6,
    triggerRain1h: 22,
    serviceRadiusM: 2500,
    enabled: true,
  },
  {
    id: 'PS-02',
    name: '明禮抽水站',
    district: '花蓮市',
    basin: '花蓮舊市區/明禮排水',
    lat: 23.9795,
    lng: 121.6122,
    capacityCms: 10.5,
    totalPumps: 4,
    elev: 4.2,
    triggerRain1h: 24,
    serviceRadiusM: 1800,
    enabled: true,
  },
  {
    id: 'PS-03',
    name: '萬壽抽水站',
    district: '花蓮市',
    basin: '美崙溪中游',
    lat: 23.9878,
    lng: 121.6048,
    capacityCms: 9.0,
    totalPumps: 3,
    elev: 6.5,
    triggerRain1h: 25,
    serviceRadiusM: 1900,
    enabled: true,
  },
  {
    id: 'PS-04',
    name: '國盛抽水站',
    district: '花蓮市',
    basin: '美崙溪下游',
    lat: 23.9892,
    lng: 121.6128,
    capacityCms: 8.0,
    totalPumps: 3,
    elev: 4.8,
    triggerRain1h: 24,
    serviceRadiusM: 1700,
    enabled: true,
  },
  {
    id: 'PS-05',
    name: '國強抽水站',
    district: '花蓮市',
    basin: '美崙溪右岸',
    lat: 23.9945,
    lng: 121.5968,
    capacityCms: 7.5,
    totalPumps: 3,
    elev: 8.2,
    triggerRain1h: 25,
    serviceRadiusM: 1800,
    enabled: true,
  },
  {
    id: 'PS-06',
    name: '三仙溪抽水站',
    district: '花蓮市',
    basin: '三仙溪/北濱感潮段',
    lat: 23.9985,
    lng: 121.6225,
    capacityCms: 8.5,
    totalPumps: 3,
    elev: 3.1,
    triggerRain1h: 20,
    serviceRadiusM: 1700,
    enabled: true,
  },
  {
    id: 'PS-07',
    name: '中正抽水站',
    district: '花蓮市',
    basin: '市區中正排水幹線',
    lat: 23.9725,
    lng: 121.6025,
    capacityCms: 7.0,
    totalPumps: 3,
    elev: 5.5,
    triggerRain1h: 25,
    serviceRadiusM: 1600,
    enabled: true,
  },
  {
    id: 'PS-08',
    name: '榮光抽水站',
    district: '吉安鄉',
    basin: '吉安溪南岸/東昌村',
    lat: 23.9562,
    lng: 121.6028,
    capacityCms: 12.0,
    totalPumps: 4,
    elev: 2.1,
    triggerRain1h: 18,
    serviceRadiusM: 2200,
    enabled: true,
  },
  {
    id: 'PS-09',
    name: '仁里抽水站',
    district: '吉安鄉',
    basin: '吉安溪/七腳川溪匯流',
    lat: 23.9618,
    lng: 121.5955,
    capacityCms: 9.5,
    totalPumps: 3,
    elev: 4.5,
    triggerRain1h: 22,
    serviceRadiusM: 2000,
    enabled: true,
  },
  {
    id: 'PS-10',
    name: '光華抽水站',
    district: '吉安鄉',
    basin: '花蓮溪口北岸/光華排水',
    lat: 23.9385,
    lng: 121.5942,
    capacityCms: 11.0,
    totalPumps: 4,
    elev: 2.8,
    triggerRain1h: 20,
    serviceRadiusM: 2400,
    enabled: true,
  },
  {
    id: 'PS-11',
    name: '壽豐溪口抽水站',
    district: '壽豐鄉',
    basin: '壽豐溪/平和排水',
    lat: 23.8685,
    lng: 121.5142,
    capacityCms: 7.0,
    totalPumps: 3,
    elev: 45.0,
    triggerRain1h: 25,
    serviceRadiusM: 2200,
    enabled: true,
  },
  {
    id: 'PS-12',
    name: '玉里大禹抽水站',
    district: '玉里鎮',
    basin: '秀姑巒溪/大禹排水',
    lat: 23.3625,
    lng: 121.3245,
    capacityCms: 8.5,
    totalPumps: 3,
    elev: 124.0,
    triggerRain1h: 24,
    serviceRadiusM: 2500,
    enabled: true,
  },
];

// 3. 花蓮縣主要防洪水門 (主要河川與海岸防潮閘門)
const RAW_FLOOD_GATES = [
  {
    id: 'FG-01',
    name: '南濱隔離水道防潮閘門',
    district: '花蓮市',
    river: '南濱太平洋海岸',
    lat: 23.9665,
    lng: 121.6118,
    gateCount: 5,
    sillElev: 0.4,
    closeTriggerTide: 0.85,
    closeTriggerRain1h: 40,
  },
  {
    id: 'FG-02',
    name: '美崙溪口防潮水門',
    district: '花蓮市',
    river: '美崙溪口',
    lat: 23.9818,
    lng: 121.6172,
    gateCount: 4,
    sillElev: 0.5,
    closeTriggerTide: 0.9,
    closeTriggerRain1h: 42,
  },
  {
    id: 'FG-03',
    name: '吉安溪口化仁防潮水門',
    district: '吉安鄉',
    river: '吉安溪口',
    lat: 23.9575,
    lng: 121.6062,
    gateCount: 4,
    sillElev: 0.3,
    closeTriggerTide: 0.8,
    closeTriggerRain1h: 38,
  },
  {
    id: 'FG-04',
    name: '七腳川溪仁里防洪水門',
    district: '吉安鄉',
    river: '七腳川溪',
    lat: 23.9635,
    lng: 121.5892,
    gateCount: 3,
    sillElev: 4.0,
    closeTriggerTide: 9.9,
    closeTriggerRain1h: 48,
  },
  {
    id: 'FG-05',
    name: '花蓮溪口北岸光華水門',
    district: '吉安鄉',
    river: '花蓮溪口',
    lat: 23.9342,
    lng: 121.6015,
    gateCount: 4,
    sillElev: 0.4,
    closeTriggerTide: 0.85,
    closeTriggerRain1h: 40,
  },
  {
    id: 'FG-06',
    name: '三仙溪北濱防潮水門',
    district: '花蓮市',
    river: '三仙溪',
    lat: 23.9972,
    lng: 121.6245,
    gateCount: 3,
    sillElev: 0.4,
    closeTriggerTide: 0.85,
    closeTriggerRain1h: 40,
  },
  {
    id: 'FG-07',
    name: '木瓜溪仁壽防洪水門',
    district: '壽豐鄉',
    river: '木瓜溪',
    lat: 23.9285,
    lng: 121.5522,
    gateCount: 3,
    sillElev: 32.0,
    closeTriggerTide: 9.9,
    closeTriggerRain1h: 52,
  },
  {
    id: 'FG-08',
    name: '鳳林溪北林防洪水門',
    district: '鳳林鎮',
    river: '鳳林溪',
    lat: 23.7582,
    lng: 121.4615,
    gateCount: 3,
    sillElev: 96.0,
    closeTriggerTide: 9.9,
    closeTriggerRain1h: 50,
  },
  {
    id: 'FG-09',
    name: '馬太鞍溪光復防洪水門',
    district: '光復鄉',
    river: '馬太鞍溪',
    lat: 23.6792,
    lng: 121.4325,
    gateCount: 3,
    sillElev: 112.0,
    closeTriggerTide: 9.9,
    closeTriggerRain1h: 48,
  },
  {
    id: 'FG-10',
    name: '秀姑巒溪玉里防洪水門',
    district: '玉里鎮',
    river: '秀姑巒溪',
    lat: 23.3325,
    lng: 121.3258,
    gateCount: 4,
    sillElev: 126.0,
    closeTriggerTide: 9.9,
    closeTriggerRain1h: 50,
  },
];

// 4. 花蓮縣易淹水低窪熱區 (參考水利署 SOBEK 淹水潛勢圖與花蓮歷年淹水熱點)
const RAW_FLOOD_ZONES = [
  {
    id: 'FZ-01',
    name: '花蓮市南濱・自由和平低窪區',
    district: '花蓮市',
    lat: 23.9695,
    lng: 121.6088,
    radiusX: 1100,
    radiusY: 850,
    angle: 22,
    minElev: 2.1,
    avgElev: 3.4,
    cn: 93,
    drainCapMmHr: 48,
    tidalWeight: 0.82,
    popDensity: 16200,
    shelter: '花蓮市中華國小活動中心',
    shelterDistM: 620,
  },
  {
    id: 'FZ-02',
    name: '花蓮市明禮・國盛美崙溪畔',
    district: '花蓮市',
    lat: 23.9845,
    lng: 121.6115,
    radiusX: 1050,
    radiusY: 780,
    angle: -15,
    minElev: 3.4,
    avgElev: 5.2,
    cn: 91,
    drainCapMmHr: 52,
    tidalWeight: 0.45,
    popDensity: 14800,
    shelter: '花蓮市明禮國小禮堂收容處所',
    shelterDistM: 480,
  },
  {
    id: 'FZ-03',
    name: '花蓮市國福・美崙溪中游低窪區',
    district: '花蓮市',
    lat: 23.9958,
    lng: 121.5885,
    radiusX: 1150,
    radiusY: 820,
    angle: 30,
    minElev: 8.5,
    avgElev: 11.2,
    cn: 82,
    drainCapMmHr: 44,
    tidalWeight: 0.1,
    popDensity: 6800,
    shelter: '花蓮市國福里活動中心',
    shelterDistM: 540,
  },
  {
    id: 'FZ-04',
    name: '花蓮市北濱・三仙溪感潮低地',
    district: '花蓮市',
    lat: 23.9975,
    lng: 121.6215,
    radiusX: 880,
    radiusY: 760,
    angle: 12,
    minElev: 2.4,
    avgElev: 3.8,
    cn: 88,
    drainCapMmHr: 46,
    tidalWeight: 0.78,
    popDensity: 9400,
    shelter: '花蓮市鑄強國小活動中心',
    shelterDistM: 710,
  },
  {
    id: 'FZ-05',
    name: '吉安鄉東昌・榮光社區低窪區',
    district: '吉安鄉',
    lat: 23.9558,
    lng: 121.6018,
    radiusX: 1250,
    radiusY: 920,
    angle: 18,
    minElev: 1.8,
    avgElev: 2.9,
    cn: 89,
    drainCapMmHr: 42,
    tidalWeight: 0.88,
    popDensity: 11500,
    shelter: '吉安鄉化仁國中活動中心',
    shelterDistM: 580,
  },
  {
    id: 'FZ-06',
    name: '吉安鄉仁里・七腳川溪沿線',
    district: '吉安鄉',
    lat: 23.9632,
    lng: 121.5885,
    radiusX: 1180,
    radiusY: 840,
    angle: -18,
    minElev: 4.5,
    avgElev: 6.4,
    cn: 90,
    drainCapMmHr: 48,
    tidalWeight: 0.35,
    popDensity: 12600,
    shelter: '吉安鄉宜昌國小收容處所',
    shelterDistM: 650,
  },
  {
    id: 'FZ-07',
    name: '吉安鄉光華・花蓮溪口低窪區',
    district: '吉安鄉',
    lat: 23.9378,
    lng: 121.5925,
    radiusX: 1550,
    radiusY: 1100,
    angle: 28,
    minElev: 2.2,
    avgElev: 3.6,
    cn: 84,
    drainCapMmHr: 40,
    tidalWeight: 0.85,
    popDensity: 5400,
    shelter: '吉安鄉光華國小活動中心',
    shelterDistM: 790,
  },
  {
    id: 'FZ-08',
    name: '新城鄉北埔・須美基溪低窪區',
    district: '新城鄉',
    lat: 24.0245,
    lng: 121.6065,
    radiusX: 1280,
    radiusY: 880,
    angle: -22,
    minElev: 5.2,
    avgElev: 7.6,
    cn: 85,
    drainCapMmHr: 46,
    tidalWeight: 0.4,
    popDensity: 7800,
    shelter: '新城鄉北埔國小禮堂',
    shelterDistM: 640,
  },
  {
    id: 'FZ-09',
    name: '壽豐鄉志學・平和低窪盆地',
    district: '壽豐鄉',
    lat: 23.8895,
    lng: 121.5315,
    radiusX: 1450,
    radiusY: 1020,
    angle: 15,
    minElev: 36.5,
    avgElev: 40.2,
    cn: 80,
    drainCapMmHr: 44,
    tidalWeight: 0.0,
    popDensity: 5200,
    shelter: '壽豐鄉志學國小活動中心',
    shelterDistM: 720,
  },
  {
    id: 'FZ-10',
    name: '鳳林鎮鳳信・鳳林溪畔低窪區',
    district: '鳳林鎮',
    lat: 23.7515,
    lng: 121.4545,
    radiusX: 1420,
    radiusY: 980,
    angle: 25,
    minElev: 98.0,
    avgElev: 103.5,
    cn: 78,
    drainCapMmHr: 42,
    tidalWeight: 0.0,
    popDensity: 4100,
    shelter: '鳳林鎮鳳林國小活動中心',
    shelterDistM: 860,
  },
  {
    id: 'FZ-11',
    name: '光復鄉大馬・馬太鞍溪低窪區',
    district: '光復鄉',
    lat: 23.6725,
    lng: 121.4285,
    radiusX: 1580,
    radiusY: 1080,
    angle: 20,
    minElev: 114.0,
    avgElev: 119.0,
    cn: 80,
    drainCapMmHr: 40,
    tidalWeight: 0.0,
    popDensity: 4500,
    shelter: '光復鄉光復國中收容中心',
    shelterDistM: 810,
  },
  {
    id: 'FZ-12',
    name: '瑞穗鄉瑞美・紅葉溪匯流低地',
    district: '瑞穗鄉',
    lat: 23.4955,
    lng: 121.3812,
    radiusX: 1380,
    radiusY: 960,
    angle: -12,
    minElev: 108.0,
    avgElev: 113.0,
    cn: 79,
    drainCapMmHr: 43,
    tidalWeight: 0.0,
    popDensity: 4300,
    shelter: '瑞穗鄉瑞穗國小活動中心',
    shelterDistM: 690,
  },
  {
    id: 'FZ-13',
    name: '玉里鎮市區・秀姑巒溪畔低窪區',
    district: '玉里鎮',
    lat: 23.3385,
    lng: 121.3215,
    radiusX: 1620,
    radiusY: 1120,
    angle: 18,
    minElev: 128.0,
    avgElev: 133.5,
    cn: 83,
    drainCapMmHr: 44,
    tidalWeight: 0.0,
    popDensity: 6400,
    shelter: '玉里鎮玉里國中體育館',
    shelterDistM: 740,
  },
  {
    id: 'FZ-14',
    name: '富里鄉明里・鱉溪低窪農聚落',
    district: '富里鄉',
    lat: 23.2065,
    lng: 121.2615,
    radiusX: 1350,
    radiusY: 940,
    angle: 24,
    minElev: 185.0,
    avgElev: 191.0,
    cn: 76,
    drainCapMmHr: 42,
    tidalWeight: 0.0,
    popDensity: 2900,
    shelter: '富里鄉富里國小活動中心',
    shelterDistM: 920,
  },
];

const RAIN_STATIONS = RAW_RAIN_STATIONS.map(attachTwd97);
const PUMPING_STATIONS = RAW_PUMPING_STATIONS.map(attachTwd97);
const FLOOD_GATES = RAW_FLOOD_GATES.map(attachTwd97);
const FLOOD_ZONES = RAW_FLOOD_ZONES.map(attachTwd97);

// 5. 花蓮縣土石流潛勢溪流 (參考農業部農村發展及水土保持署花蓮縣警戒基準值 RT)
const RAW_DEBRIS_FLOW_ZONES = [
  {
    id: '花縣DF001',
    name: '秀林鄉富世村・太魯閣溪口潛勢溪流',
    district: '秀林鄉',
    lat: 24.1562,
    lng: 121.6225,
    rtMm: 280,
    shelter: '秀林鄉富世國小活動中心',
    note: '震後邊坡土石鬆動，水保署動態調降警戒基準值',
  },
  {
    id: '花縣DF004',
    name: '秀林鄉和平村・克尼布溪潛勢溪流',
    district: '秀林鄉',
    lat: 24.3045,
    lng: 121.7468,
    rtMm: 260,
    shelter: '秀林鄉和平國小避難收容所',
    note: '台9線蘇花廊道與和平聚落重點土石流監控區',
  },
  {
    id: '花縣DF016',
    name: '秀林鄉銅門村・木瓜溪上游潛勢溪流',
    district: '秀林鄉',
    lat: 23.9665,
    lng: 121.4912,
    rtMm: 320,
    shelter: '秀林鄉銅門國小活動中心',
    note: '溪谷坡度陡峭，短延時強降雨易觸發土石流',
  },
  {
    id: '花縣DF021',
    name: '秀林鄉文蘭村・重光部落潛勢溪流',
    district: '秀林鄉',
    lat: 23.9445,
    lng: 121.5038,
    rtMm: 340,
    shelter: '秀林鄉文蘭國小禮堂',
    note: '鄰近鯉魚潭西側山麓，須注意累積雨量變化',
  },
  {
    id: '花縣DF045',
    name: '壽豐鄉池南村・鯉魚山麓潛勢溪流',
    district: '壽豐鄉',
    lat: 23.9182,
    lng: 121.5105,
    rtMm: 420,
    shelter: '壽豐鄉文蘭／池南社區活動中心',
    note: '坡地聚落與觀光聯絡道重點警戒區',
  },
  {
    id: '花縣DF058',
    name: '豐濱鄉磯崎村・海岸山脈潛勢溪流',
    district: '豐濱鄉',
    lat: 23.7025,
    lng: 121.5458,
    rtMm: 380,
    shelter: '豐濱鄉磯崎社區活動中心',
    note: '台11線迎風面強降雨易引發邊坡坍方與土石流',
  },
  {
    id: '花縣DF072',
    name: '萬榮鄉西林村・支亞干溪潛勢溪流',
    district: '萬榮鄉',
    lat: 23.8125,
    lng: 121.4342,
    rtMm: 420,
    shelter: '萬榮鄉西林國小活動中心',
    note: '山腳部落鄰近沖積扇頂端，豪雨期須預防性撤離',
  },
  {
    id: '花縣DF089',
    name: '萬榮鄉紅葉村・紅葉溪上游潛勢溪流',
    district: '萬榮鄉',
    lat: 23.4982,
    lng: 121.3358,
    rtMm: 450,
    shelter: '萬榮鄉紅葉國小收容處所',
    note: '溫泉區與部落聯絡道路沿線重點土石流警戒點',
  },
  {
    id: '花縣DF098',
    name: '光復鄉大興村・大興溪潛勢溪流',
    district: '光復鄉',
    lat: 23.6425,
    lng: 121.4045,
    rtMm: 380,
    shelter: '光復鄉大興社區活動中心',
    note: '歷史土石流高潛勢區，已設監測站與梳子壩防砂工程',
  },
  {
    id: '花縣DF114',
    name: '瑞穗鄉舞鶴村・掃叭頂山麓潛勢溪流',
    district: '瑞穗鄉',
    lat: 23.4628,
    lng: 121.3485,
    rtMm: 480,
    shelter: '瑞穗鄉舞鶴國小活動中心',
    note: '台9線茶園坡地排水與土石流警戒段',
  },
  {
    id: '花縣DF132',
    name: '玉里鎮松浦里・海岸山脈西麓潛勢溪流',
    district: '玉里鎮',
    lat: 23.3825,
    lng: 121.3588,
    rtMm: 450,
    shelter: '玉里鎮松浦國小禮堂',
    note: '193縣道沿線易受豪雨沖刷影響',
  },
  {
    id: '花縣DF148',
    name: '卓溪鄉卓清村・清水溪潛勢溪流',
    district: '卓溪鄉',
    lat: 23.2985,
    lng: 121.2565,
    rtMm: 430,
    shelter: '卓溪鄉卓清國小活動中心',
    note: '南安與清水部落聯絡道土石流高潛勢區',
  },
  {
    id: '花縣DF160',
    name: '富里鄉羅山村・羅山瀑布溪潛勢溪流',
    district: '富里鄉',
    lat: 23.1862,
    lng: 121.2985,
    rtMm: 460,
    shelter: '富里鄉羅山社區活動中心',
    note: '泥火山與海岸山脈集水區強降雨須防土石滑落',
  },
];

const DEBRIS_FLOW_ZONES = RAW_DEBRIS_FLOW_ZONES.map(attachTwd97);

// 5. 預設降雨防災模擬情境 (參考花蓮歷年颱風豪雨事件)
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
    description: '一般陣雨，花蓮市區與各鄉鎮排水系統正常重力排水，全縣無積淹水。',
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
    description: '達氣象署大雨標準（24h ≥ 80mm），南濱、榮光、光華抽水站啟動抽排。',
  },
  {
    id: 'torrential',
    label: '豪雨致災 (山陀兒)',
    badge: '豪雨',
    color: 'amber',
    rain1h: 88,
    rain24h: 320,
    forecast24h: 280,
    tideLevel: 1.0,
    pumpEfficiency: 95,
    description: '模擬豪雨等級，花蓮南濱、吉安榮光、仁里及光復低窪出現積淹水。',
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
    description: '模擬凱米／康芮颱風超大豪雨，搭配太平洋暴潮頂托，多區達淹水與撤離警戒。',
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
    description: '水利署極端降雨情境（>650mm/24h）疊加太平洋暴潮與部分抽水機組降載。',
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
      return { elev: Math.round(elev * 10) / 10, source: 'Terrarium DEM (約30m)' };
    }

    // 背景非同步觸發該圖磚下載以供下次精準讀取
    this.preloadTileForLatLng(lat, lng, zoom);

    // 精校花蓮縣 15m 微地形高程模型 (Fallback：東側太平洋海岸 E≈315000，向西中央山脈急升，中南段花東縱谷)
    const pt = wgs84ToTwd97(lat, lng);
    const coastDist = Math.max(0, 314500 - pt.e);
    let baseElev = Math.max(0.8, coastDist * 0.0042 + Math.max(0, 2650000 - pt.n) * 0.0014);

    // 美崙山微地形隆起 (花蓮市東北側)
    const meilunDist = Math.hypot(pt.e - 312100, pt.n - 2654600);
    if (meilunDist < 1400) {
      baseElev += Math.max(0, (1 - meilunDist / 1400) ** 1.5 * 108);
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
      source: '花蓮微地形模型 (15m網格)',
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

    const depthMinCm = Math.round(currentDepthCm * 0.8);
    const depthMaxCm = Math.round(currentDepthCm * 1.2);
    const futureMinCm = Math.round(futureDepthCm * 0.8);
    const futureMaxCm = Math.round(futureDepthCm * 1.2);

    // 依經濟部水利署淹水潛勢分級標準：>=30cm 為達淹水警戒門檻，15-30cm 為路面輕度積水
    const hazardGrade =
      currentDepthCm >= 100
        ? '高度危險 (≥100cm)'
        : currentDepthCm >= 50
        ? '嚴重淹水 (50–100cm)'
        : currentDepthCm >= 30
        ? '水利署警戒 (30–50cm)'
        : '路面輕度積水 (15–30cm)';

    const result = {
      ...zone,
      localRain1h: Math.round(rain.rain1h * 10) / 10,
      localRain24h: Math.round(rain.rain24h * 10) / 10,
      localForecast24h: Math.round(rain.forecast24h * 10) / 10,
      effectiveDrainCap: Math.round(effectiveDrainCap * 10) / 10,
      pumpReliefMmHr: Math.round(pumpReliefMmHr * 10) / 10,
      currentDepthCm,
      depthMinCm,
      depthMaxCm,
      futureDepthCm,
      futureMinCm,
      futureMaxCm,
      hazardGrade,
      floodAreaHa,
      evacAreaHa,
      affectedHouseholds,
      evacPeople,
      floodPolygon,
      evacPolygon,
      isFlooded: currentDepthCm >= 15,
      isWraAlert: currentDepthCm >= 30,
      needsEvacuation: futureDepthCm >= 30 || currentDepthCm >= 30,
      evacLevel:
        currentDepthCm >= 50 || futureDepthCm >= 70
          ? '推估高度撤離風險'
          : '推估預防性撤離',
    };

    allZoneResults.push(result);
    if (result.isFlooded) floodedZones.push(result);
    if (result.needsEvacuation) evacuationZones.push(result);
  }

  // 依水深由深到淺排序
  floodedZones.sort((a, b) => b.currentDepthCm - a.currentDepthCm);
  evacuationZones.sort((a, b) => b.futureDepthCm - a.futureDepthCm);

  // 4. 土石流預警研判（對照水保署各潛勢溪流警戒基準值 RT：已發生 vs 可能發生）
  const debrisOccurred = [];
  const debrisPossible = [];
  const allDebrisZones = DEBRIS_FLOW_ZONES.map((dz) => {
    const rain = interpolateRainfallTwd97(dz.e, dz.n, stations);
    const effective24h = Math.round(rain.rain24h * 10) / 10;
    const projected24h = Math.round((rain.rain24h * 0.45 + rain.forecast24h) * 10) / 10;
    const ratioPct = Math.round((effective24h / dz.rtMm) * 100);

    let status = 'normal';
    let statusText = '低於警戒基準';
    if (effective24h >= dz.rtMm || rain.rain1h >= 115) {
      status = 'occurred';
      statusText = '推估高風險（模擬紅戒）';
    } else if (effective24h >= dz.rtMm * 0.65 || projected24h >= dz.rtMm || rain.rain1h >= 75) {
      status = 'possible';
      statusText = '推估可能發生（模擬黃戒）';
    }

    const item = {
      ...dz,
      localRain1h: Math.round(rain.rain1h * 10) / 10,
      effective24h,
      projected24h,
      ratioPct,
      status,
      statusText,
    };
    if (status === 'occurred') debrisOccurred.push(item);
    else if (status === 'possible') debrisPossible.push(item);
    return item;
  });

  debrisOccurred.sort((a, b) => b.ratioPct - a.ratioPct);
  debrisPossible.sort((a, b) => b.projected24h - a.projected24h);

  return {
    gates: computedGates,
    pumps: computedPumps,
    zones: allZoneResults,
    floodedZones,
    evacuationZones,
    debrisZones: allDebrisZones,
    debrisOccurred,
    debrisPossible,
    summary: {
      totalFloodedCount: floodedZones.length,
      totalFloodAreaHa:
        Math.round(floodedZones.reduce((s, z) => s + z.floodAreaHa, 0) * 10) / 10,
      maxDepthCm: floodedZones.length ? floodedZones[0].currentDepthCm : 0,
      totalEvacCount: evacuationZones.length,
      totalEvacPeople: evacuationZones.reduce((s, z) => s + z.evacPeople, 0),
      debrisOccurredCount: debrisOccurred.length,
      debrisPossibleCount: debrisPossible.length,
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


// ==================== river-sim-engine.js ====================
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



// 各主要河川水理參數（集水區面積 km²、上游/下游河床高程 m、主槽深 m、主槽半寬 m、洪氾最大擴展半寬 m、曼寧糙率 n）
const RIVER_HYDRAULIC_PROFILES = {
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

const RAIN_PATTERNS = {
  'typhoon-center': { label: '單峰颱風型 (T+10h 達峰值)', peakHour: 10, spread: 4.2 },
  'front-loaded': { label: '前峰驟雨型 (T+5h 達峰值)', peakHour: 5, spread: 3.4 },
  'back-loaded': { label: '後峰滯留型 (T+16h 達峰值)', peakHour: 16, spread: 4.4 },
  'double-peak': { label: '雙峰對流型 (T+7h / T+16h)', peakHour: 7, peakHour2: 16, spread: 2.8 },
};

/**
 * 依據使用者輸入的「未來 24 小時預估總雨量 (mm)」與雨型，產生 0~24h 逐時降雨陣列
 */
function buildFuture24hHyetograph(totalRain24h, patternId = 'typhoon-center') {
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
function computeRiver24hSimulation(riverId, { forecast24h, patternId, tideLevel = 0.8 }) {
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
function getHecRasColor(vizMode, { depthM, velocityMs, wsElev }, minWs, maxWs) {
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
function buildHecRas2DContourBands(simData, stateAtHour, vizMode) {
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
function drawLongitudinalProfileCanvas(canvas, simData, stateAtHour) {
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
function drawDischargeHydrographCanvas(canvas, simData, currentHour) {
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


// ==================== cwa-api.js ====================
/**
 * 中央氣象署 Open Data (O-A0002-001) + Open-Meteo 免金鑰即時氣象雨量串接模組
 * 專家安全規範：
 * 1. API 金鑰預設改存於 sessionStorage（關閉分頁即清除，降低 XSS 持久化風險）
 * 2. 連線失敗或離線時回傳 status: 'unavailable' 與空測站陣列，絕不回傳假 0 mm 誤導為安全
 * 3. 完整回傳資料更新時間 updatedAt，供前端判斷是否超過 20 分鐘過期
 */



const STORAGE_KEY_CWA = 'hl_disaster_cwa_api_key';

function getSavedCwaApiKey() {
  try {
    return sessionStorage.getItem(STORAGE_KEY_CWA) || '';
  } catch {
    return '';
  }
}

function saveCwaApiKey(key) {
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
async function fetchCwaKaohsiungRainfall(apiKey) {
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
function buildUnavailableResult(statusMessage) {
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
    status: 'simulation',
    source: 'simulation',
    statusMessage: `模擬模式（24h ${rain24h} mm / 預估 ${forecast24h} mm）`,
    updatedAt: now,
    stations,
  };
}


// ==================== hazard-api.js ====================
/**
 * 花蓮縣地震、海嘯與官方災害告警 (CAP) 即時連線模組
 * 1. 若有設定氣象署 API Key，優先嘗試抓取中央氣象署顯著有感地震報告 (E-A0015-001)
 * 2. 否則直接透過免金鑰 USGS Earthquake API 抓取花蓮縣周邊即時地震觀測 (22.8~24.6°N, 120.8~122.4°E)
 * 3. 若無法連線或逾時，明確回傳 status: 'unavailable'，絕不顯示虛假 0 筆安全狀態
 */

async function fetchHualienEarthquakes() {
  const url =
    'https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&minlatitude=22.8&maxlatitude=24.6&minlongitude=120.8&maxlongitude=122.4&limit=5&orderby=time';

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const json = await resp.json();
    const features = Array.isArray(json?.features) ? json.features : [];

    const events = features.map((f) => {
      const p = f.properties || {};
      const coords = f.geometry?.coordinates || [];
      const mag = Number(p.mag);
      const depthKm = Number(coords[2]);
      const timeMs = Number(p.time);
      const isOffshore = Number(coords[0]) > 121.55;
      // 簡易海嘯注意門檻：外海淺層 M >= 6.5 提醒立即查閱氣象署官方海嘯警報
      const tsunamiAlert =
        Number.isFinite(mag) && mag >= 6.5 && isOffshore
          ? '外海強震：請立即確認氣象署海嘯警報'
          : '目前無外海強震海嘯觸發（以氣象署公告為準）';

      return {
        id: f.id,
        mag: Number.isFinite(mag) ? Math.round(mag * 10) / 10 : null,
        depthKm: Number.isFinite(depthKm) ? Math.round(depthKm * 10) / 10 : null,
        place: p.place || '花蓮縣周邊',
        time: Number.isFinite(timeMs) ? new Date(timeMs) : null,
        lat: Number(coords[1]),
        lng: Number(coords[0]),
        url: p.url || 'https://www.cwa.gov.tw/V8/C/E/',
        tsunamiAlert,
      };
    });

    return {
      status: 'ok',
      source: 'USGS 即時地震監測（花蓮周邊）',
      updatedAt: new Date(),
      events,
    };
  } catch (err) {
    return {
      status: 'unavailable',
      source: `地震資料連線失敗（${err.name === 'AbortError' ? '逾時' : err.message}）`,
      updatedAt: null,
      events: [],
    };
  }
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

  // 加入地圖比例尺 (km，呼應 HEC-RAS 專業製圖風格)
  L.control.scale({ position: 'bottomleft', imperial: false, maxWidth: 110 }).addTo(map);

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
    titleEl.textContent = 'HEC-RAS 2D 淹水深度 Depth (m)';
    itemsEl.innerHTML = [
      ['#000080', '> 5.0 m (深水主河槽)'],
      ['#1d4ed8', '3.0 – 5.0 m (高危洪氾)'],
      ['#38bdf8', '1.0 – 3.0 m (深淹洪氾)'],
      ['#93c5fd', '0.5 – 1.0 m (中度漫淹)'],
      ['#dbeafe', '0.0 – 0.5 m (淺層漫流)'],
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

    // 繪製 HEC-RAS 2D 風格「5 層有機樹枝狀同心洪氾多邊形」（自動由外而內疊加，海岸線由 hualienMaskPane 精準裁切）
    const bands = buildHecRas2DContourBands(simData, st, vizMode);
    for (const band of bands) {
      const poly = L.polygon(band.coords, {
        color: band.isCore ? band.color : 'rgba(255,255,255,0.12)',
        fillColor: band.color,
        fillOpacity: band.opacity,
        weight: band.isCore ? 1.0 : 0.4,
        interactive: band.isCore,
      });

      if (band.isCore) {
        poly.bindPopup(
          `<div class="popup-card">
            <h4 style="color:#38bdf8">🌊 ${simData.river.name} HEC-RAS 2D 模擬 (T+${hour.toFixed(1)}h)</h4>
            <div class="popup-grid">
              <span>即時流量 Q</span><strong class="mono-val">${Math.round(st.currentQ).toLocaleString()} m³/s</strong>
              <span>最大水深 Depth</span><strong class="mono-val text-sky">${st.maxDepthM.toFixed(2)} m (±20%)</strong>
              <span>最大流速 Velocity</span><strong class="mono-val text-orange">${st.maxVelocityMs.toFixed(2)} m/s</strong>
              <span>溢堤河段</span><strong class="${st.overflowSegments > 0 ? 'text-red' : 'text-green'}">${st.overflowSegments} 段</strong>
            </div>
          </div>`
        );
      }
      poly.addTo(layerGroups.hecras);
    }

    // 沿主河槽中心疊加動態水流流線粒子，清晰呈現流向與流速
    for (let i = 0; i < secs.length - 1; i++) {
      if ((i + Math.floor(phase * 3)) % 3 !== 0) continue;
      const s0 = secs[i];
      const s1 = secs[i + 1];
      const pLat = s0.lat + (s1.lat - s0.lat) * phase;
      const pLng = s0.lng + (s1.lng - s0.lng) * phase;
      L.circleMarker([pLat, pLng], {
        radius: s0.velocityMs >= 1.8 ? 2.8 : 2.0,
        color: '#ffffff',
        fillColor: vizMode === 'velocity' ? '#fef08a' : '#e0f2fe',
        fillOpacity: 0.9,
        weight: 0.5,
        interactive: false,
      }).addTo(layerGroups.hecras);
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


})();
