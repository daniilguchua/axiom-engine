"""
Main chat endpoint with streaming response and difficulty selection.
"""

import json
import logging
import random
import re
from collections import Counter

from flask import Blueprint, Response, g, jsonify, request
from google import genai

from core.config import get_cache_manager, get_gemini_model, get_session_manager
from core.decorators import rate_limit, require_configured_api_key, validate_session
from core.model_retry import models, temporary_error
from core.prompts import DIFFICULTY_PROMPTS
from core.prompts.document_qa import get_document_qa_prompt, get_document_simulation_instruction
from core.prompts.examples import TRACE_STEP_EXAMPLE
from core.repair_tester import RepairTester
from core.utils import InputValidator

logger = logging.getLogger(__name__)

# Initialize repair tester for raw output capture
repair_tester = RepairTester()

chat_bp = Blueprint("chat", __name__)


_SIMULATION_SCHEMA = {
    "type": "object",
    "properties": {
        "type": {"type": "string", "enum": ["simulation_playlist"]},
        "title": {"type": "string", "description": "The specific algorithm or operation being traced."},
        "steps": {
            "type": "array",
            "minItems": 1,
            "maxItems": 8,
            "items": {
                "type": "object",
                "properties": {
                    "step": {"type": "integer"},
                    "is_final": {"type": "boolean"},
                    "instruction": {"type": "string", "description": "Lead with the concrete action and its outcome."},
                    "mermaid": {"type": "string"},
                    "array_state": {
                        "type": "string",
                        "description": "Compact JSON for array traces only. Omit for other diagrams.",
                    },
                    "data_table": {
                        "type": "string",
                        "description": "A Markdown table or short list with the current values.",
                    },
                    "step_analysis": {
                        "type": "object",
                        "properties": {
                            "what_changed": {"type": "string"},
                            "previous_state": {"type": "string"},
                            "current_state": {"type": "string"},
                            "why_matters": {"type": "string"},
                        },
                        "required": ["what_changed", "previous_state", "current_state", "why_matters"],
                    },
                },
                "required": ["step", "is_final", "instruction", "mermaid", "step_analysis"],
            },
        },
    },
    "required": ["type", "title", "steps"],
}

_ALGO_PATTERNS = [
    # Order matters! More specific patterns first.
    (
        "sort",
        {
            "keywords": [
                "sort",
                "quicksort",
                "mergesort",
                "merge sort",
                "heapsort",
                "heap sort",
                "bubblesort",
                "bubble sort",
                "insertion sort",
                "selection sort",
                "radix",
                "counting sort",
                "bucket sort",
                "shell sort",
                "tim sort",
                "sorting",
                "topological sort",
            ],
            "generator": lambda: {
                "type": "array",
                "label": "Input Array",
                "value": random.sample(range(1, 100), random.randint(7, 10)),
            },
        },
    ),
    (
        "tree",
        {
            "keywords": [
                "bst",
                "binary search tree",
                "binary tree",
                "avl",
                "red-black",
                "tree insertion",
                "tree deletion",
                "tree traversal",
                "inorder",
                "preorder",
                "postorder",
                "heap",
                "trie",
                "b-tree",
                "segment tree",
                "fenwick",
                "huffman",
                "tree rotation",
                "splay",
                "level order",
            ],
            "generator": lambda: {
                "type": "tree",
                "label": "Insert Sequence (BST)",
                "value": random.sample(range(1, 50), 8),
            },
        },
    ),
    (
        "graph",
        {
            "keywords": [
                "dijkstra",
                "bfs",
                "breadth first",
                "dfs",
                "depth first",
                "bellman",
                "prim",
                "kruskal",
                "shortest path",
                "spanning tree",
                "topological",
                "graph traversal",
                "tarjan",
                "strongly connected",
                "scc",
                "floyd",
                "warshall",
                "all pairs",
                "a*",
                "astar",
                "minimum spanning",
                "union find",
                "connected components",
                "bipartite",
                "network flow",
                "max flow",
                "min cut",
            ],
            "generator": lambda: {
                "type": "graph",
                "label": "Weighted Graph (Adjacency List)",
                "value": {
                    "A": {"B": 4, "C": 2},
                    "B": {"A": 4, "D": 5, "E": 10},
                    "C": {"A": 2, "D": 8, "F": 3},
                    "D": {"B": 5, "C": 8, "E": 2},
                    "E": {"B": 10, "D": 2, "F": 6},
                    "F": {"C": 3, "E": 6},
                },
                "start": "A",
            },
        },
    ),
    (
        "search",
        {
            "keywords": [
                "binary search",
                "linear search",
                "search algorithm",
                "search a sorted",
                "searching",
                "interpolation search",
                "ternary search",
                "exponential search",
                "jump search",
            ],
            "generator": lambda: {
                "type": "search",
                "label": "Sorted Array + Target",
                "value": (arr := sorted(random.sample(range(1, 80), 10)), {"array": arr, "target": random.choice(arr)})[
                    1
                ],
            },
        },
    ),
    (
        "dp",
        {
            "keywords": [
                "dynamic programming",
                "knapsack",
                "fibonacci",
                "longest common",
                "lcs",
                "edit distance",
                "coin change",
                "memoization",
                "tabulation",
                "subsequence",
                "rod cutting",
                "matrix chain",
                "partition",
            ],
            "generator": lambda: {
                "type": "dp",
                "label": "Problem Instance",
                "value": {
                    "items": [
                        {"weight": w, "value": v}
                        for w, v in zip(random.sample(range(1, 15), 5), random.sample(range(5, 50), 5), strict=False)
                    ],
                    "capacity": random.randint(15, 25),
                },
            },
        },
    ),
    (
        "linkedlist",
        {
            "keywords": [
                "linked list",
                "singly linked",
                "doubly linked",
                "reverse linked",
                "cycle detection",
                "linked list merge",
                "list reversal",
                "two pointer",
                "slow fast pointer",
            ],
            "generator": lambda: {
                "type": "linkedlist",
                "label": "Linked List Values",
                "value": random.sample(range(1, 30), 6),
            },
        },
    ),
    (
        "hash",
        {
            "keywords": ["hash table", "hash map", "hashing", "collision", "open addressing", "chaining"],
            "generator": lambda: {
                "type": "hashtable",
                "label": "Keys to Insert (table size 7)",
                "value": {"keys": random.sample(range(1, 50), 6), "table_size": 7},
            },
        },
    ),
]


