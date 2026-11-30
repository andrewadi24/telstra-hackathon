"""Turn the ACCC's national Telstra files into small GeoJSON files for one area.

Run it through build.sh. Inputs are read from data/raw/ (downloaded by hand),
outputs are written to data/, with compact copies for the mobile app. Settings
are in config.json.

All coordinates are WGS84, and every pair in this file is (longitude, latitude):
the order KML, GeoJSON and shapely all use.
"""

import argparse
import csv
import datetime
import hashlib
import json
import math
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from xml.etree import ElementTree

import numpy as np
import shapely
from shapely.geometry import MultiPolygon, Polygon, box, mapping, shape

HERE = Path(__file__).resolve().parent
DATA = HERE.parents[1] / "data"
RAW = DATA / "raw"
KML = "{http://www.opengis.net/kml/2.2}"
MODELLED_LABEL = "Modelled outdoor coverage (predicted by Telstra, not measured)"
# The source maps are built from cells of roughly 100 m x 100 m (about 0.01 km2).
ONE_CELL_KM2 = 0.01


def load_config():
    return json.loads((HERE / "config.json").read_text())


# --- geometry helpers --------------------------------------------------------

def polygon_parts(geometry):
    """Every non-empty Polygon inside a geometry. Lines and points are dropped."""
    found = []
    for part in shapely.get_parts(geometry):
        if part.geom_type == "Polygon":
            if not part.is_empty:
                found.append(part)
        elif part.geom_type in ("MultiPolygon", "GeometryCollection"):
            found.extend(polygon_parts(part))
    return found


def as_multipolygon(geometry):
    return MultiPolygon(polygon_parts(geometry))


def area_km2(geometry, latitude):
    """Approximate area, treating the small demo area as flat."""
    scale = np.array([111.320 * math.cos(math.radians(latitude)), 110.574])  # km per degree
    return shapely.transform(geometry, lambda lonlat: lonlat * scale).area


def vertex_counts(geometry):
    polygons = polygon_parts(geometry)
    return {
        "polygons": len(polygons),
        "holes": sum(len(p.interiors) for p in polygons),
        "vertices": int(shapely.get_num_coordinates(geometry)),
    }


# --- reading KML -------------------------------------------------------------

def parse_ring(text):
    """A KML coordinate string ("lon,lat[,alt] lon,lat ...") as an (n, 2) array."""
    dimensions = text.split(None, 1)[0].count(",") + 1
    values = np.array(text.replace(",", " ").split(), dtype=float)
    return values.reshape(-1, dimensions)[:, :2]


def ring_touches(ring, bbox):
    """Whether the ring's own bounding box overlaps the demo area."""
    (min_lon, min_lat), (max_lon, max_lat) = ring.min(axis=0), ring.max(axis=0)
    return not (max_lon < bbox[0] or min_lon > bbox[2] or max_lat < bbox[1] or min_lat > bbox[3])


def clip_ring(ring, area):
    """The part of the area enclosed by one ring, repairing self-touching rings."""
    shape = shapely.make_valid(Polygon(ring))
    return polygon_parts(shapely.intersection(shape, area))


def read_coverage(path, expected_folder, bbox):
    """Stream one KML once and return (coverage clipped to bbox, counts).

    A ring whose bounding box misses the area cannot change anything inside it,
    so it is thrown away as soon as it is read. Memory stays small however big
    the file is. Coverage is the union of every polygon (outer ring minus holes).
    """
    area = box(*bbox)
    counts = dict.fromkeys(
        ["placemarks", "polygons", "holes", "polygons_kept", "holes_kept", "skipped_lines"], 0
    )
    pieces, outer, holes = [], None, []
    folder, folder_name = None, None

    for event, element in ElementTree.iterparse(path, events=("start", "end")):
        tag = element.tag.removeprefix(KML)
        if event == "start":
            if tag == "Folder":
                folder = element
            continue

        if tag == "name" and folder_name is None:
            folder_name = element.text
            if folder_name != expected_folder:
                raise SystemExit(
                    f"{path.name}: KML folder is {folder_name!r}, expected {expected_folder!r}. "
                    "Check this is the retail outdoor map for 2026 (not Ext Ant or Wholesale)."
                )
        elif tag in ("outerBoundaryIs", "innerBoundaryIs"):
            is_hole = tag == "innerBoundaryIs"
            counts["holes"] += is_hole
            # Holes only matter if the polygon's outer ring reaches the area.
            if not is_hole or outer is not None:
                ring = parse_ring(element.findtext(f"{KML}LinearRing/{KML}coordinates"))
                if len(ring) >= 4 and ring_touches(ring, bbox):
                    if is_hole:
                        holes.append(ring)
                    else:
                        outer = ring
            element.clear()
        elif tag == "Polygon":
            counts["polygons"] += 1
            if outer is not None:
                shell = clip_ring(outer, area)
                if shell:
                    counts["polygons_kept"] += 1
                    counts["holes_kept"] += len(holes)
                    covered = shapely.union_all(shell)
                    cut = [part for ring in holes for part in clip_ring(ring, area)]
                    if cut:
                        covered = shapely.difference(covered, shapely.union_all(cut))
                    pieces.extend(polygon_parts(covered))
            outer, holes = None, []
            element.clear()
        elif tag == "LineString":
            counts["skipped_lines"] += 1  # slivers with no area
        elif tag == "Placemark":
            counts["placemarks"] += 1
            folder.clear()  # forget finished placemarks

    if folder_name is None or counts["polygons"] == 0:
        raise SystemExit(f"{path.name}: no polygons found. Is this the right file?")
    return as_multipolygon(shapely.union_all(pieces)), counts


