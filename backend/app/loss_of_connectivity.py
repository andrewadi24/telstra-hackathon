"""Emit a simulated callback to the running local backend.

From backend/: python -m app.loss_of_connectivity <group id> +61412345678
The subscription specification describes registration. This callback body is
the demo's own event format.
"""
import argparse
import time

import requests


def mock_telstra_loss_of_connectivity(group_id, phone):
    response = requests.post(
        "http://localhost:5000/api/webhooks/telstra_loss_of_connectivity",
        params={"group": group_id},
        json={"phone": phone, "observedAt": time.time_ns() // 1_000_000},
        timeout=5,
    )
    response.raise_for_status()
    return response.json()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("group_id", help="The trip's group ID")
    parser.add_argument("phone", help="Phone number of the member who lost connection")
    args = parser.parse_args()
    print(mock_telstra_loss_of_connectivity(args.group_id, args.phone))
