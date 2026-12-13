"""Exercise the actual PDF extraction, navigation, question and removal paths with network boundaries mocked."""

from pathlib import Path
from unittest.mock import patch

import pytest

from core.pdf_lessons import CourseDocument, relevant_excerpt


@pytest.fixture
def document(flask_client):
    file = Path(__file__).resolve().parents[2] / "static" / "axiom-search-lab.pdf"
    with (
        patch("routes.upload.build_vector_index", return_value=(object(), 3)),
        patch("core.config.get_configured_api_key", return_value="test"),
        file.open("rb") as f,
    ):
        r = flask_client.post("/upload", data={"session_id": "reader", "file": (f, "notes.pdf")})
    assert r.status_code == 200
    assert r.json["readable_pages"] == [1, 2, 3]
    return {"session_id": "reader", "document_id": r.json["document_id"]}


def plan():
    return {
        "title": "Search",
        "steps": [
            {
                "label": "Check",
                "heading": "Why this value?",
                "explanation": "Use sorted order.",
                "cue": "Compare",
                "passage": i,
                "diagram": [{"label": v, "detail": "Explanation"} for v in ["start", "compare", "discard"]],
                "choices": ["Left", "Right", "Found"],
                "correct": 1,
                "question": "Which way?",
                "feedback": "Too small.",
            }
            for i in [1, 2]
        ],
    }


def test_source_annotated_answer_and_reset(flask_client, document):
    with patch("core.pdf_lessons.generate", side_effect=[plan(), dict(answer="Use 43.", passages=[1, 1])]) as model:
        result = flask_client.post("/pdf/lesson", json=document)
        assert result.headers["Cache-Control"] == "no-store"
        lesson = result.json
        q = dict(**document, lesson_id=lesson["id"], index=0, node=1, question="Explain.", level="architect")
        response = flask_client.post("/pdf/ask", json=q).json
        assert model.call_args.args[1]["selection"]["label"] == "compare"
        assert model.call_args.args[1]["level"] == "architect"
        assert len(response["evidence"]) == 1
        evidence = response["evidence"][0]
        page = flask_client.post("/pdf/page", json=dict(**document, page=evidence["page"])).json
        assert evidence["quote"] in page["text"]
    assert flask_client.post("/pdf/page", json={**document, "session_id": "another", "page": 1}).status_code == 409
    assert flask_client.post("/reset", json={**document, "forget_document": True}).status_code == 200
    assert flask_client.post("/pdf/ask", json=q).status_code == 409


def test_checked_example_preserves_map_and_question_scope(flask_client, document):
    with patch("core.pdf_lessons.generate", return_value=plan()):
        lesson = flask_client.post("/pdf/lesson", json=document).json
    ex = flask_client.post("/pdf/lesson", json=dict(**document, mode="example")).json
    assert ex["inputs"]["target"] == 43
    assert [s["view"]["mid"] for s in ex["steps"]] == [3, 5]
    assert "43" in ex["steps"][0]["evidence"]["quote"]
    q = dict(**document, index=1, lesson_id=ex["id"], cell=5, question="This?")
    with patch("core.pdf_lessons.generate", return_value=dict(answer="Invented", passages=[999])) as model:
        r = flask_client.post("/pdf/ask", json=q)
        assert model.call_args.args[1]["selection"] == {"index": 5, "value": 43}
        assert r.json["source"] == "reading"
    restored = flask_client.post("/pdf/lesson", json=dict(**document, mode="overview")).json
    assert restored == lesson
    assert flask_client.post("/pdf/ask", json=q).status_code == 409


def test_topic_scope_and_model_outage(flask_client, document):
    with patch("core.pdf_lessons.generate", return_value=None):
        r = flask_client.post("/pdf/lesson", json=dict(**document, page=3))
        assert r.json["source"] == "reading"
        assert all(s["evidence"]["page"] == 3 for s in r.json["steps"])
    assert flask_client.post("/pdf/page", json=dict(**document, page=False)).status_code == 400


def test_physical_numbering_and_long_text():
    text = " ".join(["Keep the original indices."] * 650)
    doc = CourseDocument([text, "New example."], [{"page": 2}, {"page": 9}], object())
    assert len(doc.context()) <= 18
    assert list(doc.pages) == [2, 9]
    assert all(relevant_excerpt(p, "indices")["quote"] in doc.pages[p["page"]] for p in doc.passages.values())
    assert any(p["page"] == 9 for p in doc.context("new example").values())


@pytest.mark.parametrize(
    "text",
    [
        "Binary search [8,3] target is 3",
        "Binary search [1, 5]",
        "A recipe [2, 4] target 4",
        "Binary search [1,4] target is 4.2",
    ],
)
def test_unverified_inputs_do_not_generate_trace(text):
    doc = CourseDocument([text], [{"page": 1}], object())
    assert doc.search_example(doc.passages) is None
