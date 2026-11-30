// Tarla Rehberi – 3B sürüş görünümü
// Traktörün arkasından ve biraz yukarıdan bakan kamera. Arazi yüksekliği AWS Terrain Tiles
// (SRTM tabanlı, ücretsiz), zemin görüntüsü Esri World Imagery uydu karolarından gelir.
// Ana betikteki st, plan, pos, toLatLon, workWidth, brandColor gibi genel değişkenleri kullanır.
import * as THREE from "./three.module.min.js";

const EX = 1.5;          // yükseklik abartısı: eğim gözle görülsün
const MARGIN = 380;      // tarlanın çevresinde gösterilecek arazi (m)
const GRID = 128;        // yükseklik ızgarası çözünürlüğü

const cv = document.getElementById("map3d");
let renderer;
try { renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true }); }
catch (e) { window.V3 = null; throw e; }
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
const scene = new THREE.Scene();
const sky = new THREE.Color("#bcd3e6");
scene.background = sky;
scene.fog = new THREE.Fog(sky, 350, 1300);
const cam = new THREE.PerspectiveCamera(55, 1, 0.5, 3000);
scene.add(new THREE.HemisphereLight("#f4f1e0", "#5b5236", 1.1));
const sun = new THREE.DirectionalLight("#fff3d6", 1.6); sun.position.set(-200, 300, 150); scene.add(sun);

let T = null;            // arazi verisi {x0,y0,x1,y1,h:Float32Array,h0,key}
let ground = null, overlay = new THREE.Group(), rig = null, rigKey = "", ovKey = "";
scene.add(overlay);
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(); let camInit = false;

/* ---------- karo yardımcıları ---------- */
const lon2x = (lon, z) => (lon + 180) / 360 * 2 ** z;
const lat2y = (lat, z) => { const r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z; };
async function tileBitmap(url) {
  const r = await fetch(url); if (!r.ok) throw new Error(r.status);
  return createImageBitmap(await r.blob());
}
// enlem/boylam sınırlarını kapsayan karoları tek tuvale dizer
async function mosaic(b, z, urlOf) {
  const X0 = Math.floor(lon2x(b.w, z)), X1 = Math.floor(lon2x(b.e, z)), Y0 = Math.floor(lat2y(b.n, z)), Y1 = Math.floor(lat2y(b.s, z));
  const c = document.createElement("canvas"); c.width = (X1 - X0 + 1) * 256; c.height = (Y1 - Y0 + 1) * 256;
  const g = c.getContext("2d", { willReadFrequently: true });
  const jobs = [];
  for (let x = X0; x <= X1; x++) for (let y = Y0; y <= Y1; y++)
    jobs.push(tileBitmap(urlOf(z, x, y)).then(im => g.drawImage(im, (x - X0) * 256, (y - Y0) * 256)).catch(() => {}));
  await Promise.all(jobs);
  // tuvaldeki piksel konumu
  const px = (lat, lon) => ({ x: (lon2x(lon, z) - X0) * 256, y: (lat2y(lat, z) - Y0) * 256 });
  return { c, g, px };
}

/* ---------- arazi yükleme ---------- */
function bboxLocal() {
  const P = plan.P; let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  P.forEach(p => { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); });
  return { x0: x0 - MARGIN, x1: x1 + MARGIN, y0: y0 - MARGIN, y1: y1 + MARGIN };
}
function fieldKey() { const o = st.field.origin, c = st.field.corners; return o ? `${o.lat.toFixed(5)},${o.lon.toFixed(5)},${c.length}` : ""; }

