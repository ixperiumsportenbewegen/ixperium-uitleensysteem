"""Validate and atomically import the shared iXperium catalogue workbook."""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from datetime import date, datetime
from pathlib import Path

from openpyxl import load_workbook

PRODUCT_HEADERS = (
    "id", "naam", "categorie_naam", "uitgelicht", "one_liner", "beschrijving",
    "toepassing_onderwijs", "afbeeldingsbestand", "youtube_url", "reserveren",
    "reserveringsadres", "reserveringsonderwerp", "reserveringstekst", "catalogus_status",
    "sorteervolgorde", "content_goedgekeurd", "categorie_id", "tablet_regel",
    "inventaris_gecontroleerd", "in_catalogus", "aantal_exemplaren", "aantal_inzetbaar",
)
UNIT_HEADERS = ("exemplaar_id", "product_id", "asset_of_serienummer", "status", "gecontroleerd_op", "opmerking")
TABLET_HEADERS = ("tablet_exemplaar_id", "product_id", "app_gecontroleerd", "licentie_gecontroleerd", "licentie_geldig_tot", "gecontroleerd_op", "opmerking")
SOFTWARE_HEADERS = ("software_id", "naam", "beschrijving", "apparaat_product_id", "vereist_bij_product_id", "in_catalogus", "content_goedgekeurd", "afbeeldingsbestand", "sorteervolgorde", "opmerking", "licenties_gecontroleerd")
DEVICE_SOFTWARE_HEADERS = ("exemplaar_id", "software_id", "app_geinstalleerd", "licentie_actief", "licentie_geldig_tot", "gecontroleerd_op", "opmerking")
UNIT_STATUSES = {"concept", "inzetbaar", "buiten_gebruik", "afgevoerd"}
CATALOG_STATUSES = {"beschikbaar", "op-aanvraag", "informeer-bij-balie", "onbekend"}
TABLET_MODES = {"geen": "none", "verplicht": "required", "optioneel": "optional"}


class WorkbookError(ValueError):
    def __init__(self, errors: list[str]):
        self.errors = errors
        super().__init__("\n".join(errors))


def cell_text(value: object) -> str:
    return "" if value is None else str(value).strip()


def date_text(value: object, sheet: str, row: int, errors: list[str], col: str = "E") -> str | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    try:
        return date.fromisoformat(str(value)).isoformat()
    except ValueError:
        errors.append(f"{sheet}!{col}{row}: gebruik een echte datum (jjjj-mm-dd).")
        return None


def yes_no(value: object, sheet: str, cell: str, errors: list[str]) -> bool:
    text = cell_text(value).lower()
    if text not in {"ja", "nee"}:
        errors.append(f"{sheet}!{cell}: kies ja of nee.")
    return text == "ja"


def headers(sheet, expected: tuple[str, ...], errors: list[str]) -> None:
    actual = tuple(cell_text(sheet.cell(6, col).value) for col in range(1, len(expected) + 1))
    if actual != expected:
        errors.append(f"{sheet.title}!6: kolomnamen of volgorde zijn gewijzigd; herstel de sjabloonkoppen.")


