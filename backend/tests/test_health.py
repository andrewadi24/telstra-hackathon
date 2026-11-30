def test_health(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json == {"status": "ok"}


def test_errors_are_always_json(client):
    missing = client.get("/api/nope")
    assert missing.status_code == 404 and missing.json == {"error": "No such API route."}
    wrong_method = client.put("/api/groups")
    assert wrong_method.status_code == 405 and "error" in wrong_method.json
