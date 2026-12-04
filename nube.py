"""
Ciclo en la nube (GitHub Actions) del gemelo climático de Tenerife — versión SIN histórico.

  python nube.py ciclo      → lo que ejecuta GitHub cada hora:
      1. lee los datos que ya están publicados en la web (data/ventana.json), si existen
      2. descarga AEMET (ventana móvil ~12 h) y AgroCabildo (últimas horas)
      3. junta ambos, se queda con las últimas HORAS_VISOR horas y genera el sitio (_site/)

No se guarda NADA en el repositorio: el «estado» entre ejecuciones es la propia web publicada.
Así no hay commits ni conflictos. El histórico completo, si se quiere, lo lleva el gemelo local
del PC (gemelo.py).

Variables de entorno: AEMET_API_KEY (secreto del repositorio), URL_PUBLICADA (la da el workflow).
"""
import base64
import hashlib
import json
import os
import shutil
import sys
import tempfile
from datetime import datetime, timedelta, timezone

RAIZ = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, RAIZ)

import colector  # noqa: E402
from almacen import VARIABLES, Almacen, iso_hora, ahora_utc  # noqa: E402
from fuentes.comun import en_tenerife, http_get  # noqa: E402
from fuentes import avisos, camaras, radar  # noqa: E402

DATOS = os.path.join(RAIZ, "datos")
SITIO = os.path.join(RAIZ, "_site")
HORAS_VISOR = 24           # horas que muestra la app publicada (sube a 72 o 168 si quieres más)

FONDOS_WMS = [
    "https://www.ign.es/wms-inspire/ign-base", "https://www.ign.es/wms-inspire/mapa-raster",
    "https://www.ign.es/wms-inspire/pnoa-ma", "https://servicios.idee.es/wms-inspire/mdt",
    "https://idecan2.grafcan.es/ServicioWMS/MTI", "https://idecan1.grafcan.es/ServicioWMS/OrtoExpress",
    "https://idecan1.grafcan.es/ServicioWMS/MDSombras",
]


def log(msg):
    print(f"{datetime.now(timezone.utc):%H:%M:%S}Z  {msg}", flush=True)


def _num(x):
    if x in (None, "", "None"):
        return None
    try:
        return float(x)
    except ValueError:
        return None


# ----------------------------------------------------------------------------- sitio estático
def _escribir_json(ruta, obj):
    os.makedirs(os.path.dirname(ruta), exist_ok=True)
    with open(ruta, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))


def _redondear(v):
    return None if v is None else round(v, 2)


def capas_wms():
    from gemelo import capas_wms as leer
    salida = {}
    for url in FONDOS_WMS:
        try:
            salida[url] = leer(url)
        except Exception as e:
            log(f"[wms] {url}: {e}")
    return salida


def generar_sitio(alm, cfg, rapido=None):
    """rapido = {'avisos': ..., 'camaras': ...} ya publicados: se reutilizan sin volver a pedirlos."""
    if os.path.exists(SITIO):
        shutil.rmtree(SITIO)
    shutil.copytree(os.path.join(RAIZ, "web"), SITIO)
    # versión = huella del contenido de la interfaz: cambia solo cuando cambia la app, y obliga a que
    # navegador y service worker carguen juntos index.html, app.js, estilo.css… de la misma versión
    h = hashlib.sha1(f"{HORAS_VISOR}".encode())
    for nombre in sorted(os.listdir(SITIO)):
        ruta = os.path.join(SITIO, nombre)
        if os.path.isfile(ruta) and nombre.endswith((".html", ".js", ".css", ".webmanifest")):
            with open(ruta, "rb") as f:
                h.update(nombre.encode() + f.read())
    version = h.hexdigest()[:10]
    for nombre in ("sw.js", "index.html"):
        ruta = os.path.join(SITIO, nombre)
        with open(ruta, encoding="utf-8") as f:
            txt = f.read().replace("__VERSION__", version)
        with open(ruta, "w", encoding="utf-8") as f:
            f.write(txt)
    with open(os.path.join(SITIO, "config.js"), "w", encoding="utf-8") as f:
        f.write(f"window.GEMELO = {{ estatico: true, version: '{version}', horasVisor: {HORAS_VISOR} }};\n")

    d = os.path.join(SITIO, "data")
    isla = colector.isla(cfg, log)
    ests = [e for e in alm.estaciones() if en_tenerife(e["lat"], e["lon"])]
    ids = {e["id"] for e in ests}
    obs = [{k: _redondear(v) if k in VARIABLES else v for k, v in o.items()}
           for o in alm.ventana(HORAS_VISOR) if o["estacion_id"] in ids]
    _escribir_json(os.path.join(d, "ventana.json"),
                   {"estaciones": ests, "obs": obs, "generado": iso_hora(ahora_utc())})
    est = alm.estado()
    ahora = ahora_utc()
    prox = ahora.replace(minute=25, second=0, microsecond=0)
    if prox <= ahora:
        prox += timedelta(hours=1)
    est.update({"modo": "nube", "en_curso": False, "proxima_actualizacion": prox.isoformat(),
                "publicado": ahora.isoformat(timespec="seconds"),
                # hora de la última descarga completa (AEMET + AgroCabildo); las de radar la heredan
                "ultima_completa": (rapido or {}).get("ultima_completa") or ahora.isoformat(timespec="seconds")})
    _escribir_json(os.path.join(d, "estado.json"), est)
    if isla.disponible:
        _escribir_json(os.path.join(d, "isla.geojson"), isla.geojson)
    _escribir_json(os.path.join(d, "wms_capas.json"), capas_wms())
    if rapido and rapido.get("avisos"):
        av = rapido["avisos"]
    else:
        av = avisos.descargar(cfg["aemet"].get("api_key", ""), cfg["aemet"].get("url_avisos", avisos.URL_WEB))
    _escribir_json(os.path.join(d, "avisos.json"), av)
    # inventario de cámaras (la clave de Windy se queda en el servidor de GitHub, no llega a la web)
    if rapido and rapido.get("camaras"):
        _escribir_json(os.path.join(d, "camaras.json"), rapido["camaras"])
    else:
        _escribir_json(os.path.join(d, "camaras.json"), camaras.descargar(os.environ.get("WINDY_API_KEY", "").strip(), log))
    actualizar_radar(d, cfg)
    log(f"[avisos] {'nivel ' + av['nivel'] + ', ' + str(len(av['avisos'])) + ' avisos' if av['ok'] else 'ERROR ' + str(av['error'])}")
    log(f"[sitio] {len(ests)} estaciones, {len(obs)} obs en ventana → {os.path.relpath(SITIO, RAIZ)}/")