let loading = "";
async function loadTerrain() {
  const key = fieldKey(); if (!plan || !key) return;
  if ((T && T.key === key) || loading === key) return;
  loading = key;
  try { await loadTerrain2(key); } finally { loading = ""; }
}
async function loadTerrain2(key) {
  setStatus("Arazi yükleniyor…");
  const B = bboxLocal(), sw = toLatLon(B.x0, B.y0), ne = toLatLon(B.x1, B.y1);
  const geo = { w: sw.lon, e: ne.lon, s: sw.lat, n: ne.lat };
  let h = null;
  // telefonda saklı ızgara varsa onu kullan (internetsiz açılış)
  try { const c = JSON.parse(localStorage.getItem("arazi:" + key) || "null"); if (c && c.n === GRID) h = Float32Array.from(c.h); } catch (e) {}
  if (!h) {
    try {
      const m = await mosaic(geo, 15, (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`);
      const d = m.g.getImageData(0, 0, m.c.width, m.c.height).data, W = m.c.width;
      h = new Float32Array(GRID * GRID);
      for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) {
        const x = B.x0 + (B.x1 - B.x0) * i / (GRID - 1), y = B.y1 - (B.y1 - B.y0) * j / (GRID - 1); // j=0 kuzey
        const ll = toLatLon(x, y), p = m.px(ll.lat, ll.lon);
        // çift doğrusal örnekleme
        const fx = Math.max(0, Math.min(W - 2, p.x - .5)), fy = Math.max(0, Math.min(m.c.height - 2, p.y - .5)), ix = fx | 0, iy = fy | 0, ax = fx - ix, ay = fy - iy;
        const H = (u, v) => { const k = ((iy + v) * W + ix + u) * 4; return d[k] * 256 + d[k + 1] + d[k + 2] / 256 - 32768; };
        h[j * GRID + i] = (H(0, 0) * (1 - ax) + H(1, 0) * ax) * (1 - ay) + (H(0, 1) * (1 - ax) + H(1, 1) * ax) * ay;
      }
      try { localStorage.setItem("arazi:" + key, JSON.stringify({ n: GRID, h: Array.from(h, v => Math.round(v * 10) / 10) })); } catch (e) {}
    } catch (e) { h = null; }
  }
  if (!h) { h = new Float32Array(GRID * GRID); setStatus("Arazi yüksekliği alınamadı (internet?) – düz gösteriliyor."); }
  // tarla içindeki en düşük nokta = 0
  let h0 = Infinity; for (const p of plan.P) h0 = Math.min(h0, rawH(h, B, p.x, p.y));
  T = { ...B, h, h0: isFinite(h0) ? h0 : 0, key };
  buildGround(geo, B);
  computeFieldSlope();
  ovKey = ""; rigKey = ""; camInit = false;
  window.dispatchEvent(new Event("arazi-hazir"));
}
function rawH(h, B, x, y) {
  const fi = (x - B.x0) / (B.x1 - B.x0) * (GRID - 1), fj = (B.y1 - y) / (B.y1 - B.y0) * (GRID - 1);
  const i = Math.max(0, Math.min(GRID - 2, Math.floor(fi))), j = Math.max(0, Math.min(GRID - 2, Math.floor(fj)));
  const a = Math.max(0, Math.min(1, fi - i)), b = Math.max(0, Math.min(1, fj - j));
  const g = (u, v) => h[(j + v) * GRID + i + u];
  return (g(0, 0) * (1 - a) + g(1, 0) * a) * (1 - b) + (g(0, 1) * (1 - a) + g(1, 1) * a) * b;
}
// gerçek yükseklik (m, deniz seviyesi)
function heightAt(x, y) { return T ? rawH(T.h, T, x, y) : 0; }
// sahnedeki yükseklik (tarla tabanına göre, abartılı)
const sy = (x, y) => T ? (rawH(T.h, T, x, y) - T.h0) * EX : 0;

function buildGround(geo, B) {
  if (ground) { scene.remove(ground); ground.geometry.dispose(); ground.material.map && ground.material.map.dispose(); ground.material.dispose(); }
  const Wm = B.x1 - B.x0, Hm = B.y1 - B.y0;
  const g = new THREE.PlaneGeometry(Wm, Hm, GRID - 1, GRID - 1); g.rotateX(-Math.PI / 2);
  const pa = g.attributes.position;
  for (let k = 0; k < pa.count; k++) {
    const x = pa.getX(k) + (B.x0 + B.x1) / 2, y = -pa.getZ(k) + (B.y0 + B.y1) / 2;
    pa.setY(k, sy(x, y));
  }
  g.computeVertexNormals();
  const mat = new THREE.MeshLambertMaterial({ color: "#8a9a5b" });
  ground = new THREE.Mesh(g, mat); ground.position.set((B.x0 + B.x1) / 2, 0, -(B.y0 + B.y1) / 2);
  scene.add(ground);
  loadImagery(geo, B, mat);
}
async function loadImagery(geo, B, mat) {
  let z = 17; const n = z => (Math.floor(lon2x(geo.e, z)) - Math.floor(lon2x(geo.w, z)) + 1) * (Math.floor(lat2y(geo.s, z)) - Math.floor(lat2y(geo.n, z)) + 1);
  while (z > 14 && n(z) > 36) z--;
  try {
    const m = await mosaic(geo, z, (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`);
    // tuvali yerel dikdörtgene göre kırp (üst = kuzey)
    const S = 2048, out = document.createElement("canvas"); out.width = out.height = S; const o = out.getContext("2d");
    const nw = toLatLon(B.x0, B.y1), se = toLatLon(B.x1, B.y0), a = m.px(nw.lat, nw.lon), b = m.px(se.lat, se.lon);
    o.drawImage(m.c, a.x, a.y, b.x - a.x, b.y - a.y, 0, 0, S, S);
    // tarla dışını biraz soluklaştır, tarla öne çıksın
    const tex = new THREE.CanvasTexture(out); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    mat.map = tex; mat.color.set("#ffffff"); mat.needsUpdate = true;
    setStatus("");
  } catch (e) { setStatus("Uydu görüntüsü alınamadı; arazi sade renkte."); }
}

/* ---------- tarla eğimi (düzlem uydurma) ---------- */
function computeFieldSlope() {
  if (!plan || !T) return;
  // tarla içinden örnek noktalar
  const P = plan.P; let sx = 0, syy = 0, sz = 0, sxx = 0, syy2 = 0, sxy = 0, sxz = 0, syz = 0, n = 0;
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; P.forEach(p => { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); });
  const inside = (x, y) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j]; if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) c = !c; } return c; };
  let hmin = 1e9, hmax = -1e9;
  for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) {
    const x = x0 + (x1 - x0) * i / 20, y = y0 + (y1 - y0) * j / 20; if (!inside(x, y)) continue;
    const z = heightAt(x, y); hmin = Math.min(hmin, z); hmax = Math.max(hmax, z);
    sx += x; syy += y; sz += z; sxx += x * x; syy2 += y * y; sxy += x * y; sxz += x * z; syz += y * z; n++;
  }
  if (n < 6) { window.V3.fieldSlope = null; return; }
  // z = a x + b y + c  (en küçük kareler)
  const mx = sx / n, my = syy / n, mz = sz / n;
  const cxx = sxx / n - mx * mx, cyy = syy2 / n - my * my, cxy = sxy / n - mx * my, cxz = sxz / n - mx * mz, cyz = syz / n - my * mz;
  const det = cxx * cyy - cxy * cxy; if (Math.abs(det) < 1e-9) { window.V3.fieldSlope = null; return; }
  const a = (cxz * cyy - cyz * cxy) / det, b = (cyz * cxx - cxz * cxy) / det;
  const pct = Math.hypot(a, b) * 100, down = (Math.atan2(-a, -b) * 180 / Math.PI + 360) % 360; // aşağı akış yönü
  window.V3.fieldSlope = { pct, down, a, b, hmin, hmax };
}

