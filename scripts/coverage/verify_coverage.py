"""Check the built files and the test points. Exits with 1 if anything fails.

Coordinates are WGS84, always (longitude, latitude).
"""

import json
import math
import sys
from pathlib import Path

import numpy as np
import shapely
from shapely.geometry import Point, box, shape

HERE = Path(__file__).resolve().parent
DATA = HERE.parents[1] / "data"


def metres_to_edge(geometry, lon, lat):
    """Distance from a point to the nearest coverage edge, treating the area as flat."""
    scale = np.array([111_320 * math.cos(math.radians(lat)), 110_574])  # metres per degree
    edge = shapely.transform(geometry.boundary, lambda lonlat: lonlat * scale)
    return edge.distance(Point(lon * scale[0], lat * scale[1]))


def main():
    config = json.loads((HERE / "config.json").read_text())
    points = json.loads((HERE / "test_points.json").read_text())["points"]
    area = box(*config["bbox"]).buffer(1e-9)
    failures = 0

    def check(passed, message):
        nonlocal failures
        failures += not passed
        print(f"{'PASS' if passed else 'FAIL'}  {message}")

    layers = {}
    for key, layer in config["coverage"].items():
        path = DATA / layer["output"]
        features = json.loads(path.read_text())["features"]
        geometry = shape(features[0]["geometry"])
        layers[key] = geometry
        check(len(features) == 1 and geometry.is_valid and not geometry.is_empty,
              f"{path.name}: valid, non-empty geometry")
        check(area.covers(geometry), f"{path.name}: inside the bounding box")
        check(features[0]["properties"].get("modelled") is True,
              f"{path.name}: labelled as modelled coverage")
        size = path.stat().st_size
        check(size <= config["max_layer_bytes"], f"{path.name}: {size / 1000:.0f} kB")

    gaps_path = DATA / config["gaps"]["output"]
    gaps = shape(json.loads(gaps_path.read_text())["features"][0]["geometry"])
    check(gaps.is_valid and area.covers(gaps), f"{gaps_path.name}: valid, inside the bounding box")
    # In square degrees, 1e-7 is about 1000 square metres: only rounding differences.
    expected = shapely.difference(box(*config["bbox"]), layers["4g"])
    mismatch = shapely.symmetric_difference(gaps, expected).area
    check(mismatch < 1e-7, f"{gaps_path.name}: exactly the part of the box without 4G")

    app = DATA.parent / config["app_output_dir"]
    for name, source in (("gaps.json", gaps_path.name),
                         ("coverage5g.json", config["coverage"]["5g"]["output"])):
        check((app / name).read_bytes() == (DATA / source).read_bytes(),
              f"app copy {name} matches data/{source}")
    check(json.loads((app / "area.json").read_text())["bbox"] == config["bbox"],
          "app copy area.json has the configured bounding box")

    sites_path = DATA / config["sites"]["output"]
    sites = json.loads(sites_path.read_text())["features"]
    check(all(area.covers(shape(s["geometry"])) for s in sites),
          f"{sites_path.name}: {len(sites)} sites, all inside the bounding box")

    print("\nTest points (expected values are assumptions, see test_points.json):")
    for point in points:
        lon, lat = point["lon"], point["lat"]
        for key, expected in point["expect"].items():
            if not area.covers(Point(lon, lat)):
                check(False, f"{point['name']}: outside the bounding box")
                continue
            covered = layers[key].covers(Point(lon, lat))
            words = {True: "covered", False: "not covered"}
            check(covered == expected,
                  f"{point['name']} [{key.upper()}]: expected {words[expected]}, "
                  f"got {words[covered]} ({metres_to_edge(layers[key], lon, lat):.0f} m from an edge)")

    print(f"\n{failures} failure(s)" if failures else "\nAll checks passed.")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
