"""
Sistema de Observación Meteorológica de Canarias (Gobierno de Canarias / GRAFCAN).

API: https://sensores.grafcan.es/api/v1.0/  (estilo OGC SensorThings sobre Django REST Framework)
Autenticación: cabecera  Authorization: Api-Key <clave>   (clave gratuita: sensores@grafcan.com)

  things/?page_size=1000        estaciones ("things"), con enlaces a sus locations
  locations/?page_size=1000     coordenadas (GeoJSON) y nombre, p. ej. "Tenerife, La Laguna, X (550 m)"
  observations_last/?thing=ID   último valor de cada sensor de la estación (cada ~10 min)

En cada ejecución horaria se guarda el último valor de temperatura, humedad, viento, presión y radiación.
La precipitación de observations_last es la de la última lectura (≈10 min), no la de la hora: de momento
no se guarda, para no dar un dato engañoso. El primer ciclo deja en el registro los nombres y unidades de
los sensores (diagnóstico) para poder añadir la lluvia horaria con el endpoint adecuado.
"""
import json
import re
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from almacen import iso_hora
from .comun import en_tenerife, http_get

API = "https://sensores.grafcan.es/api/v1.0/"
FUENTE = "GRAFCAN"


def _get(url, clave, timeout=40):
    raw = http_get(url, headers={"Accept": "application/json", "Authorization": f"Api-Key {clave}"},
                   timeout=timeout, reintentos=2)
    return json.loads(raw.decode("utf-8"))


def _todos(url, clave, max_paginas=40):
    out, sig, n = [], url, 0
    while sig and n < max_paginas:
        d = _get(sig, clave)
        out += d if isinstance(d, list) else (d.get("results") or d.get("value") or [])
        sig = None if isinstance(d, list) else d.get("next")
        n += 1
    return out


def _id(ref):
    if ref is None:
        return None
    if isinstance(ref, dict):
        return ref.get("id") or ref.get("pk")
    m = re.search(r"/(\d+)/?$", str(ref))
    return int(m.group(1)) if m else None


def _coords(loc):
    g = loc.get("location")
    if isinstance(g, str):
        try:
            g = json.loads(g)
        except ValueError:
            g = None
    if not g:
        return None
    c = g.get("coordinates") or (g.get("geometry") or {}).get("coordinates")
    if isinstance(c, (list, tuple)) and len(c) >= 2:
        return float(c[1]), float(c[0])
    return None


def _norm(s):
    s = unicodedata.normalize("NFD", str(s or "").lower())
    return "".join(ch for ch in s if unicodedata.category(ch) != "Mn")


def _variable(nombre):
    """Nombre del sensor → (variable, prioridad). La media (avg) gana a máx./mín."""
    t = _norm(nombre)
    if re.search(r"wind.*dir|direcc", t):
        v = "dmax" if re.search(r"gust|racha|max", t) else "dv"
    elif re.search(r"wind.*(speed|gust)|veloc|viento|racha", t):
        v = "vmax" if re.search(r"gust|racha|\bmax\b|\(max", t) else "vv"
    elif re.search(r"air.*temp|temperatura|temperature", t):
        v = "tamax" if re.search(r"\bmax\b|\(max", t) else "tamin" if re.search(r"\bmin\b|\(min", t) else "ta"
    elif re.search(r"humid|humedad", t):
        v = "hr"
    elif re.search(r"precip|rain|lluvia|pluvio", t):
        v = "prec"
    elif re.search(r"pressure|presion", t):
        v = "pres"
    elif re.search(r"radiat|radiac|solar", t):
        v = "rad"
    else:
        return None, 0
    prio = 3 if re.search(r"\bavg\b|\(avg|media|medio|\bacc\b|\(acc|acum|total", t) else \
        1 if re.search(r"sdev|desv", t) else 2
    return v, prio


def _hora(s):
    """resultTime sin zona: se toma como UTC; si cae en el futuro (hora local de verano), se corrige 1 h."""
    if not s:
        return None
    try:
        t = datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except ValueError:
        return None
    if t.tzinfo is None:
        t = t.replace(tzinfo=timezone.utc)
        if t > datetime.now(timezone.utc) + timedelta(minutes=15):
            t -= timedelta(hours=1)
    return t.astimezone(timezone.utc)


