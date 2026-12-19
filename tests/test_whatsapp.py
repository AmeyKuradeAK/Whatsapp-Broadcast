import asyncio

import pytest

from app.config import settings
from app.services.whatsapp import WhatsAppAPIError, WhatsAppService


@pytest.mark.asyncio
async def test_mark_as_read_api_request():
    service = WhatsAppService()
    service._send_request = lambda payload: _return_payload(payload)
    result = await service.mark_as_read("wamid-read")
    assert result["status"] == "read"
    assert result["message_id"] == "wamid-read"


@pytest.mark.asyncio
async def test_send_text_api_request():
    service = WhatsAppService()
    service._send_request = lambda payload: _return_payload(payload)
    result = await service.send_text_message("15551234567", "Hello")
    assert result["type"] == "text"
    assert result["text"]["body"] == "Hello"


async def _return_payload(payload):
    return payload


class FakeResponse:
    def __init__(self, status, data):
        self.status = status
        self.data = data

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, traceback):
        return False

    async def json(self, content_type=None):
        return self.data


class FakeSession:
    def __init__(self, response):
        self.response = response

    def post(self, *args, **kwargs):
        return self.response


@pytest.mark.asyncio
async def test_meta_oauth_error_handling(monkeypatch):
    monkeypatch.setattr(settings, "WHATSAPP_API_MAX_RETRIES", 0)
    service = WhatsAppService()
    service._session = FakeSession(FakeResponse(401, {"error": {
        "code": 190,
        "type": "OAuthException",
        "message": "Authentication Error",
        "fbtrace_id": "trace-id",
    }}))
    with pytest.raises(WhatsAppAPIError) as error:
        await service.send_text_message("15551234567", "Hello")
    assert error.value.status == 401
    assert error.value.error["code"] == 190


@pytest.mark.asyncio
async def test_meta_non_200_response(monkeypatch):
    monkeypatch.setattr(settings, "WHATSAPP_API_MAX_RETRIES", 0)
    service = WhatsAppService()
    service._session = FakeSession(FakeResponse(400, {"error": {"code": 100, "message": "Bad request"}}))
    with pytest.raises(WhatsAppAPIError) as error:
        await service.send_text_message("15551234567", "Hello")
    assert error.value.status == 400


@pytest.mark.asyncio
async def test_timeout_handling():
    class TimeoutSession:
        def post(self, *args, **kwargs):
            return TimeoutContext()

    class TimeoutContext:
        async def __aenter__(self):
            raise asyncio.TimeoutError

        async def __aexit__(self, exc_type, exc, traceback):
            return False

    service = WhatsAppService()
    service._session = TimeoutSession()
    with pytest.raises(asyncio.TimeoutError):
        await service.send_text_message("15551234567", "Hello")
