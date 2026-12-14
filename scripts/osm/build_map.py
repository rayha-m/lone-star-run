#!/usr/bin/env python3
"""
OpenStreetMap -> CityData pipeline for Lone Star Run.

Downloads (or reads) OSM data for a bounding box, cleans it, and writes the
same JSON shape the game's procedural city produces (see src/world/CityData.ts):

  * road network  -> graph of nodes + straight edges (curves simplified with
                     Douglas-Peucker), widths from highway class / lanes tag,
                     bridges flagged, street names kept
  * buildings     -> footprints + heights (height tag, building:levels, or a
                     size-based estimate)
  * water / parks -> polygons, including multipolygon relations (Lady Bird Lake)
  * props         -> trees and street lamps
  * spawns / POIs -> snapped to the nearest sidewalk

Usage:
  python3 scripts/osm/build_map.py                       # downtown Austin via Overpass API
  python3 scripts/osm/build_map.py --input austin.json   # use a saved Overpass response
  python3 scripts/osm/build_map.py --bbox 30.255,-97.760,30.285,-97.728 --name austin

Only uses the Python standard library.
"""
from __future__ import annotations

import argparse
import json
import math
import random
import sys
import urllib.parse
import urllib.request
from pathlib import Path

# Downtown Austin: Lady Bird Lake to the Capitol, Lamar to I-35.
DEFAULT_BBOX = (30.2560, -97.7590, 30.2790, -97.7340)  # south, west, north, east
OVERPASS_URL = "https://overpass-api.de/api/interpreter"

ROAD_WIDTHS = {
    "motorway": 16, "trunk": 15, "primary": 14, "secondary": 13, "tertiary": 12,
    "unclassified": 10, "residential": 10, "living_street": 8,
    "motorway_link": 8, "trunk_link": 8, "primary_link": 8, "secondary_link": 8, "tertiary_link": 8,
}
ROAD_SPEEDS = {"motorway": 25, "trunk": 20, "primary": 15, "secondary": 14, "tertiary": 13}
BUILDING_COLORS = {
    "commercial": ["#9fb8c8", "#7d97ab", "#b9c6cf", "#6e8796"],
    "office": ["#9fb8c8", "#7d97ab", "#c8d3d9", "#8aa1a8"],
    "residential": ["#d9c9a8", "#c7a27c", "#b5654b", "#d1bfa0"],
    "apartments": ["#d9c9a8", "#c7a27c", "#b5654b", "#a7a39b"],
    "retail": ["#e8b67a", "#d97b5f", "#7fb3a6", "#f0d9a8"],
    "default": ["#d9c9a8", "#c7a27c", "#a7a39b", "#b9c6cf", "#8f7a66"],
}


def overpass_query(bbox: tuple[float, float, float, float]) -> str:
    s, w, n, e = bbox
    b = f"{s},{w},{n},{e}"
    return f"""
[out:json][timeout:120];
(
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$"]({b});
  way["building"]({b});
  way["natural"="water"]({b});
  relation["natural"="water"]({b});
  way["waterway"="riverbank"]({b});
  relation["waterway"="riverbank"]({b});
  way["leisure"="park"]({b});
  relation["leisure"="park"]({b});
  way["landuse"="grass"]({b});
  node["natural"="tree"]({b});
  node["highway"="street_lamp"]({b});
);
out body;
>;
out skel qt;
"""


def fetch(bbox) -> dict:
    data = urllib.parse.urlencode({"data": overpass_query(bbox)}).encode()
    req = urllib.request.Request(OVERPASS_URL, data=data, headers={"User-Agent": "lone-star-run-map-builder/1.0"})
    print(f"Querying Overpass for bbox {bbox} …", file=sys.stderr)
    with urllib.request.urlopen(req, timeout=180) as r:
        return json.load(r)


class Projector:
    """Equirectangular projection around the bbox center: meters, +X east, +Z south."""

    def __init__(self, lat0: float, lon0: float):
        self.lat0, self.lon0 = lat0, lon0
        self.kx = 111_320.0 * math.cos(math.radians(lat0))
        self.kz = 110_540.0

    def __call__(self, lat: float, lon: float) -> tuple[float, float]:
        return (round((lon - self.lon0) * self.kx, 2), round(-(lat - self.lat0) * self.kz, 2))


