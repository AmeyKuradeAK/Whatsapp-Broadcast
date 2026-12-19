"""FastAPI webhook endpoints for Meta WhatsApp Cloud API."""

import hashlib
import hmac
from typing import Optional

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse, PlainTextResponse

from app.config import settings
from app.services.message_handler import MessageHandler
from app.utils.logger import logger

router = APIRouter()
message_handler = MessageHandler()


@router.get("")
async def verify_webhook(
    hub_mode: Optional[str] = Query(default=None, alias="hub.mode"),
    hub_verify_token: Optional[str] = Query(default=None, alias="hub.verify_token"),
    hub_challenge: Optional[str] = Query(default=None, alias="hub.challenge"),
):
    if not hub_mode or not hub_verify_token or not hub_challenge:
        raise HTTPException(status_code=400, detail="Missing webhook verification parameter")
    if hub_mode != "subscribe":
        raise HTTPException(status_code=400, detail="Invalid hub.mode")
    if not hmac.compare_digest(hub_verify_token, settings.WEBHOOK_VERIFY_TOKEN):
        raise HTTPException(status_code=403, detail="Invalid verify token")
    return PlainTextResponse(content=hub_challenge, status_code=200)


@router.post("")
async def receive_message(request: Request):
    raw_body = await request.body()
    if settings.WHATSAPP_APP_SECRET or settings.ENVIRONMENT == "production":
        signature = request.headers.get("X-Hub-Signature-256")
        if not verify_signature(raw_body, signature):
            logger.warning("Rejected webhook with invalid X-Hub-Signature-256")
            raise HTTPException(status_code=403, detail="Invalid webhook signature")

    try:
        body = await request.json()
    except ValueError:
        logger.warning("Ignoring webhook with invalid JSON")
        return JSONResponse(content={"status": "ok"}, status_code=200)

    if not isinstance(body, dict) or body.get("object") not in (None, "whatsapp_business_account"):
        logger.info("Ignoring unsupported webhook object")
        return JSONResponse(content={"status": "ok"}, status_code=200)

    try:
        for entry in body.get("entry", []):
            for change in entry.get("changes", []):
                value = change.get("value", {})
                for message in value.get("messages", []):
                    await message_handler.process_message(message, value)
                for status in value.get("statuses", []):
                    await message_handler.process_status(status)
                if value.get("errors"):
                    logger.warning("Webhook contained Meta errors: %s", _safe_error_summary(value["errors"]))
    except Exception:
        logger.error("Error processing webhook event", exc_info=True)

    return JSONResponse(content={"status": "ok"}, status_code=200)


def verify_signature(payload: bytes, signature: Optional[str]) -> bool:
    """Verify X-Hub-Signature-256 using the Meta App Secret."""
    if not settings.WHATSAPP_APP_SECRET or not signature:
        return False
    prefix, separator, provided_digest = signature.partition("=")
    if prefix != "sha256" or not separator or len(provided_digest) != 64:
        return False
    expected_digest = hmac.new(
        settings.WHATSAPP_APP_SECRET.encode(), payload, hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest(expected_digest, provided_digest)


def _safe_error_summary(errors: list) -> list:
    return [
        {
            "code": error.get("code"),
            "title": error.get("title"),
            "message": error.get("message"),
        }
        for error in errors
        if isinstance(error, dict)
    ]