def parse_workbook(path: Path, image_dir: Path) -> dict:
    errors: list[str] = []
    try:
        book = load_workbook(path, read_only=False, data_only=False)
    except Exception as exc:
        raise WorkbookError([f"Bestand: geen leesbaar .xlsx-bestand ({exc})."]) from exc
    needed = ("Producten", "Categorieën", "Exemplaren", "Tabletgeschiktheid")
    for name in needed:
        if name not in book:
            errors.append(f"Werkblad {name} ontbreekt.")
    if errors:
        book.close()
        raise WorkbookError(errors)
    p_sheet, c_sheet, u_sheet, t_sheet = (book[name] for name in needed)
    headers(p_sheet, PRODUCT_HEADERS, errors)
    headers(u_sheet, UNIT_HEADERS, errors)
    headers(t_sheet, TABLET_HEADERS, errors)
    s_sheet = book["Software"] if "Software" in book else None
    ds_sheet = book["Apparaatsoftware"] if "Apparaatsoftware" in book else None
    if (s_sheet is None) != (ds_sheet is None):
        errors.append("Werkbladen Software en Apparaatsoftware moeten allebei aanwezig zijn.")
    if s_sheet is not None and ds_sheet is not None:
        headers(s_sheet, SOFTWARE_HEADERS, errors)
        headers(ds_sheet, DEVICE_SOFTWARE_HEADERS, errors)

    categories: dict[str, str] = {}
    for row in range(7, c_sheet.max_row + 1):
        cid = cell_text(c_sheet.cell(row, 1).value)
        if not cid:
            continue
        if cid in categories:
            errors.append(f"Categorieën!A{row}: dubbele categorie-ID {cid}.")
        categories[cid] = cell_text(c_sheet.cell(row, 2).value)

    products: dict[str, dict] = {}
    for row in range(7, p_sheet.max_row + 1):
        values = [p_sheet.cell(row, col).value for col in range(1, 21)]
        if not any(v is not None and v != "" for v in values):
            continue
        pid = cell_text(values[0])
        if not re.fullmatch(r"ix-[a-z0-9]+(?:-[a-z0-9]+)*", pid):
            errors.append(f"Producten!A{row}: gebruik een vaste ID zoals ix-meta-quest-3.")
        if pid in products:
            errors.append(f"Producten!A{row}: dubbele product-ID {pid}.")
        cid = cell_text(values[16])
        if cid not in categories:
            errors.append(f"Producten!Q{row}: onbekende categorie-ID {cid}.")
        if cid in categories and cell_text(values[2]) != categories[cid]:
            errors.append(f"Producten!C{row}: categorienaam komt niet overeen met {cid}.")
        mode = cell_text(values[17]).lower()
        if mode not in TABLET_MODES:
            errors.append(f"Producten!R{row}: kies geen, verplicht of optioneel.")
        checked = yes_no(values[18], "Producten", f"S{row}", errors)
        visible = yes_no(values[19], "Producten", f"T{row}", errors)
        approved = yes_no(values[15], "Producten", f"P{row}", errors)
        if visible and not approved:
            errors.append(f"Producten!P{row}: zichtbaar product moet inhoudelijk goedgekeurd zijn.")
        image = cell_text(values[7])
        if image and (Path(image).name != image or not (image_dir / image).is_file()):
            errors.append(f"Producten!H{row}: afbeelding {image!r} ontbreekt in afbeeldingen.")
        if visible and not image:
            errors.append(f"Producten!H{row}: zichtbaar product heeft een afbeelding nodig.")
        if not cell_text(values[1]) or not cell_text(values[5]):
            errors.append(f"Producten!B{row}/F{row}: naam en beschrijving zijn verplicht.")
        status = cell_text(values[13])
        if status not in CATALOG_STATUSES:
            errors.append(f"Producten!N{row}: onbekend cataloguslabel {status!r}.")
        try:
            order = int(values[14])
        except (TypeError, ValueError):
            errors.append(f"Producten!O{row}: sorteervolgorde moet een getal zijn.")
            order = 999
        products[pid] = {
            "id": pid, "name": cell_text(values[1]), "category": cell_text(values[2]), "category_id": cid,
            "featured": yes_no(values[3], "Producten", f"D{row}", errors), "one_liner": cell_text(values[4]),
            "description": cell_text(values[5]), "education": cell_text(values[6]), "image": image,
            "youtube_url": cell_text(values[8]), "catalog_status": status, "sort_order": order,
            "tablet_mode": TABLET_MODES.get(mode, "none"), "inventory_checked": checked,
            "catalog_visible": visible, "content_approved": approved,
            "reservation_email": cell_text(values[10]), "reservation_subject": cell_text(values[11]),
            "reservation_body": cell_text(values[12]),
        }

    if "ix-ipad" not in products:
        errors.append("Producten: ix-ipad ontbreekt; tablets moeten als zelfstandig product geregistreerd zijn.")
    software: dict[str, dict] = {}
    if s_sheet is not None and ds_sheet is not None:
        for row in range(7, s_sheet.max_row + 1):
            vals = [s_sheet.cell(row, col).value for col in range(1, 12)]
            if not any(value is not None and value != "" for value in vals):
                continue
            sid, name, description, device_pid, required_by = (cell_text(value) for value in vals[:5])
            if not re.fullmatch(r"ix-app-[a-z0-9]+(?:-[a-z0-9]+)*", sid):
                errors.append(f"Software!A{row}: gebruik een vaste ID als ix-app-icaros-cloud.")
            if sid in software or sid in products:
                errors.append(f"Software!A{row}: dubbele software-ID {sid}.")
            if not name or not description:
                errors.append(f"Software!B{row}/C{row}: naam en beschrijving zijn verplicht.")
            if device_pid not in products:
                errors.append(f"Software!D{row}: onbekende apparaat-product-ID {device_pid}.")
            if required_by and required_by not in products:
                errors.append(f"Software!E{row}: onbekende gekoppelde product-ID {required_by}.")
            visible = yes_no(vals[5], "Software", f"F{row}", errors)
            approved = yes_no(vals[6], "Software", f"G{row}", errors)
            checked = yes_no(vals[10], "Software", f"K{row}", errors)
            image = cell_text(vals[7])
            if image and (Path(image).name != image or not (image_dir / image).is_file()):
                errors.append(f"Software!H{row}: afbeelding {image!r} ontbreekt in afbeeldingen.")
            if visible and not approved:
                errors.append(f"Software!G{row}: zichtbare software vereist goedgekeurde inhoud.")
            try:
                order = int(vals[8])
            except (TypeError, ValueError):
                errors.append(f"Software!I{row}: sorteervolgorde moet een getal zijn.")
                order = 999
            software[sid] = {"id": sid, "name": name, "description": description,
                             "device_product_id": device_pid, "required_by_product_id": required_by,
                             "catalog_visible": visible, "content_approved": approved,
                             "inventory_checked": checked, "image": image,
                             "sort_order": order, "note": cell_text(vals[9])}
    required_software: dict[str, str] = {}
    for item in software.values():
        pid = item["required_by_product_id"]
        if pid:
            if pid in required_software:
                errors.append(f"Software: {pid} heeft meer dan één verplichte app; deze proef ondersteunt er één.")
            required_software[pid] = item["id"]
            if item["device_product_id"] != "ix-ipad" or products[pid]["tablet_mode"] != "required":
                errors.append(f"Software: {pid} vereist geen iPad volgens Producten; controleer de koppeling.")
    units: dict[str, dict] = {}
    for row in range(7, u_sheet.max_row + 1):
        vals = [u_sheet.cell(row, col).value for col in range(1, 7)]
        if not any(v is not None and v != "" for v in vals):
            continue
        code, pid, asset, status = (cell_text(v) for v in vals[:4])
        if not code or code.lower().startswith("demo-"):
            errors.append(f"Exemplaren!A{row}: vul een echt, blijvend exemplaarnummer in.")
        if code.casefold() in (c.casefold() for c in units):
            errors.append(f"Exemplaren!A{row}: dubbel exemplaarnummer {code}.")
        if pid not in products:
            errors.append(f"Exemplaren!B{row}: onbekende product-ID {pid}.")
        if status not in UNIT_STATUSES:
            errors.append(f"Exemplaren!D{row}: kies concept, inzetbaar, buiten_gebruik of afgevoerd.")
        checked_on = date_text(vals[4], "Exemplaren", row, errors)
        if status == "inzetbaar" and checked_on is None:
            errors.append(f"Exemplaren!E{row}: controleerdatum is verplicht voor inzetbaar exemplaar.")
        units[code] = {"code": code, "product_id": pid, "asset_number": asset,
                       "source_status": status, "checked_on": checked_on, "note": cell_text(vals[5])}

    compatibility: dict[tuple[str, str], dict] = {}
    for row in range(7, t_sheet.max_row + 1):
        vals = [t_sheet.cell(row, col).value for col in range(1, 8)]
        if not any(v is not None and v != "" for v in vals):
            continue
        code, pid = cell_text(vals[0]), cell_text(vals[1])
        if code not in units or units[code]["product_id"] != "ix-ipad":
            errors.append(f"Tabletgeschiktheid!A{row}: {code} is geen bekende iXperium-tablet.")
        if pid not in products or products[pid]["tablet_mode"] == "none":
            errors.append(f"Tabletgeschiktheid!B{row}: product {pid} gebruikt geen gekoppelde tablet.")
        if (code, pid) in compatibility:
            errors.append(f"Tabletgeschiktheid!A{row}: combinatie {code} en {pid} staat dubbel.")
        app_ok = yes_no(vals[2], "Tabletgeschiktheid", f"C{row}", errors)
        license_ok = yes_no(vals[3], "Tabletgeschiktheid", f"D{row}", errors)
        expiry = date_text(vals[4], "Tabletgeschiktheid", row, errors)
        checked_on = date_text(vals[5], "Tabletgeschiktheid", row, errors)
        if (app_ok or license_ok) and checked_on is None:
            errors.append(f"Tabletgeschiktheid!F{row}: controleerdatum is verplicht.")
        compatibility[(code, pid)] = {"code": code, "product_id": pid, "app_ok": app_ok,
                                       "license_ok": license_ok, "expires_on": expiry, "checked_on": checked_on}
    device_software: dict[tuple[str, str], dict] = {}
    if s_sheet is not None and ds_sheet is not None:
        for row in range(7, ds_sheet.max_row + 1):
            vals = [ds_sheet.cell(row, col).value for col in range(1, 8)]
            if not any(value is not None and value != "" for value in vals):
                continue
            code, sid = cell_text(vals[0]), cell_text(vals[1])
            item = software.get(sid)
            unit = units.get(code)
            if item is None:
                errors.append(f"Apparaatsoftware!B{row}: onbekende software-ID {sid}.")
            if unit is None:
                errors.append(f"Apparaatsoftware!A{row}: onbekend exemplaarnummer {code}.")
            if item and unit and unit["product_id"] != item["device_product_id"]:
                errors.append(f"Apparaatsoftware!A{row}: {code} is geen passend apparaat voor {sid}.")
            if (code, sid) in device_software:
                errors.append(f"Apparaatsoftware!A{row}: combinatie {code} en {sid} staat dubbel.")
            installed = yes_no(vals[2], "Apparaatsoftware", f"C{row}", errors)
            license_value = cell_text(vals[3]).lower()
            if license_value not in {"ja", "nee", "onbekend"}:
                errors.append(f"Apparaatsoftware!D{row}: kies ja, nee of onbekend.")
            licensed = license_value == "ja"
            license_known = license_value in {"ja", "nee"}
            expires_on = date_text(vals[4], "Apparaatsoftware", row, errors)
            checked_on = date_text(vals[5], "Apparaatsoftware", row, errors, "F")
            if licensed and not checked_on:
                errors.append(f"Apparaatsoftware!F{row}: controleerdatum is verplicht bij actieve licentie.")
            if item and item["inventory_checked"] and not license_known:
                errors.append(f"Apparaatsoftware!D{row}: licentie is nog onbekend terwijl Software!K op ja staat.")
            device_software[(code, sid)] = {"code": code, "software_id": sid,
                                             "installed": installed, "licensed": licensed,
                                             "license_known": license_known,
                                             "expires_on": expires_on, "checked_on": checked_on,
                                             "note": cell_text(vals[6])}
    book.close()
    if errors:
        raise WorkbookError(errors)
    return {"products": products, "units": units, "compatibility": compatibility,
            "software": software, "device_software": device_software,
            "required_software": required_software}