/* ---------- tarla, paslar ---------- */
function ribbon(pts, width, lift, color, opacity = 1) {
  // pts: [{x,y}] yerel; araziye serilmiş düz şerit
  const out = []; for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], L = Math.hypot(b.x - a.x, b.y - a.y), n = Math.max(1, Math.ceil(L / 4));
    for (let k = 0; k < n; k++) out.push({ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n });
  }
  out.push(pts[pts.length - 1]);
  const pos = [], idx = [];
  out.forEach((p, i) => {
    const q = out[Math.min(out.length - 1, i + 1)], r = out[Math.max(0, i - 1)];
    let dx = q.x - r.x, dy = q.y - r.y; const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
    const nx = dy * width / 2, ny = -dx * width / 2;
    pos.push(p.x - nx, sy(p.x - nx, p.y - ny) + lift, -(p.y - ny), p.x + nx, sy(p.x + nx, p.y + ny) + lift, -(p.y + ny));
    if (i < out.length - 1) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  });
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, side: THREE.DoubleSide, depthWrite: opacity >= 1, polygonOffset: true, polygonOffsetFactor: -2 }));
}
function buildOverlay() {
  const key = T && plan ? T.key + "|" + st.idx + "|" + plan.passes.length + "|" + plan.w : "";
  if (key === ovKey) return; ovKey = key;
  overlay.children.slice().forEach(c => { overlay.remove(c); c.geometry.dispose(); c.material.dispose(); });
  if (!plan || !T) return;
  const ring = plan.P.concat([plan.P[0]]);
  overlay.add(ribbon(ring, 0.7, 0.2, "#ffd34d"));
  plan.passes.forEach((p, i) => {
    if (i < st.idx) overlay.add(ribbon([p.S, p.E], plan.w, 0.08, "#5a3a20", 0.92));
    else if (i === st.idx) overlay.add(ribbon([p.S, p.E], Math.max(0.6, plan.w * 0.6), 0.16, "#ff6a1a"));
    else if (i === st.idx + 1) overlay.add(ribbon([p.S, p.E], 0.3, 0.1, "#ffffff", 0.8));
    else overlay.add(ribbon([p.S, p.E], 0.15, 0.1, "#ffffff", 0.3));
  });
}

