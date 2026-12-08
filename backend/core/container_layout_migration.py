"""Migrate saved Dashboard layouts from the legacy height limits while the API is offline."""

import argparse
import asyncio
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from itertools import combinations

from bson import ObjectId
from pydantic import Field, ValidationError
from pymongo.errors import PyMongoError

from core.container_layout import overlaps
from core.container_writes import require_acknowledged_writes
from models.container import (
    MAX_CONTAINERS_PER_USER,
    Breakpoint,
    ContainerLayout,
    ContainerView,
    ResponsiveContainerLayout,
)


# This historical utility still targets the CP4 grid and height limits.
LEGACY_COLUMNS: dict[Breakpoint, int] = {"desktop": 8, "tablet": 4, "mobile": 2}
LEGACY_MINIMUMS = {
    ContainerView.table: (3, 3, 2, 2),
    ContainerView.catalog: (2, 2, 2, 2),
    ContainerView.single: (1, 1, 1, 1),
    ContainerView.calendar: (4, 4, 2, 4),
}
CP4_MAX_HEIGHT = 100
CP4_MAX_ROWS = MAX_CONTAINERS_PER_USER * CP4_MAX_HEIGHT


def _validate_legacy(rectangle: ContainerLayout, breakpoint: Breakpoint, view: ContainerView, max_rows: int):
    desktop, tablet, mobile, height = LEGACY_MINIMUMS[view]
    width = {"desktop": desktop, "tablet": tablet, "mobile": mobile}[breakpoint]
    if rectangle.w < width or rectangle.h < height:
        raise ValueError(f"{breakpoint} layout must be at least {width} x {height}")
    if view == ContainerView.single and (rectangle.w > 2 or rectangle.h > 2):
        raise ValueError(f"{breakpoint} single layout cannot exceed 2 x 2")
    if rectangle.x + rectangle.w > LEGACY_COLUMNS[breakpoint] or rectangle.y + rectangle.h > max_rows:
        raise ValueError(f"{breakpoint} layout exceeds its historical bounds")


class LegacyRectangle(ContainerLayout):
    h: int = Field(strict=True, ge=1, le=900)


class LegacyLayout(ResponsiveContainerLayout):
    desktop: LegacyRectangle
    tablet: LegacyRectangle
    mobile: LegacyRectangle


@dataclass(frozen=True)
class SavedLayout:
    id: ObjectId
    owner: ObjectId
    updated_at: datetime
    view: ContainerView
    layout: LegacyLayout

    @classmethod
    def from_document(cls, document: dict):
        id_, owner, updated_at = (document.get(field) for field in ("_id", "user_id", "updated_at"))
        if not isinstance(id_, ObjectId) or not isinstance(owner, ObjectId):
            raise ValueError("A container has an invalid ID or owner.")
        if not isinstance(updated_at, datetime) or updated_at.utcoffset() is None:
            raise ValueError("A container has an invalid update timestamp.")
        view = ContainerView(document.get("view"))
        layout = LegacyLayout.model_validate(document.get("layout"))
        for breakpoint in LEGACY_COLUMNS:
            _validate_legacy(getattr(layout, breakpoint), breakpoint, view, max_rows=27_000)
        return cls(id_, owner, updated_at, view, layout)


@dataclass(frozen=True)
class MigrationMove:
    container_id: ObjectId
    breakpoint: Breakpoint
    previous: ContainerLayout
    rectangle: ContainerLayout


def _first_clear_row(rectangle: ContainerLayout, obstacles) -> int:
    y = 0
    for other in sorted(obstacles, key=lambda other: other.y):
        if other.x >= rectangle.x + rectangle.w or rectangle.x >= other.x + other.w:
            continue
        if y + rectangle.h <= other.y:
            break
        y = max(y, other.y + other.h)
    return y


