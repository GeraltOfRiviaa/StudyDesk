import unittest
from datetime import datetime, timezone
from itertools import product

from bson import BSON, ObjectId
from bson.codec_options import CodecOptions
from pydantic import ValidationError

from models.container import ContainerCreate, ContainerDB, ContainerPublic, ContainerUpdate
from models.types import MAX_TAGS_PER_ITEM


MINIMUMS = {
    "table": ((3, 2), (3, 2), (2, 2)),
    "catalog": ((2, 2), (2, 2), (2, 2)),
    "single": ((1, 1), (1, 1), (1, 1)),
    "calendar": ((4, 4), (4, 4), (2, 4)),
}
COLUMNS = {"desktop": 8, "tablet": 4, "mobile": 2}
TAG_ID = ObjectId("abcdef0123456789abcdef01")
ITEM_ID = ObjectId("abcdef0123456789abcdef02")
NOW = datetime(2030, 6, 1, tzinfo=timezone.utc)


def create_fields(view="table", **overrides):
    layout = {
        breakpoint: {"x": 0, "y": 0, "w": width, "h": height}
        for breakpoint, (width, height) in zip(COLUMNS, MINIMUMS[view])
    }
    return {
        "title": "Study",
        "type": "event" if view == "calendar" else "note",
        "view": view,
        "layout": layout,
        **overrides,
    }


def stored_container(view="table", **overrides):
    create = ContainerCreate(**create_fields(view, **overrides))
    return ContainerDB(
        **create.model_dump(),
        _id=ObjectId(),
        user_id=ObjectId(),
        created_at=NOW,
        updated_at=NOW,
    )


class ContainerConfigurationTests(unittest.TestCase):
    def test_create_defaults_and_required_fields(self):
        fields = create_fields()
        container = ContainerCreate(**fields)
        self.assertEqual(container.filter_tags, [])
        self.assertIsNone(container.filter_match)
        self.assertEqual(container.filter_query, "")
        self.assertEqual((container.sort, container.order), ("updated_at", "desc"))
        self.assertIsNone(container.item_id)

        for name in fields:
            with self.subTest(missing=name), self.assertRaises(ValidationError):
                ContainerCreate.model_validate({key: value for key, value in fields.items() if key != name})

        for name in ("_id", "id", "user_id", "created_at", "updated_at", "extra"):
            with self.subTest(extra=name), self.assertRaises(ValidationError):
                ContainerCreate(**fields, **{name: None})

    def test_item_type_and_view_matrix(self):
        for item_type, view in product(("note", "file", "event", "form"), MINIMUMS):
            with self.subTest(type=item_type, view=view):
                fields = create_fields(view, type=item_type)
                allowed = view in (
                    ("single", "calendar") if item_type == "event" else ("table", "catalog", "single")
                )
                if allowed:
                    self.assertEqual(ContainerCreate(**fields).view, view)
                else:
                    with self.assertRaisesRegex(ValidationError, "does not support"):
                        ContainerCreate(**fields)

        for name, value in (("type", "tag"), ("view", "list")):
            with self.subTest(field=name), self.assertRaises(ValidationError):
                ContainerCreate(**{**create_fields(), name: value})

    def test_title_search_and_sort(self):
        for view in ("table", "catalog"):
            for sort in ("updated_at", "created_at", "title", "tags"):
                with self.subTest(view=view, sort=sort):
                    container = ContainerCreate(
                        **create_fields(view, title="t" * 150, filter_query="q" * 150, sort=sort, order="asc")
                    )
                    self.assertEqual((container.sort, container.order), (sort, "asc"))

        for invalid in (
            {"title": ""}, {"title": "t" * 151}, {"filter_query": "q" * 151},
            {"sort": "description"}, {"order": "ascending"},
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValidationError):
                ContainerCreate(**create_fields(**invalid))

    def test_tag_matches_follow_library_rules(self):
        for view in ("table", "catalog", "calendar"):
            with self.subTest(view=view):
                default = ContainerCreate(**create_fields(view, filter_tags=[str(TAG_ID).upper()]))
                self.assertEqual(default.filter_match, "any")
                self.assertEqual(default.filter_tags, [str(TAG_ID)])
                for match in (None, "none"):
                    self.assertEqual(ContainerCreate(**create_fields(view, filter_match=match)).filter_match, match)
                    with self.assertRaises(ValidationError):
                        ContainerCreate(**create_fields(view, filter_tags=[TAG_ID], filter_match=match))
                for match in ("any", "all", "exact"):
                    self.assertEqual(
                        ContainerCreate(**create_fields(view, filter_tags=[TAG_ID], filter_match=match)).filter_match,
                        match,
                    )
                    with self.assertRaises(ValidationError):
                        ContainerCreate(**create_fields(view, filter_match=match))

    def test_rejects_invalid_duplicate_and_excess_tag_ids(self):
        for tags in (["bad-id"], [TAG_ID, TAG_ID], [TAG_ID, str(TAG_ID).upper()]):
            with self.subTest(tags=tags), self.assertRaises(ValidationError):
                ContainerCreate(**create_fields(filter_tags=tags))

        tags = [ObjectId() for _ in range(MAX_TAGS_PER_ITEM)]
        self.assertEqual(len(ContainerCreate(**create_fields(filter_tags=tags)).filter_tags), MAX_TAGS_PER_ITEM)
        with self.assertRaises(ValidationError):
            ContainerCreate(**create_fields(filter_tags=[*tags, ObjectId()]))

    def test_views_limit_configuration(self):
        for view in ("single", "calendar"):
            for invalid in ({"filter_query": "study"}, {"sort": "title"}, {"order": "asc"}):
                with self.subTest(view=view, invalid=invalid), self.assertRaises(ValidationError):
                    ContainerCreate(**create_fields(view, **invalid))

        for invalid in ({"filter_tags": [TAG_ID]}, {"filter_match": "none"}):
            with self.subTest(invalid=invalid), self.assertRaises(ValidationError):
                ContainerCreate(**create_fields("single", **invalid))

        for view in ("table", "catalog", "calendar"):
            with self.subTest(view=view), self.assertRaisesRegex(ValidationError, "item_id is only available"):
                ContainerCreate(**create_fields(view, item_id=ITEM_ID))

        for item_type in ("note", "file", "event", "form"):
            chosen = ContainerCreate(**create_fields("single", type=item_type, item_id=ITEM_ID))
            self.assertEqual(chosen.item_id, str(ITEM_ID))
        with self.assertRaises(ValidationError):
            ContainerCreate(**create_fields("single", item_id="bad-id"))


class ContainerLayoutTests(unittest.TestCase):
    def test_minimum_and_right_boundary_at_each_breakpoint(self):
        for view, breakpoint in product(MINIMUMS, COLUMNS):
            with self.subTest(view=view, breakpoint=breakpoint):
                fields = create_fields(view)
                rectangle = fields["layout"][breakpoint]
                rectangle["x"] = COLUMNS[breakpoint] - rectangle["w"]
                ContainerCreate(**fields)
                rectangle["x"] += 1
                with self.assertRaisesRegex(ValidationError, "columns"):
                    ContainerCreate(**fields)

    def test_below_minimum_dimensions_at_each_breakpoint(self):
        for view, breakpoint, dimension in product(MINIMUMS, COLUMNS, ("w", "h")):
            with self.subTest(view=view, breakpoint=breakpoint, dimension=dimension):
                fields = create_fields(view)
                fields["layout"][breakpoint][dimension] -= 1
                with self.assertRaises(ValidationError):
                    ContainerCreate(**fields)

    def test_single_maximum_dimensions_at_each_breakpoint(self):
        for breakpoint in COLUMNS:
            fields = create_fields("single")
            rectangle = fields["layout"][breakpoint]
            rectangle.update(w=2, h=2)
            ContainerCreate(**fields)
            for dimension in ("w", "h"):
                with self.subTest(breakpoint=breakpoint, dimension=dimension):
                    rectangle[dimension] = 3
                    with self.assertRaisesRegex(ValidationError, "cannot exceed 2 x 2"):
                        ContainerCreate(**fields)
                    rectangle[dimension] = 2

    def test_vertical_safety_limits(self):
        for (view, height), breakpoint in product(
            (("table", 100), ("catalog", 100), ("calendar", 100), ("single", 2)), COLUMNS,
        ):
            with self.subTest(view=view, breakpoint=breakpoint):
                fields = create_fields(view)
                rectangle = fields["layout"][breakpoint]
                rectangle.update(y=3_000 - height, h=height)
                ContainerCreate(**fields)
                rectangle["y"] += 1
                with self.assertRaisesRegex(ValidationError, "rows"):
                    ContainerCreate(**fields)
                rectangle.update(y=0, h=height + 1)
                with self.assertRaises(ValidationError):
                    ContainerCreate(**fields)

    def test_strict_grid_integers_and_shape(self):
        for field, invalid in product(("x", "y", "w", "h"), (-1, True, 2.0, "2", None)):
            with self.subTest(field=field, invalid=invalid), self.assertRaises(ValidationError):
                fields = create_fields()
                fields["layout"]["desktop"][field] = invalid
                ContainerCreate(**fields)

        for invalid in (
            {},
            {"desktop": None},
            {"desktop": {"x": 0, "y": 0, "w": 3}},
            {"desktop": {"x": 0, "y": 0, "w": 3, "h": 2, "i": "grid-id"}},
            {"phone": {"x": 0, "y": 0, "w": 2, "h": 2}},
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValidationError):
                fields = create_fields()
                if invalid:
                    fields["layout"].update(invalid)
                else:
                    del fields["layout"]["tablet"]
                ContainerCreate(**fields)


class ContainerUpdateTests(unittest.TestCase):
    def test_rejects_empty_patches_immutable_fields_and_unsupported_nulls(self):
        stored = stored_container()
        for name in ("type", "view"):
            with self.subTest(field=name), self.assertRaisesRegex(ValidationError, "frozen"):
                setattr(stored, name, getattr(stored, name))
        with self.assertRaises(ValidationError):
            ContainerUpdate()
        for name in ("type", "view", "id", "_id", "user_id", "created_at", "updated_at", "extra"):
            with self.subTest(extra=name), self.assertRaises(ValidationError):
                ContainerUpdate(**{name: None})
        for name in ("title", "filter_tags", "filter_query", "sort", "order", "layout"):
            with self.subTest(null=name), self.assertRaises(ValidationError):
                ContainerUpdate(**{name: None})
        for layout in ({}, {"mobile": None}, {"mobile": {"y": 9}}, {"phone": {}}):
            with self.subTest(layout=layout), self.assertRaises(ValidationError):
                ContainerUpdate(layout=layout)

    def test_one_breakpoint_replaces_only_its_rectangle(self):
        stored = stored_container(filter_query="biology", sort="title")
        rectangle = {"x": 0, "y": 9, "w": 2, "h": 3}
        updated = ContainerUpdate(layout={"mobile": rectangle}).apply_to(stored)
        self.assertEqual(updated.layout.mobile.model_dump(), rectangle)
        self.assertEqual(updated.layout.desktop, stored.layout.desktop)
        self.assertEqual(updated.layout.tablet, stored.layout.tablet)
        self.assertEqual((updated.filter_query, updated.sort), ("biology", "title"))
        self.assertEqual((updated.id, updated.updated_at), (stored.id, stored.updated_at))
        self.assertEqual(stored.layout.mobile.y, 0)

        invalid = ContainerUpdate(layout={"mobile": {**rectangle, "x": 1}})
        with self.assertRaisesRegex(ValidationError, "columns"):
            invalid.apply_to(stored)

    def test_merged_update_checks_tag_match_and_view(self):
        stored = stored_container(filter_tags=[TAG_ID], filter_match="all")
        with self.assertRaises(ValidationError):
            ContainerUpdate(filter_tags=[]).apply_to(stored)
        unfiltered = ContainerUpdate(filter_tags=[], filter_match=None).apply_to(stored)
        self.assertEqual(unfiltered.filter_tags, [])
        self.assertIsNone(unfiltered.filter_match)
        self.assertEqual(ContainerUpdate(filter_match="none").apply_to(unfiltered).filter_match, "none")
        with self.assertRaises(ValidationError):
            ContainerUpdate(filter_tags=[TAG_ID]).apply_to(unfiltered)
        with self.assertRaises(ValidationError):
            ContainerUpdate(item_id=ITEM_ID).apply_to(stored)
        with self.assertRaises(ValidationError):
            ContainerUpdate(sort="title").apply_to(stored_container("calendar"))

    def test_item_reference_omission_preserves_and_null_clears(self):
        stored = stored_container("single", item_id=ITEM_ID)
        self.assertEqual(ContainerUpdate(title="Review").apply_to(stored).item_id, str(ITEM_ID))
        self.assertIsNone(ContainerUpdate(item_id=None).apply_to(stored).item_id)


class ContainerPersistenceTests(unittest.TestCase):
    def test_document_bson_and_public_response(self):
        for stored in (
            stored_container(filter_tags=[TAG_ID]),
            stored_container("single", item_id=ITEM_ID),
        ):
            with self.subTest(view=stored.view):
                values = stored.model_dump()
                values["created_at"] = "2030-06-01T02:00:00+02:00"
                document = ContainerDB.model_validate(values).to_mongo()
                decoded = BSON.encode(document).decode(CodecOptions(tz_aware=True))
                self.assertEqual(decoded["_id"], ObjectId(stored.id))
                self.assertEqual(decoded["user_id"], ObjectId(stored.user_id))
                self.assertEqual(decoded["filter_tags"], [ObjectId(tag) for tag in stored.filter_tags])
                self.assertEqual(decoded["item_id"], ObjectId(stored.item_id) if stored.item_id else None)
                self.assertEqual(decoded["created_at"], NOW)
                self.assertEqual(decoded["updated_at"], NOW)
                self.assertEqual(ContainerDB.model_validate(decoded), stored)
                for public_input in (decoded, stored):
                    public = ContainerPublic.model_validate(public_input).model_dump(mode="json", by_alias=True)
                    self.assertEqual(public["id"], stored.id)
                    self.assertEqual(public["item_id"], stored.item_id)
                    self.assertEqual(public["filter_tags"], stored.filter_tags)
                    self.assertEqual(public["created_at"], "2030-06-01T00:00:00Z")
                    self.assertNotIn("_id", public)
                    self.assertNotIn("user_id", public)

    def test_rejects_naive_timestamps_and_invalid_document_ids(self):
        stored = stored_container().model_dump()
        for invalid in (
            {"created_at": NOW.replace(tzinfo=None)}, {"updated_at": NOW.replace(tzinfo=None)},
            {"id": "bad-id"}, {"user_id": "bad-id"},
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValidationError):
                ContainerDB.model_validate({**stored, **invalid})
