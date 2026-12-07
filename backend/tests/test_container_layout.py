import unittest
from itertools import combinations

from models.container import GRID_COLUMNS, MAX_CONTAINER_HEIGHT, MAX_CONTAINERS_PER_USER, MAX_GRID_ROWS, ContainerLayout
from core.container_layout import LayoutPlanningError, initial_layout, overlaps, plan_breakpoint
from test_containers import stored_container


def rectangle(y, *, x=0, w=3, h=2):
    return ContainerLayout(x=x, y=y, w=w, h=h)


def table_at(*rectangles):
    stored = {}
    for index, desktop in enumerate(rectangles):
        container = stored_container(layout={
            "desktop": desktop,
            "tablet": rectangle(index * 2),
            "mobile": rectangle(index * 2, w=2),
        })
        stored[container.id] = container
    return stored


class LayoutPlannerTests(unittest.TestCase):
    def assert_reaches_target(self, stored, targets, breakpoint="desktop"):
        moves = plan_breakpoint(breakpoint, stored, targets)
        initial = {key: getattr(value.layout, breakpoint) for key, value in stored.items()}
        current = initial.copy()
        for move in moves:
            step = move.step
            self.assertEqual(step.breakpoint, breakpoint)
            self.assertIn(step.id, targets)
            self.assertEqual(move.previous, current[step.id])
            step.rectangle.validate_at(breakpoint, stored[step.id].view)
            current[step.id] = step.rectangle
            self.assertFalse(any(overlaps(left, right) for left, right in combinations(current.values(), 2)))
        self.assertEqual(current, {**initial, **targets})
        return moves

    def test_direct_swaps_at_every_breakpoint(self):
        stored = table_at(rectangle(0), rectangle(8))
        first, second = stored
        for breakpoint in GRID_COLUMNS:
            with self.subTest(breakpoint=breakpoint):
                moves = self.assert_reaches_target(stored, {
                    first: getattr(stored[second].layout, breakpoint),
                    second: getattr(stored[first].layout, breakpoint),
                }, breakpoint)
                self.assertEqual([move.step.phase for move in moves], ["temporary", "final", "final"])

    def test_long_cycle_keeps_stationary_rectangle_and_gaps(self):
        stored = table_at(rectangle(0), rectangle(8), rectangle(12), rectangle(20))
        first, second, third, stationary = stored
        targets = {first: rectangle(8), second: rectangle(12), third: rectangle(0)}
        moves = self.assert_reaches_target(stored, targets)
        self.assertTrue(any(move.step.phase == "temporary" for move in moves))
        self.assertNotIn(stationary, {move.step.id for move in moves})

    def test_full_height_grid_supports_a_swap_by_temporarily_shrinking_movers(self):
        stored = table_at(*(
            rectangle(index * MAX_CONTAINER_HEIGHT, w=8, h=MAX_CONTAINER_HEIGHT)
            for index in range(MAX_CONTAINERS_PER_USER)
        ))
        first, second, *_ = stored
        moves = self.assert_reaches_target(stored, {
            first: stored[second].layout.desktop, second: stored[first].layout.desktop,
        })
        self.assertTrue(any(move.step.phase == "temporary" and move.step.rectangle.h == 2 for move in moves))

    def test_calendar_cycle_fits_its_four_row_temporary_rectangle_at_every_breakpoint(self):
        stored = {}
        for index in range(MAX_CONTAINERS_PER_USER):
            container = stored_container(view="calendar", layout={
                breakpoint: rectangle(index * MAX_CONTAINER_HEIGHT, w=cols, h=MAX_CONTAINER_HEIGHT)
                for breakpoint, cols in GRID_COLUMNS.items()
            })
            stored[container.id] = container
        first, second, third, *_ = stored
        for breakpoint in GRID_COLUMNS:
            with self.subTest(breakpoint=breakpoint):
                moves = self.assert_reaches_target(stored, {
                    first: getattr(stored[second].layout, breakpoint),
                    second: getattr(stored[third].layout, breakpoint),
                    third: getattr(stored[first].layout, breakpoint),
                }, breakpoint)
                self.assertTrue(any(move.step.phase == "temporary" and move.step.rectangle.h == 4 for move in moves))

    def test_chain_moves_use_final_positions_and_touching_edges_are_allowed(self):
        stored = table_at(rectangle(0), rectangle(2), rectangle(4))
        first, second, stationary = stored
        moves = self.assert_reaches_target(stored, {first: rectangle(2), second: rectangle(6)})
        self.assertEqual([move.step.id for move in moves], [second, first])
        self.assertTrue(all(move.step.phase == "final" for move in moves))
        with self.assertRaises(LayoutPlanningError) as error:
            plan_breakpoint("desktop", stored, {first: stored[stationary].layout.desktop})
        self.assertEqual(error.exception.code, "layout_overlap")

    def test_initial_layout_fills_a_gap_only_if_placement_at_bottom_would_overflow(self):
        stored = table_at(rectangle(MAX_GRID_ROWS - 2, w=8))
        layout = initial_layout(next(iter(stored.values())).view, list(stored.values()))
        self.assertEqual(layout.desktop, rectangle(0))
        self.assertEqual(layout.tablet, rectangle(2))
        self.assertEqual(layout.mobile, rectangle(2, w=2))
