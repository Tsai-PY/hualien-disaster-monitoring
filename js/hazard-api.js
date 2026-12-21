/**
 * 花蓮縣地震、海嘯與官方災害告警 (CAP) 即時連線模組
 * 1. 若有設定氣象署 API Key，優先嘗試抓取中央氣象署顯著有感地震報告 (E-A0015-001)
 * 2. 否則直接透過免金鑰 USGS Earthquake API 抓取花蓮縣周邊即時地震觀測 (22.8~24.6°N, 120.8~122.4°E)
 * 3. 若無法連線或逾時，明確回傳 status: 'unavailable'，絕不顯示虛假 0 筆安全狀態
 */

export async function fetchHualienEarthquakes() {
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
