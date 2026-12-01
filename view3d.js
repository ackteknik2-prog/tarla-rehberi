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
let lastImg = null;
window.addEventListener("uydu-degisti", () => { if (lastImg) loadImagery(...lastImg); });
async function loadImagery(geo, B, mat) {
  lastImg = [geo, B, mat];
  let z = 17; const n = z => (Math.floor(lon2x(geo.e, z)) - Math.floor(lon2x(geo.w, z)) + 1) * (Math.floor(lat2y(geo.s, z)) - Math.floor(lat2y(geo.n, z)) + 1);
  while (z > 14 && n(z) > 36) z--;
  try {
    const m = await mosaic(geo, z, (z, x, y) => typeof satUrl === "function" ? satUrl(z, x, y) : `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`);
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

// Başak boyası: cilalı kırmızı; yansıma için gökyüzünden küçük bir ortam haritası
let envTex = null;
function envMap() {
  if (envTex) return envTex;
  const es = new THREE.Scene(), sm = skyDome.material.clone(); es.add(new THREE.Mesh(new THREE.SphereGeometry(40, 24, 12), sm));
  const gnd = new THREE.Mesh(new THREE.CircleGeometry(39, 24), new THREE.MeshBasicMaterial({ color: "#7a6446" })); gnd.rotation.x = -Math.PI / 2; gnd.position.y = -2; es.add(gnd);
  const pm = new THREE.PMREMGenerator(renderer); envTex = pm.fromScene(es, 0, .1, 100).texture; pm.dispose(); return envTex;
}
const BASAK = {};
function basakMat(k) {
  if (BASAK[k]) return BASAK[k];
  const e = envMap(), P = (o) => new THREE.MeshPhysicalMaterial(Object.assign({ envMap: e, envMapIntensity: .55 }, o));
  return BASAK[k] = k === "red" ? P({ color: "#c40f2b", roughness: .3, metalness: .1, clearcoat: 1, clearcoatRoughness: .08 })
    : k === "black" ? P({ color: "#151617", roughness: .42, metalness: .35, clearcoat: .4 })
    : k === "rim" ? P({ color: "#f1f1ec", roughness: .32, metalness: .15, clearcoat: .6 })
    : P({ color: "#1e2c33", roughness: .04, metalness: .2, transparent: true, opacity: .5, envMapIntensity: 1.1, depthWrite: false });
}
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
  // Simülasyonda her zaman Başak 5120 görünümü (fotoğraflara göre): kırmızı parlak gövde, siyah ön yüz,
  // beyaz jantlar, büyük kırmızı çamurluklar, kırmızı tavanlı geniş camlı kabin, sağda dik egzoz
  const KR = basakMat("red"), BLACK = basakMat("black"), RIM = basakMat("rim"), GLASS = basakMat("glass");
  const BODY2 = mat("#1b1c1e", { roughness: .6, metalness: .3 }), TIRE = mat("#1c1c1c", { roughness: .92, metalness: 0, side: THREE.DoubleSide });
  const LIGHT = mat("#fffbe6", { emissive: "#fff2b0", emissiveIntensity: 1.1, roughness: .1 });
  const LED = mat("#ffffff", { emissive: "#e8f4ff", emissiveIntensity: 1.6, roughness: .1 });
  // yan profil (u: ileri, v: yukarı) şeklini x ekseninde 'wd' kalınlıkta çıkarır; z0 noktasından ileri (-z) uzanır
  const ext = (shape, wd, m, x, y, z0, bev = .04, par) => {
    const g = new THREE.ExtrudeGeometry(shape, { depth: Math.max(.01, wd - bev * 2), bevelEnabled: bev > 0, bevelSize: bev, bevelThickness: bev, bevelSegments: 3, curveSegments: 18 });
    g.translate(0, 0, -(wd - bev * 2) / 2); g.rotateY(Math.PI / 2);
    const o = add(new THREE.Mesh(g, m), par); o.position.set(x, y, z0); return o;
  };
  // köşeleri yuvarlatılmış kutu
  const rbox = (wx, hy, lz, rad, m, x, y, z, par) => {
    const r = Math.max(.001, Math.min(rad, wx / 2 - .002, hy / 2 - .002)), sh = new THREE.Shape(), X = wx / 2, Y = hy / 2;
    sh.moveTo(-X + r, -Y); sh.lineTo(X - r, -Y); sh.quadraticCurveTo(X, -Y, X, -Y + r); sh.lineTo(X, Y - r); sh.quadraticCurveTo(X, Y, X - r, Y);
    sh.lineTo(-X + r, Y); sh.quadraticCurveTo(-X, Y, -X, Y - r); sh.lineTo(-X, -Y + r); sh.quadraticCurveTo(-X, -Y, -X + r, -Y);
    const b = Math.min(.02, lz / 4, wx / 4, hy / 4), g = new THREE.ExtrudeGeometry(sh, { depth: Math.max(.002, lz - b * 2), bevelEnabled: true, bevelSize: b, bevelThickness: b, bevelSegments: 2, curveSegments: 6 });
    g.translate(0, 0, -(lz - b * 2) / 2); g.scale((wx - 2 * b) / wx, (hy - 2 * b) / hy, 1);
    const o = add(new THREE.Mesh(g, m), par); o.position.set(x, y, z); return o;
  };
  // çamurluk: tekerlek merkezli halka dilimi (açı 0 = ileri, π/2 = yukarı)
  const fenderShape = (ri, ro, a1, a2) => { const sh = new THREE.Shape(); sh.moveTo(ro * Math.cos(a1), ro * Math.sin(a1)); sh.absarc(0, 0, ro, a1, a2, false); sh.lineTo(ri * Math.cos(a2), ri * Math.sin(a2)); sh.absarc(0, 0, ri, a2, a1, true); sh.closePath(); return sh; };

  // tekerlek: yuvarlak omuzlu lastik + çapraz tırnaklar + içe gömük beyaz jant; ön tekerlekler direksiyonla döner
  const wheel = (r, wd, x, z, front) => {
    const pivot = new THREE.Group(); pivot.position.set(x, r, z); rig.add(pivot);
    const spin = new THREE.Group(); pivot.add(spin);
    const ri = r * .64, P = [[ri, -wd * .46], [r * .86, -wd * .5], [r * .93, -wd * .44], [r * .95, -wd * .3], [r * .95, wd * .3], [r * .93, wd * .44], [r * .86, wd * .5], [ri, wd * .46]].map(([a, b]) => new THREE.Vector2(a, b));
    const tg = new THREE.LatheGeometry(P, 44); tg.rotateZ(Math.PI / 2); add(new THREE.Mesh(tg, TIRE), spin);
    const lugs = front ? 20 : 24, lg = new THREE.BoxGeometry(wd * .44, r * .09, r * .13);
    for (let i = 0; i < lugs; i++) for (const s of [-1, 1]) {
      const a = i / lugs * Math.PI * 2 + (s > 0 ? Math.PI / lugs : 0), m = add(new THREE.Mesh(lg, TIRE), spin);
      m.position.set(s * wd * .24, Math.sin(a) * r * .955, Math.cos(a) * r * .955); m.rotation.x = -a; m.rotateY(s * .55);
    }
    cylX(ri * .99, wd * .86, RIM, 0, 0, 0, 32, spin);                       // jant çemberi
    cylX(ri * .8, wd * .5, mat("#d4d4cf", { roughness: .4 }), 0, 0, 0, 32, spin);   // içe gömük jant diski (biraz gölgede)
    cylX(r * .17, wd * .66, BLACK, 0, 0, 0, 16, spin);                      // göbek
    for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2, b = add(new THREE.Mesh(new THREE.CylinderGeometry(.022, .022, wd * .7, 6), mat("#8d8f92", { metalness: .6 })), spin); b.rotation.z = Math.PI / 2; b.position.set(0, Math.sin(a) * r * .24, Math.cos(a) * r * .24); }
    if (front) ext(fenderShape(r + .05, r + .13, Math.PI * .2, Math.PI * .85), wd + .12, KR, 0, 0, 0, .02, pivot); // ön çamurluk
    wheels.push({ spin, pivot, r, front });
  };
  const zRA = d.phone, zFA = zRA - t.WB;
  const rr = Math.max(.62, Math.min(.85, t.L * .19)), fr = rr * .72, tw = Math.min(.52, t.W * .23), ftw = tw * .8;
  const front = zFA - Math.max(.75, (t.L - t.WB) * .62);
  wheel(rr, tw, -(t.W / 2 - tw / 2), zRA, false); wheel(rr, tw, t.W / 2 - tw / 2, zRA, false);
  wheel(fr, ftw, -(t.W / 2 - ftw / 2 - .1), zFA, true); wheel(fr, ftw, t.W / 2 - ftw / 2 - .1, zFA, true);

  // aks, şasi, motor
  cylX(.12, t.W - tw * 1.6, BLACK, 0, rr, zRA, 12);
  rbox(t.W - ftw * 2.4, .16, .22, .05, BLACK, 0, fr, zFA);
  const hw = Math.min(.86, t.W * .4), cab0 = zRA - 1.0, cab1 = zRA + .5, H = cab0 - front;
  const y0 = fr + .1, vt = rr * 2 + .02;
  rbox(hw * .72, y0 - fr * .35, H - .1, .06, BODY2, 0, (y0 + fr * .35) / 2, front + H / 2 + .05);            // motor bloğu
  // siyah ön yüz / çekirdek (ızgara burada)
  rbox(hw * .96, vt - .34 - fr * .55, H - .12, .07, BLACK, 0, (vt - .34 + fr * .55) / 2, front + H / 2 + .07);
  for (let i = 0; i < 6; i++) rbox(hw * .7, .025, .03, .01, mat("#2e3033", { metalness: .5 }), 0, fr * .62 + i * .07, front + .1);
  // kırmızı kaput kabuğu: arkada yüksek, öne doğru alçalan yuvarlak burun; alt kenarı öne doğru yükselir (siyah yüz görünür)
  const hs = new THREE.Shape();
  hs.moveTo(0, y0); hs.lineTo(0, vt); hs.lineTo(H * .55, vt - .07); hs.quadraticCurveTo(H - .02, vt - .1, H, vt - .32);
  hs.lineTo(H - .05, vt - .44); hs.lineTo(H * .6, vt - .4); hs.quadraticCurveTo(H * .32, vt - .4, H * .2, y0);
  ext(hs, hw, KR, 0, 0, cab0, .05);
  // LED farlar (burnun altında, siyah yüzün iki köşesi) + kaput üstü amblem
  for (const s of [-1, 1]) { const l = rbox(.24, .045, .05, .02, LED, s * hw * .3, vt - .5, front + .08); l.rotation.z = s * -.12; rbox(.1, .08, .04, .02, LIGHT, s * hw * .4, vt - .62, front + .1); }
  rbox(.16, .05, .03, .01, mat("#f4f4f4", { metalness: .7, roughness: .2 }), 0, vt - .28, front + .02);
  // kaput yanı: beyaz şerit + BAŞAK yazısı
  const sx = hw / 2 + .052, sl = H * .5, ang = Math.atan2(.07, H * .55);
  for (const s of [-1, 1]) { const st_ = add(new THREE.Mesh(new THREE.BoxGeometry(.006, .03, sl), mat("#f5f5f5", { roughness: .3 }))); st_.position.set(s * sx, vt - .17, cab0 - H * .52); st_.rotation.x = -ang; }
  const lt = document.createElement("canvas"); lt.width = 256; lt.height = 64; const g2 = lt.getContext("2d");
  g2.fillStyle = "#fff"; g2.font = "bold 46px Arial"; g2.textAlign = "center"; g2.textBaseline = "middle"; g2.fillText("BAŞAK", 128, 34);
  const ltx = new THREE.CanvasTexture(lt); ltx.colorSpace = THREE.SRGBColorSpace;
  for (const s of [-1, 1]) { const p = add(new THREE.Mesh(new THREE.PlaneGeometry(.36, .09), new THREE.MeshStandardMaterial({ map: ltx, transparent: true, roughness: .4 }))); p.rotation.y = s * Math.PI / 2; p.position.set(s * (sx + .004), vt - .08, cab0 - H * .2); p.castShadow = false; }
  // ön askı + ağırlık: siyah kollar, sarı kuyruk mili kapağı
  rbox(hw * 1.05, .2, .26, .05, BLACK, 0, fr * .9, front - .1);
  for (const s of [-1, 1]) { bar([s * hw * .4, fr * .9, front - .2], [s * hw * .45, fr * .45, front - .55], .07, BLACK); bar([s * hw * .3, fr * 1.2, front - .15], [s * hw * .2, fr * 1.6, front - .3], .05, BLACK); }
  const yc = add(new THREE.Mesh(new THREE.CylinderGeometry(.1, .1, .14, 16), mat("#f2b705", { roughness: .4 }))); yc.rotation.x = Math.PI / 2; yc.position.set(0, fr * .62, front - .3);
  // şanzıman, yakıt deposu
  rbox(hw * 1.1, rr * .6, zRA + .45 - (cab0 - .1), .08, BODY2, 0, rr + .02, (zRA + .45 + cab0 - .1) / 2);
  rbox(.3, .42, .7, .08, BLACK, -(hw * .5 + .2), fr + .2, cab0 + .05);
  // arka çamurluklar: geniş kırmızı, arkada stop lambaları
  for (const s of [-1, 1]) {
    const fx = s * (t.W / 2 - tw / 2);
    ext(fenderShape(rr + .05, rr + .17, Math.PI * .14, Math.PI * .96), tw + .2, KR, fx, rr, zRA, .03);
    rbox(.12, .09, .05, .02, mat("#d01010", { emissive: "#a00000", emissiveIntensity: .6 }), fx + s * .02, rr + (rr + .1) * Math.sin(Math.PI * .9), zRA - (rr + .12) * Math.cos(Math.PI * .9) + .03);
  }
  // kabin
  const floor = rr + .38, roof = Math.max(2.45, rr * 2 + 1.1), cw = Math.min(1.42, t.W * .66), cl = cab1 - cab0, ch = roof - floor, cz = (cab0 + cab1) / 2;
  rbox(cw + .1, .08, cl + .1, .03, BLACK, 0, floor, cz);
  for (const q of [-1, 1]) { rbox(.07, ch, .08, .02, BLACK, q * cw / 2, floor + ch / 2, cab0); rbox(.09, ch, .1, .03, KR, q * cw / 2, floor + ch / 2, cab1); }
  for (const q of [-1, 1]) rbox(.04, .04, cl, .02, BLACK, q * (cw / 2 + .01), floor + ch * .42, cz);             // kapı tutamak çizgisi
  const glass = new THREE.Mesh(new THREE.BoxGeometry(cw - .04, ch - .04, cl - .06), GLASS); glass.position.set(0, floor + ch / 2, cz); rig.add(glass);
  rbox(cw + .2, .07, cl + .26, .03, BLACK, 0, roof + .02, cz);                                                     // tavan alt bandı
  rbox(cw + .16, .16, cl + .2, .07, KR, 0, roof + .13, cz);                                                       // kırmızı tavan
  for (const zz of [cab0 - .12, cab1 + .12]) {                                                                     // ön/arka siper + lambalar
    const o = zz < cz ? -.04 : .04;
    rbox(cw * .9, .07, .07, .02, BLACK, 0, roof + .08, zz);
    for (const s of [-1, 1]) for (const k of [0, 1]) { const l = add(new THREE.Mesh(new THREE.CylinderGeometry(.04, .04, .03, 12), LED)); l.rotation.x = Math.PI / 2; l.position.set(s * (cw * .3 + k * .1), roof + .08, zz + o); }
    rbox(cw * .3, .035, .03, .01, LED, 0, roof + .08, zz + o);
  }
  rbox(.42, .42, .42, .08, mat("#222"), 0, floor + .24, zRA - .02);                                                // koltuk
  rbox(.42, .52, .1, .06, mat("#222"), 0, floor + .62, zRA + .2);
  const sw = add(new THREE.Mesh(new THREE.TorusGeometry(.17, .025, 8, 22), mat("#111"))); sw.position.set(0, floor + .85, cab0 + .35); sw.rotation.x = -1.0;
  beacon = add(new THREE.Mesh(new THREE.CylinderGeometry(.06, .075, .15, 14), mat("#ff9a1a", { emissive: "#ff7a00", emissiveIntensity: 1 })));
  beacon.position.set(-(cw / 2 - .05), roof + .29, cab1 + .05);
  for (const s of [-1, 1]) { bar([s * cw / 2, floor + ch * .78, cab0 + .05], [s * (cw / 2 + .32), floor + ch * .72, cab0 - .02], .03, BLACK); rbox(.05, .28, .17, .03, BLACK, s * (cw / 2 + .35), floor + ch * .66, cab0 - .02); }
  for (let i = 0; i < 3; i++) rbox(.32, .035, .22, .015, BLACK, -(cw / 2 + .1), floor - .18 - i * .22, cz - .1);     // basamaklar
  bar([-(cw / 2 + .25), floor - .02, cz - .22], [-(cw / 2 + .25), floor - .62, cz - .22], .03, BLACK);
  // egzoz: sağda, kabinin ön direğinin yanında dik
  const exH = roof + .2 - (vt - .1), ex = add(new THREE.Mesh(new THREE.CylinderGeometry(.06, .065, exH, 14), mat("#151515", { metalness: .6, roughness: .4 })));
  ex.position.set(cw / 2 - .02, vt - .1 + exH / 2, cab0 - .14);
  rbox(.17, exH * .45, .19, .05, BLACK, cw / 2 - .02, vt - .1 + exH * .3, cab0 - .14);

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
