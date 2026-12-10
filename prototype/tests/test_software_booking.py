import copy
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server as app
from catalog_sync import apply_snapshot, parse_workbook


class SoftwareBookingTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        app.DB_PATH = Path(self.temp.name) / "test.sqlite3"
        app.init_db()
        source = app.WORKBOOK
        self.images = source.parent / "afbeeldingen"
        self.snapshot = parse_workbook(source, self.images)

    def apply(self, snapshot):
        with app.db_connect() as db:
            db.execute("BEGIN IMMEDIATE")
            apply_snapshot(db, snapshot, self.images, Path(self.temp.name) / "assets")
            db.execute("COMMIT")

    def test_quest_inventory_has_seven_usable_units(self):
        self.apply(self.snapshot)
        with app.db_connect() as db:
            quest = next(p for p in app.public_products(db) if p["id"] == "ix-meta-quest-3")
            self.assertEqual(quest["total"], 7)
            start = app.parse_local("2030-10-01T10:00")
            end = app.parse_local("2030-10-02T10:00")
            self.assertEqual(app.available_count(db, quest, start, end), 7)

    def test_icaros_requires_licensed_ipad(self):
        snapshot = copy.deepcopy(self.snapshot)
        for pid in ("ix-ipad", "ix-icaros-cloud"):
            snapshot["products"][pid]["inventory_checked"] = True
        snapshot["software"]["ix-app-icaros-cloud"]["inventory_checked"] = True
        snapshot["units"]["TEST-ICAROS-01"] = {
            "code": "TEST-ICAROS-01", "product_id": "ix-icaros-cloud", "asset_number": "",
            "source_status": "inzetbaar", "checked_on": "2026-10-07", "note": "test only"}
        for n in range(1, 5):
            code = f"TEST-IPAD-{n:02}"
            snapshot["units"][code] = {"code": code, "product_id": "ix-ipad", "asset_number": "",
                                       "source_status": "inzetbaar", "checked_on": "2026-10-07", "note": "test only"}
        snapshot["device_software"][("TEST-IPAD-03", "ix-app-icaros-cloud")] = {
            "code": "TEST-IPAD-03", "software_id": "ix-app-icaros-cloud", "installed": True,
            "licensed": True, "expires_on": "2030-12-31", "checked_on": "2026-10-07", "note": "test only"}
        self.apply(snapshot)
        with app.db_connect() as db:
            start = app.parse_local("2030-10-01T10:00")
            end = app.parse_local("2030-10-02T10:00")
            item = [{"product_id": "ix-icaros-cloud", "quantity": 1, "tablet": False}]
            chosen = app.assign_units(db, item, start, end)
            codes = {db.execute("SELECT code FROM units WHERE id=?", (uid,)).fetchone()[0] for uid in chosen}
            self.assertEqual(codes, {"TEST-ICAROS-01", "TEST-IPAD-03"})
            db.execute("UPDATE unit_software SET expires_on='2030-09-30'")
            self.assertIsNone(app.assign_units(db, item, start, end))

    def test_software_uses_only_quest_with_app_and_cannot_double_book(self):
        snapshot = copy.deepcopy(self.snapshot)
        snapshot["software"]["ix-app-test-quest"] = {
            "id": "ix-app-test-quest", "name": "Testapp", "description": "Alleen voor de proef.",
            "device_product_id": "ix-meta-quest-3", "required_by_product_id": "",
            "catalog_visible": True, "content_approved": True, "inventory_checked": True,
            "image": "", "sort_order": 11, "note": ""}
        snapshot["device_software"][("ix-quest3-02", "ix-app-test-quest")] = {
            "code": "ix-quest3-02", "software_id": "ix-app-test-quest", "installed": True,
            "licensed": True, "expires_on": None, "checked_on": "2026-10-07", "note": ""}
        self.apply(snapshot)
        start = app.parse_local("2030-10-01T10:00")
        end = app.parse_local("2030-10-02T10:00")
        item = [{"product_id": "ix-app-test-quest", "quantity": 1, "tablet": False}]
        with app.db_connect() as db:
            software = next(p for p in app.public_products(db) if p["id"] == "ix-app-test-quest")
            self.assertEqual(software["total"], 1)
            self.assertEqual(app.available_count(db, software, start, end), 1)
            db.execute("INSERT INTO requests(id,name,email,start_ts,end_ts,items_json,status,verify_hash,verify_expires,status_hash,created_ts,updated_ts) VALUES('TEST','Test','test@han.nl',?,?, '[]','confirmed','v',?,'s',1,1)", (start, end, end))
            self.assertTrue(app.allocate(db, "TEST", item, start, end))
            self.assertEqual(app.available_count(db, software, start, end), 0)
            self.assertIsNone(app.assign_units(db, item, start, end))


if __name__ == "__main__":
    unittest.main()
