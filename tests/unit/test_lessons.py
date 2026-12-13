"""Cross-check every guided family without a model or database."""

import itertools
from copy import deepcopy
from math import factorial

import pytest

from core.lessons import DEFAULTS, build_lesson


def test_replay_and_alternate_route_are_independent():
    base = build_lesson("dijkstra")
    changed = deepcopy(base["inputs"])
    changed["edges"][2][2] = 4
    other = build_lesson("dijkstra", changed)
    assert base["steps"][1]["before"]["C"] == 5
    assert base["steps"][1]["paths"]["C"] == ["A", "B", "C"]
    assert base["steps"][1]["costs"]["C"] == 3
    assert base["steps"][-1]["costs"]["E"] == 6
    assert other["steps"][1]["costs"]["C"] == 5
    assert other["steps"][1]["checks"]["C"]["value"] == 6
    assert base["revision"] != other["revision"]
    assert base == build_lesson("dijkstra", base["inputs"])


def test_zero_cost_tie_and_disconnected():
    data = {"nodes": list("ABCD"), "edges": [["A", "B", 0], ["A", "C", 2], ["B", "C", 2]], "start": "A", "end": "D"}
    trace = build_lesson("dijkstra", data)
    assert trace["steps"][-1]["costs"]["D"] is None
    assert trace["steps"][1]["paths"]["C"] == ["A", "C"]
    assert trace["steps"][1]["checks"]["C"]["improved"] is False


@pytest.mark.parametrize(
    "kind,data",
    [
        ("binary", {"values": [2, 1], "target": 1}),
        ("binary", {"values": [True], "target": 0}),
        ("insertion", {"values": []}),
        ("insertion", {"values": list(range(13))}),
        ("dijkstra", {**DEFAULTS["dijkstra"], "edges": [["A", "B", -1]]}),
        ("dijkstra", {**DEFAULTS["dijkstra"], "edges": [["A", "B", 1], ["B", "A", 2]]}),
        ("dijkstra", {**DEFAULTS["dijkstra"], "edges": [["A", "G", 2]]}),
        ("stairs", {"n": 4000}),
        ("factorial", {"n": 1.2}),
        ("missing", {}),
    ],
)
def test_invalid_inputs(kind, data):
    with pytest.raises(ValueError):
        build_lesson(kind, data)


def test_exhaustive_small_search_and_sort():
    for size in range(6):
        for values in itertools.product([-1, 0, 1], repeat=size):
            if size >= 2:
                sort = build_lesson("insertion", {"values": list(values)})
                for s in sort["steps"]:
                    if s["shift"]:
                        assert s["after"].count(None) == 1
                    else:
                        prefix = s["after"][: s["outer"] + 1]
                        assert prefix == sorted(prefix)
                assert sort["steps"][-1]["after"] == sorted(values)
            for target in range(-2, 3):
                search = build_lesson("binary", {"values": sorted(values), "target": target})
                last = search["steps"][-1]
                assert last["found"] == (target in values)
                if last["found"]:
                    assert sorted(values)[last["mid"]] == target
                else:
                    assert last["low"] > last["high"]


def test_stack_and_table():
    for i in range(1, 8):
        assert build_lesson("factorial", {"n": i})["steps"][-1]["value"] == factorial(i)
    assert build_lesson("stairs", {"n": 9})["steps"][-1]["values"] == [1, 1, 2, 3, 5, 8, 13, 21, 34, 55]
