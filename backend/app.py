import os
import time
import threading
import logging
from typing import Any, Dict, Optional

import requests
from dotenv import load_dotenv
from flask import Flask, jsonify, request, render_template

# Load backend/.env reliably regardless of current working directory.
load_dotenv(os.path.join(os.path.dirname(__file__), ".env"))

# Serve frontend from backend for convenience
FRONTEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "frontend"))

app = Flask(
    __name__,
    static_folder=os.path.join(FRONTEND_DIR, "static"),
    static_url_path="/static",
    template_folder=os.path.join(FRONTEND_DIR, "templates"),
)
app.logger.setLevel(logging.INFO)

API_BASE = "https://api.100ms.live/v2"

HMS_MANAGEMENT_TOKEN = os.getenv("HMS_MANAGEMENT_TOKEN", "").strip()
HMS_TEMPLATE_ID = os.getenv("HMS_TEMPLATE_ID", "").strip()
HMS_REGION = os.getenv("HMS_REGION", "auto").strip()

DEFAULT_DURATION_MINUTES = int(os.getenv("DEFAULT_DURATION_MINUTES", "5"))
WARNING_LAST_SECONDS = int(os.getenv("WARNING_LAST_SECONDS", "120"))

FLASK_HOST = os.getenv("FLASK_HOST", "127.0.0.1")
FLASK_PORT = int(os.getenv("FLASK_PORT", "5000"))
FLASK_DEBUG = os.getenv("FLASK_DEBUG", "1") == "1"

# Simple in-memory store for demo (prod: Redis/DB)
SESSIONS: Dict[str, Dict[str, Any]] = {}


def _auth_headers() -> Dict[str, str]:
    if not HMS_MANAGEMENT_TOKEN:
        raise RuntimeError("Missing HMS_MANAGEMENT_TOKEN in .env")
    return {
        "Authorization": f"Bearer {HMS_MANAGEMENT_TOKEN}",
        "Content-Type": "application/json",
    }


def _safe_json(resp: requests.Response) -> Any:
    try:
        return resp.json()
    except Exception:
        return {"raw": resp.text}


def _http_error_payload(resp: requests.Response, prefix: str) -> Dict[str, Any]:
    body = _safe_json(resp)
    return {"error": prefix, "status": resp.status_code, "body": body}


def _request(method: str, url: str, *, json_body: Optional[dict] = None, timeout: int = 20) -> requests.Response:
    try:
        return requests.request(method, url, headers=_auth_headers(), json=json_body, timeout=timeout)
    except requests.Timeout as e:
        raise RuntimeError(f"Timeout calling 100ms API: {e}") from e
    except requests.RequestException as e:
        raise RuntimeError(f"Network error calling 100ms API: {e}") from e


def create_room(name: Optional[str], description: str) -> Dict[str, Any]:
    payload: Dict[str, Any] = {"template_id": HMS_TEMPLATE_ID}
    if name:
        payload["name"] = name
    if description:
        payload["description"] = description
    if HMS_REGION and HMS_REGION != "auto":
        payload["region"] = HMS_REGION

    resp = _request("POST", f"{API_BASE}/rooms", json_body=payload)
    if not resp.ok:
        raise ValueError(_http_error_payload(resp, "100ms_create_room_failed"))
    return resp.json()


def create_room_codes(room_id: str) -> Dict[str, Any]:
    resp = _request("POST", f"{API_BASE}/room-codes/room/{room_id}")
    if not resp.ok:
        raise ValueError(_http_error_payload(resp, "100ms_create_room_codes_failed"))
    return resp.json()


def get_room_codes(room_id: str) -> Dict[str, Any]:
    resp = _request("GET", f"{API_BASE}/room-codes/room/{room_id}")
    if not resp.ok:
        raise ValueError(_http_error_payload(resp, "100ms_get_room_codes_failed"))
    return resp.json()


def disable_room(room_id: str) -> Dict[str, Any]:
    resp = _request("POST", f"{API_BASE}/rooms/{room_id}", json_body={"enabled": False})
    if not resp.ok:
        raise ValueError(_http_error_payload(resp, "100ms_disable_room_failed"))
    return resp.json()


def _schedule_auto_disable(room_id: str, duration_seconds: int) -> None:
    def job():
        time.sleep(duration_seconds)
        s = SESSIONS.get(room_id)
        if not s or s.get("ended"):
            return
        try:
            app.logger.info("Auto-disabling room %s", room_id)
            disable_room(room_id)
            s["ended"] = True
            s["ended_at"] = int(time.time())
        except Exception as e:
            app.logger.exception("Auto-disable failed for %s: %s", room_id, e)

    threading.Thread(target=job, daemon=True).start()


def _extract_role_codes(room_codes_response: Dict[str, Any]) -> Dict[str, str]:
    data = room_codes_response.get("data")
    if not isinstance(data, list):
        return {}
    role_to_code: Dict[str, str] = {}
    for item in data:
        role = (item.get("role") or "").strip().lower()
        code = (item.get("code") or "").strip()
        if role and code:
            role_to_code[role] = code
    return role_to_code