def apply_snapshot(db: sqlite3.Connection, snapshot: dict, image_dir: Path, web_assets: Path) -> dict:
    products, units, compatibility = (snapshot[key] for key in ("products", "units", "compatibility"))
    software = snapshot.get("software", {})
    device_software = snapshot.get("device_software", {})
    required_software = snapshot.get("required_software", {})
    old_products = {row[0] for row in db.execute("SELECT id FROM products")}
    missing_products = old_products - products.keys() - software.keys()
    if missing_products:
        raise WorkbookError(["Producten: bestaande ID’s ontbreken: " + ", ".join(sorted(missing_products))])
    existing = {row[0] for row in db.execute("SELECT code FROM units WHERE code NOT LIKE 'DEMO-%'")}
    missing_units = existing - units.keys()
    if missing_units:
        raise WorkbookError(["Exemplaren: bestaande exemplaren ontbreken; zet status op afgevoerd: " + ", ".join(sorted(missing_units))])
    active_demo = db.execute("SELECT 1 FROM allocations a JOIN units u ON u.id=a.unit_id WHERE a.active=1 AND u.code LIKE 'DEMO-%' LIMIT 1").fetchone()
    if active_demo:
        raise WorkbookError(["Exemplaren: er zijn nog actieve DEMO-boekingen; rond die af voordat echte voorraad wordt ingevoerd."])
    for u in units.values():
        if u["source_status"] != "inzetbaar" and db.execute(
            "SELECT 1 FROM allocations a JOIN units x ON x.id=a.unit_id WHERE x.code=? AND a.active=1 LIMIT 1",
            (u["code"],),
        ).fetchone():
            raise WorkbookError([f"Exemplaren: {u['code']} heeft nog een reservering of uitlening; voer het daarna af."])
    for p in list(products.values()) + list(software.values()):
        if p["image"]:
            # Immutable image names keep the previously published catalogue intact
            # when a later row fails and the database transaction rolls back.
            source = image_dir / p["image"]
            content = source.read_bytes()
            published_name = f"{source.stem}-{hashlib.sha256(content).hexdigest()[:16]}{source.suffix.lower()}"
            web_assets.mkdir(parents=True, exist_ok=True)
            destination = web_assets / published_name
            if not destination.exists():
                destination.write_bytes(content)
            p["image"] = published_name
    db.execute("UPDATE units SET active=0,source_status='afgevoerd' WHERE code LIKE 'DEMO-%'")
    for p in products.values():
        db.execute("""INSERT INTO products(id,name,category,description,image,tablet_mode,active,sort_order,
                    category_id,one_liner,education,youtube_url,catalog_status,featured,inventory_checked,catalog_visible,
                    reservation_email,reservation_subject,reservation_body)
                    VALUES(:id,:name,:category,:description,:image,:tablet_mode,1,:sort_order,:category_id,:one_liner,
                    :education,:youtube_url,:catalog_status,:featured,:inventory_checked,:catalog_visible,
                    :reservation_email,:reservation_subject,:reservation_body)
                    ON CONFLICT(id) DO UPDATE SET name=excluded.name,category=excluded.category,
                    description=excluded.description,image=excluded.image,tablet_mode=excluded.tablet_mode,
                    sort_order=excluded.sort_order,category_id=excluded.category_id,one_liner=excluded.one_liner,
                    education=excluded.education,youtube_url=excluded.youtube_url,catalog_status=excluded.catalog_status,
                    featured=excluded.featured,inventory_checked=excluded.inventory_checked,
                    catalog_visible=excluded.catalog_visible,reservation_email=excluded.reservation_email,
                    reservation_subject=excluded.reservation_subject,reservation_body=excluded.reservation_body""",
                   {**p, "featured": int(p["featured"]), "inventory_checked": int(p["inventory_checked"]),
                    "catalog_visible": int(p["catalog_visible"])})
        db.execute("UPDATE products SET kind='material',device_product_id='',required_software_id=? WHERE id=?",
                   (required_software.get(p["id"], ""), p["id"]))
    for item in software.values():
        device = products[item["device_product_id"]]
        db.execute("""INSERT INTO products(id,name,category,description,image,tablet_mode,active,sort_order,
                    category_id,one_liner,education,catalog_status,featured,inventory_checked,catalog_visible,
                    kind,device_product_id,required_software_id)
                    VALUES(?,?,?,?,?,'none',1,?,?,?,'','beschikbaar',0,?,?, 'software',?,'')
                    ON CONFLICT(id) DO UPDATE SET name=excluded.name,category=excluded.category,
                    description=excluded.description,image=excluded.image,sort_order=excluded.sort_order,
                    category_id=excluded.category_id,one_liner=excluded.one_liner,
                    inventory_checked=excluded.inventory_checked,catalog_visible=excluded.catalog_visible,
                    kind='software',device_product_id=excluded.device_product_id""",
                   (item["id"], item["name"], device["category"], item["description"], item["image"],
                    item["sort_order"], device["category_id"], item["description"],
                    int(item["inventory_checked"]), int(item["catalog_visible"]), item["device_product_id"]))
    for u in units.values():
        old = db.execute("SELECT product_id FROM units WHERE code=?", (u["code"],)).fetchone()
        if old and old[0] != u["product_id"]:
            raise WorkbookError([f"Exemplaren: {u['code']} mag niet naar een ander product worden verplaatst."])
        db.execute("""INSERT INTO units(product_id,code,asset_number,source_status,checked_on,note)
                    VALUES(:product_id,:code,:asset_number,:source_status,:checked_on,:note)
                    ON CONFLICT(code) DO UPDATE SET asset_number=excluded.asset_number,
                    source_status=excluded.source_status,checked_on=excluded.checked_on,note=excluded.note""", u)
    db.execute("DELETE FROM tablet_compatibility")
    for c in compatibility.values():
        uid = db.execute("SELECT id FROM units WHERE code=?", (c["code"],)).fetchone()[0]
        db.execute("""INSERT INTO tablet_compatibility(unit_id,product_id,app_ok,license_ok,expires_on,checked_on)
                    VALUES(?,?,?,?,?,?)""", (uid, c["product_id"], int(c["app_ok"]), int(c["license_ok"]),
                                            c["expires_on"], c["checked_on"]))
    db.execute("DELETE FROM unit_software")
    for link in device_software.values():
        uid = db.execute("SELECT id FROM units WHERE code=?", (link["code"],)).fetchone()[0]
        db.execute("""INSERT INTO unit_software(unit_id,software_id,installed,licensed,license_known,expires_on,checked_on,note)
                    VALUES(?,?,?,?,?,?,?,?)""",
                   (uid, link["software_id"], int(link["installed"]), int(link["licensed"]),
                    int(link.get("license_known", True)),
                    link["expires_on"], link["checked_on"], link["note"]))
    return {"products": len(products), "units": len(units), "tablet_links": len(compatibility),
            "software": len(software), "device_software": len(device_software)}


def file_digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def record_run(db: sqlite3.Connection, digest: str, state: str, details: dict | list) -> None:
    db.execute("INSERT INTO sync_runs(source_hash,state,details_json) VALUES(?,?,?)",
               (digest, state, json.dumps(details, ensure_ascii=False)))
