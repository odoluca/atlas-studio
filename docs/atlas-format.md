# Editing `.atlas` maps (for AI agents and scripts)

An `.atlas` file is an Atlas Studio map: terrain, painted ground, roads, roundabouts, places, labels, drawn
buildings and underground pipes. It is JSON inside. People open it at
https://odoluca.github.io/atlas-studio/ with **Open…** and keep editing it there.

**Use the command line, not hand-written JSON.** Terrain is stored as compressed binary tiles, and roads form a
graph whose junctions, node ids and splits must agree. `scripts/atlas.mjs` does that bookkeeping, checks every
value and explains mistakes. It needs only Node 18 or newer, with no dependencies.

```sh
node scripts/atlas.mjs help                                  # every command and its arguments
node scripts/atlas.mjs town.atlas new '{"name":"Westhaven"}'
node scripts/atlas.mjs town.atlas batch steps.json           # or: batch - (read from stdin), or the JSON itself
node scripts/atlas.mjs town.atlas info                       # what the map holds now
node scripts/atlas.mjs town.atlas check                      # problems worth fixing
```

Without a copy of the repository: `npx github:odoluca/atlas-studio town.atlas info` runs the same tool.

Every call prints one JSON object: `{"ok":true, ...}` with the result, or `{"ok":false,"error":"..."}` with the
reason (the exit code is then 1). A file is written only when every command succeeded; a failed batch saves nothing.

## Coordinates

- Metres. **x grows east, y grows south** (down on the screen). North is negative y.
- Heights are metres. Sea level starts at 0: any ground lower than sea level is sea. A new map is flat at 0, so
  it has no sea until you lower some ground (or raise the sea level).
- A town of a few blocks spans about 500–1500 m. Streets are 8 m wide, avenues 14 m, highways 22 m.

## Recipe

1. `new`, then shape the land: `terrain` with `raiseTo` over a polygon to lift the town a few metres above the
   sea, `lower` along a coast to make the sea, `raise` for hills.
2. `paint` parks, forests, sand, farmland and paved areas.
3. `add-road` for the main roads, then the streets. Ends within 12 m of a road join it, and crossings become
   junctions by themselves. Streets and avenues are *zoned*: the app lines them with buildings automatically.
   Roads over the sea need `"bridge":true`.
4. `roundabout` at busy junctions, then `add-place`, `add-label` and, where you want a particular footprint,
   `add-building`.
5. `lay-networks` for water mains, sewers and storm drains under the streets, or `add-pipe` for single pipes. To lay
   pipes street by street instead, give `add-road` a `"lay"` list.
   `add-reservoir` and `add-well` add underground water; draw pipes to them with `add-pipe`.
   For a mine, `paint-ore`, then `add-mineshaft`, then `add-tunnel` from the shaft at the depth of the ore.
6. `check`, read `info`, and fix what looks wrong. `ground` tells you the height, material and whether there is
   water at any point, which is how to find the coast before placing a harbour or a bridge.

A batch is a JSON array of steps; each step is `{"cmd": <command>, ...its arguments}`:

```json
[
  {"cmd": "terrain", "mode": "raiseTo", "polygon": [[-800,-600],[800,-600],[800,300],[-800,300]], "target": 3},
  {"cmd": "terrain", "mode": "lower", "pts": [[-800,680],[800,680]], "r": 330, "amount": 14},
  {"cmd": "terrain", "mode": "raise", "x": -150, "y": -520, "r": 380, "amount": 28, "hardness": 0.2},
  {"cmd": "paint", "material": "forest", "x": -320, "y": -420, "r": 200},
  {"cmd": "paint", "material": "sand", "pts": [[-700,350],[700,350]], "r": 40},
  {"cmd": "add-road", "type": "avenue", "name": "Harbour Avenue", "pts": [[-700,200],[700,200]]},
  {"cmd": "add-road", "name": "Oak Street", "pts": [[-400,-300],[-400,200]]},
  {"cmd": "add-road", "name": "Market Road", "pts": [[-400,-50],[200,-50]]},
  {"cmd": "roundabout", "x": -400, "y": -50, "r": 16},
  {"cmd": "add-building", "x": -300, "y": -20, "w": 60, "d": 30, "levels": 4},
  {"cmd": "add-place", "name": "Harbour General Hospital", "category": "hospital", "x": -300, "y": -20},
  {"cmd": "add-label", "text": "Westhaven", "kind": "city", "x": -100, "y": -170},
  {"cmd": "lay-networks"},
  {"cmd": "check"}
]
```

## Commands

