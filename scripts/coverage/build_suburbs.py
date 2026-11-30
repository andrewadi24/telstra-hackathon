"""Build the app's suburb layer: name, state, postcode and outline of every suburb in the area.

Run it through build.sh. The boundaries are the Australian Bureau of Statistics' suburbs and
localities (SAL) and postal areas (POA). They are downloaded once into data/raw/ and reused:
delete those two files to download them again. Settings are in config.json.

ABS postal areas only approximate Australia Post postcodes. A suburb that spans several is split,
one entry per postcode, so each spot gets its own.

All coordinates are WGS84 (longitude, latitude).
"""

import json
import re
import urllib.parse
import urllib.request

import shapely
from shapely.geometry import box, mapping, shape

from build_coverage import DATA, RAW, load_config, polygon_parts, rounded, write_json

PAGE_SIZE = 500
# A postal area can lie mostly outside the demo area, so search a wider box for those.
POSTCODE_MARGIN_DEG = 0.5
# The two sets of boundaries do not line up exactly. A postal area covering less than this share of
# a suburb is treated as that mismatch, not as a second postcode.
MIN_POSTCODE_SHARE = 0.05
STATE_CODES = {
    "New South Wales": "NSW",
    "Victoria": "VIC",
    "Queensland": "QLD",
    "South Australia": "SA",
    "Western Australia": "WA",
    "Tasmania": "TAS",
    "Northern Territory": "NT",
    "Australian Capital Territory": "ACT",
}


def download(url, bbox, fields, path):
    """Every boundary touching bbox, saved as one GeoJSON file."""
    features = []
    while True:
        query = urllib.parse.urlencode({
            "where": "1=1",
            "geometry": ",".join(str(value) for value in bbox),
            "geometryType": "esriGeometryEnvelope",
            "inSR": 4326,
            "outSR": 4326,
            "spatialRel": "esriSpatialRelIntersects",
            "outFields": ",".join(fields),
            "orderByFields": fields[0],
            "geometryPrecision": 6,
            "resultOffset": len(features),
            "resultRecordCount": PAGE_SIZE,
            "f": "geojson",
        })
        with urllib.request.urlopen(f"{url}/query?{query}", timeout=120) as response:
            page = json.load(response)
        if "features" not in page:
            raise SystemExit(f"The ABS service refused the request: {page.get('error')}")
        features.extend(page["features"])
        more = page.get("exceededTransferLimit") or page.get("properties", {}).get(
            "exceededTransferLimit"
        )
        if not page["features"] or not more:
            break
    path.parent.mkdir(parents=True, exist_ok=True)
    write_json(path, {"type": "FeatureCollection", "features": features})


def read(path):
    """[(properties, valid geometry)] for the features that have a shape."""
    return [
        (feature["properties"], shapely.make_valid(shape(feature["geometry"])))
        for feature in json.loads(path.read_text())["features"]
        if feature.get("geometry")
    ]


def suburb_name(sal_name):
    """ABS tells namesakes apart with a suffix, as in "Hillside (Melton - Vic.)"."""
    return re.sub(r"\s*\([^)]*\)$", "", sal_name).strip()


def postcode_shares(geometry, postal, tree):
    """[(share of the suburb, postcode, postal area)], largest first."""
    shares = [
        (shapely.intersection(geometry, postal[i][1]).area / geometry.area, *postal[i])
        for i in tree.query(geometry, predicate="intersects")
        # Only real four-digit postcodes: the API refuses anything else.
        if re.fullmatch(r"\d{4}", postal[i][0])
    ]
    return sorted((s for s in shares if s[0] > 0), key=lambda s: (-s[0], s[1]))


def split_by_postcode(geometry, shares, tolerance):
    """[(postcode, part of the suburb)]. The parts add up to exactly the whole suburb."""
    parts, rest = [], geometry
    for share, postcode, postal_area in shares[1:]:
        if share < MIN_POSTCODE_SHARE:
            continue
        part = shapely.intersection(rest, shapely.simplify(postal_area, tolerance))
        rest = shapely.difference(rest, part)
        parts.append((postcode, part))
    # The main postcode takes whatever is left, including the slivers.
    return [(shares[0][1], rest), *parts]


def main():
    config = load_config()
    settings = config["suburbs"]
    bbox = config["bbox"]
    tolerance = config["simplify_tolerance_deg"]
    area = box(*bbox)
    wide = [
        bbox[0] - POSTCODE_MARGIN_DEG, bbox[1] - POSTCODE_MARGIN_DEG,
        bbox[2] + POSTCODE_MARGIN_DEG, bbox[3] + POSTCODE_MARGIN_DEG,
    ]

    sal_path = RAW / settings["sal"]["file"]
    poa_path = RAW / settings["poa"]["file"]
    if not sal_path.is_file():
        print("Downloading ABS suburbs...", flush=True)
        download(settings["sal"]["url"], bbox,
                 ["sal_code_2021", "sal_name_2021", "state_name_2021"], sal_path)
    if not poa_path.is_file():
        print("Downloading ABS postal areas...", flush=True)
        download(settings["poa"]["url"], wide, ["poa_code_2021"], poa_path)

    postal = [(p["poa_code_2021"], geometry) for p, geometry in read(poa_path)]
    tree = shapely.STRtree([geometry for _, geometry in postal])

    suburbs, shapes = [], []
    for properties, geometry in sorted(read(sal_path), key=lambda item: item[0]["sal_code_2021"]):
        inside = polygon_parts(shapely.intersection(geometry, area))
        state = STATE_CODES.get(properties["state_name_2021"])
        if not inside or not state:
            continue
        # Shares are of the whole suburb, including any part outside the demo area.
        shares = postcode_shares(geometry, postal, tree)
        if not shares:
            print(f"  no postcode for {properties['sal_name_2021']}, left out")
            continue
        suburbs.append((suburb_name(properties["sal_name_2021"]), state, shares))
        shapes.append(shapely.multipolygons(inside))

    # Simplified together, so neighbours keep sharing their edges with no gaps between them.
    simplified = shapely.coverage_simplify(shapes, tolerance)
    decimals = config["coordinate_decimals"]
    entries = []
    for (name, state, shares), geometry in zip(suburbs, simplified):
        for postcode, part in split_by_postcode(geometry, shares, tolerance):
            # Snap to the output precision here, so rounding cannot make shapes invalid later.
            polygons = polygon_parts(shapely.set_precision(part, 10**-decimals))
            if not polygons:
                continue
            entries.append({
                "name": name,
                "state": state,
                "postcode": postcode,
                "polygons": rounded(
                    mapping(shapely.multipolygons(polygons))["coordinates"], decimals
                ),
            })
    entries.sort(key=lambda s: (s["name"], s["postcode"]))

    output = DATA.parent / config["app_output_dir"] / settings["output"]
    write_json(output, {"attribution": settings["attribution"], "suburbs": entries})
    print(f"Suburbs kept: {len(suburbs)}, entries after splitting by postcode: {len(entries)}")
    print(f"  {output.relative_to(DATA.parent)}: {output.stat().st_size / 1000:.0f} kB")


if __name__ == "__main__":
    main()