def _serialize_session(session: Dict[str, Any], now_ts: Optional[int] = None) -> Dict[str, Any]:
    now = int(time.time()) if now_ts is None else now_ts
    data = dict(session)

    ends_at = data.get("ends_at")
    ended = bool(data.get("ended"))

    if ended:
        data["remaining_seconds"] = 0
        data["status"] = "ended"
    elif isinstance(ends_at, int):
        remaining = max(0, ends_at - now)
        data["remaining_seconds"] = remaining
        data["status"] = "running" if remaining > 0 else "expired"
    else:
        data["remaining_seconds"] = None
        data["status"] = "unknown"

    return data


@app.get("/health")
def health():
    return jsonify({"ok": True})


@app.get("/api/sessions")
def api_sessions():
    now = int(time.time())
    items = [_serialize_session(s, now) for s in SESSIONS.values()]
    items.sort(key=lambda x: x.get("created_at", 0), reverse=True)
    return jsonify({"count": len(items), "sessions": items})


@app.get("/api/session/<room_id>")
def api_session_detail(room_id: str):
    s = SESSIONS.get(room_id)
    if s is None:
        return jsonify({"error": "session_not_found", "room_id": room_id}), 404
    return jsonify({"session": _serialize_session(s)})


@app.post("/api/create_session")
def api_create_session():
    body = request.get_json(silent=True) or {}
    name = (body.get("room_name") or "").strip() or f"video-room-{int(time.time())}"
    desc = (body.get("description") or "").strip()
    duration_minutes = body.get("duration_minutes")

    try:
        duration_minutes = int(duration_minutes) if duration_minutes is not None else DEFAULT_DURATION_MINUTES
    except Exception:
        duration_minutes = DEFAULT_DURATION_MINUTES
    if duration_minutes not in (5, 10):
        duration_minutes = DEFAULT_DURATION_MINUTES

    if not HMS_TEMPLATE_ID:
        return jsonify({"error": "missing_template_id", "message": "HMS_TEMPLATE_ID is missing in .env"}), 400

    try:
        room = create_room(name=name, description=desc)
        room_id = room["id"]

        codes_resp = create_room_codes(room_id)
        role_map = _extract_role_codes(codes_resp)

        now = int(time.time())
        duration_seconds = duration_minutes * 60
        ends_at = now + duration_seconds

        SESSIONS[room_id] = {
            "room_id": room_id,
            "room_name": room.get("name", name),
            "created_at": now,
            "ends_at": ends_at,
            "duration_seconds": duration_seconds,
            "warning_last_seconds": WARNING_LAST_SECONDS,
            "ended": False,
        }

        _schedule_auto_disable(room_id, duration_seconds)

        return jsonify({"room": room, "room_codes": codes_resp.get("data", []), "role_codes": role_map, "session": SESSIONS[room_id]})
    except ValueError as ve:
        payload = ve.args[0] if ve.args else {"error": "unknown"}
        status = int(payload.get("status", 502))
        return jsonify(payload), status
    except Exception as e:
        app.logger.exception("create_session failed: %s", e)
        return jsonify({"error": "server_error", "message": str(e)}), 500


@app.get("/api/room_codes/<room_id>")
def api_room_codes(room_id: str):
    try:
        codes_resp = get_room_codes(room_id)
        role_map = _extract_role_codes(codes_resp)
        return jsonify({"room_id": room_id, "room_codes": codes_resp.get("data", []), "role_codes": role_map})
    except ValueError as ve:
        payload = ve.args[0] if ve.args else {"error": "unknown"}
        status = int(payload.get("status", 502))
        return jsonify(payload), status
    except Exception as e:
        app.logger.exception("get_room_codes failed: %s", e)
        return jsonify({"error": "server_error", "message": str(e)}), 500


@app.post("/api/end")
def api_end():
    body = request.get_json(silent=True) or {}
    room_id = (body.get("room_id") or "").strip()
    if not room_id:
        return jsonify({"error": "room_id_required"}), 400

    s = SESSIONS.get(room_id)
    if s and s.get("ended"):
        return jsonify({"ok": True, "already_ended": True})

    try:
        resp = disable_room(room_id)
        if s is None:
            SESSIONS[room_id] = {"room_id": room_id}
        SESSIONS[room_id]["ended"] = True
        SESSIONS[room_id]["ended_at"] = int(time.time())
        return jsonify({"ok": True, "disabled_room": resp})
    except ValueError as ve:
        payload = ve.args[0] if ve.args else {"error": "unknown"}
        status = int(payload.get("status", 502))
        return jsonify(payload), status
    except Exception as e:
        app.logger.exception("end failed: %s", e)
        return jsonify({"error": "server_error", "message": str(e)}), 500


@app.get("/")
def serve_index():
    return render_template("index.html")


@app.get("/favicon.ico")
def favicon():
    return ("", 204)


if __name__ == "__main__":
    app.run(host=FLASK_HOST, port=FLASK_PORT, debug=FLASK_DEBUG)
