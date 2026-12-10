import http.cookiejar
import json
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from urllib.request import HTTPCookieProcessor, Request, build_opener, urlopen

import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server as app


class FlowTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        app.DB_PATH = Path(self.temp.name) / "test.sqlite3"
        app.init_db(demo_stock=True)
        self.server = app.ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
        app.PORT = self.server.server_port
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{app.PORT}"
        self.client = build_opener(HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.temp.cleanup()

    def get(self, path):
        with self.client.open(self.base + path) as response:
            return json.load(response)

    def post(self, path, body):
        request = Request(
            self.base + path,
            data=json.dumps(body).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with self.client.open(request) as response:
            return json.load(response)

    def start_request(self, items, email="student@student.han.nl"):
        return self.post("/api/request", {
            "name": "Test Student", "email": email,
            "start": "2030-10-01T10:00", "end": "2030-10-03T10:00",
            "items": items,
        })["id"]

    def verify_latest(self, request_id):
        messages = self.get("/api/outbox")["messages"]
        link = next(m["link"] for m in messages if m["subject"] == f"Bevestig aanvraag {request_id}")
        token = parse_qs(urlparse(link).query)["verify"][0]
        return self.post("/api/verify", {"token": token})

    def test_full_loan_cycle(self):
        rid = self.start_request([{"product_id": "ix-smartclips", "quantity": 1}])
        self.assertEqual(self.verify_latest(rid)["status"], "pending")
        messages = self.get("/api/outbox")["messages"]
        link = next(m["link"] for m in messages if m["subject"] == f"Aanvraag {rid} ontvangen")
        status_token = parse_qs(urlparse(link).query)["request"][0]
        status = self.get("/api/request?token=" + status_token)["request"]
        self.assertEqual(status["status"], "pending")
        self.assertEqual(len(status["units"]), 2)  # SmartClips + compatibele tablet.

        self.post("/api/staff/code", {"email": app.STAFF_EMAIL})
        code_mail = self.get("/api/outbox")["messages"][0]
        code = code_mail["body"].split(": ")[1]
        self.post("/api/staff/login", {"email": app.STAFF_EMAIL, "code": code})
        for action, expected in [("approve", "confirmed"), ("issue", "issued"), ("return", "returned")]:
            self.assertEqual(self.post("/api/staff/request-action", {"id": rid, "action": action})["status"], expected)
        self.assertEqual(self.get("/api/request?token=" + status_token)["request"]["status"], "returned")

    def test_confirmation_reserves_atomically(self):
        item = [{"product_id": "ix-smartclips", "quantity": 1}]
        first = self.start_request(item)
        second = self.start_request(item, "other@student.han.nl")
        messages = self.get("/api/outbox")["messages"]
        tokens = [parse_qs(urlparse(next(m["link"] for m in messages if m["subject"] == f"Bevestig aanvraag {rid}")).query)["verify"][0] for rid in (first, second)]
        barrier = threading.Barrier(2)

        def confirm(value):
            barrier.wait()
            req = Request(self.base + "/api/verify", data=json.dumps({"token": value}).encode(), headers={"Content-Type": "application/json"}, method="POST")
            with urlopen(req) as response:
                return json.load(response)["status"]

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(confirm, tokens)), ["pending", "unavailable"])
        with app.db_connect() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM allocations WHERE active=1").fetchone()[0], 2)

    def test_proposal_requires_borrower_acceptance(self):
        rid = self.start_request([{"product_id": "ix-blazepods", "quantity": 1, "tablet": True}])
        self.assertEqual(self.verify_latest(rid)["status"], "pending")
        messages = self.get("/api/outbox")["messages"]
        link = next(m["link"] for m in messages if m["subject"] == f"Aanvraag {rid} ontvangen")
        status_token = parse_qs(urlparse(link).query)["request"][0]
        self.post("/api/staff/code", {"email": app.STAFF_EMAIL})
        code = self.get("/api/outbox")["messages"][0]["body"].split(": ")[1]
        self.post("/api/staff/login", {"email": app.STAFF_EMAIL, "code": code})
        result = self.post("/api/staff/request-action", {"id": rid, "action": "propose", "start": "2030-10-04T10:00", "end": "2030-10-06T10:00"})
        self.assertEqual(result["status"], "proposed")
        self.assertEqual(self.get("/api/request?token=" + status_token)["request"]["start"], "2030-10-04T10:00")
        self.assertEqual(self.post("/api/request/action", {"token": status_token, "action": "accept"})["status"], "confirmed")

    def test_tablet_pool_is_shared(self):
        first = self.start_request([
            {"product_id": "ix-smartclips", "quantity": 1},
            {"product_id": "ix-icaros-cloud", "quantity": 1},
            {"product_id": "ix-ipad", "quantity": 1},
        ])
        self.assertEqual(self.verify_latest(first)["status"], "pending")
        with app.db_connect() as db:
            rows = db.execute("""SELECT u.code FROM allocations a JOIN units u ON u.id=a.unit_id
                WHERE a.request_id=? AND u.product_id='ix-ipad' AND a.active=1""", (first,)).fetchall()
            self.assertEqual(len(rows), 3)
            self.assertEqual(len({row["code"] for row in rows}), 3)

    def test_exact_check_includes_required_tablet_and_existing_booking(self):
        period = {"start": "2030-10-01T10:00", "end": "2030-10-03T10:00"}
        item = [{"product_id": "ix-smartclips", "quantity": 1}]
        self.assertTrue(self.post("/api/check", {**period, "items": item})["available"])
        rid = self.start_request(item)
        self.assertEqual(self.verify_latest(rid)["status"], "pending")
        self.assertFalse(self.post("/api/check", {**period, "items": item})["available"])
        with app.db_connect() as db:
            db.execute("UPDATE units SET active=0 WHERE product_id='ix-ipad'")
        later = {"start": "2030-10-05T10:00", "end": "2030-10-06T10:00"}
        self.assertFalse(self.post("/api/check", {**later, "items": item})["available"])


if __name__ == "__main__":
    unittest.main()
