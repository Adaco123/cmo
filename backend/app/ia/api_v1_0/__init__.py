from flask import Blueprint

ia_bp = Blueprint("ia", __name__)

from app.ia.api_v1_0 import resources  # noqa: E402,F401