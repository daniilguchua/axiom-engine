"""Bounded, replayable examples. A step records what the learner can see, including rejected choices."""

import hashlib
import json

VERSION = 1
DEFAULTS = {
    "dijkstra": {
        "nodes": list("ABCDE"),
        "edges": [
            ["A", "B", 2],
            ["A", "C", 5],
            ["B", "C", 1],
            ["B", "D", 4],
            ["C", "D", 2],
            ["C", "E", 6],
            ["D", "E", 1],
        ],
        "start": "A",
        "end": "E",
    },
    "binary": {"values": [1, 10, 27, 36, 38, 54, 79, 87], "target": 37},
    "insertion": {"values": [7, 3, 5, 2, 8, 4]},
    "factorial": {"n": 4},
    "stairs": {"n": 6},
}


def check(condition, message):
    if not condition:
        raise ValueError(message)


def number(value, lower=-999, upper=999):
    check(type(value) is int and lower <= value <= upper, f"Use whole numbers from {lower} to {upper}.")
    return value


def quiz(question, choices, answer, hint, why):
    return dict(
        question=question, choices=list(dict.fromkeys(map(str, choices))), answer=str(answer), hint=hint, why=why
    )


def edge(a, b):
    return "".join(sorted([a, b]))


def path_cost(path, weights):
    return " + ".join(str(weights[edge(a, b)]) for a, b in zip(path, path[1:], strict=False)) or "0"


def dijkstra(data):
    nodes, edges, start, end = (data.get(k) for k in ("nodes", "edges", "start", "end"))
    check(
        isinstance(nodes, list)
        and 2 <= len(nodes) <= 15
        and all(isinstance(n, str) and len(n) == 1 and n in "ABCDEFGHIJKLMNO" for n in nodes),
        "Use between two and fifteen vertices named A through O.",
    )
    check(
        len(nodes) == len(set(nodes)) and start in nodes and end in nodes and start != end,
        "Choose distinct vertices and two different endpoints.",
    )
    check(isinstance(edges, list) and len(edges) <= 32, "Use at most 32 edges.")
    weights = {}
    for entry in edges:
        check(isinstance(entry, list) and len(entry) == 3, "Each edge needs two vertices and a cost.")
        a, b, w = entry
        check(
            a in nodes and b in nodes and a != b and edge(a, b) not in weights,
            "Use distinct endpoints and one edge per pair.",
        )
        weights[edge(a, b)] = number(w, 0, 99)

    distance = dict.fromkeys(nodes)
    paths = {v: [] for v in nodes}
    distance[start] = 0
    paths[start] = [start]
    settled = []
    steps = []
    while True:
        queue = sorted((distance[n], n) for n in nodes if n not in settled and distance[n] is not None)
        if not queue:
            steps.append(
                dict(
                    head=f"{end} is unreachable",
                    text=f"No unvisited vertex has a route from {start}. The remaining vertices are disconnected.",
                    focus=end,
                    current=None,
                    before=distance.copy(),
                    costs=distance.copy(),
                    paths=paths.copy(),
                    settled=settled.copy(),
                    queue=[],
                    checks={},
                    line=1,
                )
            )
            break
        cost, current = queue[0]
        settled.append(current)
        before = distance.copy()
        checks = {}
        if current != end:
            for other in nodes:
                key = edge(current, other)
                if other in settled or key not in weights:
                    continue
                candidate = cost + weights[key]
                cheaper = distance[other] is None or candidate < distance[other]
                checks[other] = dict(old=paths[other], via=paths[current] + [other], value=candidate, improved=cheaper)
                if cheaper:
                    distance[other] = candidate
                    paths[other] = checks[other]["via"]
        remaining = sorted((distance[n], n) for n in nodes if n not in settled and distance[n] is not None)
        # Prefer a comparison between two actual paths over a first discovery.
        focus = next((v for v, c in checks.items() if c["old"]), next(iter(checks), current))
        q = None
        if current == end:
            head = f"Shortest route to {end} costs {cost}"
            text = f"{' → '.join(paths[end])} costs {path_cost(paths[end], weights)}. {end} now has the smallest tentative cost. No remaining route can beat it."
        elif focus in checks and before[focus] is not None:
            c = checks[focus]
            head = f"Why did {focus} change?" if c["improved"] else f"Why keep {focus} at {distance[focus]}?"
            reason = "Keep the earlier route on a tie." if c["value"] == before[focus] else "Keep the cheaper route."
            text = f"Reaching {current} costs {cost}. Add {weights[edge(current, focus)]} to reach {focus} via {current}. Compare {c['value']} with the previous cost of {before[focus]}. {reason}"
        elif checks:
            head = f"Start at {current}" if len(settled) == 1 else f"Explore from {current}"
            text = (
                f"Reaching {current} costs {cost}. Add each outgoing edge to this amount. We can now reach "
                + ", ".join(f"{v} for {distance[v]}" for v in checks)
                + "."
            )
        else:
            head = f"Settle {current} at {cost}"
            text = "All of its neighbors are already settled. Their best costs are final, so we can move on."
        if remaining and current != end:
            best, v = remaining[0]
            q = quiz(
                "Which vertex will be settled next?",
                [n for n in nodes if n not in settled] + ["None"],
                v,
                "Look for the smallest known cost among the unsettled vertices. Break ties alphabetically.",
                f"{v} is next at {best}. A tentative cost can improve until we settle the vertex.",
            )
        steps.append(
            dict(
                head=head,
                text=text,
                focus=focus,
                current=current,
                before=before,
                costs=distance.copy(),
                paths=paths.copy(),
                settled=settled.copy(),
                queue=remaining,
                checks=checks,
                line=2 if current == end else (5 if any(x["improved"] for x in checks.values()) else 3),
                quiz=q,
            )
        )
        if current == end:
            break
    return dict(
        title=f"Shortest path from {start} to {end}",
        steps=steps,
        rule="Settle the cheapest reachable vertex first. With nonnegative weights, a later detour can never make its cost smaller.",
        code=[
            "cost[start] = 0, others = ∞",
            "take the cheapest unsettled vertex u",
            "if u is the destination, stop",
            "for each unsettled neighbor v",
            "  candidate = cost[u] + weight(u,v)",
            "  if candidate < cost[v], update v",
        ],
        practice="Change one edge. Predict the final path before you replay the lesson.",
    )


