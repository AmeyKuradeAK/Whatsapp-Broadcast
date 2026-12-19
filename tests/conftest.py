"""Shared test configuration.

The fake credentials are set before any ``app`` import so that tests do not
depend on a developer's shell or .env file.
"""
import os

os.environ.setdefault("WHATSAPP_API_TOKEN", "test-token")
os.environ.setdefault("WHATSAPP_PHONE_NUMBER_ID", "1234567890")
os.environ.setdefault("WHATSAPP_BUSINESS_ACCOUNT_ID", "9876543210")
os.environ.setdefault("WEBHOOK_VERIFY_TOKEN", "test-verify-token")

import pytest_asyncio
from mongomock_motor import AsyncMongoMockClient

from app.config import settings
from app.services.database import Database


@pytest_asyncio.fixture(autouse=True)
async def mongo():
    """Replace the MongoDB client with an in-memory double for every test."""
    client = AsyncMongoMockClient()
    saved = (Database._client, Database._db)
    Database._client = client
    Database._db = client[settings.MONGODB_DB_NAME]
    await Database().ensure_indexes()
    yield Database._db
    Database._client, Database._db = saved