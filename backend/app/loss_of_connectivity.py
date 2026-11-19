"""Emit a simulated callback to the running local backend.

From backend/: python -m app.loss_of_connectivity 4
The subscription specification describes registration. This callback body is
the demo's own event format.
"""
import argparse
import time

import requests


def mock_telstra_loss_of_connectivity(member_id="4"):
    response = requests.post(
        "http://localhost:5000/api/webhooks/telstra_loss_of_connectivity",
        json={"memberId": member_id, "observedAt": time.time_ns() // 1_000_000},
        timeout=5,
    )
    response.raise_for_status()
    return response.json()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("member_id")
    print(mock_telstra_loss_of_connectivity(parser.parse_args().member_id))
