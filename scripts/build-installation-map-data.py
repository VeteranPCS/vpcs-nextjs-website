"""Regenerate the small, checked-in map dataset offline, from the repository root.

Download these public U.S. Census Bureau files into the ignored artifacts/maps/ folder:
  states-500k.zip  https://www2.census.gov/geo/tiger/GENZ2024/shp/cb_2024_us_state_500k.zip
  places-XX.txt    https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2025_Gazetteer/2025_gaz_place_XX.txt
Use FIPS 06, 13 and 18 for XX. Verify new editions and review all associated labels before updating.
The boundary archive's .shp.iso.xml permits credited small-scale display. No geocoding or routing.
"""
import csv
import hashlib
import io
import json
import math
import struct
import zipfile
from pathlib import Path

SOURCES = {
    "states-500k.zip": "3e81cbb6cf5f60d9b01ef3e730afa14d61ce5f784252a0b33a696135e71447bc",
    "places-06.txt": "e09eb0ddead086951ef240e2996df55133279d2f3bf1df9bbba959506a429fbb",
    "places-13.txt": "068f4f5b253764a0cb26c2985d3b07c8fb41831e0a9c08cede7de763ed27111e",
    "places-18.txt": "8bb9d29adb50b900fd7d87ddadd9b8f4c233d045b69550a050b58f503cc3b9e0",
}

PLACES = {
    "13": "1301052 1319000 1338964 1349756 1367984 1369000 1378800 1380508 1304204",
    "18": "1809622 1815652 1820404 1825000 1836003 1848798 1859328 1875428",
    "06": "0604030 0623182 0641152 0646170 0648872 0653322 0662826 0666000",
}


def source(name):
    raw = (Path("artifacts/maps") / name).read_bytes()
    if hashlib.sha256(raw).hexdigest() != SOURCES[name]:
        raise ValueError(f"Unexpected Census edition for {name}")
    return io.BytesIO(raw)


def simplify(points):
    # Douglas-Peucker in viewport units. Keep the border within half a pixel at 320px.
    if len(points) <= 2:
        return points
    x, y = points[0]
    dx, dy = points[-1][0] - x, points[-1][1] - y
    length = dx * dx + dy * dy
    best = 0.5
    split = None
    for i, (px, py) in enumerate(points[1:-1], 1):
        t = ((px - x) * dx + (py - y) * dy) / length if length else 0
        t = max(0, min(t, 1))
        distance = math.hypot(px - x - t * dx, py - y - t * dy)
        if distance > best:
            split, best = i, distance
    if split is None:
        return [points[0], points[-1]]
    return simplify(points[:split + 1])[:-1] + simplify(points[split:])


def geometry(shape, fips):
    kind, west, south, east, north, parts, points = struct.unpack_from("<I4d2I", shape)
    if kind != 5:
        raise ValueError("Expected Census state polygons")
    offsets = (*struct.unpack_from(f"<{parts}I", shape, 44), points)
    vertices = list(struct.iter_unpack("<dd", shape[44 + parts * 4:]))
    # Equidistant cylindrical projection, true scale at this state's middle latitude.
    c = math.cos(math.radians((south + north) / 2))
    scale = 260 / max((east - west) * c, north - south)

    def project(lon, lat):
        return (round(160 + (lon - (west + east) / 2) * scale * c, 1),
                round(160 - (lat - (south + north) / 2) * scale, 1))

    paths = []
    for start, end in zip(offsets, offsets[1:]):
        ring = simplify([project(*p) for p in vertices[start:end]])
        if len(ring) >= 4:
            paths.append("M" + " ".join(f"{x:g},{y:g}" for x, y in ring[:-1]) + "Z")

    wanted = PLACES[fips].split()
    places = {}
    for row in csv.DictReader(io.TextIOWrapper(source(f"places-{fips}.txt")), delimiter="|"):
        if row["GEOID"] in wanted:
            x, y = project(float(row["INTPTLONG"]), float(row["INTPTLAT"]))
            places[row["GEOID"]] = {"locality": row["NAME"], "x": x, "y": y}
    if set(places) != set(wanted) or not paths:
        raise ValueError(f"Missing Census data for state {fips}")
    return {"path": "".join(paths), "places": places}


def main():
    with zipfile.ZipFile(source("states-500k.zip")) as archive:
        attrs = archive.read("cb_2024_us_state_500k.dbf")
        shapes = archive.read("cb_2024_us_state_500k.shp")
    count, header, stride = struct.unpack_from("<IHH", attrs, 4)
    offset = 100
    states = {}
    for i in range(count):
        record = header + i * stride
        fips = attrs[record + 1:record + 3].decode("ascii")
        size = struct.unpack_from(">I", shapes, offset + 4)[0] * 2
        offset += 8
        if fips in PLACES:
            states[fips] = geometry(shapes[offset:offset + size], fips)
        offset += size
    if set(states) != set(PLACES):
        raise ValueError("Missing state outline")
    Path("content/_data/installation-geography.json").write_text(
        json.dumps(states, indent=2, sort_keys=True) + "\n"
    )


if __name__ == "__main__":
    main()
