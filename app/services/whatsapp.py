"""WhatsApp Cloud API client."""

import asyncio
from typing import Dict, List, Optional

import aiohttp

from app.config import get_whatsapp_api_url, settings
from app.utils.logger import logger


class WhatsAppAPIError(Exception):
    """A safe representation of a failed Meta API request."""

    def __init__(self, status: int, error: Dict):
        self.status = status
        self.error = error
        super().__init__(
            f"Meta API request failed: HTTP {status}, "
            f"code={error.get('code')}, type={error.get('type')}, "
            f"message={error.get('message')}"
        )


class WhatsAppService:
    """Service for interacting with WhatsApp Cloud API."""

    def __init__(self):
        self.api_url = get_whatsapp_api_url()
        self.headers = {
            "Authorization": f"Bearer {settings.WHATSAPP_API_TOKEN}",
            "Content-Type": "application/json",
        }
        self._session: Optional[aiohttp.ClientSession] = None

    async def _get_session(self) -> aiohttp.ClientSession:
        if self._session is None or getattr(self._session, "closed", False):
            timeout = aiohttp.ClientTimeout(total=settings.WHATSAPP_API_TIMEOUT_SECONDS)
            self._session = aiohttp.ClientSession(timeout=timeout)
        return self._session

    async def close(self) -> None:
        if self._session and not self._session.closed:
            await self._session.close()

    async def send_text_message(self, to: str, message: str, preview_url: bool = False) -> dict:
        payload = self._message_payload(
            to,
            "text",
            {"preview_url": preview_url, "body": message},
        )
        return await self._send_request(payload)

    async def send_image(
        self,
        to: str,
        image_url: Optional[str] = None,
        image_id: Optional[str] = None,
        caption: Optional[str] = None,
    ) -> dict:
        image_data = self._media_data(image_url, image_id, "image")
        if caption:
            image_data["caption"] = caption
        return await self._send_request(self._message_payload(to, "image", image_data))

    async def send_document(
        self,
        to: str,
        document_url: Optional[str] = None,
        document_id: Optional[str] = None,
        filename: Optional[str] = None,
        caption: Optional[str] = None,
    ) -> dict:
        document_data = self._media_data(document_url, document_id, "document")
        if filename:
            document_data["filename"] = filename
        if caption:
            document_data["caption"] = caption
        return await self._send_request(
            self._message_payload(to, "document", document_data)
        )

    async def send_buttons(
        self,
        to: str,
        body_text: str,
        buttons: List[Dict[str, str]],
        header_text: Optional[str] = None,
        footer_text: Optional[str] = None,
    ) -> dict:
        if not 1 <= len(buttons) <= 3:
            raise ValueError("Interactive button messages require 1 to 3 buttons")
        interactive = {
            "type": "button",
            "body": {"text": body_text},
            "action": {
                "buttons": [
                    {
                        "type": "reply",
                        "reply": {"id": button["id"], "title": button["title"]},
                    }
                    for button in buttons
                ]
            },
        }
        if header_text:
            interactive["header"] = {"type": "text", "text": header_text}
        if footer_text:
            interactive["footer"] = {"text": footer_text}
        return await self._send_request(
            self._message_payload(to, "interactive", interactive)
        )

    async def send_list(
        self,
        to: str,
        body_text: str,
        button_text: str,
        sections: List[Dict],
        header_text: Optional[str] = None,
        footer_text: Optional[str] = None,
    ) -> dict:
        interactive = {
            "type": "list",
            "body": {"text": body_text},
            "action": {"button": button_text, "sections": sections},
        }
        if header_text:
            interactive["header"] = {"type": "text", "text": header_text}
        if footer_text:
            interactive["footer"] = {"text": footer_text}
        return await self._send_request(
            self._message_payload(to, "interactive", interactive)
        )

    async def send_template(
        self,
        to: str,
        template_name: str,
        language_code: str = "en_US",
        components: Optional[List[Dict]] = None,
    ) -> dict:
        template = {"name": template_name, "language": {"code": language_code}}
        if components:
            template["components"] = components
        return await self._send_request(
            self._message_payload(to, "template", template)
        )

    async def mark_as_read(self, message_id: str) -> dict:
        payload = {
            "messaging_product": "whatsapp",
            "status": "read",
            "message_id": message_id,
        }
        return await self._send_request(payload)

    async def subscribe_waba(self) -> dict:
        """Subscribe this app to the configured WABA as an explicit admin action."""
        url = (
            f"{settings.WHATSAPP_API_BASE_URL}/{settings.WHATSAPP_API_VERSION}/"
            f"{settings.WHATSAPP_BUSINESS_ACCOUNT_ID}/subscribed_apps"
        )
        return await self._send_request({}, url=url)

    async def _send_request(self, payload: dict, url: Optional[str] = None) -> dict:
        request_url = url or f"{self.api_url}/messages"
        session = await self._get_session()
        for attempt in range(settings.WHATSAPP_API_MAX_RETRIES + 1):
            try:
                async with session.post(
                    request_url, json=payload, headers=self.headers
                ) as response:
                    response_data = await response.json(content_type=None)
                    if 200 <= response.status < 300:
                        return response_data
                    error = (
                        response_data.get("error", {})
                        if isinstance(response_data, dict)
                        else {}
                    )
                    self._log_meta_error(response.status, error)
                    retryable = response.status in {429, 500, 502, 503, 504}
                    if not retryable or attempt >= settings.WHATSAPP_API_MAX_RETRIES:
                        raise WhatsAppAPIError(response.status, error)
            except asyncio.TimeoutError:
                logger.error("Meta API request timed out")
                raise
            except aiohttp.ClientError as exc:
                logger.error("Meta API request failed: %s", type(exc).__name__)
                raise
            await asyncio.sleep(2 ** attempt)
        raise RuntimeError("Meta API retry loop exited unexpectedly")

    @staticmethod
    def _message_payload(to: str, message_type: str, content: dict) -> dict:
        return {
            "messaging_product": "whatsapp",
            "recipient_type": "individual",
            "to": to,
            "type": message_type,
            message_type: content,
        }

    @staticmethod
    def _media_data(url: Optional[str], media_id: Optional[str], media_type: str) -> dict:
        if bool(url) == bool(media_id):
            raise ValueError(f"Provide exactly one {media_type} URL or media ID")
        return {"link": url} if url else {"id": media_id}

    @staticmethod
    def _log_meta_error(status: int, error: Dict) -> None:
        logger.error(
            "Meta API error: HTTP %s code=%s type=%s message=%s fbtrace_id=%s",
            status,
            error.get("code"),
            error.get("type"),
            error.get("message"),
            error.get("fbtrace_id"),
        )