def _enrich_simulation_input(user_msg):
    """Detect algorithm type and generate concrete input data.

    Returns:
        dict or None: Input data dict with type, label, value fields,
                      or None if algorithm type not recognized.
    """
    msg_lower = user_msg.lower()

    for category, config in _ALGO_PATTERNS:
        if any(kw in msg_lower for kw in config["keywords"]):
            try:
                data = config["generator"]()
                return data
            except Exception as e:
                logger.error(f"Failed to generate {category} input: {e}")
                return None

    return None


def _format_input_for_prompt(input_data):
    """Format input_data dict into a string for the LLM prompt."""
    if not input_data:
        return ""

    value = input_data.get("value")
    label = input_data.get("label", "Input Data")
    data_type = input_data.get("type", "unknown")

    formatted = json.dumps(value, indent=2) if isinstance(value, (dict, list)) else str(value)

    # Type-specific instructions to prevent common LLM mistakes
    type_guidance = ""
    if data_type == "graph":
        start = input_data.get("start", "A")
        type_guidance = f"""
**GRAPH EDGE SYNTAX (CRITICAL — VIOLATION = CRASH):**
- Start node: {start}
- For weighted edges, use LABELED ARROWS: `A -->|"4"| B;` or `A == "4" ==> B;`
- NEVER chain edges: `A -- "4" -- B` ← THIS CRASHES THE RENDERER
- Each edge MUST be a separate statement ending with semicolon
- Example: `A -->|"4"| B;\nA -->|"2"| C;\nB -->|"5"| D;`
"""
    elif data_type == "array" or data_type == "tree" or data_type == "linkedlist":
        type_guidance = """
**ARRAY/LIST VISUALIZATION:**
- Show each element as a separate node with its value and index
- Highlight the active element(s) being compared/swapped with the `active` class
- Use `done` class for elements in their final sorted position
"""
    elif data_type == "search":
        type_guidance = """
**SEARCH VISUALIZATION:**
- Show the array with low/mid/high pointers as labeled nodes
- Highlight the current search range and comparison
"""

    return f"""

**INPUT DATA ({label}):**
```
{formatted}
```
{type_guidance}
Use these values as a default when the user has not supplied their own input.
"""


def validate_and_clean_steps(new_steps, current_sim_data, mode):
    """
    Validate and clean new steps before storing.

    Detects and removes:
    - Duplicate step numbers
    - Out-of-order steps
    - Steps with missing required fields

    Args:
        new_steps: List of step dicts from LLM
        current_sim_data: Current list of steps in session
        mode: Either "NEW_SIMULATION" or "CONTINUE_SIMULATION"

    Returns:
        Tuple of (cleaned_steps, warnings)
    """
    warnings = []
    cleaned = []
    seen_step_nums = set()

    # Get existing step numbers
    if current_sim_data:
        existing_nums = {s.get("step", -1) for s in current_sim_data}
    else:
        existing_nums = set()

    for step in new_steps:
        step_num = step.get("step")

        # Validation 1: Must have step number
        if step_num is None:
            warnings.append(f"Step missing 'step' field: {step.get('instruction', '')[:30]}...")
            continue

        # Validation 2: Duplicate within new response
        if step_num in seen_step_nums:
            warnings.append(f"Duplicate step number {step_num} in response (removing second occurrence)")
            continue

        # Validation 3: Duplicate with existing steps
        if step_num in existing_nums:
            warnings.append(f"Step {step_num} already exists in array (removing duplicate)")
            continue

        # Validation 4: Required fields present
        required_fields = ["step", "instruction", "mermaid"]
        missing = [f for f in required_fields if f not in step]
        if missing:
            warnings.append(f"Step {step_num} missing fields: {', '.join(missing)}")
            step.update({f: "" for f in missing})

        seen_step_nums.add(step_num)
        cleaned.append(step)

    # Log validation results
    if warnings:
        logger.warning(f"[WARN] VALIDATION: {len(new_steps)} → {len(cleaned)} steps ({len(warnings)} issues)")

    return cleaned, warnings


