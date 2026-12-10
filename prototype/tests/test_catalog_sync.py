import copy
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server as app
from catalog_sync import WorkbookError, apply_snapshot, parse_workbook


class CatalogSyncTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        app.DB_PATH = self.root / "test.sqlite3"
        app.init_db(demo_stock=True)
        self.source = app.WORKBOOK
        self.images = self.source.parent / "afbeeldingen"
        self.snapshot = parse_workbook(self.source, self.images)

    def tearDown(self):
        self.temp.cleanup()

    def apply(self, snapshot):
        with app.db_connect() as db:
            db.execute("BEGIN IMMEDIATE")
            result = apply_snapshot(db, snapshot, self.images, self.root / "assets")
            db.execute("COMMIT")
        return result

    def test_quest_workbook_has_seven_verified_brillen(self):
        result = self.apply(self.snapshot)
        self.assertEqual(result, {"products": 13, "units": 14, "tablet_links": 0,
                                  "software": 3, "device_software": 10})
        with app.db_connect() as db:
            product = next(p for p in app.public_products(db) if p["id"] == "ix-meta-quest-3")
            self.assertEqual(product["total"], 7)
            start = app.parse_local("2030-10-01T10:00")
            end = app.parse_local("2030-10-02T10:00")
            self.assertEqual(len(app.free_units(db, product["id"], start, end)), 7)

    def test_normal_database_does_not_seed_demo_inventory(self):
        app.DB_PATH = self.root / "normal.sqlite3"
        app.init_db()
        with app.db_connect() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM products").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM units").fetchone()[0], 0)

    def test_missing_image_rejects_workbook_with_cell_reference(self):
        empty_images = self.root / "empty-images"
        empty_images.mkdir()
        with self.assertRaises(WorkbookError) as failure:
            parse_workbook(self.source, empty_images)
        self.assertTrue(any("Producten!H" in issue for issue in failure.exception.errors))

    def test_missing_existing_unit_is_rejected(self):
        first = copy.deepcopy(self.snapshot)
        first["products"]["ix-meta-quest-3"]["inventory_checked"] = True
        first["units"]["IX-QUEST3-01"] = {"code": "IX-QUEST3-01", "product_id": "ix-meta-quest-3",
            "asset_number": "", "source_status": "inzetbaar", "checked_on": "2026-10-07", "note": ""}
        self.apply(first)
        removed = copy.deepcopy(first)
        del removed["units"]["IX-QUEST3-01"]
        with app.db_connect() as db:
            with self.assertRaises(WorkbookError):
                apply_snapshot(db, removed, self.images, self.root / "assets")
            self.assertEqual(db.execute("SELECT source_status FROM units WHERE code='IX-QUEST3-01'").fetchone()[0], "inzetbaar")

    def test_reserved_unit_cannot_be_retired(self):
        snapshot = copy.deepcopy(self.snapshot)
        snapshot["products"]["ix-meta-quest-3"]["inventory_checked"] = True
        snapshot["units"]["IX-QUEST3-01"] = {"code": "IX-QUEST3-01", "product_id": "ix-meta-quest-3",
            "asset_number": "", "source_status": "inzetbaar", "checked_on": "2026-10-07", "note": ""}
        self.apply(snapshot)
        with app.db_connect() as db:
            uid = db.execute("SELECT id FROM units WHERE code='IX-QUEST3-01'").fetchone()[0]
            db.execute("INSERT INTO requests(id,name,email,start_ts,end_ts,items_json,status,verify_hash,verify_expires,status_hash,created_ts,updated_ts) VALUES('TEST','Test','test@han.nl',1,2,'[]','confirmed','v',3,'s',1,1)")
            db.execute("INSERT INTO allocations(request_id,unit_id,start_ts,end_ts) VALUES('TEST',?,?,?)", (uid, 1, 2))
        retired = copy.deepcopy(snapshot)
        retired["units"]["IX-QUEST3-01"]["source_status"] = "afgevoerd"
        with app.db_connect() as db:
            with self.assertRaises(WorkbookError):
                apply_snapshot(db, retired, self.images, self.root / "assets")

    def test_tablet_license_must_cover_requested_period(self):
        snapshot = copy.deepcopy(self.snapshot)
        for pid in ("ix-smartclips", "ix-ipad"):
            snapshot["products"][pid]["inventory_checked"] = True
        for code, pid in (("IX-SMARTCLIPS-01", "ix-smartclips"), ("IX-TAB-01", "ix-ipad")):
            snapshot["units"][code] = {"code": code, "product_id": pid, "asset_number": "",
                "source_status": "inzetbaar", "checked_on": "2026-10-07", "note": ""}
        snapshot["compatibility"][("IX-TAB-01", "ix-smartclips")] = {
            "code": "IX-TAB-01", "product_id": "ix-smartclips", "app_ok": True,
            "license_ok": True, "expires_on": "2030-09-30", "checked_on": "2026-10-07"}
        self.apply(snapshot)
        with app.db_connect() as db:
            start = app.parse_local("2030-10-01T10:00")
            end = app.parse_local("2030-10-02T10:00")
            item = [{"product_id": "ix-smartclips", "quantity": 1, "tablet": False}]
            self.assertIsNone(app.assign_units(db, item, start, end))
            db.execute("UPDATE tablet_compatibility SET expires_on='2030-12-31'")
            self.assertEqual(len(app.assign_units(db, item, start, end)), 2)


if __name__ == "__main__":
    unittest.main()