def douglas_peucker(pts: list[tuple[float, float]], tol: float) -> list[int]:
    """Indices of points kept."""
    if len(pts) < 3:
        return list(range(len(pts)))
    keep = {0, len(pts) - 1}
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, az = pts[a]
        bx, bz = pts[b]
        dx, dz = bx - ax, bz - az
        l2 = dx * dx + dz * dz or 1e-9
        best, idx = 0.0, -1
        for i in range(a + 1, b):
            px, pz = pts[i]
            t = max(0.0, min(1.0, ((px - ax) * dx + (pz - az) * dz) / l2))
            d = math.hypot(px - (ax + t * dx), pz - (az + t * dz))
            if d > best:
                best, idx = d, i
        if best > tol and idx > 0:
            keep.add(idx)
            stack += [(a, idx), (idx, b)]
    return sorted(keep)


def polygon_area(poly) -> float:
    a = 0.0
    for i in range(len(poly)):
        x0, z0 = poly[i]
        x1, z1 = poly[(i + 1) % len(poly)]
        a += x0 * z1 - x1 * z0
    return a / 2


def point_in_poly(x: float, z: float, poly) -> bool:
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, zi = poly[i]
        xj, zj = poly[j]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi:
            inside = not inside
        j = i
    return inside


def dist_to_poly(x: float, z: float, poly) -> float:
    best = 1e18
    for i in range(len(poly)):
        ax, az = poly[i - 1]
        bx, bz = poly[i]
        dx, dz = bx - ax, bz - az
        l2 = dx * dx + dz * dz or 1e-9
        t = max(0.0, min(1.0, ((x - ax) * dx + (z - az) * dz) / l2))
        best = min(best, math.hypot(x - (ax + t * dx), z - (az + t * dz)))
    return best


def assemble_rings(way_node_lists: list[list[int]]) -> list[list[int]]:
    """Join open ways of a multipolygon into closed rings."""
    rings, pending = [], [list(w) for w in way_node_lists if len(w) >= 2]
    while pending:
        ring = pending.pop()
        changed = True
        while ring[0] != ring[-1] and changed:
            changed = False
            for i, w in enumerate(pending):
                if w[0] == ring[-1]:
                    ring += w[1:]
                elif w[-1] == ring[-1]:
                    ring += w[-2::-1]
                elif w[-1] == ring[0]:
                    ring = w[:-1] + ring
                elif w[0] == ring[0]:
                    ring = w[:0:-1] + ring
                else:
                    continue
                pending.pop(i)
                changed = True
                break
        if len(ring) >= 4 and ring[0] == ring[-1]:
            rings.append(ring)
    return rings


