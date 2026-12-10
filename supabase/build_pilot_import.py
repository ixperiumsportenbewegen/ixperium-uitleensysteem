"""Create a reviewed, one-time SQL import from the validated local Excel copy."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

from catalog_sync import parse_workbook

ROOT = Path(__file__).resolve().parents[1]
WORKBOOK = ROOT / "google-drive-ready" / "catalogus-inventaris.xlsx"
IMAGES = ROOT / "google-drive-ready" / "afbeeldingen"
OUTPUT = ROOT / "supabase" / "pilot_import_generated.sql"
STAFF = "ixperium.sportenbewegen@gmail.com"


def main() -> None:
    parsed = parse_workbook(WORKBOOK, IMAGES)
    quest = sorted((unit for unit in parsed["units"].values()
                    if unit["product_id"] == "ix-meta-quest-3"), key=lambda unit: unit["code"])
    expected = [(f"ix-quest3-{number:02}", "inzetbaar" if number < 8 else "buiten_gebruik")
                for number in range(1, 9)]
    actual = [(unit["code"], unit["source_status"]) for unit in quest]
    if actual != expected:
        raise ValueError(f"Quest 3-inventaris wijkt af van de goedgekeurde proef: {actual}")
    if not parsed["products"]["ix-meta-quest-3"]["inventory_checked"]:
        raise ValueError("Quest 3-inventaris is nog niet als gecontroleerd gemarkeerd")

    products = []
    for product in parsed["products"].values():
        products.append({
            "id": product["id"], "name": product["name"],
            "category_id": product["category_id"], "category_name": product["category"],
            "featured": product["featured"], "one_liner": product["one_liner"],
            "description": product["description"], "education": product["education"],
            "image_url": "/assets/" + product["image"] if product["image"] else "",
            "youtube_url": product["youtube_url"], "catalog_status": product["catalog_status"],
            "sort_order": product["sort_order"], "tablet_mode": product["tablet_mode"],
            "inventory_checked": product["inventory_checked"],
            "catalog_visible": product["catalog_visible"],
            "content_approved": product["content_approved"],
            "reservation_email": product["reservation_email"],
            "reservation_subject": product["reservation_subject"],
            "reservation_body": product["reservation_body"],
        })
    units = [{**unit, "checked_on": unit["checked_on"] or ""}
             for unit in parsed["units"].values()]
    compatibility = list(parsed["compatibility"].values())
    snapshot = {"products": products, "units": units, "compatibility": compatibility}
    payload = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"))
    digest = hashlib.sha256(WORKBOOK.read_bytes()).hexdigest()
    sql = (
        "begin;\n"
        f"select public.publish_catalog_snapshot('{payload.replace(chr(39), chr(39)*2)}'::jsonb, '{digest}', now());\n"
        f"insert into public.staff_allowed(email) values ('{STAFF}') on conflict(email) do nothing;\n"
        "commit;\n"
    )
    OUTPUT.write_text(sql, encoding="utf-8")
    print(f"{len(products)} producten, {len(units)} exemplaren, {len(compatibility)} tabletregels; Quest 3: 7 inzetbaar, 1 buiten gebruik")
    print(f"Importbestand: {OUTPUT}")


if __name__ == "__main__":
    main()