def _plan_breakpoint(saved: list[SavedLayout], breakpoint: Breakpoint) -> list[MigrationMove]:
    original = {item.id: getattr(item.layout, breakpoint) for item in saved}
    if any(overlaps(left, right) for left, right in combinations(original.values(), 2)):
        raise ValueError(f"A legacy {breakpoint} layout contains overlapping containers.")

    def move(container_id, rectangle):
        previous = current[container_id]
        if previous == rectangle:
            return
        if any(overlaps(rectangle, other) for key, other in current.items() if key != container_id):
            raise ValueError(f"A planned {breakpoint} migration move overlaps another container.")
        moves.append(MigrationMove(container_id, breakpoint, previous, rectangle))
        current[container_id] = rectangle

    # Shrink in place before moving anything. The old footprint contains each new one.
    current: dict[ObjectId, ContainerLayout] = original.copy()
    moves: list[MigrationMove] = []
    for container_id, rectangle in original.items():
        if rectangle.h > CP4_MAX_HEIGHT:
            move(container_id, rectangle.model_copy(update={"h": CP4_MAX_HEIGHT}))

    shrunk, shrink_moves = current.copy(), moves.copy()
    order = sorted(current, key=lambda key: (current[key].y, current[key].x, key))
    for container_id in order:
        rectangle = current[container_id]
        if rectangle.y + rectangle.h <= CP4_MAX_ROWS:
            continue
        y = _first_clear_row(rectangle, (other for key, other in current.items() if key != container_id))
        if y + rectangle.h > CP4_MAX_ROWS:
            # Fragmentation can leave no large gap. Restart from the shrunk layout
            # and move upwards in original row order, so unprocessed tiles stay clear.
            current, moves = shrunk, shrink_moves
            placed = []
            for key in order:
                rectangle = current[key]
                y = _first_clear_row(rectangle, placed)
                target = rectangle.model_copy(update={"y": y})
                move(key, target)
                placed.append(target)
            break
        move(container_id, rectangle.model_copy(update={"y": y}))

    for item in saved:
        _validate_legacy(current[item.id], breakpoint, item.view, max_rows=CP4_MAX_ROWS)
    return moves


async def migrate_layouts(collection, *, apply: bool = False) -> dict[str, int]:
    """Preflight every owner and apply only the movements needed for the new limits."""
    owners: dict[ObjectId, list[SavedLayout]] = defaultdict(list)
    projection = {"user_id": 1, "updated_at": 1, "view": 1, "layout": 1}
    async for document in collection.find({}, projection).sort("_id", 1):
        saved = SavedLayout.from_document(document)
        owners[saved.owner].append(saved)

    plans = {}
    for owner, saved in owners.items():
        if len(saved) > MAX_CONTAINERS_PER_USER:
            raise ValueError("An owner has more than 30 containers.")
        plans[owner] = [move for breakpoint in LEGACY_COLUMNS for move in _plan_breakpoint(saved, breakpoint)]

    if apply:
        require_acknowledged_writes(collection)
        for owner, moves in plans.items():
            timestamps = {item.id: item.updated_at for item in owners[owner]}
            for move in moves:
                field = f"layout.{move.breakpoint}"
                previous = timestamps[move.container_id]
                # Advance the BSON millisecond guard even when several moves run in the same tick.
                updated = max(datetime.now(timezone.utc), previous + timedelta(milliseconds=1))
                updated = updated.replace(microsecond=updated.microsecond // 1000 * 1000)
                previous_rectangle = {f"{field}.{key}": value for key, value in move.previous.model_dump().items()}
                result = await collection.update_one(
                    {"_id": move.container_id, "user_id": owner, "updated_at": previous, **previous_rectangle},
                    {"$set": {field: move.rectangle.model_dump(), "updated_at": updated}},
                )
                if result.matched_count != 1:
                    raise ValueError("A planned container changed during migration.")
                timestamps[move.container_id] = updated

    return {
        "owners": sum(bool(moves) for moves in plans.values()),
        "containers": sum(len({move.container_id for move in moves}) for moves in plans.values()),
        "breakpoint_layouts": sum(len({move.breakpoint for move in moves}) for moves in plans.values()),
        "moves": sum(map(len, plans.values())),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Write the planned moves. Stop API writers first.")
    args = parser.parse_args()

    async def run():
        from database import db

        try:
            return await migrate_layouts(db["containers"], apply=args.apply)
        finally:
            await db.client.close()

    try:
        summary = asyncio.run(run())
    except KeyError:
        parser.exit(1, "Set MONGO_URL for the intended database.\n")
    except ValidationError:
        parser.exit(1, "A stored container has invalid layout data. No moves were applied.\n")
    except ValueError as error:
        parser.exit(1, f"Migration stopped. {error}\n")
    except PyMongoError:
        parser.exit(1, "A database operation failed. Keep the API offline and run the dry-run again.\n")
    print("Applied" if args.apply else "Dry-run", summary)


if __name__ == "__main__":
    main()