def build(osm: dict, bbox, name: str, seed: int = 7) -> dict:
    rnd = random.Random(seed)
    s, w, n, e = bbox
    proj = Projector((s + n) / 2, (w + e) / 2)
    nodes_ll = {el["id"]: (el["lat"], el["lon"]) for el in osm["elements"] if el["type"] == "node" and "lat" in el}
    # A way can appear twice in an Overpass response: once with tags ("out body")
    # and again as a bare skeleton when it is a relation member ("out skel").
    # Keep the copy that has tags, or e.g. the Capitol loses its name and height.
    ways: dict[int, dict] = {}
    for el in osm["elements"]:
        if el["type"] == "way" and (el["id"] not in ways or "tags" in el):
            ways[el["id"]] = el
    rels = [el for el in osm["elements"] if el["type"] == "relation"]
    P = {nid: proj(*ll) for nid, ll in nodes_ll.items()}
    minx, minz = proj(n, w)
    maxx, maxz = proj(s, e)

    # ---------------------------------------------------------------- roads
    road_ways = [wy for wy in ways.values() if wy.get("tags", {}).get("highway") in ROAD_WIDTHS]
    use_count: dict[int, int] = {}
    for wy in road_ways:
        for i, nid in enumerate(wy["nodes"]):
            use_count[nid] = use_count.get(nid, 0) + (2 if i in (0, len(wy["nodes"]) - 1) else 1)
    graph_nodes: dict[int, int] = {}  # osm id -> CityData id
    out_nodes, out_edges = [], []
    seen_edges = set()

    def gid(osm_id):
        if osm_id not in graph_nodes:
            x, z = P[osm_id]
            graph_nodes[osm_id] = len(out_nodes)
            out_nodes.append({"id": len(out_nodes), "x": x, "z": z})
        return graph_nodes[osm_id]

    for wy in road_ways:
        tags = wy.get("tags", {})
        hw = tags["highway"]
        ids = [i for i in wy["nodes"] if i in P]
        if len(ids) < 2:
            continue
        width = ROAD_WIDTHS[hw]
        try:
            lanes = int(str(tags.get("lanes", "")).split(";")[0])
            width = max(7, min(20, lanes * 3.4 + (1 if tags.get("oneway") != "yes" else 0)))
        except ValueError:
            pass
        kind = "bridge" if tags.get("bridge") in ("yes", "viaduct") else ("avenue" if hw in ("primary", "trunk", "motorway") else "street")
        # split at junctions, simplify each piece
        start = 0
        for i in range(1, len(ids)):
            if i == len(ids) - 1 or use_count.get(ids[i], 0) > 1:
                seg = ids[start:i + 1]
                pts = [P[k] for k in seg]
                kept = douglas_peucker(pts, 2.0)
                for a, b in zip(kept, kept[1:]):
                    na, nb = gid(seg[a]), gid(seg[b])
                    key = (min(na, nb), max(na, nb))
                    if na == nb or key in seen_edges:
                        continue
                    if math.hypot(out_nodes[na]["x"] - out_nodes[nb]["x"], out_nodes[na]["z"] - out_nodes[nb]["z"]) < 1:
                        continue
                    seen_edges.add(key)
                    edge = {"a": na, "b": nb, "width": width, "kind": kind, "speed": ROAD_SPEEDS.get(hw, 12)}
                    if tags.get("name"):
                        edge["name"] = tags["name"]
                    out_edges.append(edge)
                start = i

    # keep only the largest connected component so AI can reach everything
    adj: dict[int, set[int]] = {}
    for ed in out_edges:
        adj.setdefault(ed["a"], set()).add(ed["b"])
        adj.setdefault(ed["b"], set()).add(ed["a"])
    best: set[int] = set()
    seen: set[int] = set()
    for start_id in adj:
        if start_id in seen:
            continue
        comp, stack = set(), [start_id]
        while stack:
            c = stack.pop()
            if c in comp:
                continue
            comp.add(c)
            stack.extend(adj[c] - comp)
        seen |= comp
        if len(comp) > len(best):
            best = comp
    remap = {old: i for i, old in enumerate(sorted(best))}
    out_nodes = [{"id": remap[nd["id"]], "x": nd["x"], "z": nd["z"]} for nd in out_nodes if nd["id"] in remap]
    out_edges = [{**ed, "a": remap[ed["a"]], "b": remap[ed["b"]]} for ed in out_edges if ed["a"] in remap and ed["b"] in remap]

    # ---------------------------------------------------------------- areas
    def ring_coords(ids):
        pts = [P[i] for i in ids if i in P]
        if len(pts) >= 2 and pts[0] == pts[-1]:
            pts = pts[:-1]
        return pts

    areas, buildings, props = [], [], []
    capitol = None
    for wy in ways.values():
        tags = wy.get("tags", {})
        ids = wy["nodes"]
        if "building" in tags:
            if ids[0] != ids[-1]:
                continue
            fp = ring_coords(ids)
            if len(fp) < 3:
                continue
            area = abs(polygon_area(fp))
            if area < 25:
                continue
            # the real Texas State Capitol gets the hand-built landmark model
            # (many buildings have "Capitol" in their name, so match exactly)
            if tags.get("name", "").strip().lower() == "texas state capitol":
                cx = sum(p[0] for p in fp) / len(fp)
                cz = sum(p[1] for p in fp) / len(fp)
                capitol = (cx, cz)
                continue
            closed = fp + [fp[0]]
            simp = [closed[i] for i in douglas_peucker(closed, 0.6)][:-1]
            if len(simp) >= 3:
                fp = simp
            height = None
            try:
                height = float(str(tags.get("height", "")).replace("m", "").strip())
            except ValueError:
                pass
            if height is None:
                try:
                    height = float(tags.get("building:levels", "")) * 3.4
                except ValueError:
                    height = min(30, 6 + math.sqrt(area) * 0.25) * rnd.uniform(0.8, 1.2)
            btype = tags.get("building", "yes")
            palette = BUILDING_COLORS.get(btype, BUILDING_COLORS["default"])
            buildings.append({
                "footprint": [[round(x, 2), round(z, 2)] for x, z in fp],
                "height": round(max(3.5, min(height, 330)), 1),
                "color": rnd.choice(palette),
                "kind": "tower" if height > 40 else "office",
            })
        elif tags.get("natural") == "water" or tags.get("waterway") == "riverbank":
            if ids[0] == ids[-1]:
                areas.append({"kind": "water", "polygon": ring_coords(ids)})
        elif tags.get("leisure") == "park" or tags.get("landuse") == "grass":
            if ids[0] == ids[-1]:
                areas.append({"kind": "park", "polygon": ring_coords(ids)})

    for rel in rels:
        tags = rel.get("tags", {})
        kind = "water" if (tags.get("natural") == "water" or tags.get("waterway") == "riverbank") else (
            "park" if tags.get("leisure") == "park" else None)
        if not kind:
            continue
        outers = [ways[m["ref"]]["nodes"] for m in rel.get("members", [])
                  if m["type"] == "way" and m.get("role") in ("outer", "") and m["ref"] in ways]
        for ring in assemble_rings(outers):
            poly = ring_coords(ring)
            if len(poly) >= 3:
                areas.append({"kind": kind, "polygon": poly})

    # Drop buildings that sit on a street (garages / skybridges built over a road,
    # mapped as plain footprints): in a ground-level game they become walls.
    grid: dict[tuple[int, int], list[tuple[float, float]]] = {}
    for ed in out_edges:
        a, b = out_nodes[ed["a"]], out_nodes[ed["b"]]
        ln = math.hypot(b["x"] - a["x"], b["z"] - a["z"])
        for k in range(int(ln // 3) + 1):
            t = min(1.0, k * 3 / ln) if ln else 0
            x, z = a["x"] + (b["x"] - a["x"]) * t, a["z"] + (b["z"] - a["z"]) * t
            grid.setdefault((int(x // 20), int(z // 20)), []).append((x, z, ed["width"] / 2))
    kept = []
    for bd in buildings:
        fp = bd["footprint"]
        xs, zs = [p[0] for p in fp], [p[1] for p in fp]
        hit = False
        for gx in range(int((min(xs) - 12) // 20), int((max(xs) + 12) // 20) + 1):
            for gz in range(int((min(zs) - 12) // 20), int((max(zs) + 12) // 20) + 1):
                for x, z, hw in grid.get((gx, gz), ()):
                    if not (min(xs) - hw <= x <= max(xs) + hw and min(zs) - hw <= z <= max(zs) + hw):
                        continue
                    # road centerline inside the footprint, or the footprint reaches into the lanes
                    if point_in_poly(x, z, fp) or dist_to_poly(x, z, fp) < hw - 0.5:
                        hit = True
                        break
                if hit:
                    break
            if hit:
                break
        if not hit:
            kept.append(bd)
    print(f"Dropped {len(buildings) - len(kept)} buildings that sit on streets", file=sys.stderr)
    buildings = kept

    # clip big polygons to the map rectangle (keeps terrain generation cheap)
    def clip(poly):
        out = poly
        for axis, val, keep_greater in ((0, minx - 50, True), (0, maxx + 50, False), (1, minz - 50, True), (1, maxz + 50, False)):
            res = []
            for i in range(len(out)):
                a, b = out[i - 1], out[i]
                ina = (a[axis] >= val) if keep_greater else (a[axis] <= val)
                inb = (b[axis] >= val) if keep_greater else (b[axis] <= val)
                if inb:
                    if not ina:
                        t = (val - a[axis]) / (b[axis] - a[axis])
                        res.append([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])])
                    res.append(list(b))
                elif ina:
                    t = (val - a[axis]) / (b[axis] - a[axis])
                    res.append([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])])
            out = res
            if not out:
                break
        return [[round(x, 2), round(z, 2)] for x, z in out]

    areas = [{"kind": a["kind"], "polygon": c} for a in areas if len(c := clip(a["polygon"])) >= 3]
    for a in areas:
        closed = a["polygon"] + [a["polygon"][0]]
        simp = [closed[i] for i in douglas_peucker(closed, 1.5)][:-1]
        if len(simp) >= 3:
            a["polygon"] = simp

    for el in osm["elements"]:
        if el["type"] != "node" or "tags" not in el or el["id"] not in P:
            continue
        x, z = P[el["id"]]
        if el["tags"].get("natural") == "tree":
            props.append({"type": "tree", "x": x, "z": z, "scale": round(rnd.uniform(0.8, 1.3), 2)})
        elif el["tags"].get("highway") == "street_lamp":
            props.append({"type": "lamp", "x": x, "z": z, "rot": round(rnd.uniform(0, 6.28), 2)})
    if capitol:
        props.append({"type": "capitol", "x": capitol[0], "z": capitol[1], "rot": 0})

    # a stunt park: three ramps in the biggest park that's near a road (for the Big Air mission)
    parks = sorted((a for a in areas if a["kind"] == "park" and len(a["polygon"]) >= 3), key=lambda a: -abs(polygon_area(a["polygon"])))
    for park in parks[:5]:
        poly = park["polygon"]
        cx = sum(p[0] for p in poly) / len(poly)
        cz = sum(p[1] for p in poly) / len(poly)
        if abs(polygon_area(poly)) < 6000 or not point_in_poly(cx, cz, poly):
            continue
        # not on the Capitol lawn, and not where buildings stand
        if capitol and math.hypot(cx - capitol[0], cz - capitol[1]) < 220:
            continue
        if any(math.hypot(x - cx, z - cz) < 35 for b in buildings for x, z in b["footprint"]):
            continue
        for dx, dz, rot, sc in ((0, -22, -math.pi / 2, 1.0), (-20, 8, 0.0, 1.4), (20, 10, math.pi, 1.0)):
            props.append({"type": "ramp", "x": round(cx + dx, 2), "z": round(cz + dz, 2), "rot": round(rot, 3), "scale": sc})
        # trees on top of a ramp would snap off instantly; clear the area
        props[:] = [p for p in props if not (p["type"] == "tree" and math.hypot(p["x"] - cx, p["z"] - cz) < 40)]
        break

    # ---------------------------------------------------------------- spawns
    def sidewalk_near(lat, lon):
        tx, tz = proj(lat, lon)
        best_d, best_pt = 1e18, (tx, tz, 0.0)
        for ed in out_edges:
            a, b = out_nodes[ed["a"]], out_nodes[ed["b"]]
            dx, dz = b["x"] - a["x"], b["z"] - a["z"]
            l2 = dx * dx + dz * dz or 1e-9
            t = max(0.1, min(0.9, ((tx - a["x"]) * dx + (tz - a["z"]) * dz) / l2))
            px, pz = a["x"] + t * dx, a["z"] + t * dz
            d = math.hypot(px - tx, pz - tz)
            if d < best_d:
                ln = math.sqrt(l2)
                off = ed["width"] / 2 + 1.5
                best_d = d
                # right-hand sidewalk
                best_pt = (px - dz / ln * off, pz + dx / ln * off, math.atan2(-dz, dx))
        return {"x": round(best_pt[0], 2), "z": round(best_pt[1], 2), "rot": round(best_pt[2], 3)}

    pois = {
        "deliveryStart": sidewalk_near(30.2652, -97.7437),  # Congress & 3rd
        "tacoTruck": sidewalk_near(30.2590, -97.7535),      # Barton Springs Rd
        "dropOffNorth": sidewalk_near(30.2745, -97.7372),   # Red River
        "garage": sidewalk_near(30.2600, -97.7360),         # East Riverside
        "raceStart": sidewalk_near(30.2585, -97.7452),      # South Congress
        "sportsCar": sidewalk_near(30.2700, -97.7380),      # I-35 frontage
    }
    for k, label in {"deliveryStart": "Taco run", "tacoTruck": "Taco truck", "dropOffNorth": "Drop-off",
                     "garage": "Chop shop", "raceStart": "Street race", "sportsCar": "Hot wheels"}.items():
        pois[k]["label"] = label

    # parked cars along the curb so there's always something to drive
    colors = ["#c0392b", "#2e86de", "#f5f6fa", "#222831", "#e1b12c", "#16a085", "#8e44ad", "#7f8c8d"]
    def park_on(ed, t, color):
        a, b = out_nodes[ed["a"]], out_nodes[ed["b"]]
        dx, dz = b["x"] - a["x"], b["z"] - a["z"]
        ln = math.hypot(dx, dz) or 1
        off = ed["width"] / 2 - 1.1
        x, z = a["x"] + dx * t - dz / ln * off, a["z"] + dz * t + dx / ln * off
        props.append({"type": "parkedCar", "x": round(x, 2), "z": round(z, 2), "rot": round(math.atan2(-dz, dx), 3), "color": color})
    long_edges = [e for e in out_edges if e["kind"] != "bridge" and e["width"] >= 9 and
                  math.hypot(out_nodes[e["b"]]["x"] - out_nodes[e["a"]]["x"], out_nodes[e["b"]]["z"] - out_nodes[e["a"]]["z"]) > 45]
    for ed in rnd.sample(long_edges, min(40, len(long_edges))):
        park_on(ed, rnd.uniform(0.3, 0.7), rnd.choice(colors))
    player_spawn = sidewalk_near(30.2660, -97.7430)
    px, pz = player_spawn["x"], player_spawn["z"]
    def edge_dist(ed):
        a, b = out_nodes[ed["a"]], out_nodes[ed["b"]]
        dx, dz = b["x"] - a["x"], b["z"] - a["z"]
        l2 = dx * dx + dz * dz or 1e-9
        t = max(0.2, min(0.8, ((px - a["x"]) * dx + (pz - a["z"]) * dz) / l2))
        return math.hypot(a["x"] + dx * t - px, a["z"] + dz * t - pz), t
    best = min((e for e in out_edges if e["kind"] != "bridge"), key=lambda e: edge_dist(e)[0])
    park_on(best, edge_dist(best)[1], "#e24b4a")

    # named districts (approximate centers) for on-screen area names and Austin set dressing
    district_defs = [
        ("Capitol", 30.2740, -97.7404, 260), ("Sixth Street", 30.2672, -97.7390, 170), ("Rainey Street", 30.2590, -97.7388, 150),
        ("Warehouse District", 30.2672, -97.7470, 170), ("Red River", 30.2695, -97.7360, 130), ("Seaholm", 30.2672, -97.7535, 170),
        ("Congress Avenue", 30.2690, -97.7430, 120), ("Lady Bird Lake", 30.2620, -97.7460, 180), ("South Congress", 30.2560, -97.7480, 230),
        ("Butler Shores", 30.2625, -97.7540, 190), ("East Austin", 30.2650, -97.7290, 300), ("Waller Creek", 30.2650, -97.7370, 90),
    ]
    districts = []
    for dname, lat, lon, r in district_defs:
        x, z = proj(lat, lon)
        districts.append({"name": dname, "x": x, "z": z, "r": r})

    return {
        "name": f"{name.title()} (OpenStreetMap)",
        "districts": districts,
        "bounds": {"minX": minx - 120, "maxX": maxx + 120, "minZ": minz - 120, "maxZ": maxz + 120},
        "nodes": out_nodes,
        "edges": out_edges,
        "buildings": buildings,
        "areas": areas,
        "props": props,
        "spawns": {
            "player": player_spawn,
            "hospital": {**sidewalk_near(30.2745, -97.7350), "label": "Hospital"},
            "policeStation": {**sidewalk_near(30.2675, -97.7360), "label": "APD HQ"},
        },
        "pois": pois,
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bbox", help="south,west,north,east", default=",".join(map(str, DEFAULT_BBOX)))
    ap.add_argument("--input", help="saved Overpass JSON instead of downloading")
    ap.add_argument("--save-raw", help="also save the raw Overpass response here")
    ap.add_argument("--name", default="austin")
    ap.add_argument("--out", default=None, help="output path (default public/maps/<name>.json)")
    args = ap.parse_args()
    bbox = tuple(float(v) for v in args.bbox.split(","))
    osm = json.loads(Path(args.input).read_text()) if args.input else fetch(bbox)
    if args.save_raw:
        Path(args.save_raw).write_text(json.dumps(osm))
    city = build(osm, bbox, args.name)
    root = Path(__file__).resolve().parents[2]
    out = Path(args.out) if args.out else root / "public" / "maps" / f"{args.name}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(city, separators=(",", ":")))
    manifest_path = out.parent / "manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {"maps": []}
    if args.name not in manifest["maps"]:
        manifest["maps"].append(args.name)
    manifest_path.write_text(json.dumps(manifest, indent=2))
    print(f"Wrote {out}: {len(city['nodes'])} road nodes, {len(city['edges'])} road segments, "
          f"{len(city['buildings'])} buildings, {len(city['areas'])} areas, {len(city['props'])} props", file=sys.stderr)


if __name__ == "__main__":
    main()
