// Tarla Rehberi – 3B sürüş görünümü
// Traktörün arkasından ve biraz yukarıdan bakan kamera. Arazi yüksekliği AWS Terrain Tiles
// (SRTM tabanlı, ücretsiz), zemin görüntüsü Esri World Imagery uydu karolarından gelir.
// Ana betikteki st, plan, pos, sim, toLatLon, workWidth, implPoint, brandColor gibi genel değişkenleri kullanır.
import * as THREE from "./three.module.min.js";

const EX = 1.5;          // yükseklik abartısı: eğim gözle görülsün
const MARGIN = 380;      // tarlanın çevresinde gösterilecek arazi (m)
const GRID = 128;        // yükseklik ızgarası çözünürlüğü

const cv = document.getElementById("map3d");
let renderer;
try { renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true }); }
catch (e) { window.V3 = null; throw e; }
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.15;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
const HOR = new THREE.Color("#dde6ea"), TOP = new THREE.Color("#4f8fd0");
scene.background = HOR;
scene.fog = new THREE.Fog(HOR, 420, 1700);
const cam = new THREE.PerspectiveCamera(52, 1, 0.3, 3000);

// gökyüzü: ufukta açık, tepede koyu mavi
const skyDome = new THREE.Mesh(new THREE.SphereGeometry(2600, 32, 16), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { top: { value: TOP }, hor: { value: HOR } },
  vertexShader: "varying vec3 vp;void main(){vp=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}",
  fragmentShader: "uniform vec3 top;uniform vec3 hor;varying vec3 vp;void main(){float h=max(vp.y,0.);gl_FragColor=vec4(mix(hor,top,pow(h,.5)),1.);\n#include <colorspace_fragment>\n}"
}));
skyDome.renderOrder = -1; scene.add(skyDome);

scene.add(new THREE.HemisphereLight("#dceaf7", "#6b5a3a", 1.0));
const sun = new THREE.DirectionalLight("#fff0d4", 2.4);
sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -22, right: 22, top: 22, bottom: -22, near: 1, far: 260 });
sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.04;
scene.add(sun, sun.target);
const SUN_OFF = new THREE.Vector3(-70, 110, 45);

let T = null;            // arazi verisi {x0,y0,x1,y1,h:Float32Array,h0,key}
let ground = null, overlay = new THREE.Group(), rig = null, rigKey = "", ovKey = "", ovCur = null, ovGuide = null;
scene.add(overlay);
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(); let camInit = false;

/* ---------- dokular ---------- */
function canvasTex(n, paint) { const c = document.createElement("canvas"); c.width = c.height = n; paint(c.getContext("2d"), n); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; return t; }
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
// sürülmüş toprak: 2,8 m genişlikte 8 karık sırtı + kesekler
const soilTex = canvasTex(256, (g, n) => {
  const a = [63, 40, 22], b = [140, 102, 66];
  for (let x = 0; x < n; x++) { const s = (Math.cos(x / 32 * Math.PI * 2) + 1) / 2, c = a.map((v, i) => Math.round(v + (b[i] - v) * s * .85)); g.fillStyle = `rgb(${c})`; g.fillRect(x, 0, 1, n); }
  for (let i = 0; i < 2600; i++) { const l = rnd() < .5; g.fillStyle = l ? `rgba(170,130,90,${.15 + rnd() * .3})` : `rgba(25,14,6,${.15 + rnd() * .35})`; const s = 1 + rnd() * 4; g.fillRect(rnd() * n, rnd() * n, s, s * (.6 + rnd())); }
});
const dustTex = canvasTex(64, (g, n) => { const r = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2); r.addColorStop(0, "rgba(200,175,135,.9)"); r.addColorStop(1, "rgba(200,175,135,0)"); g.fillStyle = r; g.fillRect(0, 0, n, n); });