/* ---------- traktör modeli ---------- */
function buildRig() {
  const t = st.tractor, I = st.imp, d = st.dist, w = workWidth();
  const key = JSON.stringify([t, I.n, w, I.l, I.isPlow, I.bodies, d]);
  if (key === rigKey && rig) return; rigKey = key;
  if (rig) { scene.remove(rig); rig.traverse(o => { o.geometry && o.geometry.dispose(); o.material && o.material.dispose(); }); }
  rig = new THREE.Group();
  const col = new THREE.Color(brandColor(t.n || "")), M = c => new THREE.MeshLambertMaterial({ color: c });
  const box = (wx, hy, lz, c, x, y, z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(wx, hy, lz), M(c)); m.position.set(x, y, z); rig.add(m); return m; };
  const wheel = (r, wd, x, z) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, wd, 18), M("#1d1d1d")); m.rotation.z = Math.PI / 2; m.position.set(x, r, z); rig.add(m);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(r * .5, r * .5, wd + .02, 12), M("#d8b31c")); hub.rotation.z = Math.PI / 2; hub.position.copy(m.position); rig.add(hub); };
  // yerel: ileri = -z, telefon (0,0,0); arka aks telefonun d.phone m gerisinde
  const zRA = d.phone, zFA = zRA - t.WB, rr = Math.max(.55, t.L * .19), fr = rr * .62;
  wheel(rr, t.W * .2, -(t.W / 2 - t.W * .1), zRA); wheel(rr, t.W * .2, t.W / 2 - t.W * .1, zRA);
  wheel(fr, t.W * .13, -t.W * .36, zFA); wheel(fr, t.W * .13, t.W * .36, zFA);
  const front = zFA - (t.L - t.WB) * .55;
  box(t.W * .38, .75, zRA - .3 - front, col, 0, fr + .55, (front + zRA - .3) / 2);              // kaput
  box(t.W * .3, .08, .05, "#222", 0, fr + .7, front - .01);                                    // ızgara
  box(t.W * .62, .25, 1.3, col, 0, rr + .45, zRA - .1);                                        // gövde / çamurluk
  box(t.W * .2, .12, rr * 1.6, col, -(t.W / 2 - t.W * .1), rr * 2 + .02, zRA); box(t.W * .2, .12, rr * 1.6, col, t.W / 2 - t.W * .1, rr * 2 + .02, zRA);
  const cab = box(t.W * .6, 1.25, 1.35, "#9fc3d6", 0, rr + 1.25, zRA - .35); cab.material.transparent = true; cab.material.opacity = .55;
  box(t.W * .66, .1, 1.5, "#f2f2ee", 0, rr + 1.92, zRA - .35);                                 // tavan
  box(.1, .7, .1, "#333", t.W * .14, fr + 1.25, front + .6);                                   // egzoz
  // makine
  const hz = zRA + d.hitch, lx = d.lat || 0;
  box(.12, .12, Math.max(.2, d.hitch + .3), "#4a4d50", lx / 2, .55, zRA + d.hitch / 2);         // çeki kolu
  if (I.isPlow) {
    const n = I.bodies || 5, step = I.l / n;
    const beam = box(.14, .14, Math.hypot(I.l, w), "#3d6fb5", lx, .7, hz + I.l / 2); beam.rotation.y = Math.atan2(w, I.l);
    for (let i = 0; i < n; i++) { const b = box(w / n * .8, .5, .5, "#b9c0c6", lx + w / 2 - w / n * (i + .5), .3, hz + step * (i + .5)); b.rotation.y = .5; }
  } else {
    box(w, .18, .25, "#6f767c", lx, .75, hz + .1);
    box(w, .45, Math.max(.4, I.l * .7), "#d24b1c", lx, .4, hz + I.l * .5);
  }
  scene.add(rig);
}

