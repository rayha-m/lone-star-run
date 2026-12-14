# Lone Star Run

An open-world driving sandbox set in **real downtown Austin, Texas**, that runs in the browser. It has 2,231 real buildings, 1,448 real street segments, Lady Bird Lake and the Capitol, all generated from OpenStreetMap. Play as two characters you can switch between at any time (Mateo and Jess). Steal cars, shoot it out with gangs and APD, rob a convenience store, buy guns, clothes and a house, hit the gym, and take on 15 missions. Everything runs client-side with **TypeScript**, **Three.js** and **Rapier** physics compiled to WebAssembly. A **Python pipeline** turns real OpenStreetMap data into a playable city.

> **Play:** _add your Vercel link here_ · **Controls:** WASD · Mouse · right-click aim · left-click shoot · Q weapon · X switch character · I inventory · F enter/steal · E use · Tab missions/GPS

| Congress Ave & the Capitol | Sixth Street at night | Combat |
| --- | --- | --- |
| ![](docs/screenshot-capitol.png) | ![](docs/screenshot-sixth-street.png) | ![](docs/screenshot-combat.png) |

## Features

| System | What it does |
| --- | --- |
| **Rendering** | Stylized-realistic look: procedurally generated PBR textures (asphalt, concrete, grass, glass and limestone and brick facades with normal maps), a sky reflection probe (PMREM) for glass, paint and water, clear-coat car paint, MSAA plus bloom post-processing, soft shadows, a shader sky with drifting clouds, and three quality presets |
| **Combat** | Pistol, SMG, shotgun and assault rifle with magazines, reloads, spread and recoil; over-the-shoulder aiming; hitscan against people, cars and the world; tracers and muzzle flashes; melee. AI shooters (gangs, and APD officers who leave their cruisers at 3+ stars, SWAT rifles at 5) move between cover behind parked cars and fire in bursts. Body armor, a hit-direction indicator |
| **Two characters** | Switch between Mateo and Jess (X). Each has their own look, weapons, health and gym stats; cash is shared. The other character waits where you left them |
| **Looks and inventory** | Appearance system (body, skin, hair, top, bottoms, shoes, hat, glasses) with a clothing store, barber and home wardrobe that preview live. Inventory (I) with weapons, ammo, snacks, energy drinks, first-aid kits and armor |
| **Austin atmosphere** | District name cards (Sixth Street, Rainey, SoCo, Warehouse District…), Sixth Street neon blade signs and string lights, the 1890s moonlight towers, bats flying out from the Congress Avenue bridge at dusk, food trucks, original murals, bluebonnets, live oaks, Texas flags, cowboy hats and burnt orange in the crowd |
| **Vehicle physics** | Raycast-suspension cars (Rapier `DynamicRayCastVehicleController`). Engine curve, speed-sensitive steering, handbrake drifts with lower rear grip, downforce, air stabilisation, low center of mass |
| **Damage model** | Crash damage from contact-force events, calibrated against impact speed (about 60 kN per m/s). Damage cuts engine power and top speed; below 35% the engine sputters and the alignment pulls. Smoke, then fire, then explosion with radial impulse and chain damage |
| **Breakable props** | Trees and street lamps are sensors that cars snap off. They become tumbling physics debris, cost the car health and scrub speed. Slow bumps are blocked; people on foot still collide |
| **Character controller** | Kinematic capsule with slope limits, auto-step and snap-to-ground. Procedural walk cycle, knockback when hit |
| **Traffic AI** | Kinematic cars that follow the right-hand lane of the road graph, turn on quadratic Bézier curves and brake for whatever is ahead. A car becomes a fully simulated physics car when you steal or crash into it |
| **Pedestrians** | Sidewalk wanderers that cross streets, dodge oncoming cars, panic near explosions and get knocked over |
| **Police and wanted level** | Crimes raise stars. Units spawn out of line of sight and chase with A* pathfinding when far, direct ramming when close. Escape by breaking line of sight; stay stopped near a cop and you're busted |
| **AI driver** | Shared by police and race rivals: A* route planning, corner-speed anticipation, three-ray obstacle "whiskers", stuck detection with reversing, auto-flip |
| **Missions (15)** | Includes the three-part "Eastside Problem" arc (Clear the Hideout → Hold the Line → The Armored Truck), chained with `requires`, which is the framework for the main story. |
| **Side activities** | 25 hidden golden armadillos, Pit Stops, the gym, pool at the bar, store robberies, food trucks |
| **Missions (original 12)** | Taco Run (timed fragile delivery), street race vs AI rivals, Hot Wheels (steal and lose 3 stars), Rideshare (3 fares, tips), Capitol sightseeing tour (speed limit), Shadow the Exec (tail at 12–75 m), Repo Man, Big Air (ramp airtime), Getaway Driver, Junkyard Demolition, Bail Jumper (chase and ram), Hot Lap (medal time trial). Each one is placed on any map from the road graph |
| **Interiors** | Enterable 24/7 stores (buy snacks, shoplift, smash the CCTV camera, hold G to rob the register; the alarm raises stars when you leave), bars (drinks with camera sway and steering wobble, a pool mini-game), gyms (treadmill builds stamina, bench builds strength, which visibly bulks up your character), and houses you can buy (sleep to save and skip to morning, change outfits, a garage that keeps a car) |
| **Pit Stops** | Drive through unseen to repair and respray for $100, which also clears your wanted level |
| **Navigation** | Mission markers with floating labels, an on-screen arrow with distance, a GPS route drawn on the minimap (A* on the road graph), and a mission list (Tab) where you click to set the GPS |
| **Save game** | Cash, gym stats, owned houses, stored car, outfit and time of day, saved to `localStorage` |
| **Day/night cycle** | Shader sky with sun and moon, stars, lit windows, street-lamp light pools, headlights |
| **HUD** | Rotating minimap drawn from the map data, wanted stars, bust meter, speedometer, street names, mission objectives and timers |
| **Real-world maps** | `scripts/osm/build_map.py` converts OpenStreetMap to the game's `CityData` format: road graph with junction splitting, Douglas-Peucker simplification and connected-component filtering; buildings with real heights (the 315 m Waterline is the tallest); multipolygon water such as Lady Bird Lake; parks, trees, lamps, parked cars, a stunt park. Cleanup passes keep tagged copies of duplicated ways, drop buildings that overlap streets, use exact triangle-mesh collision for concave footprints, and put railings only on parts of a bridge that are over water |