# ----------------------------------------------------------------------------- ciclo
def recuperar_publicado(alm, url_base):
    """Carga en la base temporal lo que ya está publicado (estado de la ejecución anterior)."""
    if not url_base:
        log("[publicado] sin URL de la web: se empieza de cero")
        return
    url_base = url_base.rstrip("/")
    try:
        prev = json.loads(http_get(f"{url_base}/data/ventana.json?t={int(ahora_utc().timestamp())}",
                                   timeout=60, reintentos=2).decode("utf-8"))
        alm.guardar_estaciones(prev.get("estaciones", []))
        alm.guardar_obs(prev.get("obs", []))
        log(f"[publicado] {len(prev.get('estaciones', []))} estaciones y {len(prev.get('obs', []))} obs recuperadas de la web")
    except Exception as e:
        log(f"[publicado] no se pudo leer la versión publicada ({e}); se empieza de cero")
    ruta_isla = os.path.join(DATOS, "tenerife.geojson")
    if not os.path.exists(ruta_isla):              # contorno: el ya publicado evita depender de GRAFCAN
        try:
            raw = http_get(f"{url_base}/data/isla.geojson", timeout=60, reintentos=1)
            json.loads(raw.decode("utf-8"))
            os.makedirs(DATOS, exist_ok=True)
            with open(ruta_isla, "wb") as f:
                f.write(raw)
        except Exception:
            pass


# ---------------------------------------------------------------- radar (fotogramas de 10 min)
# Se conservan 24 h (144 imágenes). Para no subir y bajar 144 ficheros en cada ejecución, las imágenes
# se agrupan en paquetes horarios: data/radar/AAAAMMDDHH.json = {"AAAA-MM-DDTHH:MM+00:00": "<png base64>", ...}
HORAS_RADAR = 24


def _recuperar_radar(url_base):
    """Índice y paquetes ya publicados → (entradas, {t: png_base64})."""
    if not url_base:
        return [], {}
    url_base = url_base.rstrip("/")
    try:
        ind = json.loads(http_get(f"{url_base}/data/radar/indice.json?t={int(ahora_utc().timestamp())}",
                                  timeout=30, reintentos=1).decode("utf-8"))
    except Exception:
        return [], {}
    imagenes, entradas = {}, []
    for paq in sorted({f["paquete"] for f in ind.get("fotogramas", []) if f.get("paquete")}):
        try:
            imagenes.update(json.loads(http_get(f"{url_base}/data/radar/{paq}", timeout=30, reintentos=2).decode("utf-8")))
        except Exception as e:
            log(f"[radar] no se pudo recuperar {paq}: {e}")
    for f in ind.get("fotogramas", []):
        if f["t"] in imagenes:
            entradas.append(f)
    return entradas, imagenes


