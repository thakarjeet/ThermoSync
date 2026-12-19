import tempfile
import unittest
from pathlib import Path

from backend.src.store import (
    FileStore,
    MemoryStore,
    StoreConflict,
    create_store,
)


class StoreContract:
    def make_store(self):
        raise NotImplementedError

    def test_put_returns_revision_and_checks_expected_revision(self):
        store = self.make_store()
        item = {"pk": "COLLEGE#c1", "sk": "META", "name": "North"}

        created = store.put(item, expected_rev=0)
        changed = store.put({**created, "name": "South"}, expected_rev=created["rev"])

        self.assertEqual(created["rev"], 1)
        self.assertEqual(changed["rev"], 2)
        with self.assertRaises(StoreConflict):
            store.put({**changed, "name": "Stale"}, expected_rev=1)
        self.assertEqual(store.get("COLLEGE#c1", "META")["name"], "South")

    def test_query_and_batch_get_return_only_matching_items(self):
        store = self.make_store()
        store.put({"pk": "BATH#b1", "sk": "DAY#2026-12-17", "slots": []})
        store.put({"pk": "BATH#b1", "sk": "DAY#2026-12-18", "slots": []})
        store.put({"pk": "BATH#b2", "sk": "DAY#2026-12-17", "slots": []})

        queried = store.query("BATH#b1", "DAY#2026-12-17")
        fetched = store.batch_get(
            [
                {"pk": "BATH#b1", "sk": "DAY#2026-12-18"},
                {"pk": "BATH#missing", "sk": "DAY#2026-12-18"},
            ]
        )

        self.assertEqual([item["sk"] for item in queried], ["DAY#2026-12-17"])
        self.assertEqual(len(fetched), 1)
        self.assertEqual(fetched[0]["pk"], "BATH#b1")

    def test_transaction_is_atomic_when_a_revision_conflicts(self):
        store = self.make_store()
        existing = store.put({"pk": "USER#u1", "sk": "PROFILE", "name": "A"})

        with self.assertRaises(StoreConflict):
            store.transact(
                [
                    {
                        "item": {
                            "pk": "COLLEGE#c1",
                            "sk": "META",
                            "name": "College",
                        },
                        "expected_rev": 0,
                    },
                    {
                        "item": {**existing, "name": "Stale"},
                        "expected_rev": 0,
                    },
                ]
            )

        self.assertIsNone(store.get("COLLEGE#c1", "META"))
        self.assertEqual(store.get("USER#u1", "PROFILE")["name"], "A")

    def test_transaction_rejects_duplicate_item_keys(self):
        store = self.make_store()
        item = {"pk": "USER#u1", "sk": "PROFILE"}

        with self.assertRaises(ValueError):
            store.transact([{"item": item}, {"item": item}])


class MemoryStoreTests(StoreContract, unittest.TestCase):
    def make_store(self):
        return MemoryStore()


class FileStoreTests(StoreContract, unittest.TestCase):
    def setUp(self):
        self.temp_directory = tempfile.TemporaryDirectory()
        self.store_path = Path(self.temp_directory.name) / "store.json"

    def tearDown(self):
        self.temp_directory.cleanup()

    def make_store(self):
        return FileStore(self.store_path)

    def test_items_survive_reopening_the_file_store(self):
        FileStore(self.store_path).put(
            {"pk": "ORG#o1", "sk": "ACCOUNT", "email": "warden@example.test"}
        )

        reopened = FileStore(self.store_path)

        self.assertEqual(
            reopened.get("ORG#o1", "ACCOUNT")["email"], "warden@example.test"
        )

    def test_factory_selects_configured_store(self):
        self.assertIsInstance(create_store("memory"), MemoryStore)
        self.assertIsInstance(create_store("file", self.store_path), FileStore)

    def test_factory_rejects_unknown_backends(self):
        with self.assertRaises(ValueError):
            create_store("not-a-store")


if __name__ == "__main__":
    unittest.main()
