# Atlas Studio 2

A fictional map designer that runs entirely in the browser: no build step, no dependencies, no backend. Sculpt terrain with contour lines and hill shading, paint parks, forests, sand and water with smooth edges, draw roads that snap and join, lay out Cities-Skylines-style street grids that stop at the water, and let buildings fill in along the streets automatically.

## Use online

A hosted copy runs at https://odoluca.github.io/atlas-studio/.

## Tools

| Tool | Key | What it does |
|---|---|---|
| Select | V | Click a road, place or label to edit it in the Selection panel. Where roads overlap (a street left under an avenue), clicking the same spot again selects the next road underneath. Selecting a road highlights the whole street through its junctions; name, type, width, buildings and delete apply to the whole street unless you untick "Apply to the whole street". Drag places and labels to move them. Drag the circular handles of a road to reshape it; drag an end handle onto another road or junction to connect them (it snaps, splits the target road if needed, and fuses straight continuations); double-click a road to insert a point; Delete removes a selected handle or the whole feature. Ctrl+D duplicates a place or label. |
| Pan | H | Drag to pan, scroll to zoom. Hold Space with any tool to pan. F fits the map. |
| Road | R | Click, click, click to place points and press Enter or double-click to finish. Or press and drag to draw freehand (simplified and smoothed). Ends snap to nearby roads and junctions; crossing another road creates a junction. Choose **Channel** to draw a river or canal: it is rendered as water with a settable width, named in italic, roads cross it without junctions (as bridges), buildings and block grids keep clear of it, and it exports as `waterway=river`. Tick **Tunnel** to draw a road underground (dashed casing, faded fill, no buildings along it, and buildings may sit on top). To tunnel only part of a road, double-click it to add a point, click that handle and use **Split road here** at each portal, then tick Tunnel on the middle piece. A road that continues another road of the same type in a straight line is fused with it automatically, and leftover joints are fused after erasing or deleting. Right-click or Backspace removes the last draft point. **Lay under it** lays water mains, sewers and storm drains under the new road as you draw it (streets and avenues get all three, highways storm drains only), joined to the pipes already under the streets it meets. For roads already on the map, select one: **Under the road** in the Selection panel ticks the networks under it, and ticking or unticking lays or removes one (for the whole street, or one segment). When you drag a road's handles to reshape it, the pipes under it move with it (water mains, sewers, drains, culverts and aqueducts; pipes that only cross it stay put); untick **Pipes move with the road** there to reshape the road alone. |
| Blocks | G | Drag along the first street to set the grid's direction and length, release, move the mouse to set the depth, then click. Blocks that touch water (or parks, optional) are skipped. Starting on an existing road aligns the grid with it; Shift locks the angle to 15° steps. Block width and depth are settings. **Lay under the streets** does the same for every new street of the grid. |
| Paint | B | Paint park, forest, sand, water, paved ground or farmland (pale straw with a patchwork of square and rectangular fields, each with its own row direction; exported as `landuse=farmland`). Edges are fitted with smooth curves instead of grid steps. Paint Land to erase; it also lifts ground below sea level just above it, so it removes bays and lakes made with the Terrain tool, not only painted water. `[` and `]` change the brush size. |
| Terrain | T | Raise, lower, smooth or flatten the heightfield while holding the mouse. Alt inverts raise/lower. Hardness controls the brush falloff. Land below sea level becomes water, so lowering makes lakes and bays. |
| Place | P | Click to add a point of interest with an icon and name. 64 categories grouped like the big map apps: food and drink, shopping, transport, civic services, education, culture and leisure, religion, lodging, industry and work (industrial site, factory, warehouse, port, power plant, farm, mine, mineshaft, construction, office), water and utilities (water treatment works, water tower, covered reservoir, pumping station, sewage treatment plant, outfall), and landmarks and nature. |
| Label | L | Click to add a city, district, water or park label. Size and angle are editable. |
| Building | N | Hand-drawn buildings. Rectangle mode: press and drag, aligned to the nearest road within 150 m. Circle mode: press at the centre and drag out the radius (edit it later with the edge handle or the Radius slider). Polygon mode: click each corner and click the first corner, double-click or press Enter to close. Set levels and an optional name. In Select, drag to move, drag corner handles to reshape, double-click an edge to add a corner, Delete removes a selected corner or the building, Ctrl+D duplicates. Automatic buildings keep clear of hand-drawn ones, and all exports include them. |
| Roundabout | O | Click a junction where three or more roads meet to add a roundabout with the chosen radius; click it again (same radius) to remove it, or with a different radius to resize it. The ring takes the colour of the widest road at the junction, has a central island, keeps buildings out, and exports as a `junction=roundabout` ring. |
| Underground | U | Draw underground networks: **water mains**, **sewers**, **storm drains**, **culverts** (streams carried underground) and **aqueducts** (gravity tunnels from the hills). They draw, snap, join, split and reshape like roads, but each network joins only itself: a sewer crossing a water main never connects to it (storm drains and culverts share one network, as do water mains and aqueducts). Sewers, storm drains, culverts and aqueducts flow the way they are drawn; arrows show the flow, dashed red marks a stretch running uphill that needs pumping, and the Selection panel can reverse a pipe. Depth and diameter can be set per pipe. **Lay networks** copies the streets into water mains, sewers and storm drains at once (shown side by side under each street), points sewers at the sewage treatment plant and storm drains at the nearest water, and adds a sewage plant and a water tower if the map has none; laying again replaces only laid pipes, never drawn ones. **Add** switches between pipes, wells and reservoirs (see below). **Show** filters the view to one network. Each point has its own depth: set it before you click, or press `[` and `]` while drawing (Shift for bigger steps). With one depth a pipe follows the ground; with different depths it runs straight from point to point, so a sewer can pass under a hill and keep falling. The Selection panel shows the pipe from the side, and clicking a handle changes the depth of that point. |
| Eraser | E | Drag to erase roads (they are cut and split cleanly), places, labels and hand-drawn buildings; in the underground view it erases pipes and reservoirs instead of roads, and trims aquifers and ore deposits. |