const OV = (o) => Object.assign({ polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }, o);
const M_SOIL = new THREE.MeshLambertMaterial(OV({ map: soilTex }));
const M_BORDER = new THREE.MeshBasicMaterial(OV({ color: "#ffd34d" }));
const M_CUR = new THREE.MeshBasicMaterial(OV({ color: "#ff6a1a", transparent: true, opacity: .9, depthWrite: false }));
const M_NEXT = new THREE.MeshBasicMaterial(OV({ color: "#ffffff", transparent: true, opacity: .8, depthWrite: false }));
const M_FAR = new THREE.MeshBasicMaterial(OV({ color: "#ffffff", transparent: true, opacity: .3, depthWrite: false }));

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
  try { const c = JSON.parse(localStorage.getItem("arazi:" + key) || "null"); if (c && c.n === GRID) h = Float32Array.from(c.h); } catch (e) {}
  if (!h) {
    try {
      const m = await mosaic(geo, 15, (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`);
      const d = m.g.getImageData(0, 0, m.c.width, m.c.height).data, W = m.c.width;
      h = new Float32Array(GRID * GRID);
      for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) {
        const x = B.x0 + (B.x1 - B.x0) * i / (GRID - 1), y = B.y1 - (B.y1 - B.y0) * j / (GRID - 1); // j=0 kuzey
        const ll = toLatLon(x, y), p = m.px(ll.lat, ll.lon);
        const fx = Math.max(0, Math.min(W - 2, p.x - .5)), fy = Math.max(0, Math.min(m.c.height - 2, p.y - .5)), ix = fx | 0, iy = fy | 0, ax = fx - ix, ay = fy - iy;
        const H = (u, v) => { const k = ((iy + v) * W + ix + u) * 4; return d[k] * 256 + d[k + 1] + d[k + 2] / 256 - 32768; };
        h[j * GRID + i] = (H(0, 0) * (1 - ax) + H(1, 0) * ax) * (1 - ay) + (H(0, 1) * (1 - ax) + H(1, 1) * ax) * ay;
      }
      try { localStorage.setItem("arazi:" + key, JSON.stringify({ n: GRID, h: Array.from(h, v => Math.round(v * 10) / 10) })); } catch (e) {}
    } catch (e) { h = null; }
  }
  if (!h) { h = new Float32Array(GRID * GRID); setStatus("Arazi yüksekliği alınamadı (internet?) – düz gösteriliyor."); }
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
function heightAt(x, y) { return T ? rawH(T.h, T, x, y) : 0; }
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
  ground.receiveShadow = true;
  scene.add(ground);
  loadImagery(geo, B, mat);
}
async function loadImagery(geo, B, mat) {
  let z = 17; const n = z => (Math.floor(lon2x(geo.e, z)) - Math.floor(lon2x(geo.w, z)) + 1) * (Math.floor(lat2y(geo.s, z)) - Math.floor(lat2y(geo.n, z)) + 1);
  while (z > 14 && n(z) > 36) z--;
  try {
    const m = await mosaic(geo, z, (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`);
    const S = 2048, out = document.createElement("canvas"); out.width = out.height = S; const o = out.getContext("2d");
    const nw = toLatLon(B.x0, B.y1), se = toLatLon(B.x1, B.y0), a = m.px(nw.lat, nw.lon), b = m.px(se.lat, se.lon);
    o.drawImage(m.c, a.x, a.y, b.x - a.x, b.y - a.y, 0, 0, S, S);
    const tex = new THREE.CanvasTexture(out); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    mat.map = tex; mat.color.set("#ffffff"); mat.needsUpdate = true;
    setStatus("");
  } catch (e) { setStatus("Uydu görüntüsü alınamadı; arazi sade renkte."); }
}

/* ---------- tarla eğimi (düzlem uydurma) ---------- */
function computeFieldSlope() {
  if (!plan || !T) return;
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
  const mx = sx / n, my = syy / n, mz = sz / n;
  const cxx = sxx / n - mx * mx, cyy = syy2 / n - my * my, cxy = sxy / n - mx * my, cxz = sxz / n - mx * mz, cyz = syz / n - my * mz;
  const det = cxx * cyy - cxy * cxy; if (Math.abs(det) < 1e-9) { window.V3.fieldSlope = null; return; }
  const a = (cxz * cyy - cyz * cxy) / det, b = (cyz * cxx - cxz * cxy) / det;
  const pct = Math.hypot(a, b) * 100, down = (Math.atan2(-a, -b) * 180 / Math.PI + 360) % 360;
  window.V3.fieldSlope = { pct, down, a, b, hmin, hmax };
}

/* ---------- tarla, paslar ---------- */
// pts: [{x,y}] yerel; araziye serilmiş şerit. u = enine metre/2,8, v = boyuna metre/2,8 (toprak dokusu için)
function ribbon(pts, width, lift, mat, step = 4) {
  const out = []; for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], L = Math.hypot(b.x - a.x, b.y - a.y), n = Math.max(1, Math.ceil(L / step));
    for (let k = 0; k < n; k++) out.push({ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n });
  }
  out.push(pts[pts.length - 1]);
  const pos = [], uv = [], idx = []; let acc = 0;
  out.forEach((p, i) => {
    const q = out[Math.min(out.length - 1, i + 1)], r = out[Math.max(0, i - 1)];
    let dx = q.x - r.x, dy = q.y - r.y; const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
    const nx = dy * width / 2, ny = -dx * width / 2;
    if (i) acc += Math.hypot(p.x - out[i - 1].x, p.y - out[i - 1].y);
    pos.push(p.x - nx, sy(p.x - nx, p.y - ny) + lift, -(p.y - ny), p.x + nx, sy(p.x + nx, p.y + ny) + lift, -(p.y + ny));
    uv.push(0, acc / 2.8, width / 2.8, acc / 2.8);
    if (i < out.length - 1) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  });
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat); m.receiveShadow = mat === M_SOIL; m.userData.sp = acc / Math.max(1, out.length - 1); m.userData.n = out.length - 1;
  return m;
}
function buildOverlay() {
  const key = T && plan ? T.key + "|" + st.idx + "|" + plan.passes.length + "|" + plan.w : "";
  if (key === ovKey) return; ovKey = key;
  overlay.children.slice().forEach(c => { overlay.remove(c); c.geometry.dispose(); });
  ovCur = ovGuide = null;
  if (!plan || !T) return;
  const ring = plan.P.concat([plan.P[0]]);
  overlay.add(ribbon(ring, 0.7, 0.2, M_BORDER));
  plan.passes.forEach((p, i) => {
    if (i < st.idx) overlay.add(ribbon([p.S, p.E], plan.w + 0.05, 0.06, M_SOIL));
    else if (i === st.idx) {
      // makine ilerledikçe arkasında toprak açılır, önünde turuncu rehber çizgi kalır
      ovCur = ribbon([p.S, p.E], plan.w + 0.05, 0.06, M_SOIL, 1); ovCur.geometry.setDrawRange(0, 0); overlay.add(ovCur);
      ovGuide = ribbon([p.S, p.E], Math.max(0.35, Math.min(0.8, plan.w * 0.35)), 0.14, M_CUR, 1); overlay.add(ovGuide);
    }
    else if (i === st.idx + 1) overlay.add(ribbon([p.S, p.E], 0.3, 0.1, M_NEXT));
    else overlay.add(ribbon([p.S, p.E], 0.15, 0.1, M_FAR));
  });
}
function updateProgress(p) {
  if (!ovCur || !plan.passes[st.idx]) return;
  const c = plan.passes[st.idx], dx = c.E.x - c.S.x, dy = c.E.y - c.S.y, L = Math.hypot(dx, dy), d = { x: dx / L, y: dy / L };
  let k = 0;
  if (p && p.hdg != null && typeof implPoint === "function") {
    const ip = implPoint(p), rx = ip.x - c.S.x, ry = ip.y - c.S.y, cross = Math.abs(rx * d.y - ry * d.x), along = rx * d.x + ry * d.y;
    if (cross < 3) k = Math.max(0, Math.min(ovCur.userData.n, Math.floor(along / ovCur.userData.sp)));
  }
  ovCur.geometry.setDrawRange(0, k * 6);
  ovGuide.geometry.setDrawRange(k * 6, Infinity);
}