# --- writing -----------------------------------------------------------------

def simplify_layer(geometry, tolerance, decimals):
    simple = shapely.simplify(geometry, tolerance, preserve_topology=True)
    # Snap to the output precision here, so rounding cannot make shapes invalid later.
    simple = as_multipolygon(shapely.set_precision(simple, 10**-decimals))
    if not simple.is_valid:
        simple = as_multipolygon(shapely.make_valid(simple))
    # GeoJSON (RFC 7946) wants outer rings anticlockwise and holes clockwise.
    return shapely.orient_polygons(simple, exterior_cw=False)


def rounded(value, decimals):
    if isinstance(value, (list, tuple)):
        return [rounded(item, decimals) for item in value]
    return round(value, decimals)


def write_json(path, content, indent=None):
    separators = None if indent else (",", ":")
    path.write_text(json.dumps(content, indent=indent, separators=separators) + "\n")


def feature_collection(config, features):
    return {
        "type": "FeatureCollection",
        "attribution": config["attribution"],
        "features": features,
    }


def polygon_feature(geometry, properties, decimals):
    geometry = mapping(geometry)
    return {
        "type": "Feature",
        "properties": properties,
        "geometry": {
            "type": geometry["type"],
            "coordinates": rounded(geometry["coordinates"], decimals),
        },
    }


def layer_properties(config, technology, label):
    return {
        "operator": "Telstra",
        "technology": technology,
        "level": "outdoor",
        "modelled": True,
        "label": label,
        "reference_date": config["reference_date"],
    }


def build_layer(key, config, work):
    """Child process: one layer, so its time and peak memory are measured alone."""
    started = time.monotonic()
    layer = config["coverage"][key]
    bbox, decimals = config["bbox"], config["coordinate_decimals"]
    latitude = (bbox[1] + bbox[3]) / 2

    clipped, counts = read_coverage(RAW / layer["file"], layer["kml_folder"], bbox)
    simple = simplify_layer(clipped, config["simplify_tolerance_deg"], decimals)

    properties = layer_properties(config, key.upper(), MODELLED_LABEL)
    feature = polygon_feature(simple, properties, decimals)
    write_json(work / layer["output"], feature_collection(config, [feature]))
    (work / f"{key}_clipped.wkb").write_bytes(shapely.to_wkb(clipped))

    peak = None
    try:
        import resource  # not available on Windows

        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        peak = round(peak / (1e6 if sys.platform == "darwin" else 1e3))  # bytes vs KiB
    except ImportError:
        pass

    write_json(work / f"{key}_stats.json", {
        "source": counts,
        "clipped": {**vertex_counts(clipped), "area_km2": round(area_km2(clipped, latitude), 3)},
        "output": {**vertex_counts(simple), "area_km2": round(area_km2(simple, latitude), 3)},
        "changed_by_simplifying_km2": round(
            area_km2(shapely.symmetric_difference(clipped, simple), latitude), 3
        ),
        "seconds": round(time.monotonic() - started, 1),
        "peak_memory_mb": peak,
    })


