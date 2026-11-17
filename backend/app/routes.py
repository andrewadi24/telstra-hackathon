from flask import Blueprint, jsonify

api = Blueprint("api", __name__)


@api.get("/health")
def health():
    return jsonify(status="ok")


@api.get("/webhooks/telstra_loss_of_connectivity")
def telstra_loss_of_connectivity():
    """
    This endpoint is called by Telstra when a loss of connectivity event occurs.
    This function should send a notifiaction to all users in the group / trip when a member of the group / trip loses connectivity.
    """
    return jsonify(status="ok")


