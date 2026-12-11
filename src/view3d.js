// 3D view (Three.js): the 2D map is draped over the heightfield as a texture, buildings are extruded,
// forests and parks get trees, sea-level water is a translucent slab, and places and labels float above.
// Loaded on demand the first time the 3D view opens. View only: editing stays in 2D.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STYLES, PLACE_CATEGORIES, LABEL_KINDS } from './styles.js?v=2.4.0';
import { CanvasPainter, renderTerrain, renderRoads, renderRoadLabels, FONT } from './render.js?v=2.4.0';
import { terrainGrid, skirtArrays, buildingArrays, treePoints, bridgeDecks, deckArrays, sunVector, pipeArrays, WATER_Y } from './scene3d.js?v=2.4.0';
import { pipeColor } from './underground.js?v=2.4.0';

// Scene colours per map style (walls/roofs are lighter than the flat 2D footprints so they read in light and shade).
const LOOK = {
  atlas: { sky: '#cfe0ec', hemiSky: '#eef4fb', hemiGround: '#b9ad97', hemi: 0.95, sun: 3.0, sunColor: '#fffaf2', earth: '#c8b597', wall: '#ece7dc', roof: '#cbc3b3', crown: '#6f9a5c', park: '#86b36c', trunk: '#7b5b3e', water: '#7fb6dc', waterOpacity: 0.82 },
  soft: { sky: '#e2ecf3', hemiSky: '#f4f8fc', hemiGround: '#cfc4ae', hemi: 1.1, sun: 2.8, sunColor: '#fffbf4', earth: '#d9c9ad', wall: '#f4efe6', roof: '#d9d0c1', crown: '#86ad72', park: '#9cc485', trunk: '#8a6a4c', water: '#9ccbe8', waterOpacity: 0.78 },
  night: { sky: '#101827', hemiSky: '#8a9cc4', hemiGround: '#2a2c35', hemi: 2.6, sun: 2.2, sunColor: '#b4c6ea', earth: '#3a342b', wall: '#6a7388', roof: '#4e5566', crown: '#3d6650', park: '#4a7a5a', trunk: '#4a3b2e', water: '#24365a', waterOpacity: 0.85 },
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const rgb = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };

