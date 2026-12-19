# WhatsApp Bot Starter 🚀

[![BotDev Community](https://img.shields.io/badge/Part%20of-BotDev%20Community-blue)](https://github.com/botdev-community)
[![Python](https://img.shields.io/badge/Python-3.9+-blue.svg)](https://www.python.org/downloads/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.109+-green.svg)](https://fastapi.tiangolo.com/)
[![License](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

> Production-ready WhatsApp bot template using FastAPI and WhatsApp Cloud API

A complete, production-ready starter template for building WhatsApp bots using the official WhatsApp Cloud API. Built with FastAPI, this template includes webhook handling, message processing, and deployment configurations.

## ✨ Features

- ✅ **WhatsApp Cloud API Integration** - Official Meta API support
- ✅ **FastAPI Backend** - Modern, fast, async web framework
- ✅ **Webhook Handling** - Automatic message processing
- ✅ **Signature Verification** - `X-Hub-Signature-256` validation with the Meta App Secret
- ✅ **Delivery Deduplication** - Webhook retries are claimed in MongoDB before processing
- ✅ **Text & Media Support** - Handle text, images, documents, audio, video, and locations
- ✅ **Template Messages** - Send WhatsApp template messages
- ✅ **Interactive Messages** - Buttons and lists support
- ✅ **Retry & Timeout Handling** - Configurable API timeout and retries on 429/5xx
- ✅ **MongoDB Integration** - Store conversations and user data
- ✅ **Environment Variables** - Secure configuration management
- ✅ **Docker Support** - Easy deployment with Docker
- ✅ **Production Ready** - Includes logging, error handling, and validation

## 📋 Prerequisites

- Python 3.9 or higher
- WhatsApp Business Account
- Meta Developer Account
- MongoDB (local or cloud)

## 🚀 Quick Start

### 1. Clone the Repository

```bash
git clone https://github.com/botdev-community/whatsapp-bot-starter.git
cd whatsapp-bot-starter
```

### 2. Install Dependencies

```bash
# Create virtual environment
python -m venv venv

# Activate virtual environment
# On Windows:
venv\Scripts\activate
# On macOS/Linux:
source venv/bin/activate

# Install dependencies
pip install -r requirements.txt
```

### 3. Setup WhatsApp Cloud API

1. **Create a Meta Developer Account:**
   - Go to [Meta for Developers](https://developers.facebook.com/)
   - Create an app and select "Business" type
   - Add WhatsApp product

2. **Get Your Credentials:**
   - Phone Number ID
   - WhatsApp Business Account ID
   - Access Token (temporary user token for development, System User token for production)
   - Meta App Secret (used for `X-Hub-Signature-256`)
   - Webhook Verify Token (you create this)

3. **Setup Webhook:**
   - Set webhook URL: `https://your-domain.com/webhook`
   - Set verify token (same as in your `.env`)
   - Subscribe to `messages` field

### 4. Configure Environment Variables

Create a `.env` file in the root directory:

```env
# WhatsApp API Configuration
WHATSAPP_API_TOKEN=your_access_token_here
WHATSAPP_PHONE_NUMBER_ID=your_phone_number_id
WHATSAPP_BUSINESS_ACCOUNT_ID=your_business_account_id
WHATSAPP_APP_SECRET=your_meta_app_secret
WEBHOOK_VERIFY_TOKEN=your_custom_verify_token
WHATSAPP_API_VERSION=v26.0
WHATSAPP_API_BASE_URL=https://graph.facebook.com

# Optional transport settings
WHATSAPP_API_TIMEOUT_SECONDS=15
WHATSAPP_API_MAX_RETRIES=1

# MongoDB Configuration
MONGODB_URL=mongodb://localhost:27017
MONGODB_DB_NAME=whatsapp_bot

# Application Configuration
APP_HOST=0.0.0.0
APP_PORT=8000
ENVIRONMENT=development
LOG_LEVEL=INFO
```

### 5. Run the Application

```bash
# Development mode
uvicorn app.main:app --reload

# Production mode
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

The server will start at `http://localhost:8000`

### 6. Test the Webhook

```bash
# Test webhook verification
curl "http://localhost:8000/webhook?hub.mode=subscribe&hub.verify_token=your_verify_token&hub.challenge=test123"

# Should return: test123
```

### Development and production

Development may use the Meta test number, temporary user access token, and a Cloudflare Quick Tunnel. Temporary tokens expire and must not be treated as production credentials.

Production requires a registered business phone number, stable HTTPS webhook URL, App Secret signature verification, and a System User token with `whatsapp_business_messaging`. WABA subscription and management operations additionally require `whatsapp_business_management`.

### WABA webhook subscription

Dashboard subscription to the `messages` field and app subscription to the WABA are separate. After confirming the app and WABA credentials, run this manually with an appropriate management token; the application does not execute it at startup:

```bash
curl -X POST "https://graph.facebook.com/v26.0/<WABA_ID>/subscribed_apps" \
    -H "Authorization: Bearer <MANAGEMENT_TOKEN>"
```

Do not put the token in source control or logs. `WhatsAppService.subscribe_waba()` exists for this call, but nothing runs it automatically — invoke it deliberately from your own admin code. See [the official research record](docs/meta-whatsapp-api-research.md) for the exact Meta sources used by this project.

## 📁 Project Structure

```
whatsapp-bot-starter/
├── app/
│   ├── __init__.py
│   ├── main.py                 # FastAPI application entry point
│   ├── config.py               # Configuration management
│   ├── models/
│   │   └── __init__.py         # Data models package
│   ├── services/
│   │   ├── __init__.py
│   │   ├── whatsapp.py         # WhatsApp API client
│   │   ├── message_handler.py  # Message processing logic
│   │   └── database.py         # Database operations
│   ├── utils/
│   │   ├── __init__.py
│   │   └── logger.py           # Logging configuration
│   └── routers/
│       ├── __init__.py
│       └── webhook.py          # Webhook endpoints
├── tests/
│   ├── __init__.py
│   ├── test_webhook.py
│   ├── test_message_handler.py
│   └── test_whatsapp.py
├── docs/
│   └── meta-whatsapp-api-research.md
├── deployment/
│   ├── Dockerfile
│   └── docker-compose.yml
├── .env.example
├── .gitignore
├── requirements.txt
├── CONTRIBUTING.md
├── README.md
└── LICENSE
```

## 🔧 Configuration

### Environment Variables

| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `WHATSAPP_API_TOKEN` | WhatsApp API access token | Yes | - |
| `WHATSAPP_PHONE_NUMBER_ID` | Your phone number ID | Yes | - |
| `WHATSAPP_BUSINESS_ACCOUNT_ID` | Business account ID | Yes | - |
| `WEBHOOK_VERIFY_TOKEN` | Custom verify token | Yes | - |
| `WHATSAPP_APP_SECRET` | Meta App Secret for `X-Hub-Signature-256` verification | No | - |
| `WHATSAPP_API_VERSION` | Graph API version | No | `v26.0` |
| `WHATSAPP_API_BASE_URL` | Graph API base URL | No | `https://graph.facebook.com` |
| `WHATSAPP_API_TIMEOUT_SECONDS` | Outbound API request timeout | No | `15.0` |
| `WHATSAPP_API_MAX_RETRIES` | Retries for 429/5xx responses | No | `1` |
| `MONGODB_URL` | MongoDB connection URL | No | `mongodb://localhost:27017` |
| `MONGODB_DB_NAME` | Database name | No | `whatsapp_bot` |
| `APP_HOST` | Application host | No | `0.0.0.0` |
| `APP_PORT` | Application port | No | `8000` |
| `ENVIRONMENT` | Environment (dev/prod) | No | `development` |
| `LOG_LEVEL` | Logging level | No | `INFO` |

Signature verification is enforced when `WHATSAPP_APP_SECRET` is set or `ENVIRONMENT=production`.
Startup fails fast if required WhatsApp settings are blank (`app/config.py:43`).

## 📱 Usage Examples

### Sending Text Messages

```python
from app.services.whatsapp import WhatsAppService

whatsapp = WhatsAppService()

# Send a simple text message
await whatsapp.send_text_message(
    to="1234567890",
    message="Hello from WhatsApp Bot!"
)
```

### Sending Media Messages

```python
# Send an image
await whatsapp.send_image(
    to="1234567890",
    image_url="https://example.com/image.jpg",
    caption="Check out this image!"
)

# Send a document
await whatsapp.send_document(
    to="1234567890",
    document_url="https://example.com/doc.pdf",
    filename="document.pdf"
)
```

### Sending Interactive Messages

```python
# Send buttons
await whatsapp.send_buttons(
    to="1234567890",
    body_text="Choose an option:",
    buttons=[
        {"id": "1", "title": "Option 1"},
        {"id": "2", "title": "Option 2"},
        {"id": "3", "title": "Option 3"}
    ]
)

# Send list message
await whatsapp.send_list(
    to="1234567890",
    body_text="Select from the menu:",
    button_text="View Menu",
    sections=[
        {
            "title": "Section 1",
            "rows": [
                {"id": "1", "title": "Item 1", "description": "Description 1"},
                {"id": "2", "title": "Item 2", "description": "Description 2"}
            ]
        }
    ]
)
```

Note: interactive button messages accept 1 to 3 buttons.

### Handling API Errors

Failed Meta API calls raise `WhatsAppAPIError` with the HTTP status and Meta error payload:

```python
from app.services.whatsapp import WhatsAppAPIError, WhatsAppService

whatsapp = WhatsAppService()

try:
    await whatsapp.send_text_message(to="1234567890", message="Hello")
except WhatsAppAPIError as exc:
    print(exc.status, exc.error.get("code"), exc.error.get("message"))
finally:
    await whatsapp.close()
```

429 and 5xx responses are retried up to `WHATSAPP_API_MAX_RETRIES` before raising.

## 🐳 Docker Deployment

### Using Docker Compose

The compose file lives in `deployment/` and builds from the repository root:

```bash
# Build and run (from the repository root)
docker compose -f deployment/docker-compose.yml up -d

# View logs
docker compose -f deployment/docker-compose.yml logs -f

# Stop
docker compose -f deployment/docker-compose.yml down
```

This starts both the bot and a MongoDB 7 container.

### Using Docker Only

```bash
# Build image (from the repository root)
docker build -t whatsapp-bot -f deployment/Dockerfile .

# Run container
docker run -d \
  --name whatsapp-bot \
  -p 8000:8000 \
  --env-file .env \
  whatsapp-bot
```

## ☁️ Deployment Options

### Railway

1. Install Railway CLI:
```bash
npm install -g @railway/cli
```

2. Deploy:
```bash
railway login
railway init
railway up
```

3. Set environment variables in Railway dashboard

### Heroku

```bash
# Login to Heroku
heroku login

# Create app
heroku create your-app-name

# Set environment variables
heroku config:set WHATSAPP_API_TOKEN=your_token

# Deploy
git push heroku main
```

### Render

1. Create a new Web Service
2. Connect your GitHub repository
3. Set build command: `pip install -r requirements.txt`
4. Set start command: `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
5. Add environment variables in dashboard

### DigitalOcean App Platform

1. Create a new app
2. Select your repository
3. Configure:
   - Build Command: `pip install -r requirements.txt`
   - Run Command: `uvicorn app.main:app --host 0.0.0.0 --port 8080`
4. Add environment variables

## 🧪 Testing

```bash
# Run all tests
pytest

# Run with coverage
pytest --cov=app tests/

# Run specific test file
pytest tests/test_webhook.py
pytest tests/test_message_handler.py
pytest tests/test_whatsapp.py
```

The suite covers webhook verification, signature validation, delivery deduplication, and WhatsApp API request/error handling. No live MongoDB or real Meta credentials are needed; settings load at import time, so a `.env` (copy `.env.example`) or exported environment variables must be present with dummy values.

## 📚 Documentation

### API Endpoints

#### Webhook Verification (GET)
```
GET /webhook?hub.mode=subscribe&hub.verify_token=TOKEN&hub.challenge=CHALLENGE
```

#### Receive Messages (POST)
```
POST /webhook
Content-Type: application/json
```

#### Health Check
```
GET /health
```

`/docs` and `/redoc` are served only when `ENVIRONMENT=development`.

### Inbound Message Types Handled

- ✅ Text messages
- ✅ Image messages
- ✅ Video messages
- ✅ Audio messages
- ✅ Document messages
- ✅ Location messages
- ✅ Interactive replies (button and list replies)

Other types (for example reactions) are logged as unsupported and ignored. Message status updates (`sent`, `delivered`, `read`, `failed`) are tracked separately via the `statuses` webhook field.

### Outbound Message Types Supported

- ✅ Text
- ✅ Image, video, audio, document (by URL or media ID)
- ✅ Interactive buttons (1-3) and list messages
- ✅ Template messages
- ✅ Mark-as-read receipts

## 🛠️ Customization

### Adding Custom Message Handlers

Edit `app/services/message_handler.py`. Incoming messages are deduplicated and saved before routing, so handlers only run once per message ID. Add commands in `handle_text_message`:

```python
async def handle_text_message(self, message: Dict, from_number: str):
    text = message.get("text", {}).get("body", "").strip().lower()

    # Add your custom logic here
    if text == "status":
        await self.whatsapp.send_text_message(
            to=from_number,
            message="All systems operational."
        )
    else:
        # Keep the existing default responses
        ...
```

Other message types route to `handle_image_message`, `handle_document_message`, `handle_audio_message`, `handle_video_message`, `handle_location_message`, and `handle_interactive_message`. Webhook-level changes belong in `app/routers/webhook.py`.

### Adding Database Models

Create models in `app/models/`:

```python
from pydantic import BaseModel
from datetime import datetime

class Conversation(BaseModel):
    user_id: str
    message: str
    timestamp: datetime
    direction: str  # "incoming" or "outgoing"
```

## 🔒 Security Best Practices

1. **Never commit `.env` files** - Always use `.env.example`
2. **Use environment variables** - Never hardcode credentials
3. **Validate webhook signatures** - Verify requests from WhatsApp
4. **Use HTTPS** - Always use SSL certificates in production
5. **Rate limiting** - Implement rate limiting to prevent abuse
6. **Input validation** - Sanitize all user inputs
7. **Rotate tokens** - Regularly rotate API tokens

## 🐛 Troubleshooting

### Webhook Not Receiving Messages

1. Check webhook URL is publicly accessible
2. Verify webhook token matches
3. Check subscribed webhook fields
4. Review application logs

### 403 on Webhook POST

1. Confirm `WHATSAPP_APP_SECRET` matches the Meta app secret exactly
2. Verify the payload body is forwarded unmodified (proxies that re-encode JSON break the signature)
3. Check the `X-Hub-Signature-256` header is present

### Messages Not Sending

1. Verify API token is valid
2. Check phone number ID is correct
3. Ensure recipient has opted in
4. Check API rate limits

### Database Connection Issues

1. Verify MongoDB is running
2. Check connection string
3. Ensure database user has permissions

## 📖 Resources

### Official Documentation
- [WhatsApp Cloud API Docs](https://developers.facebook.com/docs/whatsapp/cloud-api)
- [FastAPI Documentation](https://fastapi.tiangolo.com/)
- [MongoDB Documentation](https://docs.mongodb.com/)

### Tutorials
- [WhatsApp Cloud API Getting Started](https://developers.facebook.com/docs/whatsapp/cloud-api/get-started)
- [FastAPI Tutorial](https://fastapi.tiangolo.com/tutorial/)

## 🤝 Contributing

We welcome contributions! Here's how you can help:

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

Read our [Contributing Guidelines](CONTRIBUTING.md) for more details.

## 💬 Community

This project is maintained by [BotDev Community](https://github.com/botdev-community).

- 💬 [Discussions](https://github.com/botdev-community/community/discussions)
- 🐛 [Issues](https://github.com/botdev-community/whatsapp-bot-starter/issues)
- 🤝 [Join the Community](https://github.com/botdev-community/community/issues/new?template=join-request.yml)

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## 🙏 Acknowledgments

- WhatsApp Cloud API by Meta
- FastAPI by Sebastián Ramírez
- BotDev Community contributors

---

<div align="center">

**Built with ❤️ by [BotDev Community](https://github.com/botdev-community)**

[⭐ Star this repo](https://github.com/botdev-community/whatsapp-bot-starter) •
[🐛 Report Bug](https://github.com/botdev-community/whatsapp-bot-starter/issues) •
[💡 Request Feature](https://github.com/botdev-community/whatsapp-bot-starter/issues)

</div>


uvicorn app.main:app --reload --port 8000
cloudflared tunnel --url http://localhost:8000