def _altitud(nombre):
    m = re.search(r"\((\d+(?:[.,]\d+)?)\s*m\)", nombre or "")
    return float(m.group(1).replace(",", ".")) if m else None


def _nombre_corto(nombre):
    n = re.sub(r"\s*\(\d+(?:[.,]\d+)?\s*m\)\s*$", "", nombre or "").strip()
    return re.sub(r"^tenerife\s*,\s*", "", n, flags=re.I).strip() or nombre


def descargar(clave, log=print, diagnostico=False):
    """Devuelve (estaciones, registros) de las estaciones de GRAFCAN en Tenerife."""
    if not clave:
        raise RuntimeError("falta la clave GRAFCAN_API_KEY")
    things = _todos(API + "things/?page_size=1000", clave)
    locs = {l.get("id"): l for l in _todos(API + "locations/?page_size=1000", clave)}
    sel = []
    for th in things:
        loc = None
        for ref in th.get("location_set") or th.get("locations") or []:
            loc = locs.get(_id(ref))
            if loc:
                break
        if not loc:
            continue
        c = _coords(loc)
        if c and en_tenerife(*c):
            sel.append((th, loc, c))
    if diagnostico and sel:
        try:
            raiz = _get(API, clave)
            log(f"[GRAFCAN] diagnóstico · endpoints: {list(raiz)[:15] if isinstance(raiz, dict) else raiz}")
        except Exception as e:  # noqa: BLE001
            log(f"[GRAFCAN] diagnóstico · raíz no disponible: {e}")

    def una(item):
        th, loc, (lat, lon) = item
        nombre = loc.get("name") or th.get("name") or f"Estación {th.get('id')}"
        est = {"id": f"GRAFCAN:{th.get('id')}", "fuente": FUENTE, "codigo": str(th.get("id")),
               "nombre": _nombre_corto(nombre), "lat": lat, "lon": lon,
               "alt": _altitud(nombre) or _altitud(th.get("name"))}
        d = _get(API + f"observations_last/?thing={th.get('id')}", clave)
        obs = d.get("observations") if isinstance(d, dict) else d
        reg, prio, t = {}, {}, None
        for o in obs or []:
            v, p = _variable(o.get("name"))
            if not v or o.get("value") is None or v == "prec":     # la lluvia de 10 min no se guarda como horaria
                continue
            if p < prio.get(v, 0):
                continue
            try:
                x = float(o["value"])
            except (TypeError, ValueError):
                continue
            u = _norm(o.get("unitOfMeasurement") or o.get("unit") or "")
            if v in ("vv", "vmax") and ("km" in u):
                x /= 3.6                                    # la base guarda el viento en m/s, como AEMET
            reg[v], prio[v] = x, p
            t = t or _hora(o.get("resultTime") or o.get("phenomenonTime"))
        return est, reg, t, obs

    estaciones, registros = [], []
    with ThreadPoolExecutor(max_workers=6) as ex:
        resultados = list(ex.map(lambda it: _seguro(una, it, log), sel))
    for i, r in enumerate(resultados):
        if not r:
            continue
        est, reg, t, obs = r
        estaciones.append(est)
        if diagnostico and i == 0:
            log("[GRAFCAN] diagnóstico · sensores de " + est["nombre"] + ": " +
                "; ".join(f"{o.get('name')} = {o.get('value')} {o.get('unitOfMeasurement', '')}" for o in (obs or [])[:20]))
        if reg and t and datetime.now(timezone.utc) - t < timedelta(hours=3):   # estación sin datos recientes: fuera
            registros.append({"estacion_id": est["id"], "fecha": iso_hora(t), "fuente": FUENTE, **reg})
    return estaciones, registros


def _seguro(fn, item, log):
    try:
        return fn(item)
    except Exception as e:  # noqa: BLE001
        log(f"[GRAFCAN] estación {item[0].get('id')}: {e}")
        return None