export class View3D {
  constructor(container) {
    this.container = container;
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, reversedDepthBuffer: true });
    r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.domElement.className = 'map3d';
    r.domElement.tabIndex = 0;
    container.appendChild(r.domElement);

    this.overlay = document.createElement('div');
    this.overlay.className = 'overlay3d';
    container.appendChild(this.overlay);
    this.compass = document.createElement('button');
    this.compass.className = 'compass3d';
    this.compass.title = 'North up';
    this.compass.innerHTML = '<svg viewBox="-22 -22 44 44"><circle r="20"/><path class="n" d="M0 -10 L4 1 L-4 1Z"/><path class="s" d="M0 12 L4 1 L-4 1Z"/><text y="-12.5">N</text></svg>';
    this.compass.onclick = () => this.northUp();
    container.appendChild(this.compass);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.5, 200000);
    const c = this.controls = new OrbitControls(this.camera, r.domElement);
    c.enableDamping = true; c.dampingFactor = 0.12;
    c.screenSpacePanning = false;          // pan along the ground
    c.maxPolarAngle = Math.PI * 0.47;      // never below the horizon
    c.minDistance = 12;
    c.zoomToCursor = true;
    c.addEventListener('change', () => { this.needsRender = true; });

    this.hemi = new THREE.HemisphereLight('#ffffff', '#888888', 1.5);
    this.sun = new THREE.DirectionalLight('#ffffff', 2);
    this.sunDir = new THREE.Vector3(0, 1, 0);
    this.scene.add(this.hemi, this.sun, this.sun.target);
    this.content = new THREE.Group();
    this.scene.add(this.content);
    this.marks = [];
    this.visible = false;
    this.needsRender = true;
    this._loop = () => this.loop();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
  }

  show() {
    this.visible = true;
    this.renderer.domElement.style.display = this.overlay.style.display = this.compass.style.display = '';
    this.resize();
    this.renderer.domElement.focus();
    requestAnimationFrame(this._loop);
  }
  hide() {
    this.visible = false;
    this.renderer.domElement.style.display = this.overlay.style.display = this.compass.style.display = 'none';
  }
  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.needsRender = true;
  }
  loop() {
    if (!this.visible) return;
    requestAnimationFrame(this._loop);
    const moved = this.controls.update();
    if (moved || this.needsRender) this.render();
  }
  render() {
    if (this.sun.castShadow) this.fitShadow();
    this.renderer.render(this.scene, this.camera);
    this.updateOverlay();
    const az = this.controls.getAzimuthalAngle();
    this.compass.firstChild.style.transform = `rotate(${((az - this.north) * 180) / Math.PI}deg)`;
    this.needsRender = false;
  }

  // ---------- Scene ----------
  clear() {
    this.content.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) for (const m of [].concat(o.material)) { m.map?.dispose(); m.dispose(); }
    });
    this.content.clear();
    for (const m of this.marks) m.el.remove();
    this.marks = [];
  }

  /**
   * (Re)build the scene. o: { bounds, relief, hour, shadows, trees, labels, contours, detail, view }.
   * The camera keeps its place in the world between rebuilds; on the first build it starts from the 2D view `o.view`.
   */
  build(doc, buildings, o) {
    const keep = this.origin ? this.cameraWorld() : null;
    this.clear();
    const S = STYLES[doc.settings.style] || STYLES.atlas, L = LOOK[doc.settings.style] || LOOK.atlas;
    const T = doc.terrain, sea = T.seaLevel, b = o.bounds;
    const W = b.maxX - b.minX, H = b.maxY - b.minY, D = Math.max(W, H);
    const origin = this.origin = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    const hy = this.hy = (h) => (h - sea) * o.relief;
    this.doc = doc; this.D = D; this.north = ((doc.settings.northBearing || 0) * Math.PI) / 180;

    // Ground: heightfield draped with the 2D map
    const grid = terrainGrid(T, b, hy, o.detail === 'high' ? 768 : 512);
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.BufferAttribute(grid.positions, 3));
    gg.setAttribute('uv', new THREE.BufferAttribute(grid.uvs, 2));
    gg.setIndex(new THREE.BufferAttribute(grid.indices, 1));
    gg.computeVertexNormals();
    const ground = new THREE.Mesh(gg, new THREE.MeshLambertMaterial({ map: this.groundTexture(doc, b, o, S) }));
    ground.receiveShadow = true; ground.castShadow = true;
    this.content.add(ground);
    this.fade = [[ground, 0.16]]; this.treeMeshes = []; this.pipes = null;

    // Sides of the slab
    const baseY = Math.min(grid.minY, WATER_Y) - Math.max(20, D * 0.012);
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(skirtArrays(grid, baseY), 3));
    sg.computeVertexNormals();
    const skirt = new THREE.Mesh(sg, new THREE.MeshLambertMaterial({ color: L.earth, side: THREE.DoubleSide }));
    this.content.add(skirt); this.fade.push([skirt, 0.25]);

    // Sea-level water as a translucent slab (inset so its sides stay behind the ground's sides on land)
    if (grid.minY < WATER_Y) {
      const inset = 0.4, depth = WATER_Y - baseY - 0.2;
      const wg = new THREE.BoxGeometry(W - inset, depth, H - inset);
      wg.translate(0, WATER_Y - depth / 2, 0);
      const water = new THREE.Mesh(wg, new THREE.MeshPhongMaterial({ color: L.water, transparent: true, opacity: L.waterOpacity, shininess: 90, specular: '#ffffff' }));
      water.receiveShadow = true;
      this.content.add(water); this.fade.push([water, 0.25]);
    }

    // Buildings
    if (buildings.length) {
      const { positions, colors } = buildingArrays(buildings, T, hy, origin, rgb(L.wall), rgb(L.roof));
      const bg = new THREE.BufferGeometry();
      bg.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      bg.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      bg.computeVertexNormals();
      const mesh = new THREE.Mesh(bg, new THREE.MeshLambertMaterial({ vertexColors: true }));
      mesh.castShadow = mesh.receiveShadow = true;
      this.content.add(mesh); this.fade.push([mesh, 0.1]);
    }

    // Bridges where roads cross the sea
    const decks = bridgeDecks(doc, origin);
    if (decks.length) {
      const fill = (t) => rgb((S.roads[t] || S.roads.street).fill), side = (t) => rgb((S.roads[t] || S.roads.street).casing);
      const { positions, colors } = deckArrays(decks, fill, side);
      const dg = new THREE.BufferGeometry();
      dg.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      dg.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      dg.computeVertexNormals();
      const mesh = new THREE.Mesh(dg, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
      mesh.receiveShadow = true;
      this.content.add(mesh); this.fade.push([mesh, 0.3]);
    }

    // Underground pipes (shown in the underground view)
    if (doc.underground?.edges.size) {
      const { positions, colors, indices } = pipeArrays(doc.underground, T, hy, origin, (t) => rgb(pipeColor(t, doc.settings.style)));
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      pg.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      pg.setIndex(new THREE.BufferAttribute(indices, 1));
      pg.computeVertexNormals();
      this.pipes = new THREE.Mesh(pg, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
      this.pipes.visible = false;
      this.content.add(this.pipes);
    }

    // Trees
    if (o.trees && doc.settings.showTrees !== false) this.addTrees(doc, b, hy, L);

    // Places and labels
    if (o.labels) this.addMarks(doc, hy, S);

    // Sky, fog, light
    this.scene.background = new THREE.Color(L.sky);
    this.scene.fog = new THREE.Fog(L.sky, D * 1.6, D * 5);
    this.camera.far = D * 12; this.camera.updateProjectionMatrix();
    this.controls.maxDistance = D * 3;
    const sh = this.sun.shadow, size = Math.min(4096, this.renderer.capabilities.maxTextureSize);
    if (sh.mapSize.x !== size) { sh.mapSize.set(size, size); sh.map?.dispose(); sh.map = null; }
    this.setLighting(doc, o);

    if (keep) this.restoreCamera(keep);
    else this.startCamera(o.view);
    this.needsRender = true;
  }

  /** Render the 2D map (terrain, water, roads, road names) to a canvas covering bounds b. */
  groundTexture(doc, b, o, S) {
    const W = b.maxX - b.minX, H = b.maxY - b.minY;
    const maxTex = Math.min(this.renderer.capabilities.maxTextureSize, o.detail === 'high' ? 8192 : 4096);
    const scale = Math.min(maxTex / W, maxTex / H, 4);
    const tw = Math.max(2, Math.round(W * scale)), th = Math.max(2, Math.round(H * scale));
    const cv = document.createElement('canvas'); cv.width = tw; cv.height = th;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = S.land; ctx.fillRect(0, 0, tw, th);
    const view = { cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2, scale, w: tw, h: th, rot: 0 };
    const painter = new CanvasPainter(ctx, view);
    // Real lighting shades the relief, so the baked hillshade is left out.
    const d = { ...doc, settings: { ...doc.settings, showHillshade: false, showContours: !!(o.contours && doc.settings.showContours), contourLabels: false } };
    renderTerrain(painter, d, b, scale, { canvasFactory: (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }, maxSamples: Math.min(2000, Math.max(tw, th) / 2) });
    renderRoads(painter, d, scale, null);
    if (o.labels) renderRoadLabels(painter, d, scale, null);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    return tex;
  }

  addTrees(doc, b, hy, L) {
    const pts = treePoints(doc, b);
    if (!pts.length) return;
    const T = doc.terrain, ox = this.origin.x, oy = this.origin.y;
    const crownF = new THREE.ConeGeometry(2.4, 7, 7); crownF.translate(0, 5.2, 0);
    const crownP = new THREE.IcosahedronGeometry(2.8, 0); crownP.translate(0, 4.6, 0);
    const trunk = new THREE.CylinderGeometry(0.25, 0.38, 2.4, 5); trunk.translate(0, 1.2, 0);
    const nF = pts.filter((p) => p.kind === 0).length, nP = pts.length - nF;
    const meshF = new THREE.InstancedMesh(crownF, new THREE.MeshLambertMaterial({ color: L.crown }), Math.max(1, nF));
    const meshP = new THREE.InstancedMesh(crownP, new THREE.MeshLambertMaterial({ color: L.park, flatShading: true }), Math.max(1, nP));
    const meshT = new THREE.InstancedMesh(trunk, new THREE.MeshLambertMaterial({ color: L.trunk }), pts.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    let iF = 0, iP = 0;
    pts.forEach((t, i) => {
      p.set(t.x - ox, hy(T.heightAt(t.x, t.y)) - 0.3, t.y - oy);
      q.setFromAxisAngle(up, t.rot);
      s.set(t.s, t.s * (t.kind === 0 ? 1 : 0.9), t.s);
      m.compose(p, q, s);
      meshT.setMatrixAt(i, m);
      if (t.kind === 0) meshF.setMatrixAt(iF++, m); else meshP.setMatrixAt(iP++, m);
    });
    meshF.count = nF; meshP.count = nP;
    for (const mesh of [meshF, meshP, meshT]) { this.treeMeshes.push(mesh); mesh.castShadow = true; mesh.receiveShadow = true; mesh.instanceMatrix.needsUpdate = true; mesh.computeBoundingSphere(); this.content.add(mesh); }
  }

  addMarks(doc, hy, S) {
    const T = doc.terrain, ox = this.origin.x, oy = this.origin.y;
    const groundY = (x, y) => Math.max(hy(T.heightAt(x, y)), 0);
    for (const pl of doc.places) {
      const cat = PLACE_CATEGORIES[pl.category] || PLACE_CATEGORIES.landmark;
      const el = document.createElement('div');
      el.className = 'p3d';
      el.innerHTML = `<i style="background:${cat.color}">${cat.glyph}</i>${pl.name ? `<span style="color:${S.place.text};--halo:${S.place.halo}">${esc(pl.name)}</span>` : ''}`;
      this.overlay.appendChild(el);
      this.marks.push({ el, kind: 'place', pos: new THREE.Vector3(pl.x - ox, groundY(pl.x, pl.y) + 4, pl.y - oy), text: pl.name, glyph: cat.glyph, color: cat.color, S });
    }
    for (const lb of doc.labels) {
      const k = LABEL_KINDS[lb.kind] || LABEL_KINDS.district;
      const el = document.createElement('div');
      el.className = 't3d';
      const text = k.upper ? lb.text.toUpperCase() : lb.text;
      const color = S.labelColors[lb.kind] || S.labelColors.district;
      el.textContent = text;
      Object.assign(el.style, { fontSize: `${lb.size || k.size}px`, fontWeight: k.weight, fontStyle: k.italic ? 'italic' : 'normal', letterSpacing: `${k.spacing || 0}px`, color });
      el.style.setProperty('--halo', S.labelColors.halo);
      this.overlay.appendChild(el);
      this.marks.push({ el, kind: 'label', pos: new THREE.Vector3(lb.x - ox, groundY(lb.x, lb.y) + 25, lb.y - oy), text, size: lb.size || k.size, weight: k.weight, italic: k.italic, color, halo: S.labelColors.halo });
    }
  }

  updateOverlay() {
    if (!this.marks.length) return;
    const w = this.renderer.domElement.clientWidth, h = this.renderer.domElement.clientHeight;
    const v = new THREE.Vector3(), cam = this.camera.position;
    const far = Math.max(1500, this.D * 0.9);
    for (const m of this.marks) {
      v.copy(m.pos).project(this.camera);
      const dist = cam.distanceTo(m.pos);
      const fade = m.kind === 'place' ? Math.min(1, Math.max(0, (far - dist) / (far * 0.3))) : 1;
      const show = v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1 && fade > 0;
      m.visible = show;
      if (!show) { if (m.el.style.display !== 'none') m.el.style.display = 'none'; continue; }
      m.sx = ((v.x + 1) / 2) * w; m.sy = ((1 - v.y) / 2) * h; m.alpha = fade;
      m.el.style.display = '';
      m.el.style.opacity = fade.toFixed(2);
      m.el.style.transform = `translate(${m.sx.toFixed(1)}px, ${m.sy.toFixed(1)}px) ${m.kind === 'place' ? 'translate(-50%, -10px)' : 'translate(-50%, -50%)'}`;
      m.el.style.zIndex = String(Math.round((1 - v.z) * 1e6));
    }
  }

  setLighting(doc, o) {
    const L = LOOK[doc.settings.style] || LOOK.atlas;
    this.hemi.color.set(L.hemiSky); this.hemi.groundColor.set(L.hemiGround); this.hemi.intensity = L.hemi;
    this.sun.color.set(L.sunColor); this.sun.intensity = L.sun;
    const s = sunVector(o.hour, doc.settings.northBearing || 0);
    this.sunDir.set(s.x, s.y, s.z);
    this.sun.castShadow = !!o.shadows;
    this._shadowKey = '';
    this.fitShadow();
    this.needsRender = true;
  }
  /**
   * Shadows cover the area around what the camera looks at, sized to the viewing distance, so they stay
   * sharp up close; zoomed out they cover the whole map. Depth bias is set in metres, not depth units.
   */
  fitShadow() {
    const t = this.controls.target, D = this.D || 1000;
    const half = Math.min(D * 0.75, Math.max(120, this.camera.position.distanceTo(t) * 0.9));
    const key = `${Math.round(t.x / 8)}|${Math.round(t.z / 8)}|${Math.round(half / 8)}|${this.sunDir.x}|${this.sunDir.z}`;
    if (key === this._shadowKey) return;
    this._shadowKey = key;
    const reach = half * 2 + 400, sh = this.sun.shadow, cam = sh.camera;
    this.sun.target.position.set(t.x, 0, t.z);
    this.sun.position.copy(this.sun.target.position).addScaledVector(this.sunDir, reach);
    Object.assign(cam, { left: -half, right: half, top: half, bottom: -half, near: 1, far: reach * 2 });
    cam.updateProjectionMatrix();
    const texel = (half * 2) / sh.mapSize.x;
    // No depth bias: it would detach shadows from walls and trunks. Single-sided meshes only draw their
    // back faces into the shadow map, so they never shade themselves; the double-sided decks do not cast.
    sh.bias = 0;
    sh.normalBias = texel * 0.05;
    this.sun.target.updateMatrixWorld();
  }

  /** Underground view: the surface turns see-through, trees hide and the pipes show. */
  setUnderground(on) {
    this.ugOn = !!on;
    for (const [mesh, opacity] of this.fade || []) {
      const m = mesh.material;
      if (m.userData.base === undefined) m.userData.base = { transparent: m.transparent, opacity: m.opacity, depthWrite: m.depthWrite };
      const b = m.userData.base;
      m.transparent = on || b.transparent; m.opacity = on ? Math.min(b.opacity, opacity) : b.opacity; m.depthWrite = on ? false : b.depthWrite;
      m.needsUpdate = true;
      if (mesh.userData.cast === undefined) mesh.userData.cast = mesh.castShadow;
      mesh.castShadow = on ? false : mesh.userData.cast;
    }
    for (const t of this.treeMeshes || []) t.visible = !on;
    if (this.pipes) this.pipes.visible = !!on;
    this.needsRender = true;
  }

  // ---------- Camera ----------
  cameraWorld() {
    const t = this.controls.target, p = this.camera.position, o = this.origin;
    return { tx: t.x + o.x, ty: t.y, tz: t.z + o.y, px: p.x + o.x, py: p.y, pz: p.z + o.y };
  }
  restoreCamera(c) {
    const o = this.origin;
    this.controls.target.set(c.tx - o.x, c.ty, c.tz - o.y);
    this.camera.position.set(c.px - o.x, c.py, c.pz - o.y);
    this.controls.update();
  }
  /** Look at the same place as the 2D view, tilted, with the same screen-up direction. */
  startCamera(v) {
    const o = this.origin, T = this.doc.terrain;
    const cx = v ? v.cx : o.x, cy = v ? v.cy : o.y;
    const dist = v ? Math.min(this.D * 2.5, Math.max(80, (v.h / v.scale) * 1.1)) : this.D * 1.1;
    this.controls.target.set(cx - o.x, Math.max(0, this.hy(T.heightAt(cx, cy))), cy - o.y);
    const off = new THREE.Vector3().setFromSphericalCoords(dist, (50 * Math.PI) / 180, v?.rot || 0);
    this.camera.position.copy(this.controls.target).add(off);
    this.controls.update();
  }
  /** Whole map in view, keeping the current direction. */
  fit() {
    const az = this.controls.getAzimuthalAngle();
    this.controls.target.set(0, 0, 0);
    this.camera.position.setFromSphericalCoords(this.D * 1.05, (50 * Math.PI) / 180, az);
    this.controls.update();
    this.needsRender = true;
  }
  northUp() {
    const t = this.controls.target, off = this.camera.position.clone().sub(t);
    const sph = new THREE.Spherical().setFromVector3(off);
    sph.theta = this.north;
    this.camera.position.copy(t).add(new THREE.Vector3().setFromSpherical(sph));
    this.controls.update();
    this.needsRender = true;
  }
  /** World point the camera orbits around (2D coordinates). */
  focus() { const t = this.controls.target; return { x: t.x + this.origin.x, y: t.z + this.origin.y }; }

  /** The current view with places and labels, as a canvas (for saving as an image). */
  snapshot() {
    this.render();
    const src = this.renderer.domElement;
    const cv = document.createElement('canvas'); cv.width = src.width; cv.height = src.height;
    const ctx = cv.getContext('2d');
    ctx.drawImage(src, 0, 0);
    const k = src.width / Math.max(1, src.clientWidth);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    // far marks first, so nearer ones are drawn on top
    for (const m of this.marks.filter((x) => x.visible).sort((a, b) => a.el.style.zIndex - b.el.style.zIndex)) {
      ctx.globalAlpha = m.alpha ?? 1;
      const x = m.sx * k, y = m.sy * k;
      if (m.kind === 'place') {
        ctx.beginPath(); ctx.arc(x, y, 10 * k, 0, Math.PI * 2); ctx.fillStyle = m.color; ctx.fill();
        ctx.lineWidth = 2 * k; ctx.strokeStyle = '#fff'; ctx.stroke();
        ctx.font = `700 ${11 * k}px ${FONT}`; ctx.fillStyle = '#fff'; ctx.fillText(m.glyph, x, y);
        if (m.text) { ctx.font = `600 ${12 * k}px ${FONT}`; ctx.strokeStyle = m.S.place.halo; ctx.lineWidth = 3 * k; ctx.strokeText(m.text, x, y + 20 * k); ctx.fillStyle = m.S.place.text; ctx.fillText(m.text, x, y + 20 * k); }
      } else {
        ctx.font = `${m.italic ? 'italic ' : ''}${m.weight} ${m.size * k}px ${FONT}`;
        ctx.strokeStyle = m.halo; ctx.lineWidth = Math.max(3, m.size * 0.25) * k; ctx.strokeText(m.text, x, y);
        ctx.fillStyle = m.color; ctx.fillText(m.text, x, y);
      }
    }
    ctx.globalAlpha = 1;
    return cv;
  }

  dispose() {
    this.hide(); this.clear(); this.ro.disconnect(); this.controls.dispose(); this.renderer.dispose();
    this.renderer.domElement.remove(); this.overlay.remove(); this.compass.remove();
  }
}