/* ---------- traktör modeli ---------- */
const matCache = {};
function mat(c, o) { const k = c + JSON.stringify(o || {}); return matCache[k] || (matCache[k] = new THREE.MeshStandardMaterial(Object.assign({ color: c, roughness: .55, metalness: .15 }, o))); }
const RUBBER = () => mat("#1a1a1a", { roughness: .95, metalness: 0 }), DARK = () => mat("#2a2c2e", { roughness: .7 }), STEEL = () => mat("#c3c9cf", { roughness: .3, metalness: .75 });
function rimColor(n) { const t = (n || "").toLowerCase(); return /john deere/.test(t) ? "#f2c200" : /massey|fiat|tümosan|başak/.test(t) ? "#9a9ea3" : "#e9e6dc"; }

let wheels = [], beacon = null;
function buildRig() {
  const t = st.tractor, I = st.imp, d = st.dist, w = workWidth();
  const key = JSON.stringify([t, I.n, w, I.l, I.isPlow, I.bodies, d]);
  if (key === rigKey && rig) return; rigKey = key;
  if (rig) { scene.remove(rig); rig.traverse(o => { o.geometry && o.geometry.dispose(); }); }
  rig = new THREE.Group(); wheels = [];
  const add = (m, par = rig) => { m.castShadow = true; m.receiveShadow = true; par.add(m); return m; };
  const box = (wx, hy, lz, m, x, y, z, par) => { const o = add(new THREE.Mesh(new THREE.BoxGeometry(wx, hy, lz), m), par); o.position.set(x, y, z); return o; };
  const cylX = (r, len, m, x, y, z, seg = 20, par) => { const o = add(new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, seg), m), par); o.rotation.z = Math.PI / 2; o.position.set(x, y, z); return o; };
  // a'dan b'ye çubuk (yerel koordinat)
  const bar = (a, b, th, m) => { const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), o = add(new THREE.Mesh(new THREE.BoxGeometry(th, th, A.distanceTo(B)), m)); o.position.copy(A).add(B).multiplyScalar(.5); o.lookAt(B); return o; };
  // Simülasyonda her zaman Başak görünümü: kırmızı gövde, beyaz jant, siyah şasi ve kabin direkleri
  const col = "#c8102e", BODY = mat(col, { roughness: .3, metalness: .3 }), BODY2 = mat("#1b1c1e", { roughness: .6, metalness: .3 });
  const RIM = mat("#f3f3ef", { roughness: .35, metalness: .2 }), BLACK = mat("#121314", { roughness: .5, metalness: .3 });

  // tekerlek: dönen göbek + lastik + tırnaklar; ön tekerlekler direksiyonla döner
  const wheel = (r, wd, x, z, front) => {
    const pivot = new THREE.Group(); pivot.position.set(x, r, z); rig.add(pivot);
    const spin = new THREE.Group(); pivot.add(spin);
    cylX(r * .86, wd, RUBBER(), 0, 0, 0, 28, spin);
    const lugs = front ? 16 : 22, lg = new THREE.BoxGeometry(wd * .46, r * .14, r * .16);
    for (let i = 0; i < lugs; i++) for (const s of [-1, 1]) {
      const a = i / lugs * Math.PI * 2 + (s > 0 ? Math.PI / lugs : 0), m = add(new THREE.Mesh(lg, RUBBER()), spin);
      m.position.set(s * wd * .25, Math.sin(a) * r * .92, Math.cos(a) * r * .92); m.rotation.x = -a + s * .5;
    }
    const side = Math.sign(x) || 1;
    cylX(r * .6, wd * 1.03, RIM, 0, 0, 0, 24, spin);
    cylX(r * .2, wd * 1.08, DARK(), 0, 0, 0, 12, spin);
    for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2, b = add(new THREE.Mesh(new THREE.CylinderGeometry(.025, .025, wd * 1.1, 6), mat("#8d8f92", { metalness: .6 })), spin); b.rotation.z = Math.PI / 2; b.position.set(0, Math.sin(a) * r * .3, Math.cos(a) * r * .3); } // bijon somunları
    if (front) { // ön çamurluk: tekerlekle birlikte döner
      const f = add(new THREE.Mesh(new THREE.CylinderGeometry(r + .07, r + .07, wd + .08, 20, 1, true, Math.PI * .1, Math.PI * .6), mat(col, { roughness: .3, metalness: .3, side: THREE.DoubleSide })), pivot);
      f.rotation.z = Math.PI / 2;
    }
    wheels.push({ spin, pivot, r, front });
  };
  const zRA = d.phone, zFA = zRA - t.WB;
  const rr = Math.max(.6, Math.min(.9, t.L * .19)), fr = rr * .62, tw = Math.min(.5, t.W * .22), ftw = tw * .62;
  const front = zFA - (t.L - t.WB) * .6;
  wheel(rr, tw, -(t.W / 2 - tw / 2), zRA, false); wheel(rr, tw, t.W / 2 - tw / 2, zRA, false);
  wheel(fr, ftw, -(t.W / 2 - ftw / 2 - .12), zFA, true); wheel(fr, ftw, t.W / 2 - ftw / 2 - .12, zFA, true);

  // aks ve şasi
  cylX(.13, t.W - tw * 1.6, DARK(), 0, rr, zRA, 12);
  box(t.W - ftw * 2.4, .16, .2, DARK(), 0, fr, zFA);
  const hw = Math.min(.92, t.W * .42), cab0 = zRA - 1.05, cab1 = zRA + .45, hoodLen = cab0 - front;
  const hoodBase = fr + .2, hoodTop = rr * 2 + .05, hh = hoodTop - hoodBase - hw * .18;
  box(hw * .8, hoodBase - fr * .5, hoodLen, DARK(), 0, (hoodBase + fr * .5) / 2, front + hoodLen / 2);            // motor bloğu
  box(hw, hh, hoodLen, BODY, 0, hoodBase + hh / 2, front + hoodLen / 2);                                           // kaput yanları
  const top = add(new THREE.Mesh(new THREE.CylinderGeometry(hw / 2, hw / 2, hoodLen, 24, 1, false, 0, Math.PI), BODY));
  top.rotation.set(Math.PI / 2, 0, Math.PI / 2); top.scale.set(1, 1, .36); top.position.set(0, hoodBase + hh, front + hoodLen / 2); // yuvarlak kaput üstü
  box(hw * 1.02, hh * .32, hoodLen * .96, BLACK, 0, hoodBase + hh * .16, front + hoodLen / 2);                     // kaputun alt siyah bandı
  box(hw * .7, hh * .62, .05, mat("#0d0d0d"), 0, hoodBase + hh * .42, front - .01);                                // petek ızgara
  for (let i = 1; i <= 5; i++) box(hw * .66, .018, .03, mat("#2b2b2b"), 0, hoodBase + hh * (.14 + i * .1), front - .04);
  box(hw * .92, hh * .2, .05, BODY, 0, hoodBase + hh * .86, front - .015);                                         // kırmızı burun
  box(.22, .06, .03, mat("#f4f4f4", { metalness: .6 }), 0, hoodBase + hh * .86, front - .05);                       // amblem
  const LIGHT = mat("#fffbe6", { emissive: "#fff2b0", emissiveIntensity: .9, roughness: .1 });
  box(.2, .07, .04, LIGHT, -hw * .36, hoodBase + hh * .7, front - .03); box(.2, .07, .04, LIGHT, hw * .36, hoodBase + hh * .7, front - .03);
  // BAŞAK yazısı (kaput yanları)
  const lt = document.createElement("canvas"); lt.width = 256; lt.height = 64; const g2 = lt.getContext("2d");
  g2.fillStyle = "#111"; g2.fillRect(0, 0, 256, 64); g2.fillStyle = "#fff"; g2.font = "bold 44px Arial"; g2.textAlign = "center"; g2.textBaseline = "middle"; g2.fillText("BAŞAK", 128, 34);
  const ltx = new THREE.CanvasTexture(lt); ltx.colorSpace = THREE.SRGBColorSpace;
  for (const s of [-1, 1]) { const p = add(new THREE.Mesh(new THREE.PlaneGeometry(.42, .105), new THREE.MeshStandardMaterial({ map: ltx, roughness: .4 }))); p.rotation.y = s * Math.PI / 2; p.position.set(s * (hw / 2 + .006), hoodBase + hh * .62, front + hoodLen * .72); }
  // ön ağırlık çerçevesi
  box(hw * 1.2, .14, .16, BLACK, 0, fr * .95, front - .28);
  for (let i = 0; i < 5; i++) box(.12, .3, .26, mat("#26282a"), -hw * .48 + i * hw * .24, fr * .78, front - .22);
  box(.16, .16, .12, mat("#e5b61b", { metalness: .4 }), 0, fr * .55, front - .32);                              // sarı çeki kancası
  box(hw * 1.1, rr * .55, zRA + .4 - (cab0 - .15), BODY2, 0, rr + .05, (zRA + .4 + cab0 - .15) / 2);             // şanzıman
  box(.36, .42, .7, BLACK, -(hw * .55 + .18), fr + .25, (cab0 + front) / 2 + .2);                                   // yakıt deposu
  // çamurluklar
  for (const s of [-1, 1]) {
    const f = add(new THREE.Mesh(new THREE.CylinderGeometry(rr + .09, rr + .09, tw + .1, 24, 1, true, Math.PI * .04, Math.PI * .78), mat(col, { roughness: .35, metalness: .25, side: THREE.DoubleSide })));
    f.rotation.z = Math.PI / 2; f.position.set(s * (t.W / 2 - tw / 2), rr, zRA);
  }
  // kabin
  const floor = rr + .4, roof = rr * 2 + 1.25, cw = Math.min(1.5, t.W * .68), cl = cab1 - cab0, ch = roof - floor;
  box(cw + .1, .08, cl + .1, DARK(), 0, floor, (cab0 + cab1) / 2);
  for (const sx of [-1, 1]) for (const z of [cab0, cab1]) box(.07, ch, .07, mat("#161616"), sx * cw / 2, floor + ch / 2, z);
  const glass = new THREE.Mesh(new THREE.BoxGeometry(cw - .04, ch - .05, cl - .04), mat("#9fc6da", { transparent: true, opacity: .28, roughness: .05, metalness: .6, depthWrite: false }));
  glass.position.set(0, floor + ch / 2, (cab0 + cab1) / 2); rig.add(glass);
  box(cw + .16, .1, cl + .24, BLACK, 0, roof + .03, (cab0 + cab1) / 2);                                            // tavan alt bandı
  box(cw + .1, .1, cl + .14, BODY, 0, roof + .12, (cab0 + cab1) / 2);                                              // kırmızı tavan
  for (const s of [-1, 1]) for (const z of [cab0 - .06, cab1 + .06]) box(.12, .06, .05, LIGHT, s * cw * .32, roof + .02, z); // çalışma lambaları
  box(.42, .45, .42, mat("#222"), 0, floor + .25, zRA - .05);                                                      // koltuk
  box(.42, .5, .08, mat("#222"), 0, floor + .6, zRA + .17);
  const sw = add(new THREE.Mesh(new THREE.TorusGeometry(.17, .025, 6, 18), mat("#111"))); sw.position.set(0, floor + .85, cab0 + .35); sw.rotation.x = -1.0;
  beacon = add(new THREE.Mesh(new THREE.CylinderGeometry(.07, .08, .14, 12), mat("#ff9a1a", { emissive: "#ff7a00", emissiveIntensity: 1 })));
  beacon.position.set(-cw * .36, roof + .24, cab0 + .12);
  for (const s of [-1, 1]) { bar([s * cw / 2, floor + ch * .8, cab0 + .1], [s * (cw / 2 + .3), floor + ch * .75, cab0 + .05], .03, mat("#111")); box(.04, .22, .14, mat("#111"), s * (cw / 2 + .32), floor + ch * .75, cab0 + .05); }
  for (let i = 0; i < 2; i++) box(.35, .04, .2, DARK(), -(cw / 2 + .08), floor - .25 - i * .25, (cab0 + cab1) / 2);  // basamaklar
  // egzoz: sağda, kabinin ön direğinin yanında dik
  const exH = roof + .15 - hoodBase, ex = add(new THREE.Mesh(new THREE.CylinderGeometry(.06, .07, exH, 12), mat("#141414", { metalness: .5 })));
  ex.position.set(cw / 2 + .1, hoodBase + exH / 2, cab0 - .08);
  box(.18, exH * .5, .2, BLACK, cw / 2 + .1, hoodBase + exH * .5, cab0 - .08);                                     // egzoz koruması

  // üç nokta askı
  const hz = zRA + d.hitch, lx = d.lat || 0;
  for (const s of [-1, 1]) bar([s * .35, rr * .7, zRA + .35], [lx + s * .4, .55, hz], .07, DARK());
  bar([0, rr + .55, zRA + .45], [lx, 1.05, hz], .06, mat("#d8b31c", { metalness: .4 }));

  // makine
  const n = (I.n || "").toLocaleLowerCase("tr"), RED = mat("#b8321f", { roughness: .45, metalness: .2 }), ORG = mat("#e0621a", { roughness: .45 });
  box(.5, .55, .2, RED, lx, .8, hz + .1);                                                                          // ön çatı
  if (I.isPlow) {
    const nb = I.bodies || 5, step = I.l / nb, bw = w / nb;
    const xs = i => lx + w / 2 - bw * (i + .5), zs = i => hz + .35 + step * (i + .5) * .9;
    bar([lx, .8, hz + .15], [xs(0), .78, zs(0) - .2], .14, RED);
    bar([xs(0), .78, zs(0)], [xs(nb - 1), .78, zs(nb - 1)], .15, RED);
    const mb = new THREE.CylinderGeometry(.32, .32, .42, 14, 1, true, 0, Math.PI * .55);
    for (let i = 0; i < nb; i++) {
      box(.07, .55, .14, RED, xs(i), .5, zs(i));                                                                   // ayak
      const m = add(new THREE.Mesh(mb, mat("#c8cdd2", { roughness: .25, metalness: .8, side: THREE.DoubleSide })));
      m.position.set(xs(i) - .05, .22, zs(i) - .05); m.rotation.set(0, -.9, 0);                                     // kulak
      box(.36, .03, .1, DARK(), xs(i), .03, zs(i) - .25).rotation.y = -.6;                                          // uç demiri
    }
    const gw = new THREE.Group(); gw.position.set(xs(nb - 1) + .35, .28, zs(nb - 1) + .3); rig.add(gw);
    cylX(.28, .14, RUBBER(), 0, 0, 0, 18, gw); cylX(.16, .16, RED, 0, 0, 0, 12, gw);                               // ayar tekerleği
  } else if (/rotovat|çapa makinesi/.test(n)) {
    box(w, .45, .8, ORG, lx, .45, hz + I.l * .5); box(w + .1, .06, .9, DARK(), lx, .7, hz + I.l * .5);
    box(w * .9, .12, .12, DARK(), lx, .2, hz + I.l * .5 + .45);
  } else if (/disk/.test(n)) {
    box(w, .14, .14, RED, lx, .75, hz + .3); box(w, .14, .14, RED, lx, .75, hz + I.l * .85);
    bar([lx, .75, hz + .3], [lx, .75, hz + I.l * .85], .14, RED);
    const nd = Math.max(4, Math.round(w / .23)), dg = new THREE.CylinderGeometry(.27, .27, .02, 20);
    for (const [zz, a] of [[hz + .55, .3], [hz + I.l * .85 - .2, -.3]]) for (let i = 0; i < nd; i++) {
      const m = add(new THREE.Mesh(dg, STEEL())); m.rotation.set(0, a, Math.PI / 2); m.position.set(lx - w / 2 + w * (i + .5) / nd, .27, zz);
    }
  } else if (/mibzer|ekim/.test(n)) {
    box(w, .6, .7, ORG, lx, 1.05, hz + .6); box(w + .06, .05, .76, DARK(), lx, 1.38, hz + .6);
    box(w, .12, .12, DARK(), lx, .55, hz + .4);
    const nr = Math.max(3, Math.round(w / (/hassas/.test(n) ? .7 : .25)));
    for (let i = 0; i < nr; i++) { const x = lx - w / 2 + w * (i + .5) / nr; box(.04, .5, .08, DARK(), x, .3, hz + .45); }
    const gw = new THREE.Group(); gw.position.set(lx - w / 2 - .1, .32, hz + .9); rig.add(gw); cylX(.32, .12, RUBBER(), 0, 0, 0, 18, gw);
  } else if (/pülveriz|gübre/.test(n)) {
    if (/gübre/.test(n)) { const c = add(new THREE.Mesh(new THREE.CylinderGeometry(.7, .2, .9, 20), ORG)); c.position.set(lx, 1.05, hz + .5); box(.9, .05, .9, DARK(), lx, .45, hz + .5); }
    else {
      const tk = add(new THREE.Mesh(new THREE.CylinderGeometry(.55, .55, 1.1, 20), mat("#ecece6", { roughness: .4 }))); tk.position.set(lx, 1.0, hz + .5);
      box(w, .06, .06, mat("#3d6fb5"), lx, .75, hz + 1.1); for (let i = 0; i < 24; i++) box(.02, .12, .02, DARK(), lx - w / 2 + w * (i + .5) / 24, .66, hz + 1.1);
    }
  } else if (/merdane|tapan/.test(n)) {
    box(w + .2, .12, .12, RED, lx, .75, hz + .3); cylX(.3, w, mat("#5e6266", { metalness: .5 }), lx, .3, hz + I.l * .6, 20);
    bar([lx, .75, hz + .3], [lx, .3, hz + I.l * .6], .1, RED);
  } else if (/biçme/.test(n)) {
    box(w, .1, .5, ORG, lx + w / 2, .15, hz + .3); box(.5, .3, .5, ORG, lx + .1, .5, hz + .2);
  } else {
    // kültivatör, çizel, tırmık…: iki kiriş + ayaklar
    box(w, .12, .12, RED, lx, .65, hz + .35); box(w, .12, .12, RED, lx, .65, hz + Math.max(.8, I.l * .8));
    bar([lx, .65, hz + .35], [lx, .65, hz + Math.max(.8, I.l * .8)], .12, RED);
    const nt = Math.max(3, Math.round(w / .3));
    for (let i = 0; i < nt; i++) { const x = lx - w / 2 + w * (i + .5) / nt, z = i % 2 ? hz + Math.max(.8, I.l * .8) : hz + .35; box(.04, .6, .05, DARK(), x, .33, z); box(.06, .03, .16, STEEL(), x, .03, z - .07); }
  }
  scene.add(rig);
}
function shadeHex(hex, p) { const c = new THREE.Color(hex); c.multiplyScalar(1 + p); return "#" + c.getHexString(); }

