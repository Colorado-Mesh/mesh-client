#!/usr/bin/env python3
"""Build a world-wide offline place-boundary pack (SQLite) from Shapefile or GeoJSON.

The app is country-agnostic; this converter maps any source's fields into the pack schema:

  metadata(key, value): format=1, name, country, region, admin2_label, admin_level,
                        dataset, dataset_year, license, attribution, feature_count
  places(id, kind, name, admin1, admin2, country)
  shapes(place_id, minx, miny, maxx, maxy, wkb)

Examples:
  python scripts/build/make_place_boundaries.py tl_2024_06_place.shp california.sqlite \
    --name-field NAME --admin1-field STATE --country US --region CA \
    --admin2-label County --admin-level 8 --dataset "US Census TIGER/Line places" \
    --year 2024 --license "Public domain" \
    --attribution "U.S. Census Bureau, TIGER/Line 2024 places."

  python scripts/build/make_place_boundaries.py csd.geojson canada-bc.sqlite \
    --name-field CSDNAME --admin1-field PRNAME --country CA --region BC \
    --admin2-label "Regional district" --admin-level 8 \
    --dataset "Statistics Canada census subdivisions" --year 2024 \
    --license "Statistics Canada Open Licence" \
    --attribution "Contains information licensed under the Statistics Canada Open Licence."

For OSM: filter boundary=administrative with osmium, export GeoJSON, then pass
--name-field name --admin-level <level> --dataset OSM --license ODbL-1.0
--attribution "© OpenStreetMap contributors". Features that declare a different
admin_level are dropped; OSM-derived packs are ODbL databases, so keep them separate
from other sources and do not bundle them with the app.
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

try:
    import shapefile  # pyshp
    from shapely import make_valid, to_wkb
    from shapely.geometry import shape
except ImportError as exc:  # pragma: no cover - build-time only
    sys.exit(f"Missing build dependencies (pip install pyshp shapely): {exc}")


FEATURE_KINDS = {"place", "cdp", "admin2", "admin1"}


def simplify_metres(geometry, metres: float):
    """Simplify in a local metric projection so the tolerance really is metres."""
    if metres <= 0:
        return geometry
    try:
        from pyproj import Transformer
        from shapely.ops import transform
    except ImportError:  # pragma: no cover - build-time only
        sys.exit(
            "Simplification needs pyproj (pip install pyproj), or pass --simplify-m 0 "
            "to keep source coordinates unchanged."
        )
    centroid = geometry.centroid
    zone = min(60, max(1, int((centroid.x + 180) // 6) + 1))
    epsg = (32600 if centroid.y >= 0 else 32700) + zone
    to_metric = Transformer.from_crs("EPSG:4326", f"EPSG:{epsg}", always_xy=True)
    to_degrees = Transformer.from_crs(f"EPSG:{epsg}", "EPSG:4326", always_xy=True)
    projected = transform(to_metric.transform, geometry)
    simplified = projected.simplify(metres, preserve_topology=True)
    return transform(to_degrees.transform, simplified)


def matches_admin_level(props, field: str, level: int) -> bool:
    """Keep only features that declare the requested `boundary=administrative` level."""
    raw = props.get(field)
    if raw is None:
        return True
    values = str(raw).replace(";", ",").split(",")
    return any(text(value) == str(level) for value in values)


def load_features(path: Path):
    suffix = path.suffix.lower()
    if suffix == ".shp":
        reader = shapefile.Reader(str(path))
        fields = [field[0] for field in reader.fields[1:]]
        for record in reader.iterShapeRecords():
            values = dict(zip(fields, record.record))
            yield values, shape(record.shape.__geo_interface__)
        return
    if suffix in {".geojson", ".json"}:
        payload = json.loads(path.read_text(encoding="utf-8"))
        for feature in payload.get("features", []):
            yield feature.get("properties", {}) or {}, shape(feature["geometry"])
        return
    sys.exit(f"Unsupported input format: {suffix} (use .shp or .geojson)")


def text(value) -> str:
    return "" if value is None else str(value).strip()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--name-field", required=True)
    parser.add_argument("--admin1-field")
    parser.add_argument("--admin2-field")
    parser.add_argument("--country")
    parser.add_argument("--region")
    parser.add_argument("--admin2-label", default="County")
    parser.add_argument("--admin-level", type=int, default=8)
    parser.add_argument(
        "--admin-level-field",
        default="admin_level",
        help="Property holding OSM admin_level; features without it are kept",
    )
    parser.add_argument("--kind", default="place", choices=sorted(FEATURE_KINDS))
    parser.add_argument("--dataset", default="User-supplied boundaries")
    parser.add_argument("--year", type=int)
    parser.add_argument("--license", dest="license_name")
    parser.add_argument("--attribution")
    parser.add_argument(
        "--simplify-m",
        type=float,
        default=0.0,
        help="Simplify in metres (0 keeps source vertices; needs pyproj when > 0)",
    )
    parser.add_argument("--priority", type=int, default=0)
    args = parser.parse_args()

    if args.output.exists():
        sys.exit(f"Refusing to overwrite {args.output}")

    db = sqlite3.connect(args.output)
    db.executescript(
        """
        CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE places (
          id INTEGER PRIMARY KEY,
          kind TEXT NOT NULL,
          name TEXT NOT NULL,
          admin1 TEXT,
          admin2 TEXT,
          country TEXT
        );
        CREATE TABLE shapes (
          place_id INTEGER NOT NULL,
          minx REAL NOT NULL, miny REAL NOT NULL,
          maxx REAL NOT NULL, maxy REAL NOT NULL,
          wkb BLOB NOT NULL
        );
        CREATE INDEX shapes_bbox ON shapes (minx, maxx, miny, maxy);
        """
    )

    insert_place = db.cursor()
    count = 0
    skipped = 0
    for props, geometry in load_features(args.input):
        name = text(props.get(args.name_field))
        if not name:
            skipped += 1
            continue
        if not matches_admin_level(props, args.admin_level_field, args.admin_level):
            skipped += 1
            continue
        if geometry is None or geometry.is_empty:
            skipped += 1
            continue
        if args.simplify_m > 0:
            geometry = simplify_metres(geometry, args.simplify_m)
        geometry = make_valid(geometry)
        if geometry.is_empty or geometry.geom_type not in {"Polygon", "MultiPolygon"}:
            skipped += 1
            continue
        admin1 = text(props.get(args.admin1_field)) if args.admin1_field else ""
        admin2 = text(props.get(args.admin2_field)) if args.admin2_field else ""
        minx, miny, maxx, maxy = geometry.bounds
        insert_place.execute(
            "INSERT INTO places (kind, name, admin1, admin2, country) VALUES (?, ?, ?, ?, ?)",
            (
                args.kind,
                name,
                admin1 or None,
                admin2 or None,
                args.country or None,
            ),
        )
        place_id = insert_place.lastrowid
        insert_place.execute(
            "INSERT INTO shapes (place_id, minx, miny, maxx, maxy, wkb) VALUES (?, ?, ?, ?, ?, ?)",
            (place_id, minx, miny, maxx, maxy, to_wkb(geometry, output_dimension=2)),
        )
        count += 1

    metadata = {
        "format": "1",
        "name": args.output.stem,
        "country": args.country or "",
        "region": args.region or "",
        "admin2_label": args.admin2_label,
        "admin_level": str(args.admin_level),
        "dataset": args.dataset,
        "dataset_year": str(args.year or ""),
        "license": args.license_name or "",
        "attribution": args.attribution or "",
        "feature_count": str(count),
        "priority": str(args.priority),
    }
    insert_place.executemany(
        "INSERT INTO metadata (key, value) VALUES (?, ?)",
        [(key, value) for key, value in metadata.items() if value != ""],
    )
    db.commit()
    db.close()
    print(f"Wrote {args.output} ({count} features, {skipped} skipped)")


if __name__ == "__main__":
    main()