## Underground view

The **Underground** switch next to 2D | 3D (it also turns on with the Underground tool) fades the surface so the networks stand out, with manholes along sewers and storm drains, hydrants along water mains, and outfalls where a network reaches the water. In the underground view the Select tool picks pipes instead of roads and buildings. In 3D the ground and buildings turn see-through and the pipes show beneath the streets at their depth. PNG and SVG exports include the networks when the underground view is on; GeoJSON and OSM always include them (`man_made=pipeline` with `substance=water`, `sewage` or `rainwater`, `location=underground`, `diameter` in millimetres and `depth`; culverts as `waterway=stream` with `tunnel=culvert`), with gravity pipes written in their direction of flow.

### Reservoirs and wells

With the Underground tool, **Add → Reservoirs** draws underground water storage: **drinking water** reservoirs, **storm tanks** and **cisterns**, which are built, as a rectangle, circle or polygon, and **aquifers**, which are natural, with a brush. Each has a depth and a height, and the Selection panel shows how much it holds (area × height; an aquifer holds water only in the pores of the ground, taken as 20%). Pipe ends snap to a reservoir's wall and follow when it is moved or reshaped: water mains and aqueducts join drinking water reservoirs and cisterns, storm drains and culverts join storm tanks, and storm drains joined to a tank flow towards it. In 3D they show as tanks under the streets.

An **aquifer** is natural water-filled ground, and its top is the **water table**. Paint it with the brush (`[` and `]` change the size): a stroke that touches an aquifer extends it, one that links two makes them one, and the Erase brush or the Eraser tool cuts it back, splits it or leaves a hole. **Add → Wells** digs a well: over an aquifer it goes down to the water by itself, and with a depth of its own it can stop short and stay dry. A solid ring means the well reaches water, a dashed red ring means it is dry. Water mains snap to wells, never straight to an aquifer.

GeoJSON and OSM exports include them (`man_made=reservoir_covered`, `storage_tank` or `water_well`, with `depth`, `height` and `volume`). OpenStreetMap has no established tag for aquifers, so they are written as `geological=aquifer`.

### Mines

With the Underground tool, **Add → Mines** has three parts:

