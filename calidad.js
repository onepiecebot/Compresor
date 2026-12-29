// Calidad automática: en vez de fijar el peso, se busca el bitrate que cada video necesita para verse bien.
// Es la idea del CRF de x264. WebCodecs no lo ofrece para el codificador de Android, así que se imita acá:
// se comprimen muestras y se comparan con el original.
// Cálculos puros, para poder probarlos (npm test)

// Tamaño al que se achica cada cuadro para medir la dificultad
export const CW = 240, CH = 136;
// Parecido con el original que se busca, en dB de SSIM. x264 con CRF 29 da unos 15;
// por debajo de 12 ya se ven bloques
export const OBJETIVO = 15;
const B = 8;

export function gris(rgba) {
  const g = new Uint8Array(rgba.length / 4);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (rgba[j] * 54 + rgba[j + 1] * 183 + rgba[j + 2] * 19) >> 8;
  return g;
}

// Dificultad de un cuadro: por bloque, lo que falta después de copiarlo del cuadro anterior (siguiendo el movimiento)
// o de rellenarlo liso, lo que salga más barato. Promedio por punto, de 0 a 255
export function dificultad(cur, ant, w = CW, h = CH) {
  let total = 0;
  const resto = (x, y, dx, dy, tope) => {
    if (x + dx < 0 || y + dy < 0 || x + dx + B > w || y + dy + B > h) return tope;
    let s = 0;
    for (let j = 0; j < B && s < tope; j++)
      for (let a = (y + j) * w + x, b = (y + dy + j) * w + x + dx, i = 0; i < B; i++) s += Math.abs(cur[a + i] - ant[b + i]);
    return Math.min(s, tope);
  };
  for (let y = 0; y + B <= h; y += B)
    for (let x = 0; x + B <= w; x += B) {
      let suma = 0, liso = 0;
      for (let j = 0; j < B; j++) for (let i = 0; i < B; i++) suma += cur[(y + j) * w + x + i];
      suma /= B * B;
      for (let j = 0; j < B; j++) for (let i = 0; i < B; i++) liso += Math.abs(cur[(y + j) * w + x + i] - suma);
      let mejor = resto(x, y, 0, 0, liso), mx = 0, my = 0;
      const probar = (dx, dy) => {
        const s = resto(x, y, dx, dy, mejor);
        if (s < mejor) [mejor, mx, my] = [s, dx, dy];
      };
      for (let dy = -6; dy <= 6; dy += 2) for (let dx = -6; dx <= 6; dx += 2) probar(dx, dy);
      const [cx, cy] = [mx, my];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) probar(cx + dx, cy + dy);
      total += mejor;
    }
  return total / (w * h);
}

// Parecido entre dos imágenes en gris del mismo tamaño: SSIM por bloques, en dB. Más alto es mejor
export function parecido(a, b, w) {
  const h = a.length / w, N = B * B;
  let total = 0, n = 0;
  for (let y = 0; y + B <= h; y += B)
    for (let x = 0; x + B <= w; x += B) {
      let s1 = 0, s2 = 0, c = 0, s12 = 0;
      for (let j = 0; j < B; j++)
        for (let k = (y + j) * w + x, f = k + B; k < f; k++) {
          const p = a[k], q = b[k];
          s1 += p;
          s2 += q;
          c += p * p + q * q;
          s12 += p * q;
        }
      const v = c * N - s1 * s1 - s2 * s2, cov = s12 * N - s1 * s2;
      total += ((2 * s1 * s2 + 26634) * (2 * cov + 239708)) / ((s1 * s1 + s2 * s2 + 26634) * (v + 239708));
      n++;
    }
  return -10 * Math.log10(Math.max(1 - total / n, 1e-6));
}

const entre = (x, a, b) => Math.min(Math.max(x, a), b);

// Bitrate para llegar al objetivo, según las pruebas ya hechas: [{ rate, db }]
export function proximo(hechas) {
  const u = hechas.at(-1), p = hechas.at(-2);
  // Duplicar los datos mejora unos 3 dB; con dos pruebas se usa lo que mejoró de verdad
  const paso = p && p.rate !== u.rate ? entre((u.db - p.db) / Math.log2(u.rate / p.rate), 1.5, 5) : 3;
  return u.rate * entre(2 ** ((OBJETIVO - u.db) / paso), 1 / 3, 3);
}

// Bitrate para empezar a probar, según la dificultad. preset: el que usa «Compatible» para esa resolución.
// La relación sale de comprimir 17 videos reales con x264
export const inicial = (c, preset) => 0.25 * preset * Math.max(c, 0.3) ** 0.85;

// Un solo bitrate para todo el video. rates: lo que necesita cada escena probada para llegar al objetivo.
// En promedio se llega, y la más difícil no queda a más de 3 dB
export function comun(rates) {
  const medio = Math.exp(rates.reduce((a, r) => a + Math.log(r), 0) / rates.length);
  return Math.max(medio, Math.max(...rates) / 2);
}
