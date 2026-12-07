import os
import unittest
from itertools import combinations
from unittest.mock import AsyncMock, MagicMock

from bson import ObjectId
from pymongo import AsyncMongoClient
from pymongo.errors import AutoReconnect

from core.container_layout import overlaps
from core.container_layout_migration import SavedLayout, _plan_breakpoint, migrate_layouts
from models.container import GRID_COLUMNS, ContainerDB
from test_containers import stored_container


def legacy_container(owner, y, h, *, x=0, w=8):
    document = stored_container().to_mongo()
    document["user_id"] = owner
    document["layout"]["desktop"] = {"x": x, "y": y, "w": w, "h": h}
    return document


class LayoutMigrationPlannerTests(unittest.TestCase):
    def test_fragmented_grid_compacts_only_the_affected_breakpoint(self):
        owner = ObjectId()
        documents = [legacy_container(owner, index * 103, 100) for index in range(29)]
        documents.append(legacy_container(owner, 5_000, 100))
        saved = [SavedLayout.from_document(document) for document in documents]
        moves = _plan_breakpoint(saved, "desktop")
        rectangles = {item.id: item.layout.desktop for item in saved}
        for move in moves:
            self.assertEqual(move.previous, rectangles[move.container_id])
            self.assertLessEqual(move.rectangle.y, move.previous.y)
            rectangles[move.container_id] = move.rectangle
            self.assertFalse(any(overlaps(left, right) for left, right in combinations(rectangles.values(), 2)))
        self.assertEqual(max(rect.y + rect.h for rect in rectangles.values()), 3_000)
        self.assertEqual(rectangles[saved[0].id], saved[0].layout.desktop)


MONGO_PORT = os.getenv("STUDYDESK_INTEGRITY_MONGO_PORT")


@unittest.skipUnless(MONGO_PORT, "Requires disposable MongoDB")
class LayoutMigrationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        port = int(MONGO_PORT)
        self.assertNotIn(port, (27017, 27018), "Use a disposable MongoDB port")
        mongo = AsyncMongoClient("127.0.0.1", port, serverSelectionTimeoutMS=3000, tz_aware=True)
        self.addAsyncCleanup(mongo.close)
        database = mongo[f"studydesk_layout_migration_{ObjectId()}"]
        self.addAsyncCleanup(mongo.drop_database, database.name)
        self.collection = database.containers
        self.owner = ObjectId()

    async def test_dry_run_and_apply_preserve_positions_that_fit_and_other_breakpoints(self):
        kept = legacy_container(self.owner, 400, 900)
        relocated = legacy_container(self.owner, 2_950, 900, x=3, w=5)
        relocated["layout"]["tablet"]["y"] = 13
        relocated["layout"]["mobile"]["y"] = 27
        await self.collection.insert_many([kept, relocated])
        before = await self.collection.find().sort("_id", 1).to_list()

        report = await migrate_layouts(self.collection)
        self.assertEqual(report, {"owners": 1, "containers": 2, "breakpoint_layouts": 1, "moves": 3})
        self.assertEqual(await self.collection.find().sort("_id", 1).to_list(), before)
        self.assertEqual(await migrate_layouts(self.collection, apply=True), report)

        after = await self.collection.find().sort("_id", 1).to_list()
        for old, new in zip(before, after):
            stored = ContainerDB.model_validate(new)
            self.assertGreater(new["updated_at"], old["updated_at"])
            for breakpoint in ("tablet", "mobile"):
                self.assertEqual(old["layout"][breakpoint], new["layout"][breakpoint])
            self.assertEqual(stored.layout.desktop.h, 100)
        self.assertEqual(after[0]["layout"]["desktop"]["y"], 400)
        self.assertEqual(after[1]["layout"]["desktop"], {"x": 3, "y": 0, "w": 5, "h": 100})
        self.assertEqual((await migrate_layouts(self.collection))["moves"], 0)

    async def test_preflight_rejects_another_owners_overlaps_before_any_writes(self):
        other = ObjectId()
        documents = [
            legacy_container(self.owner, 2_950, 900),
            legacy_container(other, 50, 20),
            legacy_container(other, 60, 20),
        ]
        await self.collection.insert_many(documents)
        before = await self.collection.find().sort("_id", 1).to_list()
        with self.assertRaisesRegex(ValueError, "overlapping"):
            await migrate_layouts(self.collection, apply=True)
        self.assertEqual(await self.collection.find().sort("_id", 1).to_list(), before)

    async def test_lost_write_acknowledgment_leaves_layout_resumable(self):
        overflow = legacy_container(self.owner, 3_000, 900)
        await self.collection.insert_one(overflow)

        async def lose_acknowledgment(*args):
            await self.collection.update_one(*args)
            raise AutoReconnect("simulated lost acknowledgment")

        unreliable = MagicMock(wraps=self.collection)
        unreliable.update_one = AsyncMock(side_effect=lose_acknowledgment)
        # Preserve the actual concern so the wrapper cannot hide the write-safety check.
        unreliable.write_concern = self.collection.write_concern
        with self.assertRaises(AutoReconnect):
            await migrate_layouts(unreliable, apply=True)
        partial = await self.collection.find_one({"_id": overflow["_id"]})
        self.assertEqual(partial["layout"]["desktop"], {"x": 0, "y": 3_000, "w": 8, "h": 100})
        self.assertEqual((await migrate_layouts(self.collection, apply=True))["moves"], 1)
        final = ContainerDB.model_validate(await self.collection.find_one({"_id": overflow["_id"]}))
        self.assertEqual(final.layout.desktop.y, 0)
        self.assertEqual(set(final.layout.model_dump()), set(GRID_COLUMNS))