/* ---------- çizim ---------- */
let status = "";
function setStatus(t) { status = t; const el = document.getElementById("v3Status"); if (el) { el.textContent = t; el.hidden = !t; } }
function resize() {
  const W = cv.clientWidth, H = cv.clientHeight; if (!W || !H) return false;
  if (cv.width !== Math.round(W * renderer.getPixelRatio()) || cv.height !== Math.round(H * renderer.getPixelRatio())) { renderer.setSize(W, H, false); cam.aspect = W / H; cam.updateProjectionMatrix(); }
  return true;
}
function frame() {
  if (!plan) { renderer.setClearColor(sky); renderer.clear(); return; }
  if (!T || T.key !== fieldKey()) { loadTerrain(); }
  if (!resize()) return;
  buildOverlay(); buildRig();
  // traktör konumu: GPS / simülasyon; yoksa sıradaki pasın başında bekler
  let p = pos, hdg = pos ? pos.hdg || 0 : 0;
  if (!p && plan.passes[st.idx]) { const c = plan.passes[st.idx]; hdg = bearing(c.E.x - c.S.x, c.E.y - c.S.y); const f = { x: Math.sin(hdg * Math.PI / 180), y: Math.cos(hdg * Math.PI / 180) }; p = { x: c.S.x - f.x * 6, y: c.S.y - f.y * 6 }; }
  if (!p) return;
  const h = hdg * Math.PI / 180, f = { x: Math.sin(h), y: Math.cos(h) }, r = { x: Math.cos(h), y: -Math.sin(h) };
  const L = st.tractor.L, Wd = st.tractor.W;
  const hF = sy(p.x + f.x * L / 2, p.y + f.y * L / 2), hB = sy(p.x - f.x * L / 2, p.y - f.y * L / 2), hR = sy(p.x + r.x * Wd / 2, p.y + r.y * Wd / 2), hL = sy(p.x - r.x * Wd / 2, p.y - r.y * Wd / 2);
  rig.position.set(p.x, sy(p.x, p.y), -p.y);
  rig.rotation.order = "YXZ"; rig.rotation.set(Math.atan2(hF - hB, L), -h, Math.atan2(hR - hL, Wd));
  // kamera: arkada 24 m, yukarıda 13 m, 22 m ileriye bakar → hem traktör hem tarla ve çevresi görünür
  const back = 24, up = 13, ahead = 22;
  const cx = p.x - f.x * back, cyy = p.y - f.y * back;
  const want = new THREE.Vector3(cx, Math.max(sy(cx, cyy), sy(p.x, p.y)) + up, -cyy);
  const look = new THREE.Vector3(p.x + f.x * ahead, sy(p.x + f.x * ahead, p.y + f.y * ahead) + 1, -(p.y + f.y * ahead));
  if (!camInit) { camPos.copy(want); camLook.copy(look); camInit = true; } else { camPos.lerp(want, .15); camLook.lerp(look, .2); }
  cam.position.copy(camPos); cam.lookAt(camLook);
  renderer.render(scene, cam);
}
// traktörün bulunduğu yerdeki eğim: ileri (+ yokuş yukarı) ve yan (+ sağ taraf yüksek), yüzde
function slopeAt(x, y, hdg) {
  if (!T) return null; const h = hdg * Math.PI / 180, d = 8;
  const f = { x: Math.sin(h), y: Math.cos(h) }, r = { x: Math.cos(h), y: -Math.sin(h) };
  const fw = (heightAt(x + f.x * d, y + f.y * d) - heightAt(x - f.x * d, y - f.y * d)) / (2 * d) * 100;
  const sd = (heightAt(x + r.x * d, y + r.y * d) - heightAt(x - r.x * d, y - r.y * d)) / (2 * d) * 100;
  return { fw, sd, h: heightAt(x, y) };
}
window.V3 = { frame, heightAt, slopeAt, fieldSlope: null, ready: () => !!T };
window.addEventListener("resize", () => { camInit = false; });
window.dispatchEvent(new Event("v3-hazir"));