| Command | Arguments | Does |
|---|---|---|
| `new` | `name`, `overwrite` | Create an empty map. Refuses to replace a file unless `overwrite` is true. |
| `info` | `roads` (false: count only) | Name, style, sea level, height range, painted areas, every road / roundabout / place / label / reservoir / well / mine level, pipe counts, building counts. |
| `ground` | `x`,`y` or `pts` | Height, material and water at points. |
| `check` | | `clean` plus a list of `issues`: unknown categories, places in the sea, roads through water without a bridge, sewers that run uphill, dry wells, shafts that stop above their tunnels. |
| `rename` | `name` | |
| `settings` | any of `style` (atlas, soft, night, meadow), `contourInterval`, `showContours`, `contourLabels`, `showHillshade`, `exaggeration`, `showTrees`, `showCompass`, `originLat`, `originLon`, `northBearing`, `autoBuildings`, `buildingStyle`, `buildingDensity` | Map settings. |
| `sea-level` | `level` | Ground below this height is sea. |
| `terrain` | `mode` (raise, lower, flatten, smooth, raiseTo); a brush `x`,`y`,`r` or a stroke `pts`,`r`; or an area `polygon`; `amount`, `hardness` (0–1), `target` | raise / lower by `amount` m at the brush centre, fading to its edge; flatten toward `target`; raiseTo lifts to `target` and never lowers; smooth evens out bumps (brush only). |
| `paint` | `material` (land, park, forest, sand, water, paved, farmland); `x`,`y`,`r`, or `pts`,`r`, or `polygon` | Ground material. `land` erases. `water` makes lakes and ponds at any height; the sea comes from height. |
| `add-road` | `pts`, `type` (path, street, avenue, highway, rail, river), `name`, `zoned`, `bridge`, `tunnel`, `width`, `lay` | A road through the points (more points make a curve). `river` is a water channel. `lay` (a list of water, sewer, storm) lays those pipes under it too: water and sewer under streets and avenues, storm drains under highways as well. They join the pipes already there; sewers then flow to a sewage works and storm drains to the water, as with `lay-networks`, without turning drawn pipes. Returns the new edge ids, and the new pipe ids. |
| `edit-road` | `id` or `name`, `set` {type, name, zoned, bridge, tunnel, width} | Every piece with that name. |
| `remove-road` | `id` or `name` | |
| `roundabout` | `x`,`y`,`r` | The junction of three or more roads nearest x,y (within 30 m). `r` 0 removes it. |
| `add-place` / `edit-place` / `remove-place` | `x`,`y`,`name`,`category`; edit and remove find by `id` or `name` | A point of interest. `node scripts/atlas.mjs help` lists the categories (hospital, police, fire, school, harbor, park, cafe, …). |
| `add-label` / `edit-label` / `remove-label` | `x`,`y`,`text`,`kind` (city, district, water, park), `size`, `angle`; edit and remove find by `id` or `text` | Free text on the map. |
| `add-building` / `remove-building` | a footprint `pts`, or a rectangle `x`,`y`,`w`,`d`,`angle`; `levels`, `name` | A drawn building (3.2 m per level). Automatic buildings keep out of its way. |
| `add-pipe` / `remove-pipe` | `pts`, `type` (water, sewer, storm, culvert, aqueduct), `name`, `depth`, `endDepth` or `depths`; remove by `id`, `name` or `"laid":true` | An underground pipe. With one `depth` it follows the ground; with `depths` (one for each point) or `endDepth` it runs straight from point to point, under hills. Sewers, storm drains, culverts and aqueducts flow from the first point to the last. An end within 12 m of a well or a reservoir's wall joins it, unless a pipe is closer. |
| `add-reservoir` / `edit-reservoir` / `remove-reservoir` | an outline `pts`, a rectangle `x`,`y`,`w`,`d`,`angle`, or a circle `x`,`y`,`r`; `type` (drinking, stormtank, cistern, aquifer), `name`, `depth` (to its top), `height`; edit with `set` {name, type, depth, height, r} | Underground water storage; returns its `capacity` in m³. Water pipes join drinking and cistern, storm drains join stormtank. |
| `paint-aquifer` | `pts` (or `x`,`y`), `r`, `name`, `depth`, `height`, `erase` | Paint an aquifer with a round brush, for a natural edge. A stroke touching an aquifer extends it and joins any others it reaches; `"erase":true` cuts aquifers back. Returns the `aquifers` it made or changed. |
| `add-mineshaft` | `x`,`y`,`name`,`depth` | A mineshaft (a place of category `mineshaft`). Without `depth` it goes down to its deepest tunnel. |
| `add-tunnel` | `pts`, `depth`, `endDepth`, `name` | A mine tunnel, `depth` metres below the top of its shaft. Joins shafts, and tunnels of the same depth, within 12 m. With `endDepth` it slopes evenly from `depth` to `endDepth`, and `depths` gives one depth for each point; 0 is the surface. Remove with `remove-pipe`. |
| `paint-ore` | `pts` (or `x`,`y`), `r`, `ore` (coal, iron, copper, gold, salt), `name`, `depth`, `height`, `erase` | Paint an ore deposit with a round brush. |
| `add-well` | `x`,`y`,`name`,`depth` | A well (a place of category `well`). Without `depth` it goes down into the aquifer below it. |
| `lay-under-road` | `id` or `name`, `kinds` (default water, sewer, storm) | Pipes under roads already on the map, any type, joined to the pipes they meet; only where that network is missing. |
| `remove-under-road` | `id` or `name`, `kinds` (default all three) | Takes those pipes out from under the roads, laid or drawn; a pipe that runs on is cut at the road's end. |
| `lay-networks` | `kinds` (default water, sewer, storm) | Pipes under every street at once, flowing to a sewage works and to the water; adds a sewage works and a water tower if the map has none. |
| `set-flow` | | Turns sewers, storm drains and aqueducts to flow the right way. |

