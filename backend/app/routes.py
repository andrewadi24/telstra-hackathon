from flask import Blueprint, current_app, jsonify
import requests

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

@api.get("/location/<phone_number>")
def one_location(phone_number):
    token = current_app.config["TELSTRA_LOCATION_TOKEN"]
    if not token:
        return jsonify(error="Telstra location lookup is not configured."), 503

    headers = {
        'Accept': '*/*',
        'Content-Type': 'application/json',
        'Authorization': f'Bearer {token}',
        'x-correlator': 'b4333c46-49c0-4f62-80d7-f0ef930f1c46',
    }

    json_data = {
        'device': {
            'phoneNumber': phone_number,
        },
    }

    try:
        response = requests.post(
            'https://prod.okapi.ogw.evolve.okapi.telstra.com/telstradev/v1/sandbox/location-retrieval/retrieve',
            headers=headers,
            json=json_data,
            timeout=5,
        )
        return jsonify(response.json()), response.status_code
    except requests.exceptions.JSONDecodeError:
        return jsonify(error="Telstra returned an invalid location response."), 502
    except requests.exceptions.RequestException:
        return jsonify(error="Failed to connect to Telstra API."), 502
