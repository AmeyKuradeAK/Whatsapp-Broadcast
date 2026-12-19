"""Shared test configuration.

The fake credentials are set before any ``app`` import so that tests do not
depend on a developer's shell or .env file.
"""
import os

os.environ.setdefault("WHATSAPP_API_TOKEN", "test-token")
os.environ.setdefault("WHATSAPP_PHONE_NUMBER_ID", "1234567890")
os.environ.setdefault("WHATSAPP_BUSINESS_ACCOUNT_ID", "9876543210")
os.environ.setdefault("WEBHOOK_VERIFY_TOKEN", "test-verify-token")
