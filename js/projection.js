/**
 * TWD97 / EPSG:3826 座標轉換與格網模組
 * 台灣本島二度分帶 (中央經線 121°E, GRS80)
 */

export const EPSG_3826_DEF =
  '+proj=tmerc +lat_0=0 +lon_0=121 +k=0.9999 +x_0=250000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs';

export function initProjections() {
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
export function wgs84ToTwd97(lat, lng) {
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
export function twd97ToWgs84(e, n) {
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
export function twd97Distance(p1, p2) {
  const de = p1.e - p2.e;
  const dn = p1.n - p2.n;
  return Math.hypot(de, dn);
}

/**
 * 格式化 TWD97 座標顯示
 */
export function formatTwd97(e, n) {
  return `E ${Math.round(e).toLocaleString('en-US')} / N ${Math.round(n).toLocaleString('en-US')}`;
}

/**
 * 建立 Leaflet TWD97 (EPSG:3826) 公里格網圖層 (可選裁切範圍 clipBounds)
 */
export function createTwd97GridLayer(L, map, clipBounds = null) {
  const gridGroup = L.layerGroup();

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