- **Shaft:** click to sink one. Without a depth of its own it goes down to its deepest tunnel.
- **Tunnel:** set the depth, click a point, change the depth, click the next (`[` and `]` move the depth while you draw). With one depth throughout you get a flat level, joined tunnels of one depth belong together, and one shaft can serve many levels; with different depths the tunnel slopes. Start at the surface (0 m) to drive into the mine without a shaft. An end drawn onto a tunnel joins it and takes its depth; other tunnels are crossed without meeting. Tunnels are drawn darker the deeper they are, arrows point downhill, and the Selection panel shows a slope from the side with its steepest part (trucks manage about 1 in 7). Click a handle to change the depth of that point.
- **Ore:** paint a deposit of coal, iron, copper, gold or salt with the brush, and set the depth to its top and its thickness. The Selection panel estimates the tonnes it holds and how many metres of tunnel run through it.

Where a shaft or tunnel goes below the water table of an aquifer it is marked in dashed red, because the water has to be pumped out. In the 3D underground view, mines, wells, aquifers and ore stretch with the relief exaggeration, so they always line up. Exports write `man_made=mineshaft`, `man_made=tunnel` with `tunnel=mine`, and `geological=ore_deposit` (OpenStreetMap has no established tags for the last two).

## 3D view

The **2D | 3D** switch at the top right of the map shows the whole map in 3D: the terrain as a raised slab with the 2D map laid over it on grass-green ground in every style (painted areas, water, tunnels and, optionally, contour lines), roads as sharp 3D strips on the ground with their casing, junctions and roundabouts, buildings extruded from their levels (3.2 m per level), trees in forests and parks, farmland as wheat fields (a patchwork of square and rectangular fields from about 60 to 260 m across, each golden or still a little green, its rows of wheat running along its long side (now and then across it) as its field lines do in 2D, with a track round it), sea-level water as a translucent surface, and bridge decks where roads cross the sea. A hospital, police station or fire station pin inside (or within 35 m of) a building claims it: the building takes the service's colours and extra height (hospitals at least 5 levels) and gets a rooftop sign — a red cross, POLICE or FIRE — with the pin standing over the roof. Street names, places and labels float above the ground as screen labels: street names follow their road, stay upright and repeat about every 260 m on long streets, and when names would overlap the less important ones hide (city and district names first, then emergency services, other places, labels and streets). Drag to orbit, right-drag or Shift-drag to pan, scroll to zoom; **F** fits the map, the compass (or "North up") turns north to the top, and **Esc** goes back to 2D, centred where the 3D camera was looking.