def get_max_step_number(sim_data):
    """
    Get the highest step number from simulation data.
    Uses step field, not array length.
    Returns -1 if empty.
    """
    if not sim_data:
        return -1
    return max([s.get("step", -1) for s in sim_data])


def get_last_unique_step(sim_data):
    """
    Get the last step with a UNIQUE step number.
    Skips duplicates at the end of array.
    Returns None if empty.
    """
    if not sim_data:
        return None

    step_counts = Counter(s.get("step", -1) for s in sim_data)

    # Walk backwards and return the first step whose number appears exactly once
    for step in reversed(sim_data):
        step_num = step.get("step", -1)
        if step_counts[step_num] == 1:
            return step

    # All steps are duplicates; return the last one as fallback
    return sim_data[-1]


def _log_diagnostic(
    cache_manager,
    session_id,
    mode,
    difficulty,
    llm_raw,
    new_steps,
    cleaned_steps,
    storage_before,
    storage_after,
    integrity_pass,
    integrity_error,
):
    """
    Log diagnostic information for LLM request to database.
    Provides centralized diagnostic tracking for debugging.

    Args:
        cache_manager: Cache manager instance with database
        session_id: Session ID
        mode: Request mode (NEW_SIMULATION, CONTINUE_SIMULATION, etc)
        difficulty: Difficulty level
        llm_raw: Raw LLM response string
        new_steps: Steps parsed from LLM (before validation)
        cleaned_steps: Steps after validation
        storage_before: DB state before storing (list of step dicts)
        storage_after: DB state after storing (list of step dicts)
        integrity_pass: Boolean indicating integrity check passed
        integrity_error: Error message if integrity failed
    """
    try:
        # Log to console (one line, structured)
        len(cleaned_steps) - len(storage_before)
        console_msg = f"[{mode[:4]}] LLM: {len(new_steps)} → {len(cleaned_steps)} (stored), DB: {len(storage_before)} → {len(storage_after)}"

        if len(cleaned_steps) == 1 and mode == "CONTINUE_SIMULATION":
            logger.warning(f"[WARN] {console_msg} (expected 3 steps!)")
        else:
            logger.info(console_msg)

        # Log to database
        diagnostic_data = {
            "mode": mode,
            "difficulty": difficulty,
            "llm_raw_response": llm_raw[:5000] if llm_raw else "",
            "llm_step_count": len(new_steps),
            "validation_input_count": len(new_steps),
            "validation_output_count": len(cleaned_steps),
            "validation_warnings": "",
            "storage_before_json": json.dumps(
                [{"step": s.get("step"), "instr": s.get("instruction", "")[:50]} for s in storage_before]
            ),
            "storage_after_json": json.dumps(
                [{"step": s.get("step"), "instr": s.get("instruction", "")[:50]} for s in storage_after]
            ),
            "integrity_check_pass": integrity_pass,
            "integrity_error": integrity_error or "",
        }

        if hasattr(cache_manager, "database") and cache_manager.database:
            cache_manager.database.save_llm_diagnostic(session_id, diagnostic_data)
    except Exception as e:
        logger.error(f"Failed to log diagnostic: {e}")