/* ---------- toz ---------- */
const dust = []; const DUST_N = 48;
for (let i = 0; i < DUST_N; i++) { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: dustTex, transparent: true, depthWrite: false, opacity: 0 })); s.visible = false; s.userData = { life: 0 }; scene.add(s); dust.push(s); }
let dustAcc = 0;
function updateDust(dt, ip, base, moving) {
  if (moving && ip) {
    dustAcc += dt * 14;
    while (dustAcc >= 1) {
      dustAcc--; const s = dust.find(o => !o.visible); if (!s) break;
      s.visible = true; s.userData = { life: 0, max: 1.8 + Math.random() * 1.2, vx: (Math.random() - .5) * .8, vy: .35 + Math.random() * .4, vz: (Math.random() - .5) * .8 };
      s.position.set(ip.x + (Math.random() - .5) * workWidth(), base + .3, -ip.y + (Math.random() - .5) * 1.2);
    }
  }
  for (const s of dust) {
    if (!s.visible) continue; const u = s.userData; u.life += dt;
    if (u.life >= u.max) { s.visible = false; continue; }
    const f = u.life / u.max; s.position.x += u.vx * dt; s.position.y += u.vy * dt; s.position.z += u.vz * dt;
    s.scale.setScalar(.6 + f * 3); s.material.opacity = .45 * (1 - f) * Math.min(1, u.life * 4);
  }
}

