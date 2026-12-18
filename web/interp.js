/* Interpolación espacial para el visor (sin dependencias).
 *
 *  - Kriging universal / con deriva externa (KED): la media local depende linealmente de la altitud
 *    (temperatura, humedad, presión). Se resuelve en forma "dual": un único sistema por hora y variable,
 *    y luego cada celda cuesta solo N evaluaciones del covariograma.
 *  - Kriging ordinario: media constante desconocida.
 *  - IDW mejorado: IDW (p=2) sobre los residuos de la regresión con la altitud, con las 10 estaciones
 *    más próximas.
 *
 *  El variograma (exponencial, con pepita) se ajusta cada vez a los datos de esa hora por mínimos
 *  cuadrados ponderados sobre el semivariograma experimental; si hay pocos datos se usan valores por
 *  defecto de cada variable. Distancias en km.
 */
(function (global) {
  "use strict";

  // ---------------------------------------------------------------- álgebra
  function resolver(A, b) {           // Gauss con pivotado parcial; A (n×n) y b se modifican
    const n = b.length;
    for (let c = 0; c < n; c++) {
      let p = c, m = Math.abs(A[c][c]);
      for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > m) { m = Math.abs(A[r][c]); p = r; }
      if (m < 1e-12) return null;
      if (p !== c) { [A[p], A[c]] = [A[c], A[p]]; [b[p], b[c]] = [b[c], b[p]]; }
      for (let r = c + 1; r < n; r++) {
        const f = A[r][c] / A[c][c];
        if (!f) continue;
        for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
        b[r] -= f * b[c];
      }
    }
    const x = new Array(n);
    for (let r = n - 1; r >= 0; r--) {
      let s = b[r];
      for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k];
      x[r] = s / A[r][r];
    }
    return x;
  }

  function regresionAltitud(P) {      // v = a + b·alt  (mínimos cuadrados)
    const n = P.length;
    let sa = 0, sv = 0, saa = 0, sav = 0;
    for (const p of P) { sa += p.alt; sv += p.v; saa += p.alt * p.alt; sav += p.alt * p.v; }
    const d = n * saa - sa * sa;
    if (Math.abs(d) < 1e-9) return { a: sv / n, b: 0 };
    const b = (n * sav - sa * sv) / d;
    return { a: (sv - b * sa) / n, b };
  }

  // ---------------------------------------------------------------- variograma
  const gamma = (h, m) => h <= 0 ? 0 : m.nug + (m.sill - m.nug) * (1 - Math.exp(-3 * h / m.rango));
  const cov = (h, m) => m.sill - gamma(h, m);

  function ajustarVariograma(P, res, def) {
    const n = P.length;
    let media = 0; for (const r of res) media += r; media /= n;
    let varz = 0; for (const r of res) varz += (r - media) ** 2; varz /= Math.max(1, n - 1);
    const base = { nug: def.nug * Math.max(varz, def.sillMin), sill: Math.max(varz, def.sillMin), rango: def.rango, ajustado: false };
    if (n < 8 || varz < def.sillMin) return base;
    // semivariograma experimental en clases de 2 km hasta 36 km
    const paso = 2, nb = 18, sg = new Array(nb).fill(0), cn = new Array(nb).fill(0);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const h = Math.hypot(P[i].x - P[j].x, P[i].y - P[j].y), k = Math.floor(h / paso);
      if (k < nb) { sg[k] += 0.5 * (res[i] - res[j]) ** 2; cn[k]++; }
    }
    let mejor = null;
    for (let rango = def.rMin; rango <= def.rMax; rango *= 1.15) {
      for (const fn of [0, 0.05, 0.1, 0.2, 0.3, 0.45]) {
        for (const fs of [0.8, 1, 1.25]) {
          const m = { nug: fn * varz * fs, sill: varz * fs, rango };
          let e = 0;
          for (let k = 0; k < nb; k++) if (cn[k] >= 3) {
            const hk = (k + 0.5) * paso, gk = sg[k] / cn[k], gm = gamma(hk, m);
            e += cn[k] / (gm * gm + 1e-9) * (gk - gm) ** 2;          // pesos de Cressie
          }
          if (!mejor || e < mejor.e) mejor = { e, m };
        }
      }
    }
    return mejor ? { ...mejor.m, ajustado: true } : base;
  }

  // ---------------------------------------------------------------- modelo
  /*  P: [{x, y (km), v, alt (m)}];  opc: {metodo: "ked"|"ok"|"idw", def: {...}}
   *  devuelve {predecir(x, y, alt) → valor, rmse (validación cruzada), info} */
  function crearModelo(P, opc) {
    const metodo = opc.metodo, n = P.length, inv = opc.inv || (v => v);   // inv: deshace la transformación (lluvia)
    const def = Object.assign({ rango: 15, rMin: 3, rMax: 60, nug: 0.1, sillMin: 1e-6 }, opc.def || {});
    const usaAlt = metodo === "ked" || (metodo === "idw" && opc.altitud);
    const reg = usaAlt ? regresionAltitud(P) : { a: 0, b: 0 };
    const res = P.map(p => p.v - reg.a - reg.b * p.alt);

    if (metodo === "idw") {
      const K = Math.min(10, n);
      const predecirRes = (x, y, excluir = -1) => {
        const d = [];
        for (let i = 0; i < n; i++) if (i !== excluir) d.push([(P[i].x - x) ** 2 + (P[i].y - y) ** 2, i]);
        d.sort((a, b) => a[0] - b[0]);
        let sw = 0, sv = 0;
        for (let k = 0; k < Math.min(K, d.length); k++) {
          if (d[k][0] < 1e-6) return res[d[k][1]];
          const w = 1 / d[k][0]; sw += w; sv += w * res[d[k][1]];
        }
        return sv / sw;
      };
      let e2 = 0;
      for (let i = 0; i < n; i++) e2 += (inv(reg.a + reg.b * P[i].alt + predecirRes(P[i].x, P[i].y, i)) - inv(P[i].v)) ** 2;
      return {
        predecir: (x, y, alt) => reg.a + reg.b * alt + predecirRes(x, y),
        rmse: Math.sqrt(e2 / n), info: { metodo, reg },
      };
    }

    const m = ajustarVariograma(P, res, def);
    // columnas de deriva: KED = 1 + altitud; OK = 1; SK (kriging simple, media 0: lluvia) = ninguna
    const nd = metodo === "ked" ? 2 : metodo === "sk" ? 0 : 1;
    const montar = excluir => {
      const idx = []; for (let i = 0; i < n; i++) if (i !== excluir) idx.push(i);
      const k = idx.length, N = k + nd, A = [], b = new Array(N).fill(0);
      const escAlt = 1000;                                     // altitud en km: mejor condicionamiento
      for (let r = 0; r < k; r++) {
        const fila = new Array(N).fill(0), pi = P[idx[r]];
        for (let c = 0; c < k; c++) {
          const pc = P[idx[c]];
          fila[c] = cov(Math.hypot(pi.x - pc.x, pi.y - pc.y), m);
        }
        if (nd >= 1) fila[k] = 1;
        if (nd === 2) fila[k + 1] = pi.alt / escAlt;
        A.push(fila); b[r] = pi.v;
      }
      const f1 = new Array(N).fill(0), f2 = new Array(N).fill(0);
      for (let c = 0; c < k; c++) { f1[c] = 1; if (nd === 2) f2[c] = P[idx[c]].alt / escAlt; }
      if (nd >= 1) A.push(f1);
      if (nd === 2) A.push(f2);
      const w = resolver(A, b);
      return w && { idx, w, k };
    };
    const sistema = montar(-1);
    if (!sistema) return crearModelo(P, { ...opc, metodo: "idw", altitud: metodo === "ked" });
    const pred = (s, x, y, alt) => {
      let v = nd >= 1 ? s.w[s.k] : 0;
      if (nd === 2) v += s.w[s.k + 1] * alt / 1000;
      for (let c = 0; c < s.k; c++) { const p = P[s.idx[c]]; v += s.w[c] * cov(Math.hypot(p.x - x, p.y - y), m); }
      return v;
    };
    // validación cruzada (dejando una estación fuera)
    let e2 = 0, ne = 0;
    if (n <= 160) for (let i = 0; i < n; i++) {
      const s = montar(i); if (!s) continue;
      let pv = pred(s, P[i].x, P[i].y, P[i].alt);
      if (opc.inv) pv = Math.max(0, pv);
      e2 += (inv(pv) - inv(P[i].v)) ** 2; ne++;
    }
    return {
      predecir: (x, y, alt) => pred(sistema, x, y, alt),
      rmse: ne ? Math.sqrt(e2 / ne) : null,
      info: { metodo, variograma: m, reg },
    };
  }

  // ---------------------------------------------------------------- isolíneas (marching squares)
  function isolineas(G, nx, ny, niveles) {
    const seg = [];
    const at = (i, j) => G[j * nx + i];
    for (const z of niveles) {
      for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
        const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1);
        if (!(a === a && b === b && c === c && d === d)) continue;        // algún NaN (fuera de la isla)
        const k = (a > z ? 8 : 0) | (b > z ? 4 : 0) | (c > z ? 2 : 0) | (d > z ? 1 : 0);
        if (k === 0 || k === 15) continue;
        const t = (p, q) => (z - p) / (q - p);
        const T = [i + t(a, b), j], R = [i + 1, j + t(b, c)], B = [i + t(d, c), j + 1], Lf = [i, j + t(a, d)];
        const tab = { 1: [[Lf, B]], 2: [[B, R]], 3: [[Lf, R]], 4: [[T, R]], 5: [[Lf, T], [B, R]], 6: [[T, B]], 7: [[Lf, T]],
          8: [[Lf, T]], 9: [[T, B]], 10: [[T, R], [Lf, B]], 11: [[T, R]], 12: [[Lf, R]], 13: [[B, R]], 14: [[Lf, B]] };
        for (const s of tab[k]) seg.push([s[0][0], s[0][1], s[1][0], s[1][1], z]);
      }
    }
    return seg;
  }

  global.Interp = { crearModelo, isolineas, regresionAltitud };
})(window);
