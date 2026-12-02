"""
Cámaras web públicas de Tenerife (Windy Webcams API v3).

La API no admite llamadas desde el navegador de terceros (CORS) y sus URL de imagen caducan a los
10 min en el nivel gratuito, así que aquí se descarga solo el inventario (posición, título, enlace y
reproductor embebible), que es estable. El visor abre el reproductor de Windy al pulsar una cámara.
"""
import urllib.parse

from .comun import http_json

API = "https://api.windy.com/webcams/api/v3/webcams"
BBOX_TF = (28.62, -16.10, 27.98, -16.95)   # norte, este, sur, oeste


def descargar(api_key, log=print):
    """Devuelve {"ok", "camaras": [...], "error"}; nunca lanza."""
    if not api_key:
        return {"ok": False, "camaras": [], "error": "sin clave WINDY_API_KEY"}
    camaras, offset = [], 0
    try:
        while offset < 250:
            q = urllib.parse.urlencode({
                "bbox": ",".join(str(v) for v in BBOX_TF), "limit": 50, "offset": offset,
                "include": "location,urls,player", "lang": "es"})
            d = http_json(f"{API}?{q}", headers={"x-windy-api-key": api_key}, timeout=30)
            lote = d.get("webcams") or []
            for w in lote:
                loc = w.get("location") or {}
                lat, lon = loc.get("latitude"), loc.get("longitude")
                if lat is None or lon is None or (w.get("status") not in (None, "active")):
                    continue
                pl = w.get("player") or {}
                emb = pl.get("live") if isinstance(pl.get("live"), str) else None
                for k in ("day", "month", "year", "lifetime"):
                    if not emb and isinstance(pl.get(k), str):
                        emb = pl[k]
                    if not emb and isinstance(pl.get(k), dict) and pl[k].get("available", True):
                        emb = pl[k].get("embed") or pl[k].get("link")
                camaras.append({
                    "id": w.get("webcamId"), "titulo": w.get("title") or "Cámara",
                    "lat": round(float(lat), 5), "lon": round(float(lon), 5),
                    "lugar": loc.get("city") or "",
                    "enlace": (w.get("urls") or {}).get("detail") or f"https://www.windy.com/webcams/{w.get('webcamId')}",
                    "reproductor": emb,
                    "actualizada": w.get("lastUpdatedOn"),
                })
            total = d.get("total") or 0
            offset += 50
            if not lote or offset >= total:
                break
        log(f"[camaras] {len(camaras)} cámaras en Tenerife")
        return {"ok": True, "camaras": camaras, "error": None}
    except Exception as e:  # noqa: BLE001
        log(f"[camaras] ERROR {e}")
        return {"ok": False, "camaras": camaras, "error": str(e)[:200]}