def actualizar_radar(carpeta_data, cfg):
    """Añade el último fotograma de AEMET a los ya publicados y escribe data/radar/ (últimas 24 h)."""
    url_base = os.environ.get("URL_PUBLICADA", "")
    entradas, imagenes = _recuperar_radar(url_base)
    meta = {"codigo": None, "error": None}
    try:
        cods = [c.strip() for c in (os.environ.get("RADAR_CODIGO") or cfg["aemet"].get("radar", "")).split(",") if c.strip()]
        raw, t, cod = radar.descargar(cfg["aemet"].get("api_key", ""), **({"codigos": cods} if cods else {}), log=log)
        h = radar.huella(raw)
        if entradas and entradas[-1].get("huella") == h:
            log(f"[radar] sin imagen nueva ({cod}); se mantiene la de {entradas[-1]['t']}")
        else:
            png, _, n_eco = radar.procesar(raw)
            tt = t.isoformat(timespec="minutes")
            entradas = [e for e in entradas if e["t"] != tt]
            imagenes[tt] = base64.b64encode(png).decode("ascii")
            entradas.append({"t": tt, "huella": h, "ecos": n_eco})
            log(f"[radar] fotograma {t:%H:%M} UTC ({cod}): {n_eco} píxeles con eco")
        meta["codigo"] = cod
    except Exception as e:  # noqa: BLE001 — el radar nunca impide publicar el resto
        meta["error"] = str(e)[:200]
        log(f"[radar] ERROR {meta['error']}")
    limite = (ahora_utc() - timedelta(hours=HORAS_RADAR)).isoformat(timespec="minutes")
    entradas = sorted((e for e in entradas if e["t"] >= limite and e["t"] in imagenes), key=lambda e: e["t"])
    dr = os.path.join(carpeta_data, "radar")
    os.makedirs(dr, exist_ok=True)
    paquetes = {}
    for e in entradas:
        e["paquete"] = e["t"][:13].replace("-", "").replace("T", "") + ".json"     # AAAAMMDDHH.json
        paquetes.setdefault(e["paquete"], {})[e["t"]] = imagenes[e["t"]]
    for nombre, contenido in paquetes.items():
        with open(os.path.join(dr, nombre), "w", encoding="utf-8") as f:
            json.dump(contenido, f, separators=(",", ":"))
    o, s_, e_, n = radar.BBOX
    _escribir_json(os.path.join(dr, "indice.json"), {
        "fotogramas": entradas, "bounds": [[s_, o], [n, e_]], "codigo": meta["codigo"], "error": meta["error"],
        "leyenda": [{"dbz": d, "color": "#%02x%02x%02x" % c} for c, d in radar.CLASES],
        "actualizado": ahora_utc().isoformat(timespec="seconds")})
    log(f"[radar] {len(entradas)} fotogramas publicados en {len(paquetes)} paquetes horarios")


def ciclo_radar():
    """Ejecución cada 10 min: solo el radar; el resto se republica tal cual estaba."""
    cfg = colector.cargar_config()
    cfg["general"]["carpeta_datos"] = DATOS
    url_base = os.environ.get("URL_PUBLICADA", "").rstrip("/")
    # si la última descarga completa tiene más de 75 min (p. ej. GitHub canceló la horaria), se hace completa
    try:
        est = json.loads(http_get(f"{url_base}/data/estado.json?t={int(ahora_utc().timestamp())}",
                                  timeout=30, reintentos=1).decode("utf-8"))
        ult = datetime.fromisoformat(est["ultima_completa"])
    except Exception:
        est, ult = {}, None
    if ult is None or ahora_utc() - ult > timedelta(minutes=75):
        log("[radar] la última descarga completa es antigua: se hace el ciclo completo")
        return ciclo()
    tmp = tempfile.mkdtemp()
    alm = Almacen(os.path.join(tmp, "historico.sqlite"))
    recuperar_publicado(alm, url_base)
    rapido = {"ultima_completa": est.get("ultima_completa")}
    for k in ("avisos", "camaras"):
        try:
            rapido[k] = json.loads(http_get(f"{url_base}/data/{k}.json", timeout=30, reintentos=1).decode("utf-8"))
        except Exception:
            rapido[k] = None
    generar_sitio(alm, cfg, rapido=rapido)


def ciclo():
    cfg = colector.cargar_config()
    cfg["general"]["modo"] = "real"
    cfg["general"]["carpeta_datos"] = DATOS
    tmp = tempfile.mkdtemp()
    alm = Almacen(os.path.join(tmp, "historico.sqlite"))
    recuperar_publicado(alm, os.environ.get("URL_PUBLICADA", ""))
    colector.isla(cfg, log)
    colector.actualizar(cfg, alm, log=log)
    generar_sitio(alm, cfg)


def solo_sitio():
    """Prueba local: genera _site/ a partir de lo publicado en URL_PUBLICADA (o vacío)."""
    cfg = colector.cargar_config()
    cfg["general"]["carpeta_datos"] = DATOS
    tmp = tempfile.mkdtemp()
    alm = Almacen(os.path.join(tmp, "historico.sqlite"))
    recuperar_publicado(alm, os.environ.get("URL_PUBLICADA", ""))
    generar_sitio(alm, cfg)


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "ciclo"
    {"ciclo": ciclo, "radar": ciclo_radar, "sitio": solo_sitio}[cmd]()