/* ---------- çizim ---------- */
let status = "";
function setStatus(t) { status = t; const el = document.getElementById("v3Status"); if (el) { el.textContent = t; el.hidden = !t; } }
function resize() {
  const W = cv.clientWidth, H = cv.clientHeight; if (!W || !H) return false;
  if (cv.width !== Math.round(W * renderer.getPixelRatio()) || cv.height !== Math.round(H * renderer.getPixelRatio())) { renderer.setSize(W, H, false); cam.aspect = W / H; cam.updateProjectionMatrix(); }
  return true;
}
let lastT = 0, lastP = null, roll = 0, kEst = 0, spd = 0;
function frame() {
  if (!plan) { renderer.setClearColor(HOR); renderer.clear(); return; }
  if (!T || T.key !== fieldKey()) { loadTerrain(); }
  if (!resize()) return;
  buildOverlay(); buildRig();
  let p = pos, hdg = pos ? pos.hdg || 0 : 0;
  if (!p && plan.passes[st.idx]) { const c = plan.passes[st.idx]; hdg = bearing(c.E.x - c.S.x, c.E.y - c.S.y); const f = { x: Math.sin(hdg * Math.PI / 180), y: Math.cos(hdg * Math.PI / 180) }; p = { x: c.S.x - f.x * 6, y: c.S.y - f.y * 6 }; }
  if (!p) return;
  const now = performance.now() / 1000, dt = Math.min(.1, lastT ? now - lastT : 0); lastT = now;
  // tekerlek dönüşü ve direksiyon açısı
  const S = typeof sim !== "undefined" && sim ? sim : null, sgn = S && S.v < 0 ? -1 : 1;
  if (lastP) {
    const ds = Math.hypot(p.x - lastP.x, p.y - lastP.y);
    if (ds < 20) { roll += ds * sgn; spd = dt > 0 ? spd * .8 + ds / dt * .2 : spd;
      if (!S && ds > .05) { const dh = ((hdg - lastP.h + 540) % 360 - 180) * Math.PI / 180; kEst = kEst * .85 + (dh / ds * sgn) * .15; } }
  }
  lastP = { x: p.x, y: p.y, h: hdg };
  const steer = Math.max(-.6, Math.min(.6, Math.atan(st.tractor.WB * (S ? S.k : kEst))));
  for (const w of wheels) { w.spin.rotation.x = -roll / w.r; if (w.front) w.pivot.rotation.y = -steer; }
  if (beacon) beacon.material.emissiveIntensity = .4 + .8 * (Math.sin(now * 9) > 0 ? 1 : 0);

  const h = hdg * Math.PI / 180, f = { x: Math.sin(h), y: Math.cos(h) }, r = { x: Math.cos(h), y: -Math.sin(h) };
  const L = st.tractor.L, Wd = st.tractor.W;
  const hF = sy(p.x + f.x * L / 2, p.y + f.y * L / 2), hB = sy(p.x - f.x * L / 2, p.y - f.y * L / 2), hR = sy(p.x + r.x * Wd / 2, p.y + r.y * Wd / 2), hL = sy(p.x - r.x * Wd / 2, p.y - r.y * Wd / 2);
  const base = sy(p.x, p.y);
  rig.position.set(p.x, base, -p.y);
  rig.rotation.order = "YXZ"; rig.rotation.set(Math.atan2(hF - hB, L), -h, Math.atan2(hR - hL, Wd));
  sun.position.copy(rig.position).add(SUN_OFF); sun.target.position.copy(rig.position);
  updateProgress(pos);
  const ip = pos && typeof implPoint === "function" ? implPoint(pos) : null;
  updateDust(dt, ip, ip ? sy(ip.x, ip.y) : base, !!pos && spd > .4 && sgn > 0 && !(S && S.mode === "turn"));
  // kamera: arkada 13 m, yukarıda 6,5 m, 16 m ileriye bakar → traktör yakından, tarla ve çevresi de görünür
  const back = 13 + implBack() * .6, up = 6.5, ahead = 16;
  const cx = p.x - f.x * back, cyy = p.y - f.y * back;
  const want = new THREE.Vector3(cx, Math.max(sy(cx, cyy), base) + up, -cyy);
  const look = new THREE.Vector3(p.x + f.x * ahead, sy(p.x + f.x * ahead, p.y + f.y * ahead) + 1, -(p.y + f.y * ahead));
  if (!camInit) { camPos.copy(want); camLook.copy(look); camInit = true; }
  else { const k = 1 - Math.pow(.02, dt || .016); camPos.lerp(want, k); camLook.lerp(look, Math.min(1, k * 1.4)); }
  cam.position.copy(camPos); cam.lookAt(camLook);
  skyDome.position.copy(cam.position);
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
