"""Registers dons studio with FreeHand: its status and start routes, so the drawer can bring the local panel up
itself when port 7878 is not answering."""
from __future__ import annotations

import socket
from typing import Any

PORT = 7878


def _open() -> bool:
    try:
        with socket.create_connection(("127.0.0.1", PORT), timeout=0.4):
            return True
    except OSError:
        return False


def _status(ctx: dict[str, Any]) -> dict[str, Any]:
    return {"up": _open(), "port": PORT}


def _start(ctx: dict[str, Any]) -> dict[str, Any]:
    from freehand import addons as host
    try:
        return {"ok": True, "detail": host.start_service("dons")}
    except Exception as exc:  # AddonError or an OS error, said as data for the panel
        return {"ok": False, "detail": str(exc)}


def register(api: Any) -> None:
    api.route("GET", "/api/addons/dons/status", _status)
    api.route("POST", "/api/addons/dons/start", _start)