@chat_bp.route("/chat", methods=["POST"])
@require_configured_api_key
@validate_session
@rate_limit(max_requests=30, window_seconds=60)
def chat():
    """Main chat endpoint with streaming response."""
    data = request.get_json()

    if not data:
        return jsonify({"error": "Invalid JSON body"}), 400

    raw_message = data.get("message", "")
    user_msg = InputValidator.sanitize_message(raw_message)

    # Get difficulty level (default to engineer)
    difficulty = data.get("difficulty", "engineer").lower()
    if difficulty not in DIFFICULTY_PROMPTS:
        difficulty = "engineer"

    if not user_msg:
        return jsonify({"error": "Message cannot be empty"}), 400

    session_id = g.session_id
    session_manager = get_session_manager()
    cache_manager = get_cache_manager()

    # Get session with proper error handling
    try:
        user_db = session_manager.get_session(session_id)
    except ValueError as e:
        logger.error(f"Invalid session: {e}")
        return jsonify({"error": "Invalid session ID"}), 401

    # Store difficulty preference in session
    user_db["difficulty"] = difficulty

    # Intent detection

    triggers_new = [
        "simulate",
        "simulation",
        "run through",
        "visualize",
        "step through",
        "show me how",
        "show the algorithm",
        "show how",
        "show the process",
        "create a simulation",
        "create a visualization",
        "create simulation",
        "demonstrate how",
        "demonstrate the",
        "walk through",
        "walk me through",
        "animate",
        "diagram of how",
    ]
    triggers_continue = ["next", "continue", "proceed", "go on", "more"]

    # Document-intent triggers — user wants to chat about their PDF, not simulate
    triggers_document = [
        "summarize",
        "summary",
        "what does the document",
        "what does the paper",
        "what does the pdf",
        "what does this say",
        "what is this about",
        "according to the",
        "from the document",
        "from the pdf",
        "from the paper",
        "from my notes",
        "from the textbook",
        "from the slides",
        "from the file",
        "explain this section",
        "explain the section",
        "what does page",
        "define",
        "what is the definition",
        "list the",
        "describe the concept",
        "in the document",
        "in the pdf",
        "in the paper",
        "in my notes",
    ]

    # Document-simulation triggers — user wants to simulate FROM their PDF content
    triggers_doc_sim = [
        "simulate from",
        "visualize from",
        "step through from",
        "simulate the algorithm in",
        "simulate what",
        "simulate this",
        "show me the algorithm from",
        "visualize the algorithm from",
        "run the algorithm from",
        "step through the algorithm from",
        "simulate the process from",
        "show how it works from",
        "create a simulation from",
        "create a simulation of the",
        "from page",
        "from the document simulate",
        "from the pdf simulate",
    ]

    # Check for regeneration trigger (user edited input data)
    is_regenerate = "REGENERATE_SIMULATION_WITH_NEW_INPUT" in user_msg

    is_new_sim = data.get("visualize") is True or any(t in user_msg.lower() for t in triggers_new)

    # Check if user wants to simulate FROM their document
    has_pdf = bool(user_db.get("vector_store"))
    is_doc_sim = has_pdf and any(t in user_msg.lower() for t in triggers_doc_sim)

    # Check if user wants document Q&A (not simulation)
    is_doc_qa = has_pdf and any(t in user_msg.lower() for t in triggers_document)

    # Document simulation overrides regular new sim (more specific intent)
    if is_doc_sim:
        is_new_sim = True  # It IS a simulation, just grounded in the document

    # Document Q&A should NOT trigger simulation mode
    if is_doc_qa and not is_new_sim and not is_doc_sim:
        is_new_sim = False

    if any(t in user_msg.lower() for t in ["more", "next"]):
        is_new_sim = False

    # Explicit CONTINUE_SIMULATION command from the GENERATE_MORE button always wins
    if "continue_simulation" in user_msg.lower():
        is_new_sim = False

    # Detect explicit CONTINUE_SIMULATION command from frontend GENERATE_MORE button.
    # This works even if session was lost (simulation_active is False).
    is_explicit_continue = "continue_simulation" in user_msg.lower()

    is_continue = is_explicit_continue or (
        any(t in user_msg.lower() for t in triggers_continue) and user_db["simulation_active"]
    )

    # A question about "next" or "more" is different from pressing Generate more.
    visible = data.get("visible_step")
    if visible is not None and not (is_explicit_continue or is_new_sim or is_regenerate or is_doc_qa):
        index = visible.get("index") if isinstance(visible, dict) else None
        steps = user_db.get("current_sim_data") or []
        if (
            type(index) is not int
            or not 0 <= index < len(steps)
            or steps[index].get("instruction") != visible.get("instruction")
        ):
            return jsonify(error="This simulation is no longer active. Reopen it to ask about that step."), 409
        user_db["current_step_index"] = index
        is_continue = False

    # If explicit continue but session lost, re-activate the simulation
    if is_explicit_continue and not user_db["simulation_active"]:
        user_db["simulation_active"] = True
        logger.warning("[WARN] Session lost but got explicit CONTINUE_SIMULATION, re-activating")

    # Handle input data regeneration

    if is_regenerate:
        # Extract edited input data from message
        try:
            match = re.search(
                r"REGENERATE_SIMULATION_WITH_NEW_INPUT:\s*(.*?)(?:\nUser comment:|$)", user_msg, re.DOTALL
            )
            if match:
                json_str = match.group(1).strip()
                edited_input = json.loads(json_str)
                user_db["input_data"] = edited_input  # Override with edited version
                logger.info(f"[REGEN] Input data regeneration detected: {edited_input.get('type', 'unknown')} type")

            # Force new simulation mode
            is_new_sim = True
            is_continue = False
            is_explicit_continue = False
        except Exception as e:
            logger.error(f"Failed to parse input data regeneration: {e}")
            # Fall back to treating it as a regular new simulation
            is_new_sim = True
            is_continue = False

    # Cache check (only for new simulations)

    # Generate concrete input data for simulations (unless regenerating with edited input)
    input_data = None
    has_explicit_input = bool(re.search(r"\[[^]]+\]|\b(?:target|input|search for)\s*[:=]?\s*-?\d", user_msg, re.I))
    if is_new_sim and not is_regenerate and not has_explicit_input:
        input_data = _enrich_simulation_input(user_msg)
    elif is_new_sim and is_regenerate:
        # Input data already set from regeneration handler above
        input_data = user_db.get("input_data")

    # Skip cache check if regenerating (user is intentionally trying new input)
    if (
        is_new_sim
        and not has_explicit_input
        and not is_regenerate
        and not has_pdf
        and not is_doc_sim
        and not cache_manager.has_pending_repair(session_id, user_msg)
    ):
        cached_data = cache_manager.get_cached_simulation(prompt=user_msg, difficulty=difficulty, exact_only=True)

        if cached_data and cached_data.get("title"):
            user_db["simulation_title"] = cached_data["title"]
            user_db["simulation_active"] = True
            user_db["current_sim_data"] = cached_data.get("steps", [])
            user_db["current_step_index"] = 0
            user_db["original_prompt"] = user_msg
            user_db["original_difficulty"] = difficulty
            user_db["input_data"] = cached_data.get("input_data")

            return jsonify(cached_data)

    # Mode selection

    if is_new_sim and is_doc_sim:
        mode = "DOCUMENT_SIMULATION"
        user_db["simulation_active"] = True
        user_db["chat_history"] = []
        user_db["current_sim_data"] = []
        user_db["current_step_index"] = 0
        user_db["original_prompt"] = user_msg
        user_db["original_difficulty"] = difficulty
        user_db["simulation_verified"] = False
        user_db["input_data"] = input_data
        user_db["doc_grounded"] = True
        logger.info(f"[DOC-SIM] DOCUMENT SIMULATION ({difficulty}): {user_msg[:50]}... (Session: {session_id[:16]}...)")

    elif is_new_sim:
        mode = "NEW_SIMULATION"
        user_db["simulation_active"] = True
        user_db["chat_history"] = []
        user_db["current_sim_data"] = []
        user_db["current_step_index"] = 0
        user_db["original_prompt"] = user_msg  # Raw prompt, no difficulty prefix
        user_db["original_difficulty"] = difficulty  # Store difficulty separately
        user_db["simulation_verified"] = False
        user_db["input_data"] = input_data  # Store generated input data
        user_db["doc_grounded"] = False
        logger.info(f"[NEW] NEW SIMULATION ({difficulty}): {user_msg[:50]}... (Session: {session_id[:16]}...)")

    elif is_continue:
        mode = "CONTINUE_SIMULATION"
        logger.info(f"[CONT] CONTINUE SIMULATION (Session: {session_id[:16]}...)")

    elif is_doc_qa and has_pdf:
        mode = "DOCUMENT_QA"
        logger.info(f"[DOC-QA] DOCUMENT QA ({difficulty}): {user_msg[:50]}... (Session: {session_id[:16]}...)")

    elif user_db["simulation_active"]:
        mode = "CONTEXTUAL_QA"

    elif has_pdf:
        # If a PDF is loaded and no simulation triggers, default to document Q&A
        mode = "DOCUMENT_QA"
        logger.info(f"[DOC-QA] DOCUMENT QA (auto, PDF loaded) ({difficulty}): {user_msg[:50]}...")

    else:
        mode = "GENERAL_QA"

    # RAG retrieval

    context = ""
    sources = []

    if user_db["vector_store"]:
        try:
            # Use more chunks for document-focused modes
            k = 6 if mode in ("DOCUMENT_QA", "DOCUMENT_SIMULATION") else 4
            retriever = user_db["vector_store"].as_retriever(search_kwargs={"k": k})
            docs = retriever.invoke(user_msg)

            # Deduplicate chunks from the same page with high overlap
            seen_content = []
            unique_docs = []
            for d in docs:
                is_duplicate = False
                for seen in seen_content:
                    # Simple overlap check: if >60% of words match, skip
                    words_new = set(d.page_content.lower().split())
                    words_seen = set(seen.lower().split())
                    if len(words_new) > 0 and len(words_new & words_seen) / len(words_new) > 0.6:
                        is_duplicate = True
                        break
                if not is_duplicate:
                    unique_docs.append(d)
                    seen_content.append(d.page_content)

            docs = unique_docs

            # Format context with page citations for document modes
            context_parts = []
            for d in docs:
                page = d.metadata.get("page", d.metadata.get("source", "Unknown"))
                context_parts.append(f"[Page {page}]\n{d.page_content}")
            context = "\n\n---\n\n".join(context_parts)

            sources = [d.metadata for d in docs]
        except Exception as e:
            logger.error(f"Retrieval error: {e}")

    # Prompt construction

    history_str = "\n".join([f"{m['role']}: {m['content']}" for m in user_db["chat_history"][-10:]])

    context_instruction = ""

    if mode == "DOCUMENT_QA":
        # Document Q&A gets rich context with page citations
        if context:
            context_instruction = f"""
**DOCUMENT EXCERPTS (from {user_db.get("filename", "uploaded file")}):**

{context}

**INSTRUCTION:** Ground your response in the excerpts above. Cite page numbers when referencing specific content.
"""
        else:
            context_instruction = """
**NOTE:** No relevant content was found in the uploaded document for this question.
Tell the user this and offer to answer from your own knowledge instead.
"""

    elif mode == "DOCUMENT_SIMULATION":
        # Document simulation gets the document content + grounding instruction
        doc_sim_instruction = get_document_simulation_instruction()
        context_instruction = f"""
{doc_sim_instruction}

{context if context else "No relevant content found in the document. Use internal knowledge."}

**Source file:** {user_db.get("filename", "uploaded file")}
"""

    elif context:
        # Standard context injection for simulation modes
        context_instruction = f"""
**REFERENCE CONTEXT FROM UPLOADED FILE ({user_db.get("filename", "uploaded file")}):**
{context}

**NOTE:** Use this context if relevant. Otherwise, use your internal knowledge.
Do NOT say "Based on the context provided..." — speak naturally.
"""
    else:
        context_instruction = ""

    expect_json = False

    if mode in ("NEW_SIMULATION", "DOCUMENT_SIMULATION", "CONTINUE_SIMULATION"):
        expect_json = True
        styles = {
            "explorer": "Use plain language and a short analogy when it helps.",
            "engineer": "Explain the invariant, relevant calculations, and complexity.",
            "architect": "Explain the underlying theory, trade-offs, and relevant system costs.",
        }
        final_system_instruction = f"""Teach this algorithm through a worked execution trace.
{styles[difficulty]}
Begin at the decision a beginner might find confusing. Tie the diagram, explanation and data table to
the same example. When alternatives exist, show the rejected option and the exact reason it fails.
For a concept, use a concrete example with named relationships. Give a short prediction question before
revealing the answer in the next step. For a document, cite the supplied page by each supported claim.
Distinguish invented examples from facts in a document. Never fabricate quotations or citations.
Use the user's input and constraints. Work out the values and decisions before writing each step.
For example, "The midpoint is index 3 (23). Since 23 < 37, search indices 4–6 next."
Show the complete execution when it fits in eight steps. Use fewer steps when the algorithm
finishes sooner. For longer traces, give up to eight consecutive steps and leave the final
flag false so the learner can continue. Each step advances one meaningful operation.
- Explain what was compared or updated, the result, and what it implies for the next operation.
- Use the flowchart to show the actual array, tree, graph or state of the input. Give entities stable IDs,
  use short quoted labels and one edge per line, and mark the current entities with Mermaid's active class.
  Use edges for actual links or relationships in the input. Show the same entities across steps,
  including those that have been visited or excluded, unless the operation adds or removes them.
- For a linear array, set array_state to a JSON-encoded object with the full before and after
  arrays in index order. Example array_state value for inserting 5 into [8,5,3]:
  {{"before":[8,5,3],"after":[5,8,3],"moved_from":1,"moved_to":0,"sorted_through":1}}
  If a value moved, give its from/to indices. For insertion sort, give the final index of the
  sorted prefix. For binary search, give low, mid and high as used for the comparison.
- Put the tracked values in a compact Markdown table and use the analysis fields for the before/after states
  and why the transition is valid.
Set is_final only when the trace reaches the algorithm's stopping condition.
Here is one worked step. Apply its level of detail to the requested algorithm:
{TRACE_STEP_EXAMPLE}
"""
        if mode == "CONTINUE_SIMULATION":
            previous_steps = user_db["current_sim_data"]
            next_step = get_max_step_number(previous_steps) + 1
            final_system_instruction += f"""
Continue {user_db.get("original_prompt", "the current simulation")} at step {next_step}.
Preserve the input, node IDs, and state from the previous steps. Advance the algorithm.
Recent steps: {json.dumps(previous_steps[-3:], ensure_ascii=False)}
{_format_input_for_prompt(user_db.get("input_data"))}
"""
        else:
            final_system_instruction += "Start numbering at step 0.\n" + _format_input_for_prompt(input_data)

    elif mode == "CONTEXTUAL_QA":
        expect_json = False
        curr_state = ""
        if user_db["current_sim_data"]:
            steps = user_db["current_sim_data"]
            position = visible["index"] if visible is not None else user_db.get("current_step_index", len(steps) - 1)
            position = min(max(position, 0), len(steps) - 1)
            curr_state = json.dumps({"displayed_step": position + 1, "snapshot": steps[position]}, ensure_ascii=False)

        # Adjust QA style based on difficulty
        qa_style = {
            "explorer": "Answer in a friendly, encouraging way. Use simple terms and analogies.",
            "engineer": "Provide a technical answer with relevant complexity analysis.",
            "architect": "Give a deep, research-level answer with implementation details.",
        }

        final_system_instruction = f"""
**MODE: TEACHER (TEXT)**
**DIFFICULTY: {difficulty.upper()}**
The user has paused the simulation to ask a question.
CURRENT BOARD STATE: {curr_state}

USER QUESTION: "{user_msg}"

INSTRUCTIONS:
1. Answer the question in the {difficulty.upper()} style: {qa_style.get(difficulty, "")}
2. Reference the current simulation step if relevant.
3. Do NOT generate a JSON playlist.
4. If you need to draw a diagram, use standard Markdown ```mermaid``` blocks.
"""

    elif mode == "DOCUMENT_QA":
        expect_json = False
        # Use the rich document-specific persona prompt
        final_system_instruction = get_document_qa_prompt(difficulty)

    else:  # GENERAL_QA
        expect_json = False

        # If a PDF is loaded but no doc triggers matched, still use doc-aware prompt
        if has_pdf and context:
            final_system_instruction = get_document_qa_prompt(difficulty)
        else:
            final_system_instruction = f"""
**MODE: GENERAL ASSISTANT**
**DIFFICULTY: {difficulty.upper()}**

You are **AXIOM**, an expert CS teaching assistant. Answer the user's question thoroughly.

**FORMATTING:**
- Use **bold** for key terms
- Use `code formatting` for technical identifiers
- Use ``` code blocks with syntax highlighting for code examples
- Use ### headers for multi-section answers
- Use bullet points and numbered lists for clarity
- Structure your response with depth appropriate to {difficulty.upper()} difficulty level

**STYLE GUIDE:**
{"- Warm, encouraging, use analogies and real-world examples" if difficulty == "explorer" else "- Provide complexity analysis, pseudocode references, and practical applications" if difficulty == "engineer" else "- Research-grade depth with mathematical rigor and systems-level analysis"}
"""

    if mode == "CONTINUE_SIMULATION":
        max_step = get_max_step_number(user_db["current_sim_data"])
        user_msg_for_prompt = f"Continue the simulation starting at step {max_step + 1}."
    elif mode == "DOCUMENT_SIMULATION":
        user_msg_for_prompt = f"Generate a step-by-step simulation of the algorithm/concept described in the document excerpts below. The user asked: {user_msg}"
    else:
        user_msg_for_prompt = user_msg

    full_prompt = f"""
{final_system_instruction}
{context_instruction}
**HISTORY:**
{history_str}
**USER:** {user_msg_for_prompt}
"""

    def log_generation(*args):
        # The diagnostics table is shared. Course materials belong to the current session.
        if not has_pdf:
            _log_diagnostic(*args)

    def generate():
        """Stream LLM response chunks, then post-process JSON for simulation storage."""
        config = {
            "max_output_tokens": 12000,
            "http_options": genai.types.HttpOptions(timeout=45_000),
        }
        model = get_gemini_model()
        if expect_json:
            config.update(response_mime_type="application/json", response_json_schema=_SIMULATION_SCHEMA)
            if model.removeprefix("models/") in {"gemini-3.6-flash", "gemini-3.7-flash", "gemini-3.8-flash"}:
                config["thinking_config"] = genai.types.ThinkingConfig(thinking_level="LOW")

        # Get client and generate content with streaming
        from core.config import get_genai_client

        client = get_genai_client()
        if not client:
            logger.error("Gemini client not initialized")
            yield "**SYSTEM ERROR:** Gemini is unavailable. Check the server configuration."
            return

        chunks = []

        candidates = models(model)
        for attempt, candidate in enumerate(candidates):
            run = dict(config)
            if candidate != model:
                run.pop("thinking_config", None)
            run["http_options"] = genai.types.HttpOptions(
                timeout=35000 if len(candidates) > 1 else 45000, retry_options=genai.types.HttpRetryOptions(attempts=1)
            )
            try:
                stream = client.models.generate_content_stream(
                    model=candidate, contents=full_prompt, config=genai.types.GenerateContentConfig(**run)
                )
                for chunk in stream:
                    if chunk.text:
                        chunks.append(chunk.text)
                        if not expect_json:
                            yield chunk.text
                break
            except Exception as exc:
                logger.warning("Simulation interrupted (%s)", type(exc).__name__)
                # Never append a second reply to text already streamed to a learner.
                if temporary_error(candidate, exc) and attempt + 1 < len(candidates) and (expect_json or not chunks):
                    chunks.clear()
                    continue
                yield "\n\n**SYSTEM ERROR:** Gemini could not complete the request. Check the server key, model access, or quota."
                return

        full_response = "".join(chunks)

        # Post-stream processing

        if expect_json:
            try:
                clean_json = full_response.strip()
                if clean_json.startswith("```"):
                    first_line, _, remainder = clean_json.partition("\n")
                    if first_line in ("```", "```json") and remainder.endswith("```"):
                        clean_json = remainder[:-3].strip()

                data_obj = json.loads(clean_json)
                new_steps = data_obj.get("steps") if isinstance(data_obj, dict) else data_obj
                if not isinstance(new_steps, list):
                    raise ValueError("Simulation is missing its steps array")

                for step in new_steps:
                    if isinstance(step, dict) and isinstance(step.get("array_state"), str):
                        try:
                            step["array_state"] = json.loads(step["array_state"])
                        except ValueError:
                            step.pop("array_state")

                storage_before = user_db.get("current_sim_data", [])
                cleaned_steps, _ = validate_and_clean_steps(new_steps, storage_before, mode)
                if not cleaned_steps:
                    log_generation(
                        cache_manager,
                        session_id,
                        mode,
                        difficulty,
                        full_response,
                        new_steps,
                        [],
                        storage_before,
                        storage_before,
                        False,
                        "No usable steps",
                    )
                    yield "**SYSTEM ERROR:** Gemini returned no usable steps. Try generating the simulation again."
                    return

                storage_after = storage_before + cleaned_steps if mode == "CONTINUE_SIMULATION" else cleaned_steps
                user_db["current_sim_data"] = storage_after
                user_db["current_step_index"] = len(storage_after) - 1

                expected_len = get_max_step_number(storage_after) + 1
                integrity_pass = len(storage_after) == expected_len
                integrity_error = "" if integrity_pass else f"length {len(storage_after)} != expected {expected_len}"
                if integrity_error:
                    logger.error("[ERROR] INTEGRITY FAILED: %s", integrity_error)
                log_generation(
                    cache_manager,
                    session_id,
                    mode,
                    difficulty,
                    full_response,
                    new_steps,
                    cleaned_steps,
                    storage_before,
                    storage_after,
                    integrity_pass,
                    integrity_error,
                )
                if storage_after[-1].get("is_final"):
                    logger.info("[DONE] Simulation complete (%d steps)", len(storage_after))
                    user_db["awaiting_verification"] = True

                # Send the validated playlist that the server will use for continuation.
                playlist = data_obj if isinstance(data_obj, dict) else {"type": "simulation_playlist"}
                user_db["simulation_title"] = playlist.get("title")
                yield json.dumps({**playlist, "steps": cleaned_steps}, ensure_ascii=False)

            except (TypeError, ValueError) as e:
                logger.warning("Gemini returned an invalid simulation: %s", e)
                yield "**SYSTEM ERROR:** Gemini returned an invalid simulation. Try generating it again."
                return
            except Exception:
                logger.exception("Simulation processing failed")
                yield "**SYSTEM ERROR:** Axiom could not process the simulation. Check the server logs."
                return

        # Update chat history
        # For continuations and JSON responses, store clean summaries instead of
        # massive raw data. This prevents history from snowballing and confusing
        # the LLM on subsequent requests.
        if mode == "CONTINUE_SIMULATION":
            step_total = len(user_db.get("current_sim_data", []))
            user_db["chat_history"].append(
                {"role": "user", "content": f"User requested simulation continuation from step {step_total - 2}"}
            )
            user_db["chat_history"].append(
                {"role": "model", "content": f"Generated continuation steps. Total steps now: {step_total}"}
            )
        elif expect_json and full_response.strip().startswith(("{", "[")):
            user_db["chat_history"].append({"role": "user", "content": user_msg})
            step_total = len(user_db.get("current_sim_data", []))
            user_db["chat_history"].append(
                {"role": "model", "content": f"Generated simulation playlist with {step_total} steps."}
            )
        else:
            user_db["chat_history"].append({"role": "user", "content": user_msg})
            user_db["chat_history"].append({"role": "model", "content": full_response})

        if sources and not expect_json:
            # Format sources with page numbers for text responses
            unique_pages = []
            seen_pages = set()
            for s in sources:
                page = s.get("page", s.get("source", "Unknown"))
                page_str = str(page)
                if page_str not in seen_pages:
                    seen_pages.add(page_str)
                    unique_pages.append(page_str)

            if unique_pages:
                source_text = "\n\n---\n📄 **Sources:** " + " · ".join([f"Page {p}" for p in unique_pages])
                yield source_text

        # Yield final confirmation to frontend
        if expect_json and user_db.get("current_sim_data"):
            db_steps = [s.get("step", "?") for s in user_db.get("current_sim_data", [])]
            yield f"\n<!--DB_STATE:{json.dumps({'total': len(user_db['current_sim_data']), 'steps': db_steps})}-->"

        # Yield input_data as trailing marker so frontend can display the badge
        if expect_json and input_data:
            yield f"\n<!--AXIOM_INPUT_DATA:{json.dumps(input_data)}-->"
        elif expect_json and not input_data:
            # For continuations, yield stored input data
            stored = user_db.get("input_data")
            if stored:
                yield f"\n<!--AXIOM_INPUT_DATA:{json.dumps(stored)}-->"

    return Response(generate(), mimetype="text/plain")


