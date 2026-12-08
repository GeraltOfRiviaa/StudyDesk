from dataclasses import dataclass
from itertools import combinations

from models.container import (
    MAX_LAYOUT_EDGE,
    Breakpoint,
    ContainerDB,
    ContainerLayout,
    ContainerLayoutStep,
    LayoutPhase,
)


class LayoutPlanningError(ValueError):
    def __init__(self, code: str, message: str, breakpoint: Breakpoint):
        super().__init__(message)
        self.code = code
        self.breakpoint = breakpoint


@dataclass(frozen=True)
class PlannedMove:
    previous: ContainerLayout
    step: ContainerLayoutStep


def overlaps(left: ContainerLayout, right: ContainerLayout) -> bool:
    # Rectangles use half-open edges, so neighboring containers can touch.
    return (
        left.x < right.x + right.w and right.x < left.x + left.w
        and left.y < right.y + right.h and right.y < left.y + left.h
    )


def _placement_blockers(
    container_id: str, target: ContainerLayout, current: dict[str, ContainerLayout],
) -> list[str]:
    return sorted(
        other_id for other_id, rectangle in current.items()
        if other_id != container_id and overlaps(target, rectangle)
    )


def _first_empty_row(rectangles: list[ContainerLayout]) -> int | None:
    # Reserve full-width row spans so a temporary rectangle can always use x=0.
    y = 0
    for rectangle in sorted(rectangles, key=lambda rectangle: rectangle.y):
        if y < rectangle.y:
            return y
        y = max(y, rectangle.y + rectangle.h)
    return y if y < MAX_LAYOUT_EDGE else None


def plan_breakpoint(
    breakpoint: Breakpoint,
    stored: dict[str, ContainerDB],
    targets: dict[str, ContainerLayout],
) -> list[PlannedMove]:
    current: dict[str, ContainerLayout] = {
        container_id: getattr(container.layout, breakpoint) for container_id, container in stored.items()
    }
    proposed = {**current, **targets}
    for rectangles in (current, proposed):
        if any(overlaps(left, right) for left, right in combinations(rectangles.values(), 2)):
            raise LayoutPlanningError("layout_overlap", "The layout contains overlapping containers.", breakpoint)

    pending = {container_id for container_id, target in targets.items() if target != current[container_id]}
    moves: list[PlannedMove] = []

    def move(container_id: str, rectangle: ContainerLayout, phase: LayoutPhase) -> None:
        if rectangle == current[container_id]:
            return
        if _placement_blockers(container_id, rectangle, current):
            raise LayoutPlanningError("layout_unplaceable", "A planned move is blocked.", breakpoint)
        moves.append(PlannedMove(
            previous=current[container_id],
            step=ContainerLayoutStep(id=container_id, breakpoint=breakpoint, rectangle=rectangle, phase=phase),
        ))
        current[container_id] = rectangle

    while pending:
        for container_id in sorted(pending):
            if not _placement_blockers(container_id, targets[container_id], current):
                break
        else:
            container_id = min(pending)
            target = targets[container_id]
            old = current[container_id]
            move(container_id, ContainerLayout(x=old.x, y=old.y, w=1, h=1), "temporary")

            for blocker in _placement_blockers(container_id, target, current):
                # Final preflight ensures stationary and already finalized rectangles cannot block this target.
                reserved = [target, *(rectangle for key, rectangle in current.items() if key != blocker)]
                # Shrinking the selected container leaves room to stage a blocker even at the row limit.
                y = _first_empty_row(reserved)
                if y is None:
                    raise LayoutPlanningError("layout_unplaceable", "No room to stage a blocked container.", breakpoint)
                temporary = ContainerLayout(x=0, y=y, w=1, h=1)
                phase = "final" if temporary == targets[blocker] else "temporary"
                move(blocker, temporary, phase)
                if phase == "final":
                    pending.remove(blocker)

        move(container_id, targets[container_id], "final")
        pending.remove(container_id)

    return moves