def binary(data):
    values = data["values"]
    target = number(data.get("target"))
    check(values == sorted(values), "Binary search needs sorted values. Enter them in ascending order.")
    low, high = 0, len(values) - 1
    steps = []
    while low <= high:
        mid = (low + high) // 2
        value = values[mid]
        found = value == target
        if found:
            head = f"Found {target} at index {mid}"
            text = "The middle value matches. We can stop here, even if another copy appears elsewhere."
        else:
            side = "right" if value < target else "left"
            head = f"Compare {value} with {target}"
            text = (
                f"Index {mid} is the midpoint of {low} through {high}, rounded down. "
                + (
                    f"Everything through index {mid} is at most {value}."
                    if value < target
                    else f"Everything from index {mid} onward is at least {value}."
                )
                + f" Search to the {side}."
            )
        new_low = mid + 1 if value < target else low
        new_high = mid - 1 if value > target else high
        answer = "Found it" if found else "Move low" if value < target else "Move high"
        q = quiz(
            "Which boundary should change?",
            ["Move low", "Move high", "Found it"],
            answer,
            "Keep only values that could still match the target. The midpoint is already checked.",
            f"The next interval is {new_low} through {new_high}."
            if new_low <= new_high
            else "Low passes high. No candidate remains.",
        )
        steps.append(
            dict(
                head=head,
                text=text,
                low=low,
                high=high,
                mid=mid,
                focus=str(mid),
                found=found,
                line=3 if found else 4 if value < target else 5,
                quiz=None if found else q,
            )
        )
        if found:
            break
        low, high = new_low, new_high
    else:
        steps.append(
            dict(
                head=f"{target} is absent",
                text=f"Low is {low} and high is {high}. Low has passed high, so the search interval is empty.",
                low=low,
                high=high,
                mid=None,
                found=False,
                focus=None,
                line=6,
            )
        )
    return dict(
        title=f"Find {target} in a sorted list",
        steps=steps,
        rule="Discard a half only when sorted order proves that it cannot contain the target. Choose by position, regardless of which value looks closest.",
        code=[
            "low = 0, high = length − 1",
            "while low ≤ high",
            "  mid = floor((low + high) / 2)",
            "  if a[mid] == target, return mid",
            "  if a[mid] < target, low = mid + 1",
            "  else high = mid − 1",
            "return absent",
        ],
        practice="Change the target to a neighboring value. At which comparison do the two searches diverge?",
    )


def insertion(data):
    arr = data["values"].copy()
    steps = []
    for i in range(1, len(arr)):
        key = arr[i]
        arr[i] = None
        j = i
        while True:
            prev = arr[j - 1] if j else None
            shift = j > 0 and prev > key
            why = (
                f"{prev} is greater than {key}. Shift {prev} one place right. The gap moves left."
                if shift
                else f"The gap is at the start. Place {key} here."
                if not j
                else f"{prev} is no larger than {key}. Place {key} after it. Equal items keep their original order."
            )
            before = arr.copy()
            if shift:
                arr[j] = prev
                arr[j - 1] = None
            else:
                arr[j] = key
            steps.append(
                dict(
                    head=f"Shift {prev} to the right" if shift else f"Insert {key} at index {j}",
                    text=why,
                    focus=str(j),
                    before=before,
                    after=arr.copy(),
                    gap=j,
                    held=key,
                    shift=shift,
                    outer=i,
                    line=3 if shift else 5,
                )
            )
            if not shift:
                break
            j -= 1
    # Predict the following operation. The displayed board has already completed this one.
    for current, following in zip(steps, steps[1:], strict=False):
        gap = following["gap"]
        held = following["held"]
        current["quiz"] = quiz(
            f"Next, hold {held} with the gap at index {gap}. What should you do?",
            ["Shift right", "Insert held value"],
            "Shift right" if following["shift"] else "Insert held value",
            "Compare the held value with its left neighbor. Move only larger values.",
            following["text"],
        )
    return dict(
        title="Insertion sort",
        steps=steps,
        rule="Keep a sorted prefix. Hold one new value aside and slide larger values right until the gap is in the right place.",
        code=[
            "for i from 1 to length − 1",
            "  hold a[i], gap = i",
            "  while gap > 0 and a[gap−1] > held",
            "    a[gap] = a[gap−1]",
            "    gap = gap − 1",
            "  a[gap] = held",
        ],
        practice="Try a sorted list, then reverse it. Which input needs more shifts?",
    )