Good to know:

- **Buildings along streets are automatic.** They are not stored in the file: the app grows them from zoned
  roads whenever the map opens, so `info` reports how many there will be. Use `add-building` only for a
  particular footprint, such as a hospital or a stadium.
- **Emergency services in 3D.** A hospital, police or fire place inside (or within 35 m of) a building turns that
  building into the station in the 3D view, with its colours and a rooftop sign. Put the pin on a building.
- **Names repeat.** Several roads can share a name (a street is often several pieces between junctions);
  `edit-road` and `remove-road` with `name` act on all of them.
- **Raise land a little past the road ends.** A `polygon` area gets a soft rim about 12 m wide; a road that ends
  on the rim sits lower than the rest, and `check` may then report a sewer running uphill from it.
- **Mine levels are flat.** Tunnels of one depth that join make a level; tunnels of different depths never meet, and
  only a shaft links them. A tunnel reaches ore when its depth lies between the top and bottom of the deposit.
- **Wells need an aquifer.** The top of an `aquifer` is the water table. A well over it that goes deep enough has
  `reachesWater` true; elsewhere it is dry. Pipes never join an aquifer directly, only its wells.
- Commands that only read (`info`, `ground`, `check`) never write the file.

## File layout (for reading)

```jsonc
{
  "app": "atlas-studio", "version": 2,          // file format version
  "name": "Westhaven", "savedAt": "2026-12-11T10:00:00.000Z",
  "settings": { "style": "atlas", "contourInterval": 5, ... },
  "terrain": { "seaLevel": 0, "tiles": [ { "tx": 0, "ty": 0, "h": "<base64>", "m": "<base64>" } ] },
  "roads": {
    "nodes": [ ["n1", 0, 0], ["n2", 120, 0, 14] ],   // [id, x, y, roundabout radius?]
    "edges": [ { "id": "e1", "a": "n1", "b": "n2", "pts": [[60, -5]], "type": "street", "name": "Oak Street",
                 "zoned": true, "width": 0, "bridge": false, "tunnel": false } ]
  },
  "underground": { "nodes": [...], "edges": [ { ..., "type": "sewer", "depth": 3, "auto": true } ] },
  "reservoirs": [ { "id": "r1", "type": "drinking", "name": "Hilltop", "pts": [[0,0],[40,0],[40,25],[0,25]], "depth": 3 } ],
  "places":  [ { "id": "p1", "x": 10, "y": 20, "name": "Bay Café", "category": "cafe" } ],
  "labels":  [ { "id": "l1", "x": 0, "y": -100, "text": "Westhaven", "kind": "city", "size": 22, "angle": 0 } ],
  "buildings": [ { "id": "b1", "pts": [[0,0],[20,0],[20,15],[0,15]], "h": 3, "name": "" } ],
  "frozenBuildings": null,
  "view": { "cx": 0, "cy": 0, "scale": 1, "rot": 0 }
}
```

- An edge runs from node `a` through its bend points `pts` to node `b`; nodes are shared where roads meet.
- `underground` is left out when the map has no pipes. Laid pipes carry `"auto": true`. A pipe with its own depths has
  `slope`: the depth at `a`, at each point of `pts`, and at `b`.
- A mine tunnel is an edge of type `mine` in `underground` (a sloped one has `slope`: the depth at `a`, at each point of `pts`, and at `b`), and a mineshaft a place with an optional `depth`. Ore deposits
  are kept in `reservoirs` as type `ore`, with `ore` naming what it is.
- `reservoirs` is left out when there are none. A brush-painted aquifer has `"painted": true` (its outline is drawn as it
  is, without rounding) and may have `holes`, a list of outlines. `depth` and `height` are left out when they are the type's default;
  round ones also have `"shape": "circle"`, `cx`, `cy` and `r`. A well is a place with an optional `depth`.
- Terrain tiles are 64 × 64 cells of 4 m. `h` holds heights as little-endian 16-bit integers in tenths of a metre,
  `m` one byte per cell with the material (0 land, 1 park, 2 forest, 3 sand, 4 water, 5 paved, 6 farmland). Tile
  `tx`,`ty` covers x from `tx`·256 m and y from `ty`·256 m. Empty tiles are left out (height 0, land).
- Older projects are named `.atlas.json`; they hold the same JSON.
