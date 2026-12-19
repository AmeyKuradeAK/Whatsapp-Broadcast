import hashlib
import hmac
import json

from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from app.routers import webhook


client = TestClient(app)


class RecordingHandler:
    def __init__(self):
        self.messages = []
        self.statuses = []

    async def process_message(self, message, value):
        self.messages.append(message)

    async def process_status(self, status):
        self.statuses.append(status)


def test_webhook_verification_success(monkeypatch):
    monkeypatch.setattr(settings, "WEBHOOK_VERIFY_TOKEN", "test-token")
    response = client.get(
        "/webhook",
        params={
            "hub.mode": "subscribe",
            "hub.verify_token": "test-token",
            "hub.challenge": "challenge-value",
        },
    )
    assert response.status_code == 200
    assert response.text == "challenge-value"


def test_webhook_verification_failure(monkeypatch):
    monkeypatch.setattr(settings, "WEBHOOK_VERIFY_TOKEN", "test-token")
    response = client.get(
        "/webhook",
        params={
            "hub.mode": "subscribe",
            "hub.verify_token": "wrong-token",
            "hub.challenge": "challenge-value",
        },
    )
    assert response.status_code == 403


def test_webhook_verification_missing_parameters():
    response = client.get("/webhook")
    assert response.status_code == 400


def test_valid_message_webhook(monkeypatch):
    handler = RecordingHandler()
    monkeypatch.setattr(webhook, "message_handler", handler)
    body = {
        "object": "whatsapp_business_account",
        "entry": [{"changes": [{"value": {"messages": [{"id": "wamid-1", "type": "text"}]}}]}],
    }
    response = client.post("/webhook", json=body)
    assert response.status_code == 200
    assert handler.messages[0]["id"] == "wamid-1"


def test_duplicate_message_webhook(monkeypatch):
    handler = RecordingHandler()
    seen = set()

    async def process_message(message, value):
        if message["id"] not in seen:
            seen.add(message["id"])
            handler.messages.append(message)

    handler.process_message = process_message
    monkeypatch.setattr(webhook, "message_handler", handler)
    body = {
        "object": "whatsapp_business_account",
        "entry": [{"changes": [{"value": {"messages": [{"id": "wamid-2", "type": "text"}]}}]}],
    }
    assert client.post("/webhook", json=body).status_code == 200
    assert client.post("/webhook", json=body).status_code == 200
    assert len(handler.messages) == 1


def test_status_webhook_is_separate(monkeypatch):
    handler = RecordingHandler()
    monkeypatch.setattr(webhook, "message_handler", handler)
    body = {
        "object": "whatsapp_business_account",
        "entry": [{"changes": [{"value": {"statuses": [{"id": "wamid-3", "status": "delivered"}]}}]}],
    }
    response = client.post("/webhook", json=body)
    assert response.status_code == 200
    assert handler.statuses[0]["status"] == "delivered"
    assert handler.messages == []


def test_invalid_signature_rejected(monkeypatch):
    monkeypatch.setattr(settings, "WHATSAPP_APP_SECRET", "app-secret")
    response = client.post(
        "/webhook",
        content=b'{"object":"whatsapp_business_account"}',
        headers={"X-Hub-Signature-256": "sha256=" + ("0" * 64)},
    )
    assert response.status_code == 403


def test_valid_signature_accepted(monkeypatch):
    secret = "app-secret"
    monkeypatch.setattr(settings, "WHATSAPP_APP_SECRET", secret)
    payload = json.dumps({"object": "whatsapp_business_account", "entry": []}).encode()
    digest = hmac.new(secret.encode(), payload, hashlib.sha256).hexdigest()
    response = client.post(
        "/webhook",
        content=payload,
        headers={"X-Hub-Signature-256": f"sha256={digest}"},
    )
    assert response.status_code == 200
