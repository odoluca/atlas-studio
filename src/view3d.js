// 3D view (Three.js): terrain (grass green in every style), water and parks are draped over the heightfield as a texture; roads are laid on it
// as geometry so they stay sharp; buildings are extruded (hospitals, police and fire stations stand out); forests and
// parks get trees; farmland grows rows of wheat; sea-level water is a translucent slab; street names, places and labels float above as screen
// labels that hide rather than overlap.
// Loaded on demand the first time the 3D view opens. View only: editing stays in 2D.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STYLES, PLACE_CATEGORIES, LABEL_KINDS } from './styles.js?v=2.10.1';
import { CELL, MAT, maskOutlines } from './terrain.js?v=2.10.1';
import { fieldsIn, rowSegments } from './fields.js?v=2.10.1';
import { CanvasPainter, renderTerrain, renderRoads, worldToScreen, FONT } from './render.js?v=2.10.1';
import { mineReport } from './mines.js?v=2.10.1';
import { tunnelFloors, reservoirArrays, reservoirLevels, shafts, shaftArrays, terrainGrid, skirtArrays, buildingArrays, treePoints, wheatRows, bridgeDecks, deckArrays, sunVector, pipeArrays, WATER_Y, roadRibbons, streetLabelAnchors, SERVICE_BUILDINGS, matchServiceBuildings, roofSignFrame, buildingTop } from './scene3d.js?v=2.10.1';
import { RoadGraph } from './roads.js?v=2.10.1';
import { pipeColor } from './underground.js?v=2.10.1';
import { RESERVOIR_TYPES, reservoirColor, reservoirShape, reservoirAmount, reservoirLabel, labelPoint } from './reservoirs.js?v=2.10.1';

