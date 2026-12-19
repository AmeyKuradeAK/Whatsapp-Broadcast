"""
Configuration Management
Handles all environment variables and application settings
"""

from pydantic_settings import BaseSettings
from typing import Optional


class Settings(BaseSettings):
    """Application settings from environment variables"""
    
    # WhatsApp API Configuration
    WHATSAPP_API_TOKEN: str
    WHATSAPP_PHONE_NUMBER_ID: str
    WHATSAPP_BUSINESS_ACCOUNT_ID: str
    WHATSAPP_APP_SECRET: Optional[str] = None
    WEBHOOK_VERIFY_TOKEN: str
    WHATSAPP_API_VERSION: str = "v26.0"
    WHATSAPP_API_BASE_URL: str = "https://graph.facebook.com"
    
    # MongoDB Configuration
    MONGODB_URL: str = "mongodb://localhost:27017"
    MONGODB_DB_NAME: str = "whatsapp_bot"
    
    # Application Configuration
    APP_HOST: str = "0.0.0.0"
    APP_PORT: int = 8000
    ENVIRONMENT: str = "development"
    LOG_LEVEL: str = "INFO"
    
    # Optional configurations
    MAX_MESSAGE_LENGTH: int = 4096
    RATE_LIMIT_MESSAGES: int = 60  # messages per minute
    SESSION_TIMEOUT: int = 3600  # seconds
    WHATSAPP_API_TIMEOUT_SECONDS: float = 15.0
    WHATSAPP_API_MAX_RETRIES: int = 1
    
    class Config:
        env_file = ".env"
        case_sensitive = True

    def validate_whatsapp_configuration(self) -> None:
        """Validate non-secret WhatsApp settings at application startup."""
        required_values = {
            "WHATSAPP_API_TOKEN": self.WHATSAPP_API_TOKEN,
            "WHATSAPP_PHONE_NUMBER_ID": self.WHATSAPP_PHONE_NUMBER_ID,
            "WHATSAPP_API_VERSION": self.WHATSAPP_API_VERSION,
            "WHATSAPP_API_BASE_URL": self.WHATSAPP_API_BASE_URL,
        }
        missing = [name for name, value in required_values.items() if not value.strip()]
        if missing:
            raise ValueError(
                "Missing required WhatsApp configuration: " + ", ".join(missing)
            )


# Global settings instance
settings = Settings()


def get_whatsapp_api_url() -> str:
    """Get WhatsApp API base URL"""
    return f"{settings.WHATSAPP_API_BASE_URL}/{settings.WHATSAPP_API_VERSION}/{settings.WHATSAPP_PHONE_NUMBER_ID}"
