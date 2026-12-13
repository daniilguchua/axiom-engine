"""Document-scoped lessons. Discard late responses when the user switches documents."""

from flask import Blueprint, g, jsonify, request

from core.config import get_session_manager
from core.decorators import rate_limit, validate_session

pdf_bp = Blueprint("pdf_lessons", __name__)


@pdf_bp.after_request
def private(response):
    response.headers["Cache-Control"] = "no-store"
    return response


@pdf_bp.post("/pdf/<action>")
@validate_session
@rate_limit(max_requests=60)
def pdf_action(action):
    data = request.get_json()
    session = get_session_manager().get_session(g.session_id)
    doc = session.get("document")
    if not doc or doc.uid != data.get("document_id"):
        return jsonify(error="This PDF is no longer open. Upload it again to continue."), 409
    page = data.get("page")
    if page is not None and (type(page) is not int or page not in doc.pages):
        return jsonify(error="That page has no readable text."), 400
    if action == "page" and page:
        return jsonify(page=page, text=doc.pages[page])
    level = data.get("level", "explorer")
    if level not in ("explorer", "engineer", "architect"):
        return jsonify(error="Choose a teaching level."), 400
    if action == "lesson":
        focus = data.get("focus", "")
        if not isinstance(focus, str) or len(focus) > 600:
            return jsonify(error="Use up to 600 characters."), 400
        try:
            result = doc.build(level, focus.strip(), page, data.get("mode"))
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
    elif action == "ask":
        lesson = doc.lesson
        index = data.get("index")
        if not lesson or data.get("lesson_id") != lesson["id"]:
            return jsonify(error="This lesson changed. Reopen the current step."), 409
        if type(index) is not int or not 0 <= index < len(lesson["steps"]):
            return jsonify(error="Select an existing lesson step."), 400
        question = data.get("question")
        turns = data.get("turns", [])
        if not isinstance(question, str) or not 0 < len(question.strip()) <= 1200 or not isinstance(turns, list):
            return jsonify(error="Ask a question of up to 1,200 characters."), 400
        recent = [
            {k: str(t.get(k, ""))[:750] for k in ("question", "answer")} for t in turns[-4:] if isinstance(t, dict)
        ]
        selection = None
        if data.get("node") is not None:
            nodes = lesson["steps"][index].get("diagram", [])
            node = data["node"]
            if type(node) is not int or not 0 <= node < len(nodes):
                return jsonify(error="Select a valid node."), 400
            selection = nodes[node]
        if "inputs" in lesson and data.get("cell") is not None:
            cell = data["cell"]
            values = lesson["inputs"]["values"]
            if type(cell) is not int or not 0 <= cell < len(values):
                return jsonify(error="Select a valid cell."), 400
            selection = dict(index=cell, value=values[cell])
        result = doc.ask(
            dict(lesson, level=level), index, question, selection, recent, str(data.get("attempt", ""))[:180]
        )
        result.update(index=index, lesson_id=lesson["id"])
    else:
        return jsonify(error="Unknown PDF action."), 404
    if session.get("document") is not doc:
        return jsonify(error="The document changed. Reload the lesson."), 409
    return jsonify(result)