def factorial(data):
    n = number(data.get("n"), 1, 7)
    steps = []
    for i in range(n, 1, -1):
        steps.append(
            dict(
                head=f"Pause {i}! and call {i - 1}!",
                text=f"{i}! needs {i} times the answer from {i - 1}!. Keep the {i} on the stack until the smaller call returns.",
                focus=str(i),
                frame=i,
                value=None,
                line=1,
                quiz=quiz(
                    "Which call runs next?",
                    [f"{i - 1}!", f"{i}!", f"{i + 1}!"],
                    f"{i - 1}!",
                    "The argument decreases by one.",
                    "Each call moves one step closer to the base case.",
                ),
            )
        )
    value = 1
    for i in range(1, n + 1):
        prior = value
        value *= i
        steps.append(
            dict(
                head="The base case returns 1" if i == 1 else f"{i}! returns {value}",
                frame=i,
                focus=str(i),
                value=value,
                text="At 1! we already know the answer. Return 1 to finish this call."
                if i == 1
                else f"Resume the waiting call. Multiply {i} by the returned value {prior} to get {value}.",
                line=0 if i == 1 else 2,
                quiz=None
                if i == n
                else quiz(
                    f"What will {i + 1}! return?",
                    [value, (i + 1) * value, (i + 1) * value + 1],
                    (i + 1) * value,
                    "Which multiplier was waiting in the caller?",
                    f"{i + 1} × {value} = {(i + 1) * value}.",
                ),
            )
        )
    return dict(
        title=f"Unwind the calls for {n}!",
        steps=steps,
        rule="Each call has its own unfinished multiplication. Calls finish in reverse order, starting with the base case.",
        code=["if n ≤ 1, return 1", "smaller = factorial(n − 1)", "return n × smaller"],
        practice="Increase the input by one. How many more calls and returns will you see?",
    )


def stairs(data):
    n = number(data.get("n"), 2, 9)
    values = [1, 1]
    steps = []
    for i in range(2, n + 1):
        a, b = values[-2:]
        values.append(a + b)
        steps.append(
            dict(
                head=f"{a + b} ways to reach stair {i}",
                text=f"The last move comes from stair {i - 1} in one step ({b} ways), or stair {i - 2} in two steps ({a} ways). These groups cannot overlap. Add them.",
                focus=str(i),
                index=i,
                values=values.copy(),
                line=2,
                quiz=None
                if i == n
                else quiz(
                    f"How many ways to reach stair {i + 1}?",
                    [a + b, a + 2 * b, a + 2 * b + 1],
                    a + 2 * b,
                    "Use the two most recent counts.",
                    f"Add the two counts, {b} + {a + b} = {a + 2 * b}.",
                ),
            )
        )
    return dict(
        title=f"Climb {n} stairs",
        steps=steps,
        rule="Count by the final move. There is one way to stay at stair zero and one way to reach stair one. Reuse both counts.",
        code=["ways[0] = ways[1] = 1", "for i from 2 through n", "  ways[i] = ways[i−2] + ways[i−1]", "return ways[n]"],
        practice="Predict how many ways there are to climb one more stair. Check your answer on a new run.",
    )


BUILDERS = {"binary": binary, "dijkstra": dijkstra, "insertion": insertion, "factorial": factorial, "stairs": stairs}


def build_lesson(kind, data=None):
    check(isinstance(kind, str) and kind in BUILDERS, "Choose a supported lesson.")
    if data is None:
        data = DEFAULTS[kind]
    check(isinstance(data, dict) and set(data) == set(DEFAULTS[kind]), "Check the lesson inputs.")
    if kind in ("insertion", "binary"):
        values = data["values"]
        minimum = 2 if kind == "insertion" else 0
        maximum = 32 if kind == "binary" else 12
        check(isinstance(values, list) and minimum <= len(values) <= maximum, f"Enter {minimum} to {maximum} values.")
        for v in values:
            number(v)
    result = BUILDERS[kind](data)
    payload = json.dumps([VERSION, kind, data], sort_keys=True)
    return dict(
        result, kind=kind, inputs=data, version=VERSION, revision=hashlib.sha256(payload.encode()).hexdigest()[:20]
    )
