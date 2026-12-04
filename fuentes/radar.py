"""
Radar meteorológico de AEMET (imagen regional de reflectividad de Canarias, cada 10 min).

AEMET OpenData: /api/red/radar/regional/{codigo} → (dos pasos) → imagen GIF/PNG de 480×530 px:
  · cuadro 480×480 con un círculo de 240 km de radio centrado en el radar (≈ 1 km por píxel)
  · costa en amarillo (255,255,0), fuera de cobertura en gris, leyenda abajo
  · 11 clases de reflectividad (12…72 dBZ), cada una con un color fijo

Aquí se convierte en una capa transparente georreferenciada (lat/lon alineada con Web Mercator) para
superponerla en el mapa: solo quedan los píxeles con eco; costa, fondo y textos se vuelven transparentes.
La georreferenciación se ajustó con los extremos de Tenerife, Gran Canaria, La Palma, La Gomera y
Fuerteventura (residuos < 2 px ≈ 2 km).
"""
import hashlib
import io
import json
import math
import os
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime

from .comun import http_get, http_json

BASE = "https://opendata.aemet.es/opendata/api"

# color AEMET → límite inferior de la clase (dBZ)
CLASES = [((0, 0, 252), 12), ((0, 148, 252), 18), ((0, 252, 252), 24), ((67, 131, 35), 30),
          ((0, 192, 0), 36), ((0, 255, 0), 42), ((255, 255, 0), 48), ((255, 187, 0), 54),
          ((255, 127, 0), 60), ((255, 0, 0), 66), ((200, 0, 90), 72)]
COLOR_DBZ = {c: d for c, d in CLASES}
AMARILLO = (255, 255, 0)

# ajuste afín: píxel = f(E, N) en km, proyección azimutal equidistante centrada en (LAT0, LON0)
LAT0, LON0 = 27.97, -15.60
AX = (1.00082577, -0.000500383, 240.963112)
AY = (-0.00310216, -1.00458995, 246.366870)
R_T = 6371.0

# zona que se publica: el círculo completo de 240 km (todo el archipiélago)
BBOX = (-18.20, 25.75, -13.00, 30.30)        # oeste, sur, este, norte: todo el círculo del radar
PASO_LON = 0.01                              # ≈ 1 km, la resolución nativa del producto

_costa = None


def _mascara_costa():
    global _costa
    if _costa is None:
        with open(os.path.join(os.path.dirname(__file__), "radar_costa.json"), encoding="utf-8") as f:
            _costa = {(int(y), x) for y, xs in json.load(f).items() for x in xs}
    return _costa


def _aeqd(lat, lon):
    p1, l1, p0, l0 = map(math.radians, (lat, lon, LAT0, LON0))
    c = math.acos(max(-1.0, min(1.0, math.sin(p0) * math.sin(p1) + math.cos(p0) * math.cos(p1) * math.cos(l1 - l0))))
    k = c / math.sin(c) if c > 1e-9 else 1.0
    e = R_T * k * math.cos(p1) * math.sin(l1 - l0)
    n = R_T * k * (math.cos(p0) * math.sin(p1) - math.sin(p0) * math.cos(p1) * math.cos(l1 - l0))
    return e, n


def _a_pixel(lat, lon):
    e, n = _aeqd(lat, lon)
    return AX[0] * e + AX[1] * n + AX[2], AY[0] * e + AY[1] * n + AY[2]


def _merc_y(lat):
    return math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))


def procesar(raw, alfa=200):
    """Imagen AEMET (bytes) → (PNG RGBA bytes, bounds [[s, w], [n, e]], nº de píxeles con eco)."""
    from PIL import Image
    src = Image.open(io.BytesIO(raw)).convert("RGB")
    if src.size != (480, 530):
        raise ValueError(f"tamaño inesperado {src.size}: ¿ha cambiado el formato de AEMET?")
    px = src.load()
    costa = _mascara_costa()

    def clase(x, y):
        if not (0 <= x < 480 and 0 <= y < 480):
            return None
        c = px[x, y]
        if c == AMARILLO and (y, x) in costa:
            # el amarillo de la costa coincide con 48 dBZ: se rellena con los vecinos que tengan eco
            vec = [COLOR_DBZ.get(px[x + dx, y + dy]) for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))
                   if 0 <= x + dx < 480 and 0 <= y + dy < 480 and (y + dy, x + dx) not in costa]
            vec = [v for v in vec if v is not None]
            return max(set(vec), key=vec.count) if len(vec) >= 2 else None
        return COLOR_DBZ.get(c)

    oeste, sur, este, norte = BBOX
    ancho = round((este - oeste) / PASO_LON)
    y_n, y_s = _merc_y(norte), _merc_y(sur)
    alto = round((y_n - y_s) / math.radians(PASO_LON))
    color = {d: c for c, d in CLASES}
    out = Image.new("RGBA", (ancho, alto), (0, 0, 0, 0))
    po = out.load()
    n_eco = 0
    for j in range(alto):
        lat = math.degrees(2 * math.atan(math.exp(y_n - (j + 0.5) * (y_n - y_s) / alto)) - math.pi / 2)
        for i in range(ancho):
            lon = oeste + (i + 0.5) * PASO_LON
            x, y = _a_pixel(lat, lon)
            d = clase(int(round(x)), int(round(y)))
            if d is not None:
                r, g, b = color[d]
                po[i, j] = (r, g, b, alfa)
                n_eco += 1
    buf = io.BytesIO()
    out.save(buf, "PNG", optimize=True)
    return buf.getvalue(), [[sur, oeste], [norte, este]], n_eco


def descargar(api_key, codigos=("lp", "ca", "cn", "gc", "tf"), log=print):
    """Pide la imagen regional a AEMET OpenData. Devuelve (bytes, hora_del_producto_utc, codigo)."""
    ultimo = None
    for cod in codigos:
        try:
            meta = http_json(f"{BASE}/red/radar/regional/{cod}", headers={"api_key": api_key}, timeout=30)
            if meta.get("estado") != 200 or "datos" not in meta:
                ultimo = f"{cod}: estado {meta.get('estado')} {meta.get('descripcion', '')}"
                continue
            raw, cab = http_get(meta["datos"], timeout=60, con_cabeceras=True)
            ahora = datetime.now(timezone.utc)
            t = None
            if cab.get("Last-Modified"):
                try:
                    t = parsedate_to_datetime(cab["Last-Modified"]).astimezone(timezone.utc)
                except (TypeError, ValueError):
                    t = None
            if t is None or t > ahora:
                t = ahora - timedelta(minutes=10)         # el producto sale ~10 min después de su hora
            t = t.replace(minute=t.minute - t.minute % 10, second=0, microsecond=0)
            return raw, t, cod
        except Exception as e:  # noqa: BLE001
            ultimo = f"{cod}: {e}"
    raise RuntimeError(f"radar no disponible ({ultimo})")


def huella(raw):
    return hashlib.sha1(raw).hexdigest()[:12]