def compare_5g_with_4g(work, bbox):
    """Where the clipped (not yet simplified) maps show 5G without 4G."""
    latitude = (bbox[1] + bbox[3]) / 2
    four = shapely.from_wkb((work / "4g_clipped.wkb").read_bytes())
    five = shapely.from_wkb((work / "5g_clipped.wkb").read_bytes())
    patches = sorted(
        ((area_km2(p, latitude), p) for p in polygon_parts(shapely.difference(five, four))),
        key=lambda item: item[0], reverse=True,
    )
    total = sum(size for size, _ in patches)
    five_area = area_km2(five, latitude)
    return {
        "area_km2": round(total, 3),
        "share_of_5g_area_percent": round(100 * total / five_area, 2) if five_area else 0.0,
        "patches": len(patches),
        "patches_of_at_least_one_cell": sum(size >= ONE_CELL_KM2 for size, _ in patches),
        "largest": [
            {
                "area_km2": round(size, 4),
                "lon_lat": [round(v, 5) for v in patch.representative_point().coords[0]],
            }
            for size, patch in patches[:5]
        ],
    }


def build_gaps(config, work):
    """The part of the area with no predicted 4G: the box minus the written 4G layer.

    5G does not count. The few places with 5G but no 4G stay marked as gaps,
    the cautious reading for a safety app.
    """
    written = json.loads((work / config["coverage"]["4g"]["output"]).read_text())
    four = shape(written["features"][0]["geometry"])
    decimals = config["coordinate_decimals"]
    gaps = shapely.set_precision(shapely.difference(box(*config["bbox"]), four), 10**-decimals)
    gaps = shapely.orient_polygons(as_multipolygon(gaps), exterior_cw=False)
    properties = layer_properties(
        config, "4G", "No predicted 4G outdoor coverage (modelled, not measured)"
    )
    feature = polygon_feature(gaps, properties, decimals)
    write_json(work / config["gaps"]["output"], feature_collection(config, [feature]))
    latitude = (config["bbox"][1] + config["bbox"][3]) / 2
    return {**vertex_counts(gaps), "area_km2": round(area_km2(gaps, latitude), 3)}


def build_app_files(config, work):
    """Small .json copies the mobile app can import. Returns their file names."""
    sites = json.loads((work / config["sites"]["output"]).read_text())["features"]
    files = {
        "area.json": {
            "areaName": config["area_name"],
            "bbox": config["bbox"],
            "referenceDate": config["reference_date"],
            "attribution": config["attribution"],
            "label": MODELLED_LABEL,
        },
        "gaps.json": json.loads((work / config["gaps"]["output"]).read_text()),
        "coverage5g.json": json.loads((work / config["coverage"]["5g"]["output"]).read_text()),
        # The map only draws dots, so one MultiPoint is enough.
        "sites.json": {
            "type": "MultiPoint",
            "coordinates": [site["geometry"]["coordinates"] for site in sites],
        },
    }
    for name, content in files.items():
        write_json(work / name, content)
    return list(files)


def build_sites(config, work):
    min_lon, min_lat, max_lon, max_lat = config["bbox"]
    with open(RAW / config["sites"]["file"], newline="", encoding="utf-8-sig") as handle:
        rows = list(csv.DictReader(handle))
    year = config["reference_date"][:4]
    if not rows or any(r["Year"] != year or r["MNO"] != "Telstra" for r in rows):
        raise SystemExit(f"{config['sites']['file']}: expected only Telstra rows for {year}.")
    # Band columns are named like LTE700 or NR3600 and hold "Y" or nothing.
    bands = [m for m in (re.fullmatch(r"(GSM|LTE|NR)(\d+)", c) for c in rows[0]) if m]

    features = []
    for row in rows:
        lon, lat = float(row["Longitude"]), float(row["Latitude"])
        if not (min_lon <= lon <= max_lon and min_lat <= lat <= max_lat):
            continue
        properties = {"rfnsa_id": row["RFNSA ID"]}
        for technology, name in (("LTE", "4g_mhz"), ("NR", "5g_mhz"), ("GSM", "2g_mhz")):
            on = sorted(int(m[2]) for m in bands if m[1] == technology and row[m[0]] == "Y")
            if on or technology != "GSM":
                properties[name] = on
        properties["co_funded"] = row["Co_funded"] == "Y"
        if row["Co_contribution_program"]:
            properties["co_funding_program"] = row["Co_contribution_program"]
        features.append({
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [lon, lat]},  # longitude first
            "properties": properties,
        })
    features.sort(key=lambda f: (f["properties"]["rfnsa_id"], f["geometry"]["coordinates"]))
    write_json(work / config["sites"]["output"], feature_collection(config, features))
    return {"source_rows": len(rows), "kept": len(features)}