// Scene colours per map style (walls/roofs are lighter than the flat 2D footprints so they read in light and shade).
const LOOK = {
  atlas: { sky: '#cfe0ec', hemiSky: '#eef4fb', hemiGround: '#b9ad97', hemi: 0.95, sun: 3.0, sunColor: '#fffaf2', earth: '#c8b597', wall: '#ece7dc', roof: '#cbc3b3', crown: '#6f9a5c', park: '#86b36c', trunk: '#7b5b3e', water: '#7fb6dc', waterOpacity: 0.82,
    wheat: ['#d3ab55', '#ddbb66', '#c79c46', '#d8b45c', '#bcae5e'], track: '#a88a58', grass: '#d2e3b5' },
  soft: { sky: '#e2ecf3', hemiSky: '#f4f8fc', hemiGround: '#cfc4ae', hemi: 1.1, sun: 2.8, sunColor: '#fffbf4', earth: '#d9c9ad', wall: '#f4efe6', roof: '#d9d0c1', crown: '#86ad72', park: '#9cc485', trunk: '#8a6a4c', water: '#9ccbe8', waterOpacity: 0.78,
    wheat: ['#ddbd6e', '#e6c97f', '#d3ae5f', '#e0c274', '#c9bd74'], track: '#b89d70', grass: '#dfebca' },
  meadow: { sky: '#cfe0ec', hemiSky: '#eef4fb', hemiGround: '#a9b48f', hemi: 0.95, sun: 3.0, sunColor: '#fffaf2', earth: '#c8b597', wall: '#ece7dc', roof: '#cbc3b3', crown: '#5f8f4e', park: '#7fae66', trunk: '#7b5b3e', water: '#7fb6dc', waterOpacity: 0.82,
    wheat: ['#d3ab55', '#ddbb66', '#c79c46', '#d8b45c', '#bcae5e'], track: '#a88a58', grass: '#d2e3b5' },
  night: { sky: '#101827', hemiSky: '#8a9cc4', hemiGround: '#2a2c35', hemi: 2.6, sun: 2.2, sunColor: '#b4c6ea', earth: '#3a342b', wall: '#6a7388', roof: '#4e5566', crown: '#3d6650', park: '#4a7a5a', trunk: '#4a3b2e', water: '#24365a', waterOpacity: 0.85,
    wheat: ['#6f603c', '#786842', '#655535', '#71633e', '#5f5f3c'], track: '#4a4032', grass: '#222c22' },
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
    this.fade = [[ground, 0.16]]; this.treeMeshes = []; this.ugMeshes = [];

    // Sides of the slab
    const mines = mineReport(doc), floors = tunnelFloors(mines, hy), wellShafts = shafts(doc, T, hy, mines), tankLevels = doc.reservoirs.map((r) => reservoirLevels(r, T, hy));
    const deepest = Math.min(Infinity, ...mines.levels.map((lv) => hy(lv.z)), ...mines.slopes.flatMap((sl) => sl.pts.map((p) => hy(p.z))), ...wellShafts.map((s) => s.floor), ...tankLevels.map((l) => l.floor));
    const baseY = Math.min(Math.min(grid.minY, WATER_Y) - Math.max(20, D * 0.012), deepest - 5); // deep aquifers and mines stay inside the slab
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

    // Roads as geometry (sharp at any zoom)
    if (doc.roads.edges.size) {
      const colorOf = (t) => { const rs = S.roads[t] || S.roads.street; return { fill: rgb(rs.fill), casing: rgb(rs.casing) }; };
      const rib = roadRibbons(doc.roads, T, hy, origin, colorOf, rgb(S.roundaboutIsland || S.park));
      for (const part of [rib.casing, rib.fill]) {
        if (!part.indices.length) continue;
        const rg = new THREE.BufferGeometry();
        rg.setAttribute('position', new THREE.BufferAttribute(part.positions, 3));
        rg.setAttribute('color', new THREE.BufferAttribute(part.colors, 3));
        rg.setIndex(new THREE.BufferAttribute(part.indices, 1));
        rg.computeVertexNormals();
        const mesh = new THREE.Mesh(rg, new THREE.MeshLambertMaterial({ vertexColors: true }));
        mesh.receiveShadow = true;
        this.content.add(mesh); this.fade.push([mesh, 0.3]);
      }
    }

    // Hospitals, police and fire stations: their own colours, extra height and a rooftop sign
    const services = matchServiceBuildings(doc.places, buildings);
    const overrides = new Map();
    this.serviceTops = new Map();
    for (const { place, building, kind } of services) {
      const sv = SERVICE_BUILDINGS[kind], levels = Math.max(building.h || 1, sv.levels);
      overrides.set(building.id, { wall: rgb(sv.wall), roof: rgb(sv.roof), levels });
      const top = buildingTop(building.pts, T, hy, levels), frame = roofSignFrame(building.pts);
      this.serviceTops.set(place.id, { top, x: frame.x, y: frame.y });
      this.addRoofSign(kind, frame, top);
    }

    // Buildings
    if (buildings.length) {
      const { positions, colors } = buildingArrays(buildings, T, hy, origin, rgb(L.wall), rgb(L.roof), overrides);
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

    // Underground pipes, reservoirs, wells and mines (shown in the underground view)
    const pipeRgb = (t) => rgb(pipeColor(t, doc.settings.style));
    for (const part of [pipeArrays(doc.underground, T, hy, origin, pipeRgb, floors), shaftArrays(wellShafts, origin, pipeRgb)]) {
      const { positions, colors, indices } = part;
      if (!indices.length) continue;
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      pg.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      pg.setIndex(new THREE.BufferAttribute(indices, 1));
      pg.computeVertexNormals();
      this.addUnderground(new THREE.Mesh(pg, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })));
    }
    for (const natural of [true, false]) {
      const list = doc.reservoirs.filter((r) => !!RESERVOIR_TYPES[r.type].natural === natural);
      if (!list.length) continue;
      const a = reservoirArrays(list, T, hy, origin, (r) => rgb(reservoirColor(r, doc.settings.style)));
      const tg = new THREE.BufferGeometry();
      tg.setAttribute('position', new THREE.BufferAttribute(a.positions, 3));
      tg.setAttribute('color', new THREE.BufferAttribute(a.colors, 3));
      tg.computeVertexNormals();
      this.addUnderground(new THREE.Mesh(tg, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: natural ? 0.28 : 0.5, depthWrite: false })));
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.BufferAttribute(a.lines, 3));
      lg.setAttribute('color', new THREE.BufferAttribute(a.lineColors, 3));
      this.addUnderground(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ vertexColors: true })));
    }

    // Trees
    if (o.trees && doc.settings.showTrees !== false) this.addTrees(doc, b, hy, L);
    if (o.trees) this.addWheat(doc, b, hy, L, o.detail === 'high' ? 250000 : 120000);

    // Places and labels
    if (o.labels) this.addMarks(doc, hy, S, tankLevels);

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
    const L = LOOK[doc.settings.style] || LOOK.atlas;
    ctx.fillStyle = L.grass; ctx.fillRect(0, 0, tw, th);
    const view = { cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2, scale, w: tw, h: th, rot: 0 };
    const painter = new CanvasPainter(ctx, view);
    // Real lighting shades the relief, so the baked hillshade is left out.
    const d = { ...doc, settings: { ...doc.settings, showHillshade: false, showContours: !!(o.contours && doc.settings.showContours), contourLabels: false } };
    const samples = Math.min(2000, Math.max(tw, th) / 2);
    renderTerrain(painter, d, b, scale, {
      colors: { land: L.grass }, maxSamples: samples,
      canvasFactory: (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; },
      underWater: () => this.paintFields(painter, doc, b, L, samples), // rivers, lakes and contours stay on top
    });
    // Roads are geometry now; only tunnels stay painted on the ground, faded as in 2D
    const tunnels = new RoadGraph();
    for (const e of doc.roads.edges.values()) if (e.tunnel) { for (const id of [e.a, e.b]) { const n = doc.roads.nodes.get(id); tunnels.nodes.set(id, { id, x: n.x, y: n.y }); } tunnels.edges.set(e.id, e); }
    if (tunnels.edges.size) renderRoads(painter, { ...d, roads: tunnels }, scale, null);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    return tex;
  }

  /**
   * Farmland on the ground texture as wheat: each field one crop colour, with darker furrows along its rows and a
   * track round its edge. Seen between the wheat rows, and in their place when trees and crops are off.
   */
  paintFields(painter, doc, b, L, maxSamples) {
    const T = doc.terrain, view = painter.view, ctx = painter.ctx, scale = view.scale;
    const W = b.maxX - b.minX, H = b.maxY - b.minY;
    const step = Math.max(CELL / 2, Math.max(W, H) / maxSamples);
    const nx = Math.ceil(W / step) + 3, ny = Math.ceil(H / step) + 3, x0 = b.minX - step, y0 = b.minY - step;
    const { m } = T.sample(x0, y0, step, nx, ny);
    const { lines } = maskOutlines(step, x0, y0, step, nx, ny, (k) => m[k] === MAT.FARMLAND);
    if (!lines.length) return;
    ctx.save();
    painter._path(lines, true);
    ctx.clip('evenodd');
    const gap = Math.max(2.6, 3 / scale), S = (p) => worldToScreen(view, p.x, p.y);
    for (const f of fieldsIn(b)) {
      ctx.beginPath();
      f.poly.forEach((p, k) => { const q = S(p); if (k) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
      ctx.closePath();
      ctx.fillStyle = L.wheat[Math.min(L.wheat.length - 1, Math.floor(f.tone * L.wheat.length))];
      ctx.fill();
      ctx.strokeStyle = L.track; ctx.lineWidth = Math.max(1, 4 * scale);
      ctx.stroke();
      ctx.globalAlpha = 0.45; ctx.lineWidth = Math.max(1, gap * 0.3 * scale);
      ctx.beginPath();
      for (const r of rowSegments(f, gap, 2).rows) { const a = S(r.a), c = S(r.b); ctx.moveTo(a.x, a.y); ctx.lineTo(c.x, c.y); }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  /** Rows of wheat on farmland, one mesh; hidden with the trees in the underground view. */
  addWheat(doc, b, hy, L, max) {
    const w = wheatRows(doc, b, hy, this.origin, L.wheat.map(rgb), max);
    if (!w) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(w.positions, 3));
    g.setAttribute('color', new THREE.BufferAttribute(w.colors, 3));
    g.setIndex(new THREE.BufferAttribute(w.indices, 1));
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
    mesh.castShadow = true; mesh.receiveShadow = true;
    this.treeMeshes.push(mesh); this.content.add(mesh);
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

  /** A flat sign on a service building's roof: a red cross for hospitals, POLICE or FIRE on a white plate. */
  addRoofSign(kind, f, top) {
    const sv = SERVICE_BUILDINGS[kind], cross = sv.sign === 'cross';
    const cv = document.createElement('canvas'); cv.width = cross ? 256 : 512; cv.height = 256;
    const c = cv.getContext('2d');
    const round = (x, y, w, h, r) => { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); };
    if (cross) {
      round(8, 8, 240, 240, 40); c.fillStyle = sv.color; c.fill();
      c.fillStyle = '#ffffff'; c.fillRect(100, 40, 56, 176); c.fillRect(40, 100, 176, 56);
    } else {
      round(8, 8, 496, 240, 40); c.fillStyle = '#ffffff'; c.fill();
      c.lineWidth = 14; c.strokeStyle = sv.color; c.stroke();
      c.fillStyle = sv.color; c.font = `800 ${sv.sign.length > 4 ? 120 : 150}px ${FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(sv.sign, 256, 136);
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const w = cross ? f.size : f.size * 1.6, h = cross ? f.size : f.size * 0.8;
    const geo = new THREE.PlaneGeometry(w, h);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: tex, transparent: true }));
    mesh.position.set(f.x - this.origin.x, top + 0.3, f.y - this.origin.y);
    mesh.rotation.y = -f.angle;
    mesh.receiveShadow = true;
    this.content.add(mesh); this.fade.push([mesh, 0.15]);
  }

  addMarks(doc, hy, S, tankLevels) {
    doc.reservoirs.forEach((r, i) => {
      const p = labelPoint(reservoirShape(r), r.holes), color = reservoirColor(r, doc.settings.style), halo = S.labelColors.halo;
      const el = document.createElement('div');
      el.className = 's3d';
      el.textContent = `${r.name || reservoirLabel(r)} · ${reservoirAmount(r)}`;
      el.style.color = color; el.style.setProperty('--halo', halo);
      this.overlay.appendChild(el);
      this.marks.push({ el, kind: 'reservoir', ug: true, prio: 4.5, pos: new THREE.Vector3(p.x - this.origin.x, tankLevels[i].top, p.y - this.origin.y), text: el.textContent, size: 12, weight: 600, color, halo });
    });
    const T = doc.terrain, ox = this.origin.x, oy = this.origin.y;
    const groundY = (x, y) => Math.max(hy(T.heightAt(x, y)), 0);
    for (const a of streetLabelAnchors(doc.roads)) {
      const el = document.createElement('div');
      el.className = 's3d';
      el.textContent = a.name;
      const color = a.water ? S.labelColors.water : S.roadLabel, halo = a.water ? S.labelColors.halo : S.roadLabelHalo;
      el.style.color = color; el.style.setProperty('--halo', halo);
      if (a.water) el.style.fontStyle = 'italic';
      this.overlay.appendChild(el);
      const y = groundY(a.x, a.y) + 1;
      this.marks.push({ el, kind: 'street', prio: 1 + a.rank * 0.1, pos: new THREE.Vector3(a.x - ox, y, a.y - oy), dir: new THREE.Vector3(a.tx, 0, a.ty), text: a.name, size: 12, weight: 600, italic: a.water, color, halo });
    }
    for (const pl of doc.places) {
      const cat = PLACE_CATEGORIES[pl.category] || PLACE_CATEGORIES.landmark;
      const el = document.createElement('div');
      el.className = 'p3d';
      el.innerHTML = `<i style="background:${cat.color}">${cat.glyph}</i>${pl.name ? `<span style="color:${S.place.text};--halo:${S.place.halo}">${esc(pl.name)}</span>` : ''}`;
      this.overlay.appendChild(el);
      const roof = this.serviceTops?.get(pl.id); // service pins stand over the middle of their building's roof
      const pos = roof ? new THREE.Vector3(roof.x - ox, roof.top + 10, roof.y - oy) : new THREE.Vector3(pl.x - ox, groundY(pl.x, pl.y) + 4, pl.y - oy);
      this.marks.push({ el, kind: 'place', prio: SERVICE_BUILDINGS[pl.category] ? 4 : 2, pos, text: pl.name, glyph: cat.glyph, color: cat.color, S });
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
      this.marks.push({ el, kind: 'label', prio: lb.kind === 'city' ? 6 : lb.kind === 'district' ? 5 : 3, pos: new THREE.Vector3(lb.x - ox, groundY(lb.x, lb.y) + 25, lb.y - oy), text, size: lb.size || k.size, weight: k.weight, italic: k.italic, color, halo: S.labelColors.halo });
    }
  }

  /**
   * Place the screen labels: project them, turn street names along their road (kept upright), fade places and
   * streets with distance, then show them by priority (city and district names, service places, other places,
   * labels, streets), hiding any that would overlap one already shown.
   */
  updateOverlay() {
    if (!this.marks.length) return;
    const w = this.renderer.domElement.clientWidth, h = this.renderer.domElement.clientHeight;
    const v = new THREE.Vector3(), v2 = new THREE.Vector3(), cam = this.camera.position;
    const far = Math.max(1500, this.D * 0.9), streetFar = 1500;
    const cands = [];
    for (const m of this.marks) {
      m.visible = false;
      if (m.ug && !this.ugOn) continue;
      v.copy(m.pos).project(this.camera);
      const dist = cam.distanceTo(m.pos);
      const fade = m.kind === 'place' ? Math.min(1, Math.max(0, (far - dist) / (far * 0.3))) : m.kind === 'street' ? Math.min(1, Math.max(0, (streetFar - dist) / (streetFar * 0.25))) : 1;
      if (!(v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1 && fade > 0)) continue;
      m.sx = ((v.x + 1) / 2) * w; m.sy = ((1 - v.y) / 2) * h; m.alpha = fade; m.depth = v.z;
      m.angle = 0;
      if (m.kind === 'street') {
        v2.copy(m.pos).addScaledVector(m.dir, 10).project(this.camera);
        let a = Math.atan2(((1 - v2.y) / 2) * h - m.sy, ((v2.x + 1) / 2) * w - m.sx);
        if (a > Math.PI / 2) a -= Math.PI; if (a < -Math.PI / 2) a += Math.PI;
        m.angle = a;
      }
      cands.push(m);
    }
    cands.sort((a, b) => b.prio - a.prio || a.depth - b.depth);
    const taken = [];
    for (const m of cands) {
      if (m.w === undefined) { m.el.style.display = ''; m.w = m.el.offsetWidth; m.h = m.el.offsetHeight; }
      const c = Math.abs(Math.cos(m.angle)), sn = Math.abs(Math.sin(m.angle));
      const bw = m.w * c + m.h * sn, bh = m.w * sn + m.h * c, pad = 3;
      const top = m.kind === 'place' ? m.sy - 10 : m.sy - bh / 2;
      const r = { x0: m.sx - bw / 2 - pad, y0: top - pad, x1: m.sx + bw / 2 + pad, y1: top + bh + pad };
      if (taken.some((q) => r.x0 < q.x1 && r.x1 > q.x0 && r.y0 < q.y1 && r.y1 > q.y0)) continue;
      taken.push(r);
      m.visible = true;
    }
    for (const m of this.marks) {
      if (!m.visible) { if (m.el.style.display !== 'none') m.el.style.display = 'none'; continue; }
      m.el.style.display = '';
      m.el.style.opacity = m.alpha.toFixed(2);
      const anchor = m.kind === 'place' ? 'translate(-50%, -10px)' : 'translate(-50%, -50%)';
      m.el.style.transform = `translate(${m.sx.toFixed(1)}px, ${m.sy.toFixed(1)}px) ${anchor}${m.angle ? ` rotate(${((m.angle * 180) / Math.PI).toFixed(1)}deg)` : ''}`;
      m.el.style.zIndex = String(Math.round(m.prio * 1e6 + (1 - m.depth) * 1e5));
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

  /** Something that shows only in the underground view. */
  addUnderground(obj) { obj.visible = false; this.ugMeshes.push(obj); this.content.add(obj); }

  /** Underground view: the surface turns see-through, trees hide and the pipes, reservoirs and wells show. */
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
    for (const m of this.ugMeshes || []) m.visible = !!on;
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
    for (const m of this.marks.filter((x) => x.visible).sort((a, b) => a.el.style.zIndex - b.el.style.zIndex)) { // lowest priority first
      ctx.globalAlpha = m.alpha ?? 1;
      const x = m.sx * k, y = m.sy * k;
      if (m.kind === 'place') {
        ctx.beginPath(); ctx.arc(x, y, 10 * k, 0, Math.PI * 2); ctx.fillStyle = m.color; ctx.fill();
        ctx.lineWidth = 2 * k; ctx.strokeStyle = '#fff'; ctx.stroke();
        ctx.font = `700 ${11 * k}px ${FONT}`; ctx.fillStyle = '#fff'; ctx.fillText(m.glyph, x, y);
        if (m.text) { ctx.font = `600 ${12 * k}px ${FONT}`; ctx.strokeStyle = m.S.place.halo; ctx.lineWidth = 3 * k; ctx.strokeText(m.text, x, y + 20 * k); ctx.fillStyle = m.S.place.text; ctx.fillText(m.text, x, y + 20 * k); }
      } else {
        ctx.save(); ctx.translate(x, y); if (m.angle) ctx.rotate(m.angle);
        ctx.font = `${m.italic ? 'italic ' : ''}${m.weight} ${m.size * k}px ${FONT}`;
        ctx.strokeStyle = m.halo; ctx.lineWidth = Math.max(3, m.size * 0.25) * k; ctx.strokeText(m.text, 0, 0);
        ctx.fillStyle = m.color; ctx.fillText(m.text, 0, 0);
        ctx.restore();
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
