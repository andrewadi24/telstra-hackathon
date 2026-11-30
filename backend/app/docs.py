"""API documentation: a guided walkthrough plus Swagger UI at /api/swagger."""
from pathlib import Path

from flask import Blueprint, redirect, send_from_directory

DOCS_DIR = Path(__file__).parent / "apidocs"

docs = Blueprint("docs", __name__)


@docs.get("/swagger")
def swagger_redirect():
    return redirect("/api/swagger/", code=308)


@docs.get("/swagger/")
def swagger():
    return send_from_directory(DOCS_DIR, "index.html", max_age=0)


@docs.get("/openapi.json")
def openapi():
    return send_from_directory(DOCS_DIR, "openapi.json", max_age=0)
