/* =====================================================================
   Gemelo climático de Tenerife — visor
   ===================================================================== */
(function () {
  "use strict";
  const G = window.Graficos;
  const LAPSE = 0.0065;              // °C/m (atmósfera estándar)
  const MS_H = 36e5;

  // ------------------------------------------------------------------ variables y escalas
  const RAMPAS = {
    temp: ["#2a2f86", "#2f6fd0", "#3fb6d6", "#8fe0a6", "#efe26a", "#f4a641", "#e0553a", "#9e1a58"],
    hr: ["#8a5426", "#d6ab68", "#e9e2b7", "#9fd3c0", "#4aa6c8", "#20589a"],
    prec: ["#c9ecf7", "#6ab8ea", "#2f6ad3", "#5a3bc4", "#b33bb3", "#f05a9a"],
    viento: ["#e8f2f1", "#a6dcc6", "#5fbf9b", "#f0d264", "#ef8a3a", "#c8303f", "#7d1844"],
    pres: ["#3b2a6b", "#3b5f9e", "#2f9c95", "#7cc76b", "#e4dd5a"],
    rad: ["#1d2142", "#5b2f7a", "#a63e7c", "#ec6a45", "#f7b843", "#fff3b0"],
  };
  const VARS = {
    ta:     { n: "Temperatura", u: "°C", r: "temp", dom: [-2, 32], dec: 1, sup: true, lapse: true },
    hr:     { n: "Humedad", u: "%", r: "hr", dom: [10, 100], dec: 0, sup: true },
    prec:   { n: "Precip. 1 h", u: "mm", r: "prec", dom: [0, 15], dec: 1, sup: true, raiz: true, umbral: 0.1 },
    prec24: { n: "Precip. 24 h", u: "mm", r: "prec", dom: [0, 80], dec: 1, sup: true, raiz: true, umbral: 0.1 },
    vv:     { n: "Viento medio", u: "km/h", r: "viento", dom: [0, 60], dec: 0, sup: true, k: 3.6 },
    vmax:   { n: "Racha", u: "km/h", r: "viento", dom: [0, 100], dec: 0, sup: true, k: 3.6 },
    pres:   { n: "Presión est.", u: "hPa", r: "pres", dom: [760, 1025], dec: 1, sup: false },
    rad:    { n: "Radiación", u: "W/m²", r: "rad", dom: [0, 1000], dec: 0, sup: true },
  };
  const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const RGB = Object.fromEntries(Object.entries(RAMPAS).map(([k, v]) => [k, v.map(hex)]));

  function colorRGB(vari, v) {
    const c = VARS[vari], ramp = RGB[c.r];
    let t = (v - c.dom[0]) / (c.dom[1] - c.dom[0]);
    t = Math.max(0, Math.min(1, t));
    if (c.raiz) t = Math.sqrt(t);
    const p = t * (ramp.length - 1), i = Math.min(ramp.length - 2, Math.floor(p)), f = p - i;
    const a = ramp[i], b = ramp[i + 1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }
  const css = rgb => `rgb(${rgb.map(Math.round).join(",")})`;
  const fmt = (vari, v) => v == null ? "—" : v.toFixed(VARS[vari].dec).replace(".", ",");

  // ------------------------------------------------------------------ estado
  const S = {
    vari: "ta", idx: 0, horas: [], porHora: new Map(), porEst: new Map(), est: new Map(),
    fuentesOcultas: new Set(), jugando: null, ultimaAct: null, ultimaObs: null,
    sel: null, diasCajon: 7, modo: "real", horasVisor: 168,
    periodoH: 72, orden: { col: "ta", desc: true }, texto: "", cacheTend: "",
  };
  const esc = t => String(t ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const AZUL = () => getComputedStyle(document.documentElement).getPropertyValue("--azul").trim() || "#005A9C";

  // ---- PN Cañadas del Teide: contorno aproximado del Parque Nacional (lon, lat)
  const PN_TEIDE = [[-16.775, 28.245], [-16.745, 28.290], [-16.700, 28.310], [-16.640, 28.318], [-16.580, 28.322], [-16.540, 28.305],
    [-16.528, 28.280], [-16.545, 28.240], [-16.585, 28.200], [-16.640, 28.175], [-16.700, 28.178], [-16.750, 28.205]];
  function enPoligono(lon, lat, pol) {
    let d = false;
    for (let i = 0, j = pol.length - 1; i < pol.length; j = i++) {
      const [xi, yi] = pol[i], [xj, yj] = pol[j];
      if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) d = !d;
    }
    return d;
  }
  const enCanadas = e => (e.alt || 0) >= 1900 && enPoligono(e.lon, e.lat, PN_TEIDE);
  const visible = e => !S.fuentesOcultas.has(e.fuente);
  const $ = id => document.getElementById(id);

  // ------------------------------------------------------------------ acceso a datos
  // Modo local (gemelo.py): API /api/...   ·   Modo nube/app (GitHub Pages): JSON en data/
  const EST = !!(window.GEMELO && window.GEMELO.estatico);
  const json = (u, opc) => fetch(u, opc).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
  const fresco = u => `${u}?t=${Date.now()}`;               // evita cachés intermedias
  const cacheSeries = new Map();
  const DATOS = {
    config: () => EST ? Promise.resolve({ horas_visor: window.GEMELO.horasVisor || 72}) : json("/api/config"),
    radar: () => EST ? json(fresco("data/radar/indice.json")) : json("/api/radar"),
    radarImg: f => EST ? "data/radar/" + f : "/api/radar/img/" + f,
    camaras: () => EST ? json(fresco("data/camaras.json")) : json("/api/camaras"),
    estado: () => EST ? json(fresco("data/estado.json")) : json("/api/estado"),
    ventana: h => EST ? json(fresco("data/ventana.json")) : json(`/api/ventana?horas=${h}`),
    avisos: () => EST ? json(fresco("data/avisos.json")) : json("/api/avisos"),
    isla: () => EST ? json("data/isla.geojson") : json("/api/isla"),
    capas: url => EST ? json("data/wms_capas.json").then(m => m[url] || []) : json(`/api/wms_capas?url=${encodeURIComponent(url)}`),
    async serie(id, dias) {
      if (!EST) return json(`/api/serie?id=${encodeURIComponent(id)}&dias=${dias}`);
      // versión publicada: la ficha usa los datos ya cargados (últimas horas publicadas)
      const lim = Date.now() - dias * 864e5;
      return { escala: "horaria", datos: (S.porEst.get(id) || []).filter(o => o.t >= lim) };
    },
  };
  async function descargarCSV(id, dias) {
    const r = await DATOS.serie(id, dias);
    const cols = r.escala === "diaria" ? ["dia", "tmed", "tmax", "tmin", "hrmed", "prec", "vvmed", "racha", "radmed"]
      : ["fecha", "ta", "tamax", "tamin", "hr", "prec", "vv", "dv", "vmax", "dmax", "pres", "rad"];
    const txt = "\ufeff" + cols.join(";") + "\n" + r.datos.map(f => cols.map(c => f[c] ?? "").join(";")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([txt], { type: "text/csv" }));
    a.download = `${id.replace(":", "_")}_${dias}d_${r.escala}.csv`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ------------------------------------------------------------------ mapa
  const mapa = L.map("mapa", { zoomControl: true, minZoom: 8, maxZoom: 16, preferCanvas: false,
    zoomSnap: 0.25, zoomDelta: 0.5 }).setView([28.29, -16.58], 10);   // zoom fraccionario: la isla llena el cuadro
  mapa.getContainer().classList.add("atenuado");
  // símbolos de estación que crecen con el zoom (pequeños con la isla entera, más grandes al acercarse)
  const TAM_ZOOM = { 8: [6, 1.5, 9, .5], 9: [8, 1.5, 9.5, .6], 10: [10, 2, 10.5, .7], 11: [12, 2, 11.5, .85], 12: [14, 2.5, 12, 1] };
  function tamSimbolos() {
    const z = Math.max(8, Math.min(12, Math.round(mapa.getZoom())));
    const [mk, b, fs, fl] = TAM_ZOOM[z], st = mapa.getContainer().style;
    st.setProperty("--mk", mk + "px"); st.setProperty("--mkb", b + "px");
    st.setProperty("--fs", fs + "px"); st.setProperty("--fl", fl);
  }
  mapa.on("zoomend", tamSimbolos); tamSimbolos();
  mapa.createPane("superficie").style.zIndex = 350;

  // ---- Fondos WMS oficiales: CNIG/IGN y GRAFCAN. Los nombres de capa se confirman leyendo
  //      GetCapabilities a través del servidor local (/api/wms_capas); si falla se usa el preferido.
  const FONDOS = {
    // IGN Base y PNOA: servicio de teselas WMTS (precalculadas, mucho más rápido y estable que pedir cada tesela al WMS)
    ign_base:   { n: "IGN Base", g: "CNIG / IGN", url: "https://www.ign.es/wms-inspire/ign-base", capas: ["IGNBaseTodo"], fmt: "image/png",
                  wmts: "https://www.ign.es/wmts/ign-base?service=WMTS&request=GetTile&version=1.0.0&format=image/png&layer=IGNBaseTodo&style=default&tilematrixset=GoogleMapsCompatible&tilematrix={z}&tilerow={y}&tilecol={x}", atr: "© CNIG – Instituto Geográfico Nacional (CC BY 4.0)" },
    ign_mtn:    { n: "Mapa ráster MTN", g: "CNIG / IGN", url: "https://www.ign.es/wms-inspire/mapa-raster", capas: ["mtn_rasterizado"], fmt: "image/png", atr: "© CNIG – Instituto Geográfico Nacional (CC BY 4.0)" },
    ign_pnoa:   { n: "Ortofoto PNOA máx. actualidad", g: "CNIG / IGN", url: "https://www.ign.es/wms-inspire/pnoa-ma", capas: ["OI.OrthoimageCoverage"], fmt: "image/jpeg",
                  wmts: "https://www.ign.es/wmts/pnoa-ma?service=WMTS&request=GetTile&version=1.0.0&format=image/jpeg&layer=OI.OrthoimageCoverage&style=default&tilematrixset=GoogleMapsCompatible&tilematrix={z}&tilerow={y}&tilecol={x}", atr: "PNOA © CNIG – Instituto Geográfico Nacional (CC BY 4.0)" },
    ign_mdt:    { n: "Relieve (MDT)", g: "CNIG / IGN", url: "https://servicios.idee.es/wms-inspire/mdt", capas: ["Relieve", "EL.GridCoverage"], fmt: "image/png", atr: "MDT © CNIG – Instituto Geográfico Nacional (CC BY 4.0)" },
    gc_mti:     { n: "Mapa Topográfico Integrado", g: "GRAFCAN", url: "https://idecan2.grafcan.es/ServicioWMS/MTI", capas: ["WMS_MTI", "MTI"], fmt: "image/png", atr: "© GRAFCAN – IDECanarias" },
    gc_orto:    { n: "OrtoExpress", g: "GRAFCAN", url: "https://idecan1.grafcan.es/ServicioWMS/OrtoExpress", capas: ["ortoexpress"], fmt: "image/jpeg", atr: "OrtoExpress © GRAFCAN – IDECanarias" },
    gc_sombras: { n: "Sombreado del relieve", g: "GRAFCAN", url: "https://idecan1.grafcan.es/ServicioWMS/MDSombras", capas: ["WMS_HS", "sombras"], fmt: "image/png", atr: "© GRAFCAN – IDECanarias" },
  };
  const ATR_EXTRA = " · Contorno insular: GRAFCAN · MDT para interpolación: AWS Terrain Tiles · Datos: AEMET, AgroCabildo (Cabildo de Tenerife), Gobierno de Canarias (GRAFCAN)";
  const NOMBRE_FUENTE = f => f === "AGROCABILDO" ? "AgroCabildo" : f;
  let capaFondo = null, limitesIsla = null;

  async function resolverCapa(f) {
    if (f.resuelta) return f.resuelta;
    try {
      const capas = await DATOS.capas(f.url).catch(() => []);
      if (Array.isArray(capas) && capas.length) {
        const low = capas.map(c => c.nombre.toLowerCase());
        const pref = f.capas.find(c => low.includes(c.toLowerCase()));
        f.resuelta = pref ? capas[low.indexOf(pref.toLowerCase())].nombre : capas[0].nombre;
        return f.resuelta;
      }
    } catch { }
    return f.capas[0];
  }

  async function ponerFondo(k) {
    k = k || $("sel-fondo").value || "ign_base";
    const f = FONDOS[k];
    const comunes = {
      attribution: f.atr + ATR_EXTRA, className: "capa-fondo", maxZoom: 19, keepBuffer: 4,
      bounds: (S.modo === "radar" ? null : limitesIsla && limitesIsla.pad(0.5)) || undefined,   // en radar, el mapa base completo
    };
    const nueva = f.wmts && !f.wmtsFalla
      ? L.tileLayer(f.wmts, { ...comunes, maxNativeZoom: 19 })
      : L.tileLayer.wms(f.url, { ...comunes, layers: await resolverCapa(f), format: f.fmt, transparent: false, version: "1.1.1", styles: "" });
    if (capaFondo) mapa.removeLayer(capaFondo);
    capaFondo = nueva.addTo(mapa);
    // una tesela que falla (servidor lento, corte) se reintenta 2 veces antes de dejarla en gris
    let fallos = 0, cargadas = 0;
    capaFondo.on("tileerror", ev => {
      const img = ev.tile, n = +(img.dataset.reintentos || 0);
      if (n < 2) {
        img.dataset.reintentos = n + 1;
        setTimeout(() => { img.src = ev.tile.src.replace(/([?&])_r=\d+/, "") + (ev.tile.src.includes("?") ? "&" : "?") + "_r=" + (n + 1); }, 800 * (n + 1));
        return;
      }
      fallos++;
      $("sel-fondo").classList.add("con-error");
      // si el WMTS falla de forma sistemática al principio, se vuelve al WMS clásico
      if (f.wmts && !f.wmtsFalla && fallos >= 6 && cargadas === 0) { f.wmtsFalla = true; ponerFondo(k); }
    });
    capaFondo.on("tileload", () => { cargadas++; });
    capaFondo.on("load", () => $("sel-fondo").classList.remove("con-error"));
  }

  function construirSelectorFondo() {
    const sel = $("sel-fondo");
    const grupos = {};
    for (const [k, f] of Object.entries(FONDOS)) (grupos[f.g] = grupos[f.g] || []).push(`<option value="${k}">${f.n}</option>`);
    sel.innerHTML = Object.entries(grupos).map(([g, o]) => `<optgroup label="${g}">${o.join("")}</optgroup>`).join("");
    sel.value = "ign_base";
  }

  // ---- Contorno de Tenerife: máscara exterior (oculta mar y resto de islas) + borde
  mapa.createPane("mascara").style.zIndex = 340;
  mapa.createPane("borde").style.zIndex = 430;
  mapa.getPane("borde").style.pointerEvents = "none";
  let anillosIsla = null;         // [[ [lat, lon], ... ], ...]
  // encuadre: la isla llena el cuadro del mapa, también cuando el cuadro cambia de tamaño
  let limitesAjuste = null, mapaTocado = false;
  function ajustarIsla() {
    if (!limitesAjuste) return;
    mapa.invalidateSize();
    if (mapaTocado) return;
    mapa.setMinZoom(8);
    const att = mapa.getContainer().querySelector(".leaflet-control-attribution")?.offsetHeight || 0;
    mapa.fitBounds(limitesAjuste, { paddingTopLeft: [4, 4], paddingBottomRight: [4, 4 + att], animate: false });
    mapa.setMinZoom(Math.max(8, mapa.getZoom() - 1));
  }
  mapa.on("dragstart", () => { mapaTocado = true; });
  mapa.getContainer().addEventListener("wheel", () => { mapaTocado = true; }, { passive: true });
  mapa.getContainer().addEventListener("click", ev => { if (ev.target.closest(".leaflet-control-zoom")) mapaTocado = true; });
  if (window.ResizeObserver) {
    let tr = null;
    new ResizeObserver(() => { clearTimeout(tr); tr = setTimeout(ajustarIsla, 120); }).observe($("zona-mapa"));
  }
  async function cargarIsla() {
    let anillos;
    try {
      const gj = await DATOS.isla();
      anillos = gj.features.flatMap(f => (f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates)
        .map(pol => pol[0].map(([lon, lat]) => [lat, lon])));
    } catch {
      anillos = [[[27.98, -16.95], [28.62, -16.95], [28.62, -16.10], [27.98, -16.10]]];   // provisional
      mostrarAviso("No se pudo cargar el contorno de Tenerife (GRAFCAN): se recorta por rectángulo.");
    }
    anillosIsla = anillos;
    const mundo = [[-89, -179], [-89, 179], [89, 179], [89, -179]];
    L.polygon([mundo, ...anillos], { pane: "mascara", stroke: false, fillColor: "#f3f6f9", fillOpacity: 1, interactive: false }).addTo(mapa);
    L.polygon(anillos, { pane: "borde", fill: false, color: "#ffffff", weight: 5, opacity: .9, interactive: false }).addTo(mapa);
    L.polygon(anillos, { pane: "borde", fill: false, color: AZUL(), weight: 2, opacity: 1, interactive: false }).addTo(mapa);
    const b = L.latLngBounds(anillos.flat());
    limitesIsla = b.pad(0.04);
    mapa.setMaxBounds(b.pad(0.25));
    limitesAjuste = b;
    ajustarIsla();
  }
  function mostrarAviso(t) { const av = $("aviso"); av.textContent = t; av.classList.remove("oculto"); setTimeout(() => av.classList.add("oculto"), 8000); }

  // ------------------------------------------------------------------ DEM (Terrarium) para máscara, lapse rate y sombreado
  const DEM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
  const demCache = new Map();
  let demDisponible = true;
  function obtenerDEM(z, x, y) {
    const k = `${z}/${x}/${y}`;
    if (demCache.has(k)) return demCache.get(k);
    const p = new Promise(res => {
      if (!demDisponible) return res(null);
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const c = document.createElement("canvas"); c.width = c.height = 256;
          const cx = c.getContext("2d"); cx.drawImage(img, 0, 0);
          const d = cx.getImageData(0, 0, 256, 256).data, e = new Float32Array(65536);
          for (let i = 0; i < 65536; i++) e[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
          res(e);
        } catch (err) { demDisponible = false; res(null); }
      };
      img.onerror = () => res(null);
      img.src = DEM_URL.replace("{z}", z).replace("{x}", x).replace("{y}", y);
    });
    demCache.set(k, p);
    return p;
  }

  // ------------------------------------------------------------------ superficie interpolada (kriging)
  // Se calcula una rejilla de ~250 m sobre Tenerife (una vez por hora y variable), se colorea por clases
  // con isolíneas, se recorta a la costa y se coloca como imagen sobre el mapa.
  const METODO_AUTO = { ta: "ked", hr: "ok", prec: "sk", prec24: "sk", vv: "ok", vmax: "ok", pres: "ked", rad: "ok" };
  const VARIOG = {             // valores de partida del variograma (km); el ajuste los afina con los datos
    ta: { rango: 15, rMin: 4, rMax: 60, nug: 0.1, sillMin: 0.05 },
    hr: { rango: 10, rMin: 3, rMax: 40, nug: 0.1, sillMin: 1 },
    prec: { rango: 6, rMin: 2, rMax: 25, nug: 0.15, sillMin: 1e-4 },
    prec24: { rango: 10, rMin: 3, rMax: 40, nug: 0.15, sillMin: 1e-4 },
    vv: { rango: 8, rMin: 2, rMax: 30, nug: 0.2, sillMin: 0.5 },
    vmax: { rango: 8, rMin: 2, rMax: 30, nug: 0.2, sillMin: 0.5 },
    pres: { rango: 20, rMin: 5, rMax: 80, nug: 0.05, sillMin: 0.01 },
    rad: { rango: 12, rMin: 3, rMax: 50, nug: 0.15, sillMin: 10 },
  };
  const CLASES = {             // bandas de color e isolíneas
    ta: { paso: 1, iso: 2 }, hr: { paso: 5, iso: 10 }, vv: { paso: 5, iso: 10 }, vmax: { paso: 10, iso: 20 },
    pres: { paso: 5, iso: 10 }, rad: { paso: 50, iso: 100 },
    prec: { cortes: [0.1, 0.5, 1, 2, 3, 5, 7.5, 10, 15, 20, 30, 40] },
    prec24: { cortes: [0.1, 1, 2, 5, 10, 15, 20, 30, 40, 50, 75, 100, 150, 200] },
  };
  const NOMBRE_METODO = { ked: "Kriging con deriva de altitud", ok: "Kriging ordinario", sk: "Kriging simple (lluvia, media 0)", idw: "IDW mejorado (residuos de altitud, 10 vecinas)" };
  const SUP = { capa: null, clave: "", rejilla: null, info: null, demPromesa: null };

  function puntosActuales() {
    const out = [];
    for (const e of S.est.values()) {
      if (!visible(e)) continue;
      const r = valor(e.id, S.idx, S.vari);
      if (r.v == null) continue;
      out.push({ e, v: r.v });
    }
    return out;
  }

  // rejilla fija sobre la isla: coordenadas Mercator para la imagen, km locales para el kriging,
  // máscara de tierra (rasterizando el contorno de GRAFCAN) y altitud (MDT Terrarium, zoom 11)
  function rejillaIsla() {
    if (SUP.rejilla) return Promise.resolve(SUP.rejilla);
    if (SUP.demPromesa) return SUP.demPromesa;
    const b = limitesIsla || L.latLngBounds([27.98, -16.95], [28.62, -16.10]);
    const Z = 11, p0 = mapa.project(b.getNorthWest(), Z), p1 = mapa.project(b.getSouthEast(), Z);
    const nx = 330, celda = (p1.x - p0.x) / nx, ny = Math.round((p1.y - p0.y) / celda);
    const lat0 = b.getCenter().lat, kx = 111.32 * Math.cos(lat0 * Math.PI / 180), ky = 110.57, lon0 = b.getCenter().lng;
    const X = new Float32Array(nx * ny), Y = new Float32Array(nx * ny), ALT = new Float32Array(nx * ny);
    // máscara: el contorno insular pintado en un lienzo del tamaño de la rejilla
    const cm = document.createElement("canvas"); cm.width = nx; cm.height = ny;
    const cx = cm.getContext("2d");
    if (anillosIsla) {
      cx.beginPath();
      for (const an of anillosIsla) {
        an.forEach((ll, i) => { const q = mapa.project(ll, Z); const u = (q.x - p0.x) / celda, v = (q.y - p0.y) / celda; i ? cx.lineTo(u, v) : cx.moveTo(u, v); });
        cx.closePath();
      }
      cx.fillStyle = "#000"; cx.fill("evenodd");
    } else { cx.fillRect(0, 0, nx, ny); }
    const mk = cx.getImageData(0, 0, nx, ny).data, MASK = new Uint8Array(nx * ny);
    const tiles = new Map();
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i, px = p0.x + (i + 0.5) * celda, py = p0.y + (j + 0.5) * celda;
      const ll = mapa.unproject([px, py], Z);
      X[k] = (ll.lng - lon0) * kx; Y[k] = (ll.lat - lat0) * ky;
      MASK[k] = mk[k * 4 + 3] > 100 ? 1 : 0;
      const t = `${Math.floor(px / 256)}/${Math.floor(py / 256)}`;
      if (!tiles.has(t)) tiles.set(t, []);
      tiles.get(t).push([k, px % 256 | 0, py % 256 | 0]);
    }
    SUP.demPromesa = Promise.all([...tiles.entries()].map(([t, lista]) => {
      const [tx, ty] = t.split("/").map(Number);
      return obtenerDEM(Z, tx, ty).then(dem => {
        for (const [k, u, v] of lista) ALT[k] = dem ? Math.max(0, dem[v * 256 + u]) : NaN;
        return !!dem;
      });
    })).then(oks => {
      SUP.rejilla = { nx, ny, X, Y, ALT, MASK, conMDT: oks.every(Boolean), kx, ky, lat0, lon0, Z, p0, celda,
        bounds: L.latLngBounds(mapa.unproject(p0, Z), mapa.unproject([p0.x + nx * celda, p0.y + ny * celda], Z)) };
      SUP.demPromesa = null;
      return SUP.rejilla;
    });
    return SUP.demPromesa;
  }

  function quitarSuperficie() {
    if (SUP.capa) { mapa.removeLayer(SUP.capa); SUP.capa = null; }
    if (SUP.iso) { mapa.removeLayer(SUP.iso); SUP.iso = null; }
    SUP.clave = ""; SUP.info = null;
  }

  async function actualizarSuperficie() {
    const cfg = VARS[S.vari];
    if (S.modo || !$("chk-superficie").checked || !cfg.sup) { quitarSuperficie(); return; }
    const pts = puntosActuales();
    const metodoSel = $("sel-metodo").value || "auto";
    const clave = [S.vari, S.idx, metodoSel, $("chk-relieve").checked, $("chk-isolineas").checked, pts.length,
      pts.reduce((s, p) => s + p.v, 0).toFixed(3)].join("|");
    if (clave === SUP.clave && SUP.capa) return;
    SUP.clave = clave;
    if (pts.length < 4) { quitarSuperficie(); return; }
    const R = await rejillaIsla();
    if (clave !== SUP.clave) return;                      // entretanto se pidió otra cosa
    let metodo = metodoSel === "auto" ? METODO_AUTO[S.vari] : metodoSel;
    if (metodo === "ked" && !R.conMDT) metodo = "ok";      // sin MDT no hay altitud en la rejilla
    const esPrec = S.vari === "prec" || S.vari === "prec24";
    if (esPrec && !pts.some(p => p.v >= (cfg.umbral || 0.1))) { quitarSuperficie(); SUP.clave = clave; SUP.info = { sinLluvia: true }; renderLeyenda(); return; }
    // la lluvia se interpola en raíz cuadrada (reparte mejor los valores extremos) y se deshace al final
    const tr = esPrec ? v => Math.sqrt(Math.max(0, v)) : v => v, inv = esPrec ? v => v * v : v => v;
    const P = pts.map(p => ({ x: (p.e.lon - R.lon0) * R.kx, y: (p.e.lat - R.lat0) * R.ky, v: tr(p.v), alt: p.e.alt || 0 }));
    const modelo = Interp.crearModelo(P, { metodo, def: VARIOG[S.vari], altitud: metodo === "idw" && R.conMDT, inv });
    let vmin = Infinity, vmax = -Infinity;
    for (const p of pts) { vmin = Math.min(vmin, p.v); vmax = Math.max(vmax, p.v); }
    const holg = (vmax - vmin) * 0.25;
    const lo = metodo === "ked" ? -Infinity : vmin - holg, hi = metodo === "ked" ? Infinity : vmax + holg;
    const G = new Float32Array(R.nx * R.ny).fill(NaN);
    for (let k = 0; k < G.length; k++) {
      if (!R.MASK[k]) continue;
      let v = inv(modelo.predecir(R.X[k], R.Y[k], R.ALT[k] || 0));
      v = Math.min(hi, Math.max(lo, v));
      if (S.vari === "hr") v = Math.min(100, Math.max(0, v));
      if (esPrec || S.vari === "vv" || S.vari === "vmax" || S.vari === "rad") v = Math.max(0, v);
      G[k] = v;
    }
    SUP.info = { metodo, rmse: modelo.rmse, variograma: modelo.info.variograma, n: pts.length };
    pintarRejilla(G, R, cfg);
    renderLeyenda();
  }

  function cortesDe(vari, vmin, vmax) {
    const c = CLASES[vari];
    if (c.cortes) return { bandas: c.cortes, iso: c.cortes };
    const a = Math.floor(vmin / c.paso) * c.paso, b = Math.ceil(vmax / c.paso) * c.paso, bandas = [], iso = [];
    for (let v = a; v <= b + 1e-9; v += c.paso) bandas.push(+v.toFixed(6));
    for (let v = Math.ceil(a / c.iso) * c.iso; v <= b + 1e-9; v += c.iso) iso.push(+v.toFixed(6));
    return { bandas, iso };
  }

  function pintarRejilla(G, R, cfg) {
    const { nx, ny } = R, E = 4, W = nx * E, H = ny * E;
    let gmin = Infinity, gmax = -Infinity;
    for (const v of G) if (v === v) { if (v < gmin) gmin = v; if (v > gmax) gmax = v; }
    const { bandas, iso } = cortesDe(S.vari, gmin, gmax);
    const colorBanda = v => {       // color del centro de la banda en la que cae v
      let i = 0; while (i < bandas.length && v >= bandas[i]) i++;
      if (i === 0) return cfg.umbral ? null : colorRGB(S.vari, bandas[0]);
      const a = bandas[i - 1], b = i < bandas.length ? bandas[i] : a + (a - (bandas[i - 2] ?? a - 1));
      return colorRGB(S.vari, (a + b) / 2);
    };
    const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
    const ctx = cv.getContext("2d"), img = ctx.createImageData(W, H), D = img.data;
    const relieve = $("chk-relieve").checked && R.conMDT;
    const az = 315 * Math.PI / 180, el = 45 * Math.PI / 180, dxm = (R.X[1] - R.X[0]) * 1000;
    for (let y = 0; y < H; y++) {
      const gy = (y + 0.5) / E - 0.5, j0 = Math.max(0, Math.min(ny - 2, Math.floor(gy))), fy = Math.min(1, Math.max(0, gy - j0));
      for (let x = 0; x < W; x++) {
        const gx = (x + 0.5) / E - 0.5, i0 = Math.max(0, Math.min(nx - 2, Math.floor(gx))), fx = Math.min(1, Math.max(0, gx - i0));
        const k = j0 * nx + i0, a = G[k], b = G[k + 1], c = G[k + nx], d = G[k + nx + 1];
        let v;
        if (a === a && b === b && c === c && d === d) v = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
        else { const kk = Math.round(gy) * nx + Math.round(gx); v = G[Math.max(0, Math.min(G.length - 1, kk))]; }
        if (!(v === v)) continue;
        if (cfg.umbral && v < cfg.umbral) continue;
        const col = colorBanda(v);
        if (!col) continue;
        let [r, g, bb] = col;
        if (relieve) {
          const i = Math.round(gx), j = Math.round(gy);
          if (i > 0 && i < nx - 1 && j > 0 && j < ny - 1) {
            const kk = j * nx + i;
            const dzdx = (R.ALT[kk + 1] - R.ALT[kk - 1]) / (2 * dxm), dzdy = (R.ALT[kk - nx] - R.ALT[kk + nx]) / (2 * dxm);
            const pend = Math.atan(1.5 * Math.hypot(dzdx, dzdy)), asp = Math.atan2(dzdy, -dzdx);
            let sh = Math.sin(el) * Math.cos(pend) + Math.cos(el) * Math.sin(pend) * Math.cos(az - Math.PI / 2 - asp);
            sh = 0.6 + 0.5 * Math.max(0, sh);
            r *= sh; g *= sh; bb *= sh;
          }
        }
        const o = (y * W + x) * 4;
        D[o] = r; D[o + 1] = g; D[o + 2] = bb; D[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const url = cv.toDataURL("image/png");
    const op = +$("rng-opacidad").value;
    if (SUP.capa) SUP.capa.setUrl(url);
    else SUP.capa = L.imageOverlay(url, R.bounds, { pane: "superficie", opacity: op, interactive: false, className: "capa-superficie" }).addTo(mapa);
    SUP.bandas = { bandas, umbral: cfg.umbral };
    pintarIsolineas(G, R, iso);
  }

  // isolíneas y sus valores como vectores (SVG) y texto HTML: nítidos a cualquier zoom y pantalla
  mapa.createPane("isolineas").style.zIndex = 360;
  function pintarIsolineas(G, R, iso) {
    if (SUP.iso) { mapa.removeLayer(SUP.iso); SUP.iso = null; }
    if (!$("chk-isolineas").checked) return;
    const { nx, ny, Z, p0, celda } = R;
    const aLL = (gx, gy) => mapa.unproject([p0.x + (gx + 0.5) * celda, p0.y + (gy + 0.5) * celda], Z);
    const segs = Interp.isolineas(G, nx, ny, iso);
    const grupo = L.layerGroup();
    const lineas = segs.map(([x1, y1, x2, y2]) => [aLL(x1, y1), aLL(x2, y2)]);
    if (lineas.length) L.polyline(lineas, { pane: "isolineas", color: "#000000", weight: 0.9, opacity: 0.7, interactive: false, smoothFactor: 0 }).addTo(grupo);
    // etiquetas: hasta 3 por nivel, repartidas a lo largo de sus segmentos
    const porNivel = new Map();
    for (const sg of segs) { if (!porNivel.has(sg[4])) porNivel.set(sg[4], []); porNivel.get(sg[4]).push(sg); }
    const puestas = [];
    for (const [z, lista] of porNivel) {
      if (lista.length < 10) continue;
      const n = Math.min(3, Math.floor(lista.length / 25) + 1), paso = Math.floor(lista.length / n);
      for (let q = Math.floor(paso / 2); q < lista.length; q += paso) {
        const sg = lista[q], gx = (sg[0] + sg[2]) / 2, gy = (sg[1] + sg[3]) / 2;
        if (puestas.some(([px, py]) => Math.hypot(px - gx, py - gy) < 18)) continue;   // sin amontonar
        puestas.push([gx, gy]);
        const t = z.toLocaleString("es-ES", { maximumFractionDigits: 1 });
        L.marker(aLL(gx, gy), { pane: "isolineas", interactive: false, keyboard: false,
          icon: L.divIcon({ className: "etq-iso", html: t, iconSize: null }) }).addTo(grupo);
      }
    }
    SUP.iso = grupo.addTo(mapa);
  }

  // ------------------------------------------------------------------ datos
  function valor(id, idx, vari) {
    const lista = S.porEst.get(id);
    if (!lista || !S.horas.length) return { v: null };
    const t = S.horas[idx];
    if (vari === "prec24") {
      let s = 0, n = 0;
      for (const o of lista) {
        if (o.t > t - 24 * MS_H && o.t <= t && o.prec != null) { s += o.prec; n++; }
      }
      return n ? { v: s, n } : { v: null };
    }
    const k = VARS[vari].k || 1;
    const o = S.porHora.get(t)?.get(id);
    if (o && o[vari] != null) return { v: o[vari] * k, dv: o.dv };
    if (idx === S.horas.length - 1) {                // tiempo real: último dato en 3 h
      for (let j = lista.length - 1; j >= 0; j--) {
        const p = lista[j];
        if (p.t < t - 3 * MS_H) break;
        if (p.t <= t && p[vari] != null) return { v: p[vari] * k, dv: p.dv, viejo: true, t: p.t };
      }
    }
    return { v: null };
  }

  async function cargarVentana(irAlFinal) {
    const r = await DATOS.ventana(S.horasVisor);
    const estabaAlFinal = irAlFinal || S.idx >= S.horas.length - 1;
    S.est = new Map(r.estaciones.map(e => [e.id, { ...e }]));
    S.cacheTend = "";
    S.porHora = new Map(); S.porEst = new Map();
    const set = new Set();
    for (const o of r.obs) {
      o.t = Date.parse(o.fecha);
      set.add(o.t);
      if (!S.porHora.has(o.t)) S.porHora.set(o.t, new Map());
      S.porHora.get(o.t).set(o.estacion_id, o);
      if (!S.porEst.has(o.estacion_id)) S.porEst.set(o.estacion_id, []);
      S.porEst.get(o.estacion_id).push(o);
    }
    S.horas = [...set].sort((a, b) => a - b);
    const rng = $("rng-tiempo");
    rng.max = Math.max(0, S.horas.length - 1);
    if (estabaAlFinal) S.idx = S.horas.length - 1;
    S.idx = Math.min(S.idx, S.horas.length - 1);
    rng.value = S.idx;
    construirFiltros();
    construirMarcadores();
    ajustarPeriodo();
    render();
    if (S.sel) abrirCajon(S.sel, true);
  }

  // ------------------------------------------------------------------ marcadores
  const capaMarc = L.layerGroup().addTo(mapa);
  const marcadores = new Map();
  function construirMarcadores() {
    capaMarc.clearLayers(); marcadores.clear();
    for (const e of S.est.values()) {
      const m = L.marker([e.lat, e.lon], { icon: L.divIcon({ className: "", html: "" }), riseOnHover: true });
      m.on("click", () => abrirCajon(e.id));
      m.bindTooltip("", { direction: "top", offset: [0, -8] });
      marcadores.set(e.id, m);
    }
  }

  function flechaSVG(dir, color) {
    // dirección meteorológica = de dónde viene → la flecha apunta hacia donde va
    return `<svg class="fl" viewBox="-16 -16 32 32"><g transform="rotate(${(dir + 180) % 360})">
      <path d="M0,-13 L5,-3 L1.6,-4 L1.6,9 L-1.6,9 L-1.6,-4 L-5,-3 Z" fill="${color}" stroke="#000" stroke-width=".8" opacity=".95"/></g></svg>`;
  }

  function renderMarcadores() {
    const etiquetas = $("chk-etiquetas").checked;
    const flechas = $("chk-flechas").checked && (S.vari === "vv" || S.vari === "vmax");
    for (const [id, m] of marcadores) {
      const e = S.est.get(id);
      if (!visible(e)) { capaMarc.removeLayer(m); continue; }
      capaMarc.addLayer(m);
      const r = valor(id, S.idx, S.vari);
      const sin = r.v == null;
      const col = sin ? "#b8c0ca" : css(colorRGB(S.vari, r.v));
      const cls = ["mk", e.fuente === "AGROCABILDO" ? "agro" : e.fuente === "GRAFCAN" ? "gc" : "", sin ? "sin" : "", r.viejo ? "viejo" : ""].join(" ");
      let html = `<div class="${cls}">`;
      if (flechas && !sin && r.dv != null && r.v > 1) html += flechaSVG(r.dv, col);
      else html += `<div class="p" style="background:${col}"></div>`;
      if (etiquetas && !sin) html += `<div class="val">${fmt(S.vari, r.v)}</div>`;
      html += "</div>";
      m.setIcon(L.divIcon({ className: "", html, iconSize: [0, 0] }));
      const hace = r.viejo ? ` <span style="color:#b7791f">(${G.fmtHora.format(r.t)})</span>` : "";
      m.setTooltipContent(`<b>${esc(e.nombre)}</b> <span style="color:#5f6b7a">· ${e.fuente} · ${Math.round(e.alt ?? 0)} m</span><br>${VARS[S.vari].n}: <b>${fmt(S.vari, r.v)} ${VARS[S.vari].u}</b>${hace}`);
    }
  }

  // ------------------------------------------------------------------ paneles
  function construirSelector() {
    for (const cont of [$("selector-variable"), $("chips")]) {
      cont.innerHTML = "";
      for (const [k, c] of Object.entries(VARS)) {
        const b = document.createElement("button");
        b.textContent = c.n; b.dataset.v = k;
        if (k === S.vari && !S.modo) b.classList.add("activo");       // Temperatura marcada desde el principio
        b.onclick = () => { S.vari = k; S.modo = null; render(true); b.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" }); };
        cont.appendChild(b);
        if (k === "prec24") {
          const br = document.createElement("button");
          br.textContent = "Radar AEMET"; br.dataset.v = "radar"; br.className = "op-radar";
          br.onclick = () => { S.modo = "radar"; render(true); br.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" }); };
          cont.appendChild(br);
        }
      }
      const bc = document.createElement("button");
      bc.textContent = "Cámaras web"; bc.dataset.v = "camaras"; bc.className = "op-camaras";
      bc.onclick = () => { S.modo = "camaras"; render(true); bc.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" }); };
      cont.appendChild(bc);
    }
  }

  function casillas(cont, items, ocultas) {
    cont.innerHTML = items.map(([k, t, n]) =>
      `<label class="fila"><input type="checkbox" data-k="${esc(k)}" ${ocultas.has(k) ? "" : "checked"}> ${esc(t)} <small>(${n})</small></label>`).join("");
    cont.querySelectorAll("input").forEach(i => i.onchange = () => {
      i.checked ? ocultas.delete(i.dataset.k) : ocultas.add(i.dataset.k);
      S.cacheTend = ""; render(true);
    });
  }
  function construirFiltros() {
    const ests = [...S.est.values()];
    const fuentes = [...new Set(ests.map(e => e.fuente))].sort();
    casillas($("filtro-fuentes"), fuentes.map(f => [f, NOMBRE_FUENTE(f), ests.filter(e => e.fuente === f).length]), S.fuentesOcultas);
  }
  function construirPeriodo() {
    const cont = $("filtro-periodo");
    const ops = [[24, "24 h"], [72, "72 h"], [168, "7 días"]].filter(([h]) => h <= S.horasVisor);
    cont.closest(".grupo").style.display = ops.length > 1 ? "" : "none";   // con 24 h no hay nada que elegir
    S.periodoH = Math.min(S.periodoH, S.horasVisor);
    cont.innerHTML = ops.map(([h, t]) => `<button data-h="${h}">${t}</button>`).join("");
    cont.querySelectorAll("button").forEach(b => b.onclick = () => { S.periodoH = +b.dataset.h; S.cacheTend = ""; ajustarPeriodo(); render(); });
  }
  function ajustarPeriodo() {
    const n = S.horas.length, rng = $("rng-tiempo");
    rng.min = Math.max(0, n - S.periodoH);
    rng.max = Math.max(0, n - 1);
    if (S.idx < +rng.min) S.idx = +rng.min;
    rng.value = S.idx;
    $("filtro-periodo").querySelectorAll("button").forEach(b => b.classList.toggle("activo", +b.dataset.h === S.periodoH));
  }

  function renderLeyenda() {
    if (S.modo === "radar") { leyendaRadar(); return; }
    if (S.modo === "camaras") {
      $("leyenda").innerHTML = `<b>Cámaras web</b> <span style="color:#5f6b7a">(${S.nCamaras ?? "…"})</span>
        <div class="nota">Pulsa una cámara para ver la imagen. Fuente: <a href="https://www.windy.com/" target="_blank" rel="noopener">windy.com</a></div>`;
      return;
    }
    const c = VARS[S.vari], ramp = RAMPAS[c.r];
    const marcas = [0, .25, .5, .75, 1].map(t => {
      const tt = c.raiz ? t * t : t;
      return c.dom[0] + (c.dom[1] - c.dom[0]) * tt;
    });
    let nota = "";
    if ($("chk-superficie").checked && SUP.info) {
      const I = SUP.info;
      if (I.sinLluvia) nota = "Sin lluvia en la red: no hay superficie";
      else {
        nota = NOMBRE_METODO[I.metodo] + ` · ${I.n} estaciones`;
        if (I.variograma) nota += ` · alcance ${Math.round(I.variograma.rango)} km`;
        if (I.rmse != null) nota += ` · error de validación cruzada ±${I.rmse.toFixed(c.dec || 1).replace(".", ",")} ${c.u}`;
      }
    }
    if (S.vari === "vmax" || S.vari === "vv") nota = "AgroCabildo: racha ≈ máx. de medias diezminutales";
    $("leyenda").innerHTML = `<b>${c.n}</b> <span style="color:#5f6b7a">(${c.u})</span>
      <div class="barra" style="background:linear-gradient(90deg,${ramp.join(",")})"></div>
      <div class="marcas">${marcas.map(v => `<span>${Math.round(v)}</span>`).join("")}</div>
      ${nota ? `<div class="nota">${nota}</div>` : ""}
      <div class="nota">● AEMET &nbsp; ■ AgroCabildo &nbsp; ◆ GRAFCAN</div>`;
  }

  function extremos(vari) {
    const pts = [];
    for (const e of S.est.values()) {
      if (!visible(e)) continue;
      const r = valor(e.id, S.idx, vari);
      if (r.v != null) pts.push({ e, v: r.v, dv: r.dv });
    }
    if (!pts.length) return null;
    return { pts, max: pts.reduce((a, b) => b.v > a.v ? b : a), min: pts.reduce((a, b) => b.v < a.v ? b : a),
      media: pts.reduce((s, p) => s + p.v, 0) / pts.length };
  }
  // ------------------------------------------------------------------ avisos AEMET (Tenerife)
  const URL_AVISOS = "https://www.aemet.es/es/eltiempo/prediccion/avisos?k=coo";
  const NIV_TXT = { verde: "Sin avisos", amarillo: "Amarillo", naranja: "Naranja", rojo: "Rojo" };
  const fmtAviso = new Intl.DateTimeFormat("es-ES", { timeZone: "Atlantic/Canary", weekday: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const fAv = iso => iso ? fmtAviso.format(Date.parse(iso)).replace(",", "") : "?";
  function htmlAvisos() {
    const a = S.avisos;
    const url = (a && a.url) || URL_AVISOS;
    let prev = "", nivel = "gris", valor = "—", det = "consultando AEMET…", tip = "Avisos de AEMET para Tenerife";
    if (a && !a.ok) { det = "sin conexión con AEMET · ver web"; tip = `No se pudieron leer los avisos: ${a.error || ""}`; }
    else if (a) {
      nivel = a.nivel || "verde";
      valor = NIV_TXT[nivel];
      const lst = a.avisos || [];
      if (!lst.length) det = "sin avisos en vigor ni previstos";
      else {
        const p = lst[0];
        const zona = p.zona.replace(/ de Tenerife$/i, "");
        det = `${p.fenomeno} · ${zona} · ${p.activo ? "en vigor hasta " + fAv(p.fin) : "desde " + fAv(p.inicio)}` +
              (lst.length > 1 ? ` · +${lst.length - 1}` : "");
        if (!lst.some(x => x.nivel === nivel && x.activo)) prev = "previsto";
      }
      tip = lst.length ? lst.map(x => `${NIV_TXT[x.nivel]} · ${x.fenomeno} · ${x.zona} · ${fAv(x.inicio)} → ${fAv(x.fin)}${x.activo ? " (en vigor)" : ""}`).join("\n")
                       : "Sin avisos para Tenerife";
      tip += `\nActualizado: ${fAv(a.actualizado)} · Pulsa para abrir los avisos de Canarias en AEMET`;
    }
    return `<a id="kpi-avisos" class="kpi avisos-aemet n-${nivel}" href="${esc(url)}" target="_blank" rel="noopener" title="${esc(tip)}">` +
      `<div class="t">Avisos AEMET · Tenerife <span class="ext">↗</span></div><div class="v">${esc(valor)}${prev ? ` <small>${prev}</small>` : ""}</div><div class="d">${esc(det)}</div></a>`;
  }
  function pintarAvisos() {
    const viejo = $("kpi-avisos");
    if (viejo) viejo.outerHTML = htmlAvisos();
    else $("kpis").insertAdjacentHTML("afterbegin", htmlAvisos());
  }
  async function cargarAvisos(forzar) {
    if (!forzar && S.avisosT && Date.now() - S.avisosT < 5 * 60 * 1000) return;
    S.avisosT = Date.now();
    try { S.avisos = await DATOS.avisos(); } catch (err) { if (!S.avisos) S.avisos = { ok: false, error: String(err) }; }
    pintarAvisos();
  }

  // ------------------------------------------------------------------ temperatura en el PN Cañadas del Teide
  function htmlCanadas() {
    const ests = [...S.est.values()].filter(enCanadas);
    const vacio = d => `<div id="kpi-canadas" class="kpi canadas"><div class="t">Temperatura en PN Cañadas del Teide</div><div class="v">— <small>°C</small></div><div class="d">${d}</div></div>`;
    if (!ests.length) return vacio("ninguna estación dentro del Parque Nacional");
    const media = i => {
      const m = S.porHora.get(S.horas[i]); let s = 0, n = 0;
      for (const e of ests) { const o = m?.get(e.id); if (o && o.ta != null) { s += o.ta; n++; } }
      return n ? s / n : null;
    };
    const ahora = media(S.idx);
    const ini = Math.max(0, S.idx - 23), serie = [];
    let tmax = -Infinity, tmin = Infinity;
    for (let i = ini; i <= S.idx; i++) {
      serie.push(media(i));
      const m = S.porHora.get(S.horas[i]);
      for (const e of ests) { const o = m?.get(e.id); if (o && o.ta != null) { tmax = Math.max(tmax, o.ta); tmin = Math.min(tmin, o.ta); } }
    }
    if (ahora == null) return vacio(`sin dato a esta hora · ${ests.map(e => e.nombre).join(", ")}`);
    const vals = serie.filter(v => v != null), lo = Math.min(...vals), hi = Math.max(...vals), W = 120, H = 34;
    const pts = serie.map((v, i) => v == null ? null : `${(i / Math.max(1, serie.length - 1) * W).toFixed(1)},${(H - 3 - (v - lo) / Math.max(0.5, hi - lo) * (H - 6)).toFixed(1)}`).filter(Boolean).join(" ");
    const nombres = ests.map(e => `${e.nombre} (${Math.round(e.alt)} m)`).join(", ");
    return `<button id="kpi-canadas" class="kpi canadas" title="Estaciones: ${esc(nombres)}" ${ests.length === 1 ? `data-id="${esc(ests[0].id)}"` : ""}>
      <div class="t">Temperatura en PN Cañadas del Teide</div>
      <div class="fila-c"><div class="v">${fmt("ta", ahora)} <small>°C</small></div>
      <svg class="spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true"><polyline points="${pts}"/></svg></div>
      <div class="d">24 h: máx. ${fmt("ta", tmax)} · mín. ${fmt("ta", tmin)} °C · ${ests.length === 1 ? esc(ests[0].nombre) : ests.length + " estaciones"}</div></button>`;
  }

  function renderKPIs() {
    const k = (t, v, u, d) => `<div class="kpi"><div class="t">${t}</div><div class="v">${v} <small>${u}</small></div><div class="d" title="${esc(d)}">${esc(d)}</div></div>`;
    const lugar = p => `${p.e.nombre} · ${Math.round(p.e.alt ?? 0)} m`;
    const T = extremos("ta"), P = extremos("prec24"), R = extremos("vmax");
    const total = [...S.est.values()].filter(visible);
    const conDato = total.filter(e => S.porHora.get(S.horas[S.idx])?.has(e.id) || valor(e.id, S.idx, "ta").v != null);
    const porF = f => conDato.filter(e => e.fuente === f).length;
    // arriba: solo avisos AEMET · bajo el mapa: dos filas de tres indicadores
    $("kpis").innerHTML = htmlAvisos() + htmlCanadas();
    const bc = $("kpi-canadas"); if (bc && bc.dataset.id) bc.onclick = () => abrirCajon(bc.dataset.id);
    $("kpis-mapa").innerHTML =
      k("Temperatura media", T ? fmt("ta", T.media) : "—", "°C", T ? `media de ${T.pts.length} estaciones` : "sin datos") +
      k("Máxima", T ? fmt("ta", T.max.v) : "—", "°C", T ? lugar(T.max) : "") +
      k("Mínima", T ? fmt("ta", T.min.v) : "—", "°C", T ? lugar(T.min) : "") +
      k("Lluvia 24 h máx.", P ? fmt("prec24", P.max.v) : "—", "mm", P ? (P.max.v >= 0.1 ? lugar(P.max) : "sin lluvia en la red") : "") +
      k("Racha máxima", R ? fmt("vmax", R.max.v) : "—", "km/h", R ? lugar(R.max) : "") +
      k("Estaciones activas", conDato.length, `/ ${total.length}`, `AEMET ${porF("AEMET")} · AgroCabildo ${porF("AGROCABILDO")}` + (porF("GRAFCAN") ? ` · GRAFCAN ${porF("GRAFCAN")}` : ""));
  }

  function renderTop() {
    const pts = puntosActuales().sort((a, b) => b.v - a.v).slice(0, 8);
    $("tit-top").textContent = `Ranking · ${VARS[S.vari].n} · 8 valores más altos`;
    if (!pts.length) { $("g-top").innerHTML = `<div class="vacio">Sin datos en la hora seleccionada</div>`; return; }
    const max = Math.max(...pts.map(p => p.v), 1e-9), min = Math.min(0, ...pts.map(p => p.v));
    $("g-top").innerHTML = pts.map(p => `<button class="barra-fila" data-id="${esc(p.e.id)}" title="${esc(p.e.nombre)}">
      <span class="nom">${esc(p.e.nombre)}</span><span class="pista"><div style="width:${Math.max(1, (p.v - min) / (max - min) * 100).toFixed(1)}%"></div></span>
      <span class="val">${fmt(S.vari, p.v)}</span></button>`).join("");
    $("g-top").querySelectorAll("button").forEach(b => b.onclick = () => abrirCajon(b.dataset.id));
  }

  const COLS_TABLA = [["nombre", "Estación"], ["fuente", "Fuente"], ["alt", "Alt. (m)"], ["ta", "T (°C)"], ["hr", "HR (%)"],
    ["prec24", "Prec. 24 h (mm)"], ["vv", "Viento (km/h)"], ["vmax", "Racha (km/h)"], ["dv", "Dir."]];
  const PUNTOS = ["N", "NE", "E", "SE", "S", "SO", "O", "NO"];
  const rumbo = d => d == null ? "—" : PUNTOS[Math.round(d / 45) % 8];
  function renderTabla() {
    const txt = S.texto.trim().toLowerCase();
    const filas = [];
    for (const e of S.est.values()) {
      if (!visible(e) || (txt && !e.nombre.toLowerCase().includes(txt))) continue;
      const f = { id: e.id, nombre: e.nombre, fuente: NOMBRE_FUENTE(e.fuente), alt: e.alt };
      for (const v of ["ta", "hr", "prec24", "vv", "vmax"]) f[v] = valor(e.id, S.idx, v).v;
      f.dv = valor(e.id, S.idx, "vv").dv ?? null;
      filas.push(f);
    }
    const { col, desc } = S.orden;
    filas.sort((a, b) => {
      const x = a[col], y = b[col];
      if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
      const r = typeof x === "string" ? x.localeCompare(y, "es") : x - y;
      return desc ? -r : r;
    });
    const t = S.horas[S.idx];
    $("tit-tabla").textContent = `Estaciones · ${filas.length} · ${t ? G.fmtCompleto.format(t) : ""}`;
    const celda = (v, x) => x == null ? `<td class="sd">—</td>` : `<td>${v}</td>`;
    $("tabla").innerHTML = `<thead><tr>${COLS_TABLA.map(([c, n]) => `<th><button data-c="${c}">${n}${c === col ? (desc ? " ▼" : " ▲") : ""}</button></th>`).join("")}</tr></thead><tbody>` +
      filas.map(f => `<tr data-id="${esc(f.id)}"><td>${esc(f.nombre)}</td><td>${f.fuente}</td>${celda(f.alt == null ? "" : Math.round(f.alt).toLocaleString("es-ES"), f.alt)}` +
        `${celda(fmt("ta", f.ta), f.ta)}${celda(fmt("hr", f.hr), f.hr)}${celda(fmt("prec24", f.prec24), f.prec24)}${celda(fmt("vv", f.vv), f.vv)}${celda(fmt("vmax", f.vmax), f.vmax)}` +
        `${celda(rumbo(f.dv), f.dv)}</tr>`).join("") + "</tbody>";
    $("tabla").querySelectorAll("th button").forEach(b => b.onclick = () => {
      const c = b.dataset.c;
      S.orden = { col: c, desc: S.orden.col === c ? !S.orden.desc : !["nombre", "fuente"].includes(c) };
      renderTabla();
    });
    $("tabla").querySelectorAll("tbody tr").forEach(tr => tr.onclick = () => abrirCajon(tr.dataset.id));
  }

  function renderRosa() {
    const sect = new Array(8).fill(0); let n = 0, suma = 0, racha = null;
    for (const e of S.est.values()) {
      if (!visible(e)) continue;
      const r = valor(e.id, S.idx, "vv");
      if (r.v == null) continue;
      n++; suma += r.v;
      if (r.dv != null) sect[Math.round(r.dv / 45) % 8] += Math.max(r.v, 0.5);
      const g = valor(e.id, S.idx, "vmax");
      if (g.v != null && (!racha || g.v > racha.v)) racha = { v: g.v, e };
    }
    if (!n) { $("g-rosa").innerHTML = `<div class="vacio">Sin datos de viento en la hora seleccionada</div>`; return; }
    const mx = Math.max(...sect, 1e-9), dom = sect.indexOf(Math.max(...sect)), azul = AZUL();
    const petalos = sect.map((w, i) => {
      if (!w) return "";
      const r = 12 + 38 * w / mx, a0 = (i * 45 - 18) * Math.PI / 180, a1 = (i * 45 + 18) * Math.PI / 180;
      const p = a => `${(r * Math.sin(a)).toFixed(1)},${(-r * Math.cos(a)).toFixed(1)}`;
      return `<path d="M0,0 L${p(a0)} A${r.toFixed(1)},${r.toFixed(1)} 0 0 1 ${p(a1)} Z" fill="${azul}" opacity="${(0.35 + 0.65 * w / mx).toFixed(2)}"/>`;
    }).join("");
    $("g-rosa").innerHTML = `<div class="rosa"><svg viewBox="-62 -62 124 124" width="150" height="150" role="img" aria-label="Rosa de vientos de la red: dominante del ${PUNTOS[dom]}">
      <circle r="50" fill="none" stroke="#dfe3e8"/><circle r="31" fill="none" stroke="#e6e9ee"/><line x1="-50" x2="50" stroke="#e6e9ee"/><line y1="-50" y2="50" stroke="#e6e9ee"/>${petalos}
      <text y="-53" font-size="10" text-anchor="middle" fill="#5f6b7a">N</text><text x="54" y="3.5" font-size="10" fill="#5f6b7a">E</text>
      <text y="60" font-size="10" text-anchor="middle" fill="#5f6b7a">S</text><text x="-61" y="3.5" font-size="10" fill="#5f6b7a">O</text></svg>
      <div class="rosa-texto"><div><b>Dominante:</b> ${PUNTOS[dom]}</div><div><b>Medio de la red:</b> ${fmt("vv", suma / n)} km/h (${n} est.)</div>
      ${racha ? `<div><b>Racha máxima:</b> ${fmt("vmax", racha.v)} km/h · ${esc(racha.e.nombre)}</div>` : ""}
      <div style="color:#5f6b7a;font-size:12px">Pétalos ponderados por la velocidad media</div></div></div>`;
  }

  function renderPerfil() {
    const pts = puntosActuales();
    const opc = { etiquetaX: VARS[S.vari].u, unidad: VARS[S.vari].u, alClic: p => abrirCajon(p.id) };
    if (S.vari === "ta" && pts.length > 2) {
      const t0 = pts.reduce((s, p) => s + p.v + LAPSE * (p.e.alt || 0), 0) / pts.length;
      opc.lineaRef = [[+(t0).toFixed(1), 0], [+(t0 - LAPSE * 3700).toFixed(1), 3700]];
    }
    G.perfil($("perfil"), pts.map(p => ({ x: +p.v.toFixed(VARS[S.vari].dec), y: p.e.alt, id: p.e.id,
      color: css(colorRGB(S.vari, p.v)), nombre: p.e.nombre, fuente: p.e.fuente })), opc);
  }

  function renderTiempo() {
    const t = S.horas[S.idx];
    if (t == null) { $("lbl-tiempo").textContent = "sin datos"; return; }
    const n = S.porHora.get(t)?.size || 0;
    const fin = S.idx === S.horas.length - 1;
    $("lbl-tiempo").innerHTML = `${G.fmtCompleto.format(t)} <small>h. canaria · ${n} est.${fin ? " · último dato" : ""}</small>`;
    $("tit-mapa").textContent = S.modo === "camaras" ? "Cámaras web abiertas · Tenerife" : S.modo === "radar" ? "Radar de AEMET · reflectividad cada 10 min" : `${VARS[S.vari].n} (${VARS[S.vari].u}) · ${G.fmtCompleto.format(t)}`;
  }

  let temporizadorSup = null;
  function render(cambioVariable) {
    const activa = S.modo || S.vari;
    document.querySelectorAll("#selector-variable button, #chips button").forEach(b => b.classList.toggle("activo", b.dataset.v === activa));
    mapa.getContainer().classList.toggle("modo-camaras", !!S.modo);
    mapa.getContainer().classList.toggle("modo-radar", S.modo === "radar");
    if (S.modo === "camaras") cargarCamaras(); else mapa.removeLayer(capaCamaras);
    modoRadar(S.modo === "radar");
    renderTiempo(); renderMarcadores(); renderLeyenda(); renderKPIs(); renderPerfil();
    renderTop(); renderTabla(); renderRosa();
    clearTimeout(temporizadorSup);
    temporizadorSup = setTimeout(() => actualizarSuperficie().catch(e => console.error(e)), cambioVariable ? 0 : 60);
  }

  // ------------------------------------------------------------------ cajón de estación
  // ------------------------------------------------------------------ cámaras web abiertas (inventario de windy.com)
  // El inventario lo descarga el servidor (GitHub Actions o gemelo.py); la imagen se ve en el reproductor de Windy.
  const capaCamaras = L.layerGroup();
  const iconoCam = L.divIcon({ className: "ic-cam", iconSize: [22, 22], iconAnchor: [11, 11],
    html: `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="#fff" d="M4 7h3l2-2h6l2 2h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1zm8 3a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z"/></svg>` });
  let camarasCargadas = false;
  async function cargarCamaras() {
    if (S.modo !== "camaras") return;
    if (!camarasCargadas) {
      let d;
      try { d = await DATOS.camaras(); } catch (err) { d = { ok: false, error: err.message, camaras: [] }; }
      const lista = (d && d.camaras) || [];
      S.nCamaras = lista.length; renderLeyenda(); renderTiempo();
      if (!lista.length) { mostrarAviso(d && d.error ? `Cámaras no disponibles: ${d.error}` : "No hay cámaras de windy.com en Tenerife ahora mismo."); return; }
      for (const w of lista) {
        const m = L.marker([w.lat, w.lon], { icon: iconoCam, pane: "camaras", title: w.titulo });
        m.bindPopup(() => {
          const visor = w.reproductor
            ? `<iframe src="${esc(w.reproductor)}" title="${esc(w.titulo)}" loading="lazy" allowfullscreen></iframe>`
            : `<div class="sin-visor">Vista previa no disponible</div>`;
          return `<div class="pop-cam"><b>${esc(w.titulo)}</b>${w.lugar ? `<div class="meta">${esc(w.lugar)}</div>` : ""}${visor}` +
            `<a class="abrir" href="${esc(w.enlace)}" target="_blank" rel="noopener">Abrir la cámara en windy.com ↗</a>` +
            `<div class="credito">Webcams provided by <a href="https://www.windy.com/" target="_blank" rel="noopener">windy.com</a> — <a href="https://www.windy.com/webcams/add" target="_blank" rel="noopener">add a webcam</a></div></div>`;
        }, { maxWidth: 360, minWidth: 300 });
        m.addTo(capaCamaras);
      }
      camarasCargadas = true;
    }
    capaCamaras.addTo(mapa);
  }
  // ------------------------------------------------------------------ radar de AEMET (fotogramas de 10 min)
  mapa.createPane("radar").style.zIndex = 450;
  const RADAR_CENTRO = [28.036, -15.609], RADAR_RADIO = 248000;   // del ajuste de la imagen de AEMET
  const R = { ind: null, i: -1, capa: null, play: null, refresco: null, vistaPrevia: null, rango: 18, paquetes: new Map() };
  // imagen de un fotograma: en la web van agrupados en paquetes horarios (base64); en local, una URL por imagen
  async function urlFotograma(f) {
    if (!f.paquete) return DATOS.radarImg(f.archivo);
    if (!R.paquetes.has(f.paquete)) R.paquetes.set(f.paquete, json(fresco("data/radar/" + f.paquete)).catch(() => ({})));
    const p = await R.paquetes.get(f.paquete);
    return p[f.t] ? "data:image/png;base64," + p[f.t] : null;
  }
  const RADAR_MMH = { 12: "0,2", 18: "0,5", 24: "1,2", 30: "2,7", 36: "6,5", 42: "15", 48: "37", 54: "87", 60: "205", 66: "490", 72: "> 1000" };
  const fmtRad = new Intl.DateTimeFormat("es-ES", { timeZone: "Atlantic/Canary", hour: "2-digit", minute: "2-digit" });
  async function cargarRadar() {
    try { R.ind = await DATOS.radar(); } catch (err) { R.ind = { fotogramas: [], error: err.message }; }
    const n = (R.ind.fotogramas || []).length;
    if (R.i < 0 || R.i >= n - 2) R.i = n - 1;          // por defecto (y si se estaba en el final), el último
    const vivos = new Set((R.ind.fotogramas || []).map(f => f.paquete));
    for (const k of [...R.paquetes.keys()]) if (!vivos.has(k)) R.paquetes.delete(k);
    const ult = (R.ind.fotogramas || []).at(-1);
    if (ult?.paquete) R.paquetes.delete(ult.paquete);   // el paquete de la hora en curso crece: se vuelve a pedir
    pintarRadar(); leyendaRadar();
  }
  async function pintarRadar() {
    const f = R.ind?.fotogramas?.[R.i];
    if (!f) { if (R.capa) { mapa.removeLayer(R.capa); R.capa = null; } return; }
    const pedido = R.i;
    const url = await urlFotograma(f), b = R.ind.bounds;
    if (pedido !== R.i || !url || !R.activo) return;        // llegó tarde (otro fotograma pedido) o modo cerrado
    if (!R.capa) R.capa = L.imageOverlay(url, b, { pane: "radar", opacity: 0.85, interactive: false, className: "capa-radar" }).addTo(mapa);
    else R.capa.setUrl(url);
  }
  function leyendaRadar() {
    if (S.modo !== "radar") return;
    const fs = R.ind?.fotogramas || [], f = fs[Math.max(0, Math.min(fs.length - 1, R.i))];
    const clases = (R.ind?.leyenda || []).map(c => `<span class="rc" style="background:${c.color}" title="${c.dbz} dBZ ≈ ${RADAR_MMH[c.dbz]} mm/h"></span>`).join("");
    const hace = f ? Math.round((Date.now() - Date.parse(f.t)) / 60000) : null;
    $("leyenda").innerHTML = `<b>Radar · reflectividad</b> <span style="color:#5f6b7a">(dBZ)</span>
      <div class="radar-escala">${clases}</div>
      <div class="radar-num"><span>12</span><span>30</span><span>48</span><span>72</span></div>
      <div class="nota">≈ 0,2 · 2,7 · 37 · &gt;1000 mm/h (Marshall-Palmer, orientativo)</div>
      ${fs.length ? `<div class="radar-ctrl">
        <button id="rad-ant" title="Anterior">◀</button><button id="rad-play" title="Animar">${R.play ? "❚❚" : "▶"}</button><button id="rad-sig" title="Siguiente">▶︎</button>
        <input type="range" id="rad-pos" min="0" max="${fs.length - 1}" value="${R.i}">
      </div>
      <div class="radar-rango">Animar: ${[[6, "1 h"], [18, "3 h"], [72, "12 h"], [144, "24 h"]].map(([v, t]) =>
        `<button data-r="${v}" class="${R.rango === v ? "activo" : ""}">${t}</button>`).join("")}</div>
      <div class="nota"><b>${fmtRad.format(Date.parse(f.t))}</b> h. canaria${hace != null ? (hace < 120 ? ` · hace ${hace} min` : ` · hace ${Math.round(hace / 60)} h`) : ""} · ${fs.length} imágenes (24 h)</div>`
      : `<div class="nota">${R.ind?.error ? "Radar no disponible: " + esc(R.ind.error) : "Todavía no hay imágenes de radar."}</div>`}
      <div class="nota">El radar no ve bien la llovizna de alisio por debajo del haz. Fuente: © AEMET</div>`;
    const ir = i => { R.i = Math.max(0, Math.min(fs.length - 1, i)); pintarRadar(); leyendaRadar(); };
    if ($("rad-ant")) {
      $("rad-ant").onclick = () => ir(R.i - 1);
      $("rad-sig").onclick = () => ir(R.i + 1);
      $("rad-pos").oninput = e => ir(+e.target.value);
      const inicio = () => Math.max(0, fs.length - R.rango);
      $("rad-play").onclick = () => {
        if (R.play) { clearInterval(R.play); R.play = null; leyendaRadar(); return; }
        if (R.i >= fs.length - 1 || R.i < inicio()) R.i = inicio();
        R.play = setInterval(() => ir(R.i >= fs.length - 1 ? inicio() : R.i + 1), R.rango > 72 ? 250 : R.rango > 18 ? 400 : 700);
        pintarRadar(); leyendaRadar();
      };
      document.querySelectorAll("#leyenda .radar-rango button").forEach(bt => bt.onclick = () => {
        R.rango = +bt.dataset.r;
        if (R.play) { clearInterval(R.play); R.play = null; $("rad-play").onclick(); } else leyendaRadar();
      });
    }
  }
  function modoRadar(activo) {
    if (activo && !R.activo) {
      R.activo = true;
      R.vistaPrevia = { c: mapa.getCenter(), z: mapa.getZoom() };
      mapa.setMaxBounds(null); mapa.setMinZoom(6);
      // todo el archipiélago con el círculo de alcance del radar (≈ 248 km alrededor de Gran Canaria)
      ponerFondo();
      R.circulo = L.circle(RADAR_CENTRO, { radius: RADAR_RADIO, pane: "radar", fill: false, color: AZUL(), weight: 1.5,
        dashArray: "6 5", opacity: .9, interactive: false }).addTo(mapa);
      R.centro = L.circleMarker(RADAR_CENTRO, { radius: 4, pane: "radar", color: "#fff", weight: 1.5, fillColor: AZUL(),
        fillOpacity: 1, interactive: true }).bindTooltip("Radar de AEMET (Gran Canaria)").addTo(mapa);
      mapa.fitBounds(R.circulo.getBounds(), { padding: [6, 6], animate: false });
      cargarRadar();
      R.refresco = setInterval(cargarRadar, 5 * 60 * 1000);
    } else if (!activo && R.activo) {
      R.activo = false;
      clearInterval(R.refresco); clearInterval(R.play); R.play = null;
      if (R.capa) { mapa.removeLayer(R.capa); R.capa = null; }
      for (const k of ["circulo", "centro"]) if (R[k]) { mapa.removeLayer(R[k]); R[k] = null; }
      ponerFondo();
      if (limitesIsla) mapa.setMaxBounds(limitesIsla.pad(0.2));
      if (R.vistaPrevia) mapa.setView(R.vistaPrevia.c, R.vistaPrevia.z, { animate: false });
      ajustarIsla();
    }
  }

  mapa.createPane("camaras").style.zIndex = 640;

  async function abrirCajon(id, silencioso) {
    S.sel = id;
    const e = S.est.get(id);
    if (!e) return;
    $("cajon").classList.remove("oculto");
    $("cajon-cab").innerHTML = `<h2>${esc(e.nombre)}</h2><div class="meta">${NOMBRE_FUENTE(e.fuente)} · código ${esc(e.codigo)} · ${Math.round(e.alt ?? 0)} m · ${e.lat.toFixed(4)}, ${e.lon.toFixed(4)}</div>`;
    const ult = (S.porEst.get(id) || []).slice(-1)[0];
    const celdas = [["ta", "Temp."], ["hr", "Humedad"], ["prec24", "Prec. 24 h"], ["vv", "Viento"], ["vmax", "Racha"], ["pres", "Presión"]];
    $("cajon-actual").innerHTML = celdas.map(([v, t]) => {
      const r = valor(id, S.horas.length - 1, v);
      return `<div><div class="t">${t}</div><div class="v">${fmt(v, r.v)} <small>${VARS[v].u}</small></div></div>`;
    }).join("") + (ult ? `<div class="ultimo">Último registro: ${G.fmtCompleto.format(ult.t)} (h. canaria)${ult.dv != null ? ` · dir. viento ${Math.round(ult.dv)}° (${rumbo(ult.dv)})` : ""}</div>` : "");
    $("btn-csv").onclick = ev => { ev.preventDefault(); descargarCSV(id, Math.max(S.diasCajon, 1)); };
    if (!silencioso) document.querySelectorAll(".rango button").forEach(b => b.classList.toggle("activo", +b.dataset.dias === S.diasCajon));
    let r;
    try { r = await DATOS.serie(id, S.diasCajon); } catch { r = { escala: "horaria", datos: [] }; }
    if (S.sel !== id) return;
    const diaria = r.escala === "diaria";
    const T = f => diaria ? Date.parse(f.dia + "T12:00:00Z") : Date.parse(f.fecha);
    const d = r.datos, paso = diaria ? 864e5 : MS_H;
    const s = (campo, k = 1) => d.map(f => [T(f), f[campo] == null ? null : +(f[campo] * k).toFixed(1)]);
    const op = { pasoMs: paso, escalaDiaria: diaria };
    if (diaria) {
      G.serieTemporal($("g-temp"), [
        { nombre: "Máx.", color: "#e0553a", datos: s("tmax"), unidad: "°C" },
        { nombre: "Media", color: AZUL(), datos: s("tmed"), unidad: "°C" },
        { nombre: "Mín.", color: "#2f6fd0", datos: s("tmin"), unidad: "°C" }], op);
      G.serieTemporal($("g-hr"), [{ nombre: "HR media", color: AZUL(), datos: s("hrmed"), unidad: "%" }], { ...op, minY: 0, maxY: 100 });
      G.serieTemporal($("g-prec"), [{ nombre: "Precipitación", color: AZUL(), datos: s("prec"), unidad: "mm", tipo: "barras" }], { ...op, desdeCero: true, maxY: 1 });
      G.serieTemporal($("g-viento"), [
        { nombre: "Media", color: AZUL(), datos: s("vvmed", 3.6), unidad: "km/h" },
        { nombre: "Racha", color: "#e8833a", datos: s("racha", 3.6), unidad: "km/h" }], { ...op, desdeCero: true });
    } else {
      G.serieTemporal($("g-temp"), [{ nombre: "Temperatura", color: "#e0553a", datos: s("ta"), unidad: "°C" }], op);
      G.serieTemporal($("g-hr"), [{ nombre: "HR", color: AZUL(), datos: s("hr"), unidad: "%" }], { ...op, minY: 0, maxY: 100 });
      let acum = 0;
      const acumulada = d.map(f => { acum += f.prec || 0; return [T(f), +acum.toFixed(1)]; });
      G.serieTemporal($("g-prec"), [
        { nombre: "Horaria", color: AZUL(), datos: s("prec"), unidad: "mm", tipo: "barras" },
        { nombre: "Acumulada", color: "#e8833a", datos: acumulada, unidad: "mm", grosor: 1.4, discontinua: true }], { ...op, desdeCero: true, maxY: 1 });
      G.serieTemporal($("g-viento"), [
        { nombre: "Medio", color: AZUL(), datos: s("vv", 3.6), unidad: "km/h", flechas: d.map(f => [T(f), f.dv, f.vv]) },
        { nombre: "Racha", color: "#e8833a", datos: s("vmax", 3.6), unidad: "km/h" }], { ...op, desdeCero: true, alto: 150 });
    }
  }
  $("btn-cerrar").onclick = () => { S.sel = null; $("cajon").classList.add("oculto"); };
  document.addEventListener("keydown", ev => { if (ev.key === "Escape" && S.sel) $("btn-cerrar").click(); });
  document.querySelectorAll(".rango button").forEach(b => b.onclick = () => {
    S.diasCajon = +b.dataset.dias;
    document.querySelectorAll(".rango button").forEach(x => x.classList.toggle("activo", x === b));
    abrirCajon(S.sel, true);
  });

  // ------------------------------------------------------------------ estado / sondeo
  function edad(iso) { return iso ? (Date.now() - Date.parse(iso)) / MS_H : Infinity; }
  async function sondearEstado() {
    cargarAvisos();
    let e;
    try { e = await DATOS.estado(); } catch { $("st-ultimo").textContent = "sin conexión"; return; }
    S.modoServidor = e.modo;          // ¡no confundir con S.modo (vista: radar, cámaras)!
    const ins = $("insignia-modo");
    ins.textContent = e.modo === "demo" ? "demo · datos sintéticos" : "tiempo real";
    ins.className = "insignia " + (e.modo === "demo" ? "demo" : "real");
    $("st-ultimo").textContent = e.ultima_obs ? G.fmtCompleto.format(Date.parse(e.ultima_obs)).replace(/,/g, "") : "—";
    $("st-proxima").textContent = e.en_curso ? "descargando…" : (e.proxima_actualizacion ? (EST ? "≈ " : "") + G.fmtHora.format(Date.parse(e.proxima_actualizacion)) : "manual");
    // chips por fuente
    const errores = {};
    for (const r of [...e.registro].reverse()) if (r.tarea === "actualizar") errores[r.fuente] = r.ok ? null : r.mensaje;
    const fuentes = new Set([...Object.keys(e.ultima_obs_por_fuente || {}), ...Object.keys(errores)]);
    $("st-fuentes").innerHTML = [...fuentes].map(f => {
      const h = edad(e.ultima_obs_por_fuente?.[f]);
      const cls = errores[f] ? "ko" : h < 3 ? "ok" : h < 24 ? "viejo" : "ko";
      const t = errores[f] ? `Último intento con error: ${errores[f]}` : `Último dato hace ${h.toFixed(1)} h`;
      return `<span class="chip ${cls}" title="${t.replace(/"/g, "'")}">${f}</span>`;
    }).join("");
    const av = $("aviso");
    if (!e.n_obs) {
      const err = Object.entries(errores).filter(([, m]) => m).map(([f, m]) => `${f}: ${m}`).join(" · ");
      av.innerHTML = e.en_curso
        ? `Descargando los primeros datos… (ver detalle en la ventana de gemelo.py)${err ? "<br>" + err : ""}`
        : `Sin datos todavía. ${err || "Revisa config.ini (API key de AEMET)."}`;
      av.classList.remove("oculto");
    } else av.classList.add("oculto");
    $("btn-actualizar").classList.toggle("girando", !!e.en_curso);
    const firma = e.ultima_actualizacion + "|" + e.ultima_obs + "|" + e.n_obs;
    if (firma !== S.ultimaAct) {
      const primera = S.ultimaAct == null;
      S.ultimaAct = firma;
      await cargarVentana(primera);
    }
  }

  // ------------------------------------------------------------------ controles
  $("rng-tiempo").oninput = ev => { S.idx = +ev.target.value; render(); };
  $("btn-ahora").onclick = () => { S.idx = S.horas.length - 1; $("rng-tiempo").value = S.idx; render(); };
  const ICO_PLAY = $("btn-play").innerHTML;
  const ICO_PAUSA = '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2 H6.5 V14 H3 Z M9.5 2 H13 V14 H9.5 Z" fill="currentColor"/></svg>';
  $("btn-play").onclick = () => {
    if (S.jugando) { clearInterval(S.jugando); S.jugando = null; $("btn-play").innerHTML = ICO_PLAY; return; }
    if (S.idx >= S.horas.length - 1) S.idx = +$("rng-tiempo").min;
    $("btn-play").innerHTML = ICO_PAUSA;
    S.jugando = setInterval(() => {
      if (S.idx >= S.horas.length - 1) { $("btn-play").click(); return; }
      S.idx++; $("rng-tiempo").value = S.idx; render();
    }, 700);
  };
  ["chk-superficie", "chk-relieve", "chk-isolineas", "chk-etiquetas", "chk-flechas", "sel-metodo"].forEach(id => $(id).onchange = () => render(true));
  $("rng-opacidad").oninput = ev => SUP.capa && SUP.capa.setOpacity(+ev.target.value);
  $("sel-fondo").onchange = ev => ponerFondo(ev.target.value);
  $("chk-gris").onchange = ev => mapa.getContainer().classList.toggle("atenuado", ev.target.checked);
  if (EST) $("btn-actualizar").title = "Recargar datos";
  $("buscar").oninput = ev => { S.texto = ev.target.value; renderTabla(); };
  // pestañas de página (escritorio) y barra inferior (móvil)
  function cambiarVista(attr, v, botones) {
    document.body.dataset[attr] = v;
    document.querySelectorAll(botones).forEach(b => b.classList.toggle("activa", b.dataset[attr] === v));
    $("cuerpo").scrollTop = 0;
    S.cacheTend = "";
    setTimeout(() => { mapa.invalidateSize(); render(); }, 30);
  }
  document.querySelectorAll("#pestanas button").forEach(b => b.onclick = () => cambiarVista("vista", b.dataset.vista, "#pestanas button"));
  document.querySelectorAll("#nav-movil button").forEach(b => b.onclick = () => cambiarVista("vm", b.dataset.vm, "#nav-movil button"));
  let tempRedim = null;
  window.addEventListener("resize", () => { clearTimeout(tempRedim); tempRedim = setTimeout(() => { S.cacheTend = ""; render(); }, 200); });
  $("btn-actualizar").onclick = async () => {
    if (EST) { S.ultimaAct = null; S.avisosT = 0; cacheSeries.clear(); await sondearEstado(); return; }
    $("btn-actualizar").classList.add("girando");
    await fetch("/api/actualizar", { method: "POST" });
    setTimeout(sondearEstado, 4000);
  };
  document.addEventListener("keydown", ev => {
    if (ev.target.tagName === "INPUT" && ev.target.type !== "range") return;
    if (ev.key === "ArrowLeft") { S.idx = Math.max(+$("rng-tiempo").min, S.idx - 1); $("rng-tiempo").value = S.idx; render(); }
    if (ev.key === "ArrowRight") { S.idx = Math.min(S.horas.length - 1, S.idx + 1); $("rng-tiempo").value = S.idx; render(); }
  });

  // ------------------------------------------------------------------ arranque
  if (EST && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(e => console.warn("SW", e));
  }
  // al volver a la app (p. ej. desde segundo plano en el móvil) se comprueba si hay datos nuevos
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sondearEstado(); });

  // al abrir, siempre Temperatura y las opciones por defecto (el navegador no restaura estados anteriores)
  window.addEventListener("pageshow", ev => { if (ev.persisted) location.reload(); });

  (async function iniciar() {
    S.vari = "ta"; S.modo = null;
    for (const [id, v] of [["chk-superficie", false], ["chk-relieve", false], ["chk-isolineas", true],
                           ["chk-etiquetas", true], ["chk-flechas", true], ["chk-gris", true]]) if ($(id)) $(id).checked = v;
    if ($("rng-opacidad")) $("rng-opacidad").value = 0.72;
    if ($("sel-metodo")) $("sel-metodo").value = "auto";
    construirSelector();
    construirSelectorFondo();
    await cargarIsla();
    ponerFondo("ign_base");
    try {
      const c = await DATOS.config();
      S.horasVisor = c.horas_visor || 168;
    } catch { }
    construirPeriodo();
    // ficha de estación: solo los rangos que caben en los datos disponibles
    document.querySelectorAll(".rango button").forEach(b => { if (+b.dataset.dias * 24 > Math.max(24, S.horasVisor) && EST) b.remove(); });
    S.diasCajon = EST ? Math.min(S.diasCajon, Math.max(1, Math.floor(S.horasVisor / 24))) : S.diasCajon;
    await sondearEstado();
    // comprueba cada minuto si hay datos nuevos (cada 15 s mientras aún no haya ninguno)
    const bucle = () => sondearEstado().finally(() => setTimeout(bucle, S.horas.length ? 60 * 1000 : 15 * 1000));
    setTimeout(bucle, 15 * 1000);
  })();
})();