def describe_input(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while chunk := handle.read(1 << 20):
            digest.update(chunk)
    return {"file": path.name, "bytes": path.stat().st_size, "sha256": digest.hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--layer", help=argparse.SUPPRESS)  # used by this script itself
    parser.add_argument("--work", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    config = load_config()
    if args.layer:
        build_layer(args.layer, config, args.work)
        return

    inputs = {**config["coverage"], "sites": config["sites"]}
    missing = [item["file"] for item in inputs.values() if not (RAW / item["file"]).is_file()]
    if missing:
        raise SystemExit(
            f"Missing from {RAW}:\n  " + "\n  ".join(missing)
            + f"\nDownload them (unzipped) from {config['source_url']}"
        )

    started = time.monotonic()
    # Build everything in a temporary folder, so a failed run leaves data/ untouched.
    with tempfile.TemporaryDirectory() as temporary:
        work = Path(temporary)
        print("Filtering mobile sites...", flush=True)
        sites = build_sites(config, work)

        layers = {}
        for key in config["coverage"]:  # one at a time to limit memory
            print(f"Processing the {key.upper()} coverage map...", flush=True)
            subprocess.run(
                [sys.executable, __file__, "--layer", key, "--work", str(work)], check=True
            )
            layers[key] = json.loads((work / f"{key}_stats.json").read_text())
            stats = layers[key]
            print(f"  {stats['seconds']} s, peak memory {stats['peak_memory_mb']} MB, "
                  f"{stats['output']['polygons']} polygons, {stats['output']['area_km2']} km2")

        print("Comparing 5G with 4G...", flush=True)
        gap = compare_5g_with_4g(work, config["bbox"])
        gaps = build_gaps(config, work)
        app_files = build_app_files(config, work)

        outputs = {}
        names = [config["sites"]["output"]] + [c["output"] for c in config["coverage"].values()]
        names.append(config["gaps"]["output"])
        for name in names:
            content = json.loads((work / name).read_text())
            outputs[name] = {
                "bytes": (work / name).stat().st_size,
                "features": len(content["features"]),
            }
        for key, layer in config["coverage"].items():
            outputs[layer["output"]]["polygons"] = layers[key]["output"]["polygons"]
        outputs[config["gaps"]["output"]]["polygons"] = gaps["polygons"]

        meta = {
            "label": MODELLED_LABEL,
            "generated_at": datetime.datetime.now(datetime.timezone.utc)
            .isoformat(timespec="seconds"),
            "area_name": config["area_name"],
            "bbox": config["bbox"],
            "coordinate_order": "[longitude, latitude], WGS84",
            "reference_date": config["reference_date"],
            "source_url": config["source_url"],
            "licence": config["licence"],
            "licence_url": config["licence_url"],
            "attribution": config["attribution"],
            "simplify_tolerance_deg": config["simplify_tolerance_deg"],
            "coordinate_decimals": config["coordinate_decimals"],
            "resources": {
                key: {"resource_name": item["resource_name"], **describe_input(RAW / item["file"])}
                for key, item in inputs.items()
            },
            "outputs": outputs,
            "sites": sites,
            "layers": layers,
            "gaps_without_4g": gaps,
            "five_g_without_four_g": gap,
            "built_with": {
                "python": platform.python_version(),
                "shapely": shapely.__version__,
                "geos": shapely.geos_version_string,
            },
        }
        write_json(work / "coverage_meta.json", meta, indent=2)

        app_dir = DATA.parent / config["app_output_dir"]
        app_dir.mkdir(parents=True, exist_ok=True)
        app_sizes = {name: (work / name).stat().st_size for name in app_files}
        for name in names + ["coverage_meta.json"]:
            shutil.move(work / name, DATA / name)
        for name in app_files:
            shutil.move(work / name, app_dir / name)

    print(f"\nSites kept: {sites['kept']} of {sites['source_rows']}")
    print(f"5G without 4G: {gap['area_km2']} km2 ({gap['share_of_5g_area_percent']}% of 5G), "
          f"{gap['patches']} patches, {gap['patches_of_at_least_one_cell']} of one cell or more")
    for patch in gap["largest"]:
        print(f"  {patch['area_km2']} km2 at lon, lat {patch['lon_lat']}")
    print("\nOutput files:")
    for name, info in outputs.items():
        too_big = info["bytes"] > config["max_layer_bytes"]
        print(f"  data/{name}: {info['bytes'] / 1000:.0f} kB"
              + ("  WARNING: over the size target, raise the tolerance" if too_big else ""))
    for name, size in app_sizes.items():
        print(f"  {config['app_output_dir']}/{name}: {size / 1000:.0f} kB")
    print(f"Total time: {time.monotonic() - started:.0f} s")


if __name__ == "__main__":
    main()