@chat_bp.route("/update-sanitized-graph", methods=["POST"])
@validate_session
def update_sanitized_graph():
    """Store the sanitized Mermaid graph from frontend after successful render.

    This ensures continuations use working graphs instead of raw LLM output.
    """
    data = request.get_json()
    session_id = g.session_id
    step_index = data.get("step_index")
    sanitized_code = data.get("sanitized_mermaid")

    if step_index is None or not sanitized_code:
        return jsonify({"error": "Missing step_index or sanitized_mermaid"}), 400

    session_manager = get_session_manager()
    user_db = session_manager.get_session(session_id)

    if not user_db or not user_db.get("current_sim_data"):
        return jsonify({"error": "No simulation data found"}), 400

    if step_index >= len(user_db["current_sim_data"]):
        return jsonify({"error": "Invalid step_index"}), 400

    # Store sanitized version alongside raw LLM output
    user_db["current_sim_data"][step_index]["mermaid_sanitized"] = sanitized_code

    return jsonify({"success": True})


@chat_bp.route("/difficulty-info", methods=["GET"])
def difficulty_info():
    """Return information about available difficulty levels."""
    return jsonify(
        {
            "difficulties": {
                "explorer": {
                    "name": "🌟 Explorer",
                    "tagline": "Fun & Friendly Learning",
                    "description": "Perfect for beginners! Uses games, analogies, and emojis to make algorithms approachable.",
                    "audience": "CS101/102 students, visual learners",
                    "features": [
                        "Simple vocabulary & short sentences",
                        "Real-world analogies (pizza delivery, video games)",
                        "Thought-provoking questions after each step",
                        "Clean, simple diagrams (~6 nodes)",
                    ],
                    "example_topic": "BFS as a neighborhood explorer",
                },
                "engineer": {
                    "name": "⚙️ Engineer",
                    "tagline": "Technical & Practical",
                    "description": "Industry-ready explanations with Big-O analysis, pseudocode, and real applications.",
                    "audience": "DS&A students, interview prep, developers",
                    "features": [
                        "Complexity analysis (Time/Space)",
                        "Pseudocode line references per step",
                        "Edge cases and invariants",
                        "Detailed diagrams (9-12 nodes)",
                    ],
                    "example_topic": "Dijkstra's with priority queue operations",
                },
                "architect": {
                    "name": "🏗️ Architect",
                    "tagline": "Deep Theory & Systems",
                    "description": "Research-level depth with mathematical rigor, hardware context, and scaling analysis.",
                    "audience": "Grad students, senior engineers, researchers",
                    "features": [
                        "Mathematical derivations",
                        "Hardware-aware (FLOPs, memory bandwidth)",
                        "Alternative algorithm comparisons",
                        "Complex diagrams (12-18 nodes)",
                    ],
                    "example_topic": "Transformer attention with tensor operations",
                },
            },
            "default": "engineer",
        }
    )