The 3D view is for looking only: the editing tools work in 2D. Undo, redo and Map panel changes still apply while it is open, and the scene updates to match. Its own panel sets relief exaggeration, the time of day (the sun moves from east to west and respects the north bearing), shadows, trees and wheat, names, contour lines, ground detail (High uses an 8192 px ground texture where the graphics card allows it, and allows more wheat rows before they spread out on large farms), and **Save image** downloads the current 3D view as a PNG. It uses [Three.js](https://threejs.org/) (MIT licence), kept in `vendor/three/` and loaded only the first time the 3D view opens.

## Map panel

- **Style:** Atlas, Soft, Night or Meadow (land in light grass green, with darker forest ground so woods still stand out).
- **Map:** roads left completely underneath a wider road are removed automatically when you draw roads or blocks (undo restores them); “Remove hidden roads” runs the same clean-up on demand.
- **View:** a Rotate map slider turns the view (place names and labels stay upright; road and contour labels follow their lines). "North up" aligns the view with the north bearing; "Reset" returns to the drawing's orientation. Exports are never rotated.
- **Terrain:** sea level, contour lines with interval and elevation labels, hill shading strength, forest trees.
- **Buildings:** automatic buildings line every road marked "Generate buildings", facing the street, set back from other roads, never on water, parks or forest, never overlapping. Choose a map-wide style (terraced rows, detached houses, mixed, dense downtown) and density. Any road or whole street can override both in the Selection panel, and the Road and Blocks tools can set them for new roads up front. Turning automatic buildings off freezes the current set so you can keep editing without changes.

## Saving and exporting

- The map autosaves to this browser (IndexedDB) after each change.
- **Save** downloads an editable `.atlas` project (JSON inside); **Open…** loads one, and still opens older `.atlas.json` files.
- The **Export** menu offers:
  - **Project file (.atlas)** – the same as Save: the editor's own format with everything editable.
  - **PNG** – the whole map as an image, up to 3600 px on the long side.
  - **SVG** – vector drawing for Inkscape or Illustrator, hill shading embedded as an image.
  - **GeoJSON** – roads, buildings, painted areas (with holes), contour lines, places and labels for QGIS, Mapbox/MapLibre, Leaflet, Felt and similar. Properties carry both a `layer`/`kind` and OpenStreetMap-style tags.
  - **OSM XML** – the same content as OpenStreetMap data (`highway=residential`, `building=yes`, `natural=water`, `amenity=cafe`, `contour=elevation` …) for JOSM, Maperitive, Mapnik and tile servers. Junctions share nodes, areas with holes become multipolygon relations.
  - **Terrain grid (.asc)** – the heightfield as an ESRI ASCII grid (4 m cells) that QGIS opens directly for its own hillshade and contours.
- **Georeference** (Map panel): the map point (0, 0) is placed at the chosen origin latitude and longitude, and the north bearing rotates the map (0° = up is north). A compass rose shows the bearing on screen and in PNG/SVG exports; it can be hidden.
- Ctrl+Z / Ctrl+Y undo and redo everything, including terrain strokes.

## Editing maps from the command line (AI agents and scripts)

`scripts/atlas.mjs` creates and edits `.atlas` files without the browser, so AI agents and scripts can build maps that open in the studio like any other project. It needs Node 18+ and nothing else:

```sh
node scripts/atlas.mjs town.atlas new '{"name":"Westhaven"}'
node scripts/atlas.mjs town.atlas add-road '{"type":"avenue","name":"Harbour Avenue","pts":[[-500,200],[500,200]]}'
node scripts/atlas.mjs town.atlas batch steps.json     # many commands at once; saves only if all succeed
node scripts/atlas.mjs town.atlas info                 # what the map holds
node scripts/atlas.mjs help                            # every command
```

It sculpts and paints terrain, draws roads (joining and splitting them like the Road tool), adds roundabouts, places, labels, buildings and pipes, lays the underground networks, and checks for problems. Results and errors come back as JSON. [docs/atlas-format.md](docs/atlas-format.md) is the guide: coordinates, a step-by-step recipe, every command, and the file layout.

## Project layout

- `index.html`, `styles.css` – shell and layout.
- `src/geom.js` – geometry helpers, hashing, spatial hash.
- `src/terrain.js` – tiled infinite heightfield and material field, brushes, marching squares, mask outlining, hillshade.
- `src/roads.js` – road graph with snapping, splitting, crossings, circle erasing, and block-grid generation.
- `src/buildings.js` – building generation along zoned roads.
- `src/render.js` – scene rendering with Canvas and SVG painters.
- `src/styles.js` – themes, place categories, label kinds.
- `src/state.js` – document model, serialization, undo history.
- `src/storage.js` – IndexedDB autosave, downloads, preferences.
- `src/sample.js` – the procedurally built example map.
- `src/main.js` – the editor: view, tools, panels, export.
- `src/mines.js` – mineshafts, tunnel levels and ore: what each level reaches and where it needs pumps.
- `src/brush.js` – the brush for aquifers and ore deposits: painting, joining, trimming and splitting outlines.
- `src/reservoirs.js` – underground reservoirs, aquifers and wells: capacity, water table, joining pipes.
- `src/underground.js` – underground pipe types, laying networks under streets, flow direction, uphill checks, manholes and hydrants.
- `src/fields.js` – the farmland field patchwork (squares and rectangles, their row directions and rows), shared by the 2D and 3D maps.
- `src/scene3d.js` – 3D geometry as plain arrays: terrain grid, road strips, extruded buildings and emergency-service buildings, street-name anchors, trees, wheat rows, bridge decks, sun position.
- `src/view3d.js` – the Three.js 3D view (loaded on demand).
- `scripts/atlas.mjs` – the command line for editing `.atlas` files (see above); `docs/atlas-format.md` documents it and the file format.
- `vendor/three/` – Three.js r187 (`three.module.js`, `three.core.js`, OrbitControls), mapped by the import map in `index.html`.

## Releasing

Run `python scripts/bump.py X.Y.Z` before pushing a user-visible change. It sets the version in `src/version.js`, `version.json` and `package.json` (a test checks they match) and stamps every module import with `?v=X.Y.Z`, so browsers fetch a fresh, consistent set of files for each release instead of mixing cached ones. The app compares its version with `version.json` on the server and offers a reload when a newer build is live, which avoids stale cached scripts on GitHub Pages.

## Development

`npm test` runs the Node unit tests (`tests/*.test.mjs`, Node 18+). `npm run check` syntax-checks the sources. No `npm install` is required.

