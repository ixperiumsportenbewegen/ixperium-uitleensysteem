"""Lokale procesproef; de gecontroleerde catalogus komt uit het Excel-bronbestand."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from catalog_sync import WorkbookError, apply_snapshot, file_digest, parse_workbook, record_run
from contextlib import contextmanager
from datetime import datetime, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Iterator
from urllib.parse import parse_qs, urlparse
from zoneinfo import ZoneInfo


ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
WORKBOOK = ROOT / "google-drive-ready" / "catalogus-inventaris.xlsx"
TZ = ZoneInfo("Europe/Amsterdam")
DB_PATH = ROOT / "data" / "proef.sqlite3"
PORT = 8765
PUBLIC_BASE = os.environ.get("IXPERIUM_PUBLIC_BASE", "http://127.0.0.1:8765").rstrip("/")
STAFF_EMAIL = "beheer@demo.local"
HAN_DOMAINS = {"han.nl", "student.han.nl"}
LOCK = threading.RLock()

CATALOG = [
    ("ix-icaros-cloud", "ICAROS Cloud", "Bewegen & Spel", "Een opblaasbaar fitnessplatform voor interactieve workouts.", "icaros-cloud-white.png", "required"),
    ("ix-picoo-premium-pro", "Picoo Premium Pro", "Bewegen & Spel", "Samen buiten bewegen met verbonden spelcontrollers.", "picoo-premium-pro-white.png", "none"),
    ("ix-nex-playground", "NEX Playground", "Bewegen & Spel", "Een spelconsole waarbij je lichaam de controller is.", "nex-playground-one-remote-white.jpg", "none"),
    ("ix-meta-quest-3", "Meta Quest 3", "VR, AR & Immersive", "Beweeg en leer met virtual en mixed reality.", "meta-quest-3-white.jpg", "none"),
    ("ix-nintendo-switch-2", "Nintendo Switch 2", "Bewegen & Spel", "Gamen en bewegen met Ring Fit Adventure.", "nintendo-switch-2-ring-fit-white.jpg", "none"),
    ("ix-blazepods", "BlazePods (set van 4)", "Sensoren & Wearables", "Train reactie, snelheid en coördinatie met licht.", "blazepods-set-white.jpg", "optional"),
    ("ix-prusa-mk4-3d-printer", "Prusa MK4 3D-printer", "Maaktechnologie", "Maak fysieke voorwerpen vanuit een digitaal ontwerp.", "prusa-mk4-3d-printer-white.jpg", "none"),
    ("ix-plankpad-pro", "PlankPad Pro", "Bewegen & Spel", "Speel en train balans, core en houding.", "plankpad-pro-white.jpg", "none"),
    ("ix-smartclips", "SmartClips (8 stuks)", "Sensoren & Wearables", "Train reactie en coördinatie met slimme sensoren.", "smartclips-set-white.jpg", "required"),
    ("ix-zwift-smart-bike", "Zwift Smart Bike", "Bewegen & Spel", "Interactieve indoorfiets met Zwift-software.", "zwift-smart-bike-white.png", "none"),
    ("ix-mft-challenge-disc", "MFT Challenge Disc", "Bewegen & Spel", "Balans trainen met interactieve spellen en testen.", "mft-challenge-disc-white.jpg", "none"),
    ("ix-ipad", "iXperium-tablet", "Tablets", "Los te lenen of gekoppeld aan een passend product.", "", "none"),
]


class ApiError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def token() -> str:
    return secrets.token_urlsafe(32)


@contextmanager
def db_connect() -> Iterator[sqlite3.Connection]:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH, timeout=15, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    db.execute("PRAGMA busy_timeout = 15000")
    try:
        yield db
        if db.in_transaction:
            db.execute("COMMIT")
    except Exception:
        if db.in_transaction:
            db.execute("ROLLBACK")
        raise
    finally:
        db.close()


def init_db(demo_stock: bool = False) -> None:
    with db_connect() as db:
        db.executescript(
            """
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS products (
              id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL,
              description TEXT NOT NULL, image TEXT NOT NULL DEFAULT '',
              tablet_mode TEXT NOT NULL DEFAULT 'none', active INTEGER NOT NULL DEFAULT 1,
              sort_order INTEGER NOT NULL DEFAULT 999,
              category_id TEXT NOT NULL DEFAULT '', one_liner TEXT NOT NULL DEFAULT '',
              education TEXT NOT NULL DEFAULT '', youtube_url TEXT NOT NULL DEFAULT '',
              catalog_status TEXT NOT NULL DEFAULT 'onbekend', featured INTEGER NOT NULL DEFAULT 0,
              inventory_checked INTEGER NOT NULL DEFAULT 1, catalog_visible INTEGER NOT NULL DEFAULT 1,
              kind TEXT NOT NULL DEFAULT 'material', device_product_id TEXT NOT NULL DEFAULT '',
              required_software_id TEXT NOT NULL DEFAULT '',
              reservation_email TEXT NOT NULL DEFAULT '', reservation_subject TEXT NOT NULL DEFAULT '',
              reservation_body TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS units (
              id INTEGER PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id),
              code TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1,
              compatible_json TEXT NOT NULL DEFAULT '[]',
              asset_number TEXT NOT NULL DEFAULT '', source_status TEXT NOT NULL DEFAULT 'inzetbaar',
              checked_on TEXT, note TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS tablet_compatibility (
              unit_id INTEGER NOT NULL REFERENCES units(id), product_id TEXT NOT NULL REFERENCES products(id),
              app_ok INTEGER NOT NULL, license_ok INTEGER NOT NULL,
              expires_on TEXT, checked_on TEXT,
              PRIMARY KEY(unit_id,product_id)
            );
            CREATE TABLE IF NOT EXISTS unit_software (
              unit_id INTEGER NOT NULL REFERENCES units(id),
              software_id TEXT NOT NULL REFERENCES products(id),
              installed INTEGER NOT NULL, licensed INTEGER NOT NULL,
              license_known INTEGER NOT NULL DEFAULT 1,
              expires_on TEXT, checked_on TEXT, note TEXT NOT NULL DEFAULT '',
              PRIMARY KEY(unit_id,software_id)
            );
            CREATE TABLE IF NOT EXISTS sync_runs (
              id INTEGER PRIMARY KEY, created_ts INTEGER NOT NULL DEFAULT (unixepoch()),
              source_hash TEXT NOT NULL, state TEXT NOT NULL, details_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS requests (
              id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL,
              start_ts INTEGER NOT NULL, end_ts INTEGER NOT NULL,
              items_json TEXT NOT NULL, status TEXT NOT NULL,
              verify_hash TEXT NOT NULL UNIQUE, verify_expires INTEGER NOT NULL,
              status_hash TEXT NOT NULL UNIQUE,
              created_ts INTEGER NOT NULL, updated_ts INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS allocations (
              id INTEGER PRIMARY KEY, request_id TEXT NOT NULL REFERENCES requests(id),
              unit_id INTEGER NOT NULL REFERENCES units(id),
              start_ts INTEGER NOT NULL, end_ts INTEGER NOT NULL,
              active INTEGER NOT NULL DEFAULT 1
            );
            CREATE INDEX IF NOT EXISTS allocation_window ON allocations(unit_id, active, start_ts, end_ts);
            CREATE TABLE IF NOT EXISTS outbox (
              id INTEGER PRIMARY KEY, recipient TEXT NOT NULL, subject TEXT NOT NULL,
              body TEXT NOT NULL, link TEXT NOT NULL DEFAULT '', created_ts INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS staff_codes (
              email TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires_ts INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
              token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, expires_ts INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS events (
              id INTEGER PRIMARY KEY, request_id TEXT NOT NULL, actor TEXT NOT NULL,
              action TEXT NOT NULL, created_ts INTEGER NOT NULL
            );
            """
        )
        # Existing local demo databases predate the Excel columns.
        additions = {
            "products": {
                "category_id": "TEXT NOT NULL DEFAULT ''", "one_liner": "TEXT NOT NULL DEFAULT ''",
                "education": "TEXT NOT NULL DEFAULT ''", "youtube_url": "TEXT NOT NULL DEFAULT ''",
                "catalog_status": "TEXT NOT NULL DEFAULT 'onbekend'", "featured": "INTEGER NOT NULL DEFAULT 0",
                "inventory_checked": "INTEGER NOT NULL DEFAULT 1", "catalog_visible": "INTEGER NOT NULL DEFAULT 1",
                "kind": "TEXT NOT NULL DEFAULT 'material'",
                "device_product_id": "TEXT NOT NULL DEFAULT ''",
                "required_software_id": "TEXT NOT NULL DEFAULT ''",
                "reservation_email": "TEXT NOT NULL DEFAULT ''", "reservation_subject": "TEXT NOT NULL DEFAULT ''",
                "reservation_body": "TEXT NOT NULL DEFAULT ''",
            },
            "units": {
                "asset_number": "TEXT NOT NULL DEFAULT ''", "source_status": "TEXT NOT NULL DEFAULT 'inzetbaar'",
                "checked_on": "TEXT", "note": "TEXT NOT NULL DEFAULT ''",
            },
            "unit_software": {
                "license_known": "INTEGER NOT NULL DEFAULT 1",
            },
        }
        for table, columns in additions.items():
            present = {row["name"] for row in db.execute(f"PRAGMA table_info({table})")}
            for column, definition in columns.items():
                if column not in present:
                    db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
        if demo_stock:
            for index, (pid, name, category, description, image, tablet_mode) in enumerate(CATALOG):
                db.execute(
                    "INSERT OR IGNORE INTO products(id,name,category,description,image,tablet_mode,sort_order) VALUES(?,?,?,?,?,?,?)",
                    (pid, name, category, description, image, tablet_mode, index * 10),
                )
        # Alle voorraad is expliciet DEMO. Deze aantallen zijn geen echte iXperium-inventaris.
        if demo_stock and db.execute("SELECT COUNT(*) FROM units").fetchone()[0] == 0:
            for pid, count in [(row[0], 1) for row in CATALOG if row[0] != "ix-ipad"]:
                for n in range(1, count + 1):
                    db.execute("INSERT INTO units(product_id,code) VALUES(?,?)", (pid, f"DEMO-{pid[3:].upper()}-{n:02}"))
            for code, compatible in [
                ("DEMO-TABLET-01", ["ix-smartclips", "ix-blazepods"]),
                ("DEMO-TABLET-02", ["ix-icaros-cloud", "ix-blazepods"]),
                ("DEMO-TABLET-03", ["ix-smartclips", "ix-icaros-cloud", "ix-blazepods"]),
            ]:
                db.execute(
                    "INSERT INTO units(product_id,code,compatible_json) VALUES('ix-ipad',?,?)",
                    (code, json.dumps(compatible)),
                )
        if not demo_stock:
            # Old trial databases may still contain invented units. Never offer them as stock.
            db.execute("UPDATE units SET active=0,source_status='afgevoerd' WHERE code LIKE 'DEMO-%'")
            if not db.execute("SELECT 1 FROM sync_runs WHERE state='success' LIMIT 1").fetchone():
                db.execute("UPDATE products SET inventory_checked=0")


def parse_local(value: str) -> int:
    try:
        naive = datetime.fromisoformat(value)
        if naive.tzinfo is not None:
            raise ValueError
        return int(naive.replace(tzinfo=TZ).timestamp())
    except (ValueError, TypeError):
        raise ApiError("Kies een geldig datum- en tijdstip.") from None


def local_iso(ts: int) -> str:
    return datetime.fromtimestamp(ts, TZ).strftime("%Y-%m-%dT%H:%M")


def public_products(db: sqlite3.Connection) -> list[dict]:
    rows = db.execute("SELECT * FROM products WHERE active=1 AND catalog_visible=1 ORDER BY sort_order,name").fetchall()
    result = []
    today = datetime.now(TZ).date().isoformat()
    for row in rows:
        product = dict(row)
        if product["kind"] == "software":
            device = db.execute("SELECT inventory_checked FROM products WHERE id=?", (product["device_product_id"],)).fetchone()
            device_name = db.execute("SELECT name FROM products WHERE id=?", (product["device_product_id"],)).fetchone()
            product["device_name"] = device_name[0] if device_name else "passend apparaat"
            if not product["inventory_checked"] or not device or not device["inventory_checked"]:
                product["total"] = None
            else:
                product["total"] = db.execute("""SELECT COUNT(*) FROM units u
                    JOIN unit_software s ON s.unit_id=u.id AND s.software_id=?
                    WHERE u.product_id=? AND u.active=1 AND u.source_status='inzetbaar'
                    AND s.installed=1 AND s.licensed=1
                    AND (s.expires_on IS NULL OR s.expires_on>=?)""",
                    (product["id"], product["device_product_id"], today)).fetchone()[0]
        else:
            product["total"] = (db.execute("""SELECT COUNT(*) FROM units
                WHERE product_id=? AND active=1 AND source_status='inzetbaar'""",
                (product["id"],)).fetchone()[0] if product["inventory_checked"] else None)
        result.append(product)
    return result


def mirror_catalog(db: sqlite3.Connection) -> list[dict]:
    products = []
    for p in public_products(db):
        if not p["catalog_visible"]:
            continue
        products.append({
            "id": p["id"], "naam": p["name"], "categorie_id": p["category_id"],
            "categorie_naam": p["category"], "uitgelicht": bool(p["featured"]),
            "one_liner": p["one_liner"], "beschrijving": p["description"],
            "toepassing_onderwijs": p["education"],
            "afbeelding": f"{PUBLIC_BASE}/assets/{p['image']}" if p["image"] else "",
            "youtube_url": p["youtube_url"], "status": p["catalog_status"],
            "sorteervolgorde": p["sort_order"],
            "reserveren": {"ontvanger": p["reservation_email"], "onderwerp": p["reservation_subject"],
                           "standaard_body": p["reservation_body"]} if p["reservation_email"] else None,
        })
    return products


def sync_local_workbook(path: Path = WORKBOOK) -> dict:
    """Apply only a fully valid workbook; preserve the previous snapshot on errors."""
    fingerprint = file_digest(path)
    try:
        snapshot = parse_workbook(path, path.parent / "afbeeldingen")
        with LOCK, db_connect() as db:
            db.execute("BEGIN IMMEDIATE")
            result = apply_snapshot(db, snapshot, path.parent / "afbeeldingen", WEB / "assets")
            record_run(db, fingerprint, "success", result)
            db.execute("COMMIT")
        return result
    except WorkbookError as error:
        with LOCK, db_connect() as db:
            record_run(db, fingerprint, "error", error.errors)
        raise


def free_units(db: sqlite3.Connection, product_id: str, start: int, end: int) -> list[dict]:
    now = int(time.time())
    rows = db.execute(
        """SELECT u.* FROM units u JOIN products p ON p.id=u.product_id
        WHERE u.product_id=? AND u.active=1 AND u.source_status='inzetbaar' AND p.inventory_checked=1
        AND NOT EXISTS (
          SELECT 1 FROM allocations a JOIN requests r ON r.id=a.request_id
          WHERE a.unit_id=u.id AND a.active=1 AND a.start_ts<?
          AND (CASE WHEN r.status='issued' AND a.end_ts<? THEN 4102444800 ELSE a.end_ts END)>?
        ) ORDER BY u.code""",
        (product_id, end, now, start),
    ).fetchall()
    return [dict(row) for row in rows]


def assign_units(db: sqlite3.Connection, items: list[dict], start: int, end: int) -> list[int] | None:
    product_map = {row["id"]: dict(row) for row in db.execute("SELECT * FROM products WHERE active=1")}
    selected: list[int] = []
    needs: list[tuple[str, str | None, str | None]] = []
    used: set[int] = set()
    for item in items:
        pid = item["product_id"]
        qty = item["quantity"]
        product = product_map.get(pid)
        if product is None:
            return None
        if product["kind"] == "software":
            device = product_map.get(product["device_product_id"])
            if not product["inventory_checked"] or not device or not device["inventory_checked"]:
                return None
            needs.extend([(product["device_product_id"], pid, None)] * qty)
            continue
        if pid == "ix-ipad":
            needs.extend([("ix-ipad", None, None)] * qty)
            continue
        candidates = [unit for unit in free_units(db, pid, start, end) if unit["id"] not in used]
        if len(candidates) < qty:
            return None
        chosen = candidates[:qty]
        selected.extend(unit["id"] for unit in chosen)
        used.update(unit["id"] for unit in chosen)
        if product["tablet_mode"] == "required" or (product["tablet_mode"] == "optional" and item["tablet"]):
            software_id = product["required_software_id"]
            if software_id and not product_map[software_id]["inventory_checked"]:
                return None
            needs.extend([("ix-ipad", software_id or None, None if software_id else pid)] * qty)
    valid_until = datetime.fromtimestamp(end, TZ).date().isoformat()
    compatible_tablets = {(row["unit_id"], row["product_id"]) for row in db.execute(
        """SELECT unit_id,product_id FROM tablet_compatibility
           WHERE app_ok=1 AND license_ok=1 AND (expires_on IS NULL OR expires_on>=?)""", (valid_until,))}
    compatible_software = {(row["unit_id"], row["software_id"]) for row in db.execute(
        """SELECT unit_id,software_id FROM unit_software WHERE installed=1 AND licensed=1
           AND (expires_on IS NULL OR expires_on>=?)""", (valid_until,))}
    candidates = []
    for device_pid, software_id, legacy_product_id in needs:
        devices = free_units(db, device_pid, start, end)
        matches = [unit["id"] for unit in devices if
                   (software_id is None or (unit["id"], software_id) in compatible_software) and
                   (legacy_product_id is None or (unit["id"], legacy_product_id) in compatible_tablets or
                    (not compatible_tablets and legacy_product_id in json.loads(unit["compatible_json"])))]
        candidates.append(matches)
    order = sorted(range(len(needs)), key=lambda n: len(candidates[n]))
    chosen_devices: list[int] = []

    def match(index: int) -> bool:
        if index == len(order):
            return True
        for unit_id in candidates[order[index]]:
            if unit_id not in used:
                used.add(unit_id)
                chosen_devices.append(unit_id)
                if match(index + 1):
                    return True
                chosen_devices.pop()
                used.remove(unit_id)
        return False

    return selected + chosen_devices if match(0) else None


def available_count(db: sqlite3.Connection, product: dict, start: int, end: int) -> int:
    if product["kind"] == "software":
        upper = len(free_units(db, product["device_product_id"], start, end))
    else:
        upper = len(free_units(db, product["id"], start, end))
    for quantity in range(upper, 0, -1):
        if assign_units(db, [{"product_id": product["id"], "quantity": quantity, "tablet": False}], start, end) is not None:
            return quantity
    return 0


def validate_items(db: sqlite3.Connection, raw: object) -> list[dict]:
    if not isinstance(raw, list) or not raw or len(raw) > 20:
        raise ApiError("Kies minimaal één materiaal.")
    products = {row["id"]: row for row in db.execute("SELECT id,tablet_mode FROM products WHERE active=1 AND catalog_visible=1")}
    seen: set[str] = set()
    result = []
    for item in raw:
        if not isinstance(item, dict):
            raise ApiError("De gekozen materialen zijn niet geldig.")
        pid = item.get("product_id")
        qty = item.get("quantity")
        if pid not in products or pid in seen or type(qty) is not int or not 1 <= qty <= 20:
            raise ApiError("Controleer de gekozen materialen en aantallen.")
        seen.add(pid)
        result.append({"product_id": pid, "quantity": qty, "tablet": bool(item.get("tablet")) if products[pid]["tablet_mode"] == "optional" else False})
    return result


def request_view(db: sqlite3.Connection, row: sqlite3.Row, private: bool = False) -> dict:
    items = json.loads(row["items_json"])
    names = {product["id"]: product["name"] for product in db.execute("SELECT id,name FROM products")}
    assigned = db.execute(
        """SELECT u.code,p.name FROM allocations a JOIN units u ON u.id=a.unit_id
           JOIN products p ON p.id=u.product_id WHERE a.request_id=? AND a.active=1 ORDER BY p.name,u.code""",
        (row["id"],),
    ).fetchall()
    result = {
        "id": row["id"], "status": row["status"], "name": row["name"],
        "start": local_iso(row["start_ts"]), "end": local_iso(row["end_ts"]),
        "items": [{**item, "name": names.get(item["product_id"], item["product_id"])} for item in items],
        "units": [dict(unit) for unit in assigned],
        "created": local_iso(row["created_ts"]),
        "overdue": row["status"] == "issued" and row["end_ts"] < int(time.time()),
    }
    if private:
        result["email"] = row["email"]
    return result


def outbox(db: sqlite3.Connection, recipient: str, subject: str, body: str, link: str = "") -> None:
    db.execute(
        "INSERT INTO outbox(recipient,subject,body,link,created_ts) VALUES(?,?,?,?,?)",
        (recipient, subject, body, link, int(time.time())),
    )


def event(db: sqlite3.Connection, request_id: str, actor: str, action: str) -> None:
    db.execute(
        "INSERT INTO events(request_id,actor,action,created_ts) VALUES(?,?,?,?)",
        (request_id, actor, action, int(time.time())),
    )


def allocate(db: sqlite3.Connection, request_id: str, items: list[dict], start: int, end: int) -> bool:
    unit_ids = assign_units(db, items, start, end)
    if unit_ids is None:
        return False
    db.executemany(
        "INSERT INTO allocations(request_id,unit_id,start_ts,end_ts) VALUES(?,?,?,?)",
        [(request_id, unit_id, start, end) for unit_id in unit_ids],
    )
    return True


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB), **kwargs)

    def log_message(self, fmt: str, *args) -> None:
        message = fmt % args
        message = re.sub(r"(GET /[^?\s\"]+)\?[^\s\"]+", r"\1?[afgeschermd]", message)
        print("[%s] %s" % (self.log_date_time_string(), message), flush=True)

    def send_json(self, data: object, status: int = 200, cookie: str = "") -> None:
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        if urlparse(self.path).path == "/api/catalog":
            self.send_header("Access-Control-Allow-Origin", "*")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(payload)

    def body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length < 1 or length > 100_000:
            raise ApiError("Het verzoek is te groot of leeg.")
        try:
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError
            return data
        except (ValueError, UnicodeError):
            raise ApiError("Ongeldige gegevens ontvangen.") from None

    def staff_email(self, db: sqlite3.Connection) -> str:
        cookies = self.headers.get("Cookie", "").split(";")
        value = next((part.strip()[8:] for part in cookies if part.strip().startswith("ixstaff=")), "")
        if not value:
            raise ApiError("Log eerst in als medewerker.", 401)
        row = db.execute("SELECT email FROM sessions WHERE token_hash=? AND expires_ts>?", (digest(value), int(time.time()))).fetchone()
        if row is None:
            raise ApiError("De medewerkersessie is verlopen.", 401)
        return row["email"]

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if not parsed.path.startswith("/api/"):
            if parsed.path in ("/", "/beheer"):
                self.path = "/index.html"
            return super().do_GET()
        try:
            with db_connect() as db:
                query = parse_qs(parsed.query)
                if parsed.path == "/api/bootstrap":
                    self.send_json({"products": public_products(db), "demo": True, "staff_email": STAFF_EMAIL})
                elif parsed.path == "/api/catalog":
                    self.send_json({"products": mirror_catalog(db)})
                elif parsed.path == "/api/availability":
                    start = parse_local(query.get("start", [""])[0])
                    end = parse_local(query.get("end", [""])[0])
                    if end <= start:
                        raise ApiError("Het inlevermoment moet na het ophaalmoment liggen.")
                    availability = {}
                    for product in public_products(db):
                        pid = product["id"]
                        if product["total"] is None:
                            availability[pid] = {"free": None, "total": None}
                            continue
                        availability[pid] = {"free": available_count(db, product, start, end),
                                             "total": product["total"]}
                    self.send_json({"availability": availability})
                elif parsed.path == "/api/calendar":
                    pid = query.get("product", [""])[0]
                    if not db.execute("SELECT 1 FROM products WHERE id=? AND active=1 AND catalog_visible=1", (pid,)).fetchone():
                        raise ApiError("Product niet gevonden.", 404)
                    try:
                        first = datetime.fromisoformat(query.get("from", [""])[0]).date()
                    except ValueError:
                        raise ApiError("Kies een geldige startdatum.") from None
                    days = []
                    product = next(p for p in public_products(db) if p["id"] == pid)
                    for offset in range(14):
                        day = first + timedelta(days=offset)
                        start = parse_local(f"{day.isoformat()}T10:00")
                        end = parse_local(f"{(day + timedelta(days=1)).isoformat()}T10:00")
                        days.append({"date": day.isoformat(), "free": available_count(db, product, start, end)
                                     if product["total"] is not None else None})
                    self.send_json({"days": days})
                elif parsed.path == "/api/request":
                    value = query.get("token", [""])[0]
                    row = db.execute("SELECT * FROM requests WHERE status_hash=?", (digest(value),)).fetchone()
                    if row is None:
                        raise ApiError("Deze aanvraaglink is niet geldig.", 404)
                    self.send_json({"request": request_view(db, row)})
                elif parsed.path == "/api/outbox":
                    rows = db.execute("SELECT * FROM outbox ORDER BY id DESC LIMIT 30").fetchall()
                    self.send_json({"messages": [dict(row) for row in rows]})
                elif parsed.path == "/api/staff/requests":
                    self.staff_email(db)
                    rows = db.execute("SELECT * FROM requests WHERE status NOT IN ('unverified','unavailable') ORDER BY created_ts DESC").fetchall()
                    self.send_json({"requests": [request_view(db, row, True) for row in rows]})
                elif parsed.path == "/api/staff/inventory":
                    self.staff_email(db)
                    latest = db.execute("SELECT * FROM sync_runs ORDER BY id DESC LIMIT 1").fetchone()
                    has_real_sync = db.execute("SELECT 1 FROM sync_runs WHERE state='success' LIMIT 1").fetchone()
                    rows = db.execute("SELECT * FROM units WHERE code NOT LIKE 'DEMO-%' ORDER BY product_id,code" if has_real_sync else
                                      "SELECT * FROM units ORDER BY product_id,code").fetchall()
                    self.send_json({"products": [dict(row) for row in db.execute("SELECT * FROM products ORDER BY sort_order,name")],
                                    "units": [dict(row) for row in rows], "sync": dict(latest) if latest else None})
                else:
                    raise ApiError("Onbekend adres.", 404)
        except ApiError as error:
            self.send_json({"error": str(error)}, error.status)
        except Exception as error:
            print("API GET fout:", repr(error), flush=True)
            self.send_json({"error": "Er ging iets mis. Probeer het opnieuw."}, 500)

    def do_POST(self) -> None:
        try:
            data = self.body()
            if urlparse(self.path).path == "/api/staff/sync-now":
                with db_connect() as db:
                    self.staff_email(db)
                try:
                    result = sync_local_workbook()
                except WorkbookError as error:
                    raise ApiError("Excel is niet gepubliceerd: " + "; ".join(error.errors[:3])) from error
                self.send_json({"result": result})
                return
            with LOCK, db_connect() as db:
                db.execute("BEGIN IMMEDIATE")
                result, cookie = self.post_api(db, urlparse(self.path).path, data)
                db.execute("COMMIT")
            self.send_json(result, cookie=cookie)
        except ApiError as error:
            self.send_json({"error": str(error)}, error.status)
        except Exception as error:
            print("API POST fout:", repr(error), flush=True)
            self.send_json({"error": "Er ging iets mis. Probeer het opnieuw."}, 500)

    def post_api(self, db: sqlite3.Connection, path: str, data: dict) -> tuple[dict, str]:
        now = int(time.time())
        base = f"http://127.0.0.1:{PORT}"
        if path in ("/api/staff/product", "/api/staff/unit"):
            self.staff_email(db)
            raise ApiError("Bewerk producten en exemplaren in het Excel-bronbestand.", 409)
        if path == "/api/check":
            start, end = parse_local(data.get("start")), parse_local(data.get("end"))
            if start < now - 60 or end <= start:
                raise ApiError("Kies een toekomstig ophaalmoment en een later inlevermoment.")
            items = validate_items(db, data.get("items"))
            return {"available": assign_units(db, items, start, end) is not None}, ""
        if path == "/api/request":
            name = str(data.get("name", "")).strip()
            email = str(data.get("email", "")).strip().lower()
            if not 2 <= len(name) <= 120 or "@" not in email or email.rsplit("@", 1)[1] not in HAN_DOMAINS:
                raise ApiError("Vul je naam en een geldig HAN-e-mailadres in.")
            start, end = parse_local(data.get("start")), parse_local(data.get("end"))
            if start < now - 60 or end <= start:
                raise ApiError("Kies een toekomstig ophaalmoment en een later inlevermoment.")
            items = validate_items(db, data.get("items"))
            rid, verify = secrets.token_hex(6).upper(), token()
            db.execute(
                """INSERT INTO requests(id,name,email,start_ts,end_ts,items_json,status,verify_hash,verify_expires,status_hash,created_ts,updated_ts)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
                (rid, name, email, start, end, json.dumps(items), "unverified", digest(verify), now + 86400, digest(token()), now, now),
            )
            link = f"{base}/?verify={verify}"
            outbox(db, email, f"Bevestig aanvraag {rid}", "Open deze link om je e-mailadres te bevestigen. Pas daarna wordt de voorraad gecontroleerd en voorlopig vastgehouden.", link)
            event(db, rid, email, "aangevraagd")
            return {"id": rid, "message": "Open het testpostvak en bevestig je e-mailadres."}, ""
        if path == "/api/verify":
            row = db.execute("SELECT * FROM requests WHERE verify_hash=?", (digest(str(data.get("token", ""))),)).fetchone()
            if row is None or row["status"] != "unverified" or row["verify_expires"] < now:
                raise ApiError("De bevestigingslink is ongeldig of verlopen.")
            items = json.loads(row["items_json"])
            success = allocate(db, row["id"], items, row["start_ts"], row["end_ts"])
            state = "pending" if success else "unavailable"
            status_token = token()
            db.execute("UPDATE requests SET status=?,status_hash=?,updated_ts=? WHERE id=?", (state, digest(status_token), now, row["id"]))
            status_link = f"{base}/?request={status_token}"
            if success:
                outbox(db, row["email"], f"Aanvraag {row['id']} ontvangen", "Je aanvraag is in behandeling. Dit is nog geen goedgekeurde reservering.", status_link)
                outbox(db, STAFF_EMAIL, f"Nieuwe aanvraag {row['id']}", "Er staat een aanvraag klaar voor beoordeling.", f"{base}/beheer")
            else:
                outbox(db, row["email"], f"Aanvraag {row['id']} niet beschikbaar", "De voorraad is intussen veranderd. Kies een andere periode en dien opnieuw in.", status_link)
            event(db, row["id"], row["email"], "e-mailadres bevestigd" if success else "niet beschikbaar")
            return {"id": row["id"], "status": state, "message": "Aanvraag in behandeling." if success else "De combinatie is niet meer vrij. Kies een andere periode."}, ""
        if path == "/api/request/action":
            row = db.execute("SELECT * FROM requests WHERE status_hash=?", (digest(str(data.get("token", ""))),)).fetchone()
            if row is None:
                raise ApiError("Deze aanvraaglink is niet geldig.", 404)
            action = data.get("action")
            if action == "cancel" and row["status"] in ("pending", "proposed", "confirmed"):
                state = "cancelled"
                db.execute("UPDATE allocations SET active=0 WHERE request_id=?", (row["id"],))
            elif action == "accept" and row["status"] == "proposed":
                state = "confirmed"
            elif action == "decline" and row["status"] == "proposed":
                state = "pending"
                db.execute("UPDATE allocations SET active=0 WHERE request_id=?", (row["id"],))
            else:
                raise ApiError("Deze actie past niet bij de huidige status.")
            db.execute("UPDATE requests SET status=?,updated_ts=? WHERE id=?", (state, now, row["id"]))
            event(db, row["id"], row["email"], action)
            outbox(db, STAFF_EMAIL, f"Aanvraag {row['id']}: {state}", "De aanvrager heeft gereageerd.", f"{base}/beheer")
            return {"status": state}, ""
        if path == "/api/staff/code":
            email = str(data.get("email", "")).strip().lower()
            if email != STAFF_EMAIL:
                raise ApiError("Dit adres heeft geen toegang tot de testomgeving.", 403)
            code = f"{secrets.randbelow(1_000_000):06d}"
            db.execute("INSERT OR REPLACE INTO staff_codes(email,code_hash,expires_ts) VALUES(?,?,?)", (email, digest(code), now + 600))
            outbox(db, email, "Inlogcode iXperium test", f"Je tijdelijke code is: {code}")
            return {"message": "De code staat in het testpostvak."}, ""
        if path == "/api/staff/login":
            email = str(data.get("email", "")).strip().lower()
            code = str(data.get("code", "")).strip()
            row = db.execute("SELECT * FROM staff_codes WHERE email=?", (email,)).fetchone()
            if row is None or row["expires_ts"] < now or not secrets.compare_digest(row["code_hash"], digest(code)):
                raise ApiError("De code is ongeldig of verlopen.", 401)
            session = token()
            db.execute("DELETE FROM staff_codes WHERE email=?", (email,))
            db.execute("INSERT INTO sessions(token_hash,email,expires_ts) VALUES(?,?,?)", (digest(session), email, now + 28800))
            return {"email": email}, f"ixstaff={session}; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800"
        if path == "/api/staff/request-action":
            actor = self.staff_email(db)
            rid = str(data.get("id", ""))
            row = db.execute("SELECT * FROM requests WHERE id=?", (rid,)).fetchone()
            if row is None:
                raise ApiError("Aanvraag niet gevonden.", 404)
            action = data.get("action")
            allowed = {"approve": ("pending",), "reject": ("pending", "proposed", "confirmed"), "propose": ("pending",), "issue": ("confirmed",), "return": ("issued",)}
            if action not in allowed or row["status"] not in allowed[action]:
                raise ApiError("Deze actie past niet bij de huidige status.")
            state = {"approve": "confirmed", "reject": "rejected", "propose": "proposed", "issue": "issued", "return": "returned"}[action]
            if action == "propose":
                start, end = parse_local(data.get("start")), parse_local(data.get("end"))
                if start < now - 60 or end <= start:
                    raise ApiError("Kies een geldige nieuwe periode.")
                db.execute("UPDATE allocations SET active=0 WHERE request_id=?", (rid,))
                if not allocate(db, rid, json.loads(row["items_json"]), start, end):
                    raise ApiError("De voorgestelde periode is niet volledig beschikbaar.")
                db.execute("UPDATE requests SET start_ts=?,end_ts=? WHERE id=?", (start, end, rid))
            if action in ("reject", "return"):
                db.execute("UPDATE allocations SET active=0 WHERE request_id=?", (rid,))
            db.execute("UPDATE requests SET status=?,updated_ts=? WHERE id=?", (state, now, rid))
            event(db, rid, actor, action)
            if action in ("approve", "reject", "propose"):
                outbox(db, row["email"], f"Aanvraag {rid}: {state}", "Bekijk je aanvraag en de nieuwe status via de persoonlijke link uit je eerdere e-mail.")
            return {"status": state}, ""
        if path == "/api/staff/product":
            self.staff_email(db)
            pid = str(data.get("id", "")).strip().lower()
            name = str(data.get("name", "")).strip()
            category = str(data.get("category", "")).strip()
            description = str(data.get("description", "")).strip()
            mode = str(data.get("tablet_mode", "none"))
            if not pid.startswith("ix-") or not all(ch.isalnum() or ch == "-" for ch in pid) or not name or not category or not description or mode not in ("none", "required", "optional"):
                raise ApiError("Vul ID, naam, categorie en beschrijving correct in.")
            active = 1 if data.get("active") else 0
            existing = db.execute("SELECT id FROM products WHERE id=?", (pid,)).fetchone()
            if existing:
                db.execute("UPDATE products SET name=?,category=?,description=?,tablet_mode=?,active=? WHERE id=?", (name, category, description, mode, active, pid))
            else:
                db.execute("INSERT INTO products(id,name,category,description,tablet_mode,active) VALUES(?,?,?,?,?,?)", (pid, name, category, description, mode, active))
            return {"id": pid}, ""
        if path == "/api/staff/unit":
            self.staff_email(db)
            code = str(data.get("code", "")).strip().upper()
            pid = str(data.get("product_id", ""))
            compatible = data.get("compatible", [])
            if not code or len(code) > 60 or not db.execute("SELECT 1 FROM products WHERE id=?", (pid,)).fetchone():
                raise ApiError("Kies een product en geef het exemplaar een uniek nummer.")
            if not isinstance(compatible, list) or any(not isinstance(value, str) for value in compatible):
                raise ApiError("Ongeldige tabletinstellingen.")
            if pid != "ix-ipad":
                compatible = []
            try:
                db.execute("INSERT INTO units(product_id,code,compatible_json) VALUES(?,?,?)", (pid, code, json.dumps(compatible)))
            except sqlite3.IntegrityError:
                raise ApiError("Dit exemplaarnummer bestaat al.") from None
            return {"code": code}, ""
        if path == "/api/staff/unit-status":
            self.staff_email(db)
            unit_id = data.get("id")
            active = 1 if data.get("active") else 0
            if type(unit_id) is not int:
                raise ApiError("Ongeldig exemplaar.")
            if not active and db.execute("SELECT 1 FROM allocations WHERE unit_id=? AND active=1", (unit_id,)).fetchone():
                raise ApiError("Dit exemplaar is nog gereserveerd of uitgeleend.")
            db.execute("UPDATE units SET active=? WHERE id=?", (active, unit_id))
            return {"active": bool(active)}, ""
        raise ApiError("Onbekende actie.", 404)

def main() -> None:
    global DB_PATH, PORT
    parser = argparse.ArgumentParser(description="Lokale iXperium uitleenproef")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--db", type=Path, default=DB_PATH)
    parser.add_argument("--sync-excel", action="store_true", help="Lees de gecontroleerde lokale Excel-kopie bij het starten")
    args = parser.parse_args()
    PORT, DB_PATH = args.port, args.db.resolve()
    init_db()
    if args.sync_excel or WORKBOOK.exists():
        try:
            print("Excel verwerkt:", sync_local_workbook(), flush=True)
        except WorkbookError as error:
            print("Excel niet verwerkt:", str(error), flush=True)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"iXperium testversie: http://127.0.0.1:{PORT}", flush=True)
    print("Alleen lokaal bereikbaar. Berichten staan in het testpostvak.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
