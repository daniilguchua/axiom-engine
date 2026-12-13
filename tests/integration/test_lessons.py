import json
from unittest.mock import Mock, patch

import pytest

from core.config import get_session_manager


@pytest.fixture
def question(flask_client):
    trace = flask_client.post("/lesson", json={"kind": "dijkstra"}).get_json()
    return dict(
        session_id="guided-test",
        kind="dijkstra",
        revision=trace["revision"],
        inputs=trace["inputs"],
        index=1,
        selected="C",
        question="But the edge still says 5?",
        request_id="q1",
        turns=[{"question": "Why C?", "answer": "Compare routes."}],
    )


def test_tutor_uses_verified_state(flask_client, question):
    with patch("routes.lessons.get_genai_client") as client:
        call = client.return_value.models.generate_content
        call.return_value.text = json.dumps(dict(answer="Two routes.", highlight=["C", "AB", "bogus"]))
        response = flask_client.post("/tutor", json={**question, "state": {"costs": {"C": 99}}})
        assert response.status_code == 200
        assert response.json == dict(answer="Two routes.", source="ai", highlight=["C", "AB"], index=1, request_id="q1")
        actual = json.loads(call.call_args.kwargs["contents"])
        assert actual["state"]["costs"]["C"] == 3
        assert actual["previous"]["costs"]["C"] == 5
        assert actual["recent"] == question["turns"]


@pytest.mark.parametrize(
    "update", [{"index": -1}, {"index": True}, {"revision": "old"}, {"selected": "X"}, {"index": 5}, {"question": ""}]
)
def test_invalid_snapshot_is_not_sent(flask_client, question, update):
    with patch("routes.lessons.get_genai_client") as client:
        assert flask_client.post("/tutor", json={**question, **update}).status_code == 400
        client.assert_not_called()


def test_unconfigured_and_timeout(flask_client, question):
    mock = Mock()
    mock.models.generate_content.side_effect = TimeoutError()
    for client in [None, mock]:
        with patch("routes.lessons.get_genai_client", return_value=client):
            response = flask_client.post("/tutor", json=question)
            assert response.json["source"] == "lesson"
            assert "compare 3" in response.json["answer"].lower()


def test_rewind_chat_and_inspection(flask_client):
    session = "rewind-test"
    data = get_session_manager().get_session(session)
    data.update(
        current_sim_data=[dict(instruction=f"Step {i}", step=i - 1) for i in range(1, 9)],
        current_step_index=7,
        simulation_active=True,
    )
    visible = {"index": 1, "instruction": "Step 2"}
    with (
        patch("core.config.get_configured_api_key", return_value="test"),
        patch("core.config.get_genai_client") as client,
    ):
        call = client.return_value.models.generate_content_stream
        call.return_value = [Mock(text="Look at B.")]
        result = flask_client.post(
            "/chat", json={"session_id": session, "visible_step": visible, "message": "What happens next?"}
        )
        assert b"Look at B" in result.data
        prompt = call.call_args.kwargs["contents"]
        assert "Step 2" in prompt and "Step 8" not in prompt
        assert len(data["current_sim_data"]) == 8
    with patch("routes.lessons.get_genai_client", return_value=None):
        req = dict(**visible, session_id=session, kind="playlist", selected="B", question="What is B?")
        assert flask_client.post("/tutor", json=req).json["answer"] == "Step 2"
        assert flask_client.post("/tutor", json={**req, "session_id": "unrelated"}).status_code == 400


def test_document_content_stays_out_of_shared_cache_and_history(flask_client):
    session_id = "private-lesson"
    session = get_session_manager().get_session(session_id)
    session["vector_store"] = object()
    session["current_sim_data"] = [{"instruction": "Course notes", "is_final": True}]
    for path in ["/confirm-complete", "/log-graph", "/repair-tier-result", "/repair-failed", "/repair-success"]:
        response = flask_client.post(path, json={"session_id": session_id})
        assert response.json == {"status": "private"}
    result = flask_client.post("/reset", json={"session_id": session_id, "forget_document": True})
    assert result.status_code == 200
    assert get_session_manager().get_session(session_id)["vector_store"] is None


def test_timeout_retries_once_and_remembers_service_failure(flask_client, question, monkeypatch):
    monkeypatch.setenv("GEMINI_FAST_MODEL", "test-primary")
    monkeypatch.setenv("GEMINI_FALLBACK_MODEL", "test-backup")
    with patch("routes.lessons.get_genai_client") as client:
        generate = client.return_value.models.generate_content
        answer = Mock(text=json.dumps(dict(answer="Take B.", highlight=["B"])))
        generate.side_effect = [TimeoutError(), answer, answer]
        for _ in range(2):
            assert flask_client.post("/tutor", json=question).json["source"] == "ai"
        assert [call.kwargs["model"] for call in generate.call_args_list] == [
            "test-primary",
            "test-backup",
            "test-backup",
        ]


def test_larger_lessons(flask_client):
    nodes = list("ABCDEFGHIJKLMNO")
    edges = [[a, b, 1] for a, b in zip(nodes[:-1], nodes[1:], strict=True)]
    trace = flask_client.post(
        "/lesson", json=dict(kind="dijkstra", inputs=dict(nodes=nodes, edges=edges, start="A", end="O"))
    ).json
    assert trace["steps"][-1]["costs"]["O"] == 14
    values = list(range(32))
    search = flask_client.post("/lesson", json=dict(kind="binary", inputs=dict(values=values, target=31))).json
    assert search["steps"][-1]["mid"] == 31
    assert (
        flask_client.post("/lesson", json=dict(kind="binary", inputs=dict(values=values + [32], target=31))).status_code
        == 400
    )