## Architecture

```
src/
  core/        Game loop (fixed 60 Hz physics step, variable render), input, math helpers
  physics/     Rapier wrapper: collision groups, contact-force events, ray queries
  world/       CityData format, procedural test city, CityBuilder (meshes + colliders), RoadGraph (A*)
  entities/    Player (character controller), Vehicle (raycast car)
  ai/          AIDriver, Traffic, Pedestrians, Police / wanted system
  systems/     Missions
  render/      Renderer (sky, lights, day/night), CameraRig, Materials, Models, Effects
  ui/          HUD + minimap
scripts/osm/   OpenStreetMap → CityData pipeline (Python, standard library only)
```

**Key design decision:** everything runs off one engine-agnostic `CityData` JSON format (road graph, building footprints, areas, props, spawn points). The procedural test city and the OpenStreetMap importer both produce it, so the renderer, physics and AI don't care where the map came from.

**Upgrade path for graphics:** all materials live in `render/Materials.ts` and all models in `render/Models.ts`. Moving from low-poly to textured PBR or GLTF models means swapping those two files, not touching gameplay code.

**Performance:** buildings, roads and markings are merged into a few large meshes. Trees, lamps and light pools are GPU-instanced. Pedestrians are distance-culled. Traffic stays kinematic and cheap until it needs real physics. Simulation of the whole city takes about 2 ms per frame.

## Running locally

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # type-check + production build to dist/
```

### Building the real Austin map

`public/maps/austin.json` is already built and committed. To rebuild it, or build another area:

```bash
python3 scripts/osm/build_map.py            # downloads downtown Austin from the Overpass API
# or, with a response saved from overpass-turbo.eu (Export → raw OSM data):
python3 scripts/osm/build_map.py --input export.json
```

This writes `public/maps/austin.json` and registers it in `public/maps/manifest.json`. The game loads it automatically. Add `?map=test` to the URL to force the procedural city.

## Roadmap

- [x] Phase 1: walking, driving, enter/exit/steal, chase camera, test map
- [x] Phase 2: real downtown Austin from OpenStreetMap
- [x] Phase 3: traffic, pedestrians, day/night
- [x] Phase 4: wanted level and police chases
- [x] Phase 5: missions (12), interiors, properties, Pit Stops, save game
- [x] Phase 6: stylized-realistic graphics, combat, two characters, looks and inventory, Austin atmosphere, combat mission arc
- [ ] Next: main story campaign, sound and music, more weapons, gas stations and fuel, witnesses and CCTV for all crimes
- [ ] Next: chunked streaming for larger maps, GLTF art pass, audio, gamepad and touch controls, traffic lights, fuel and gas stations, witnesses who report crimes

## Credits

Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL), when the OSM map is used. Built by Rayha Manam.
