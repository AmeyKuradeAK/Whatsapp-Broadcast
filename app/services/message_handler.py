"""
Message Handler Service
Processes incoming WhatsApp messages and implements bot logic
"""

from typing import Dict
from app.services.whatsapp import WhatsAppService
from app.services.database import Database
from app.utils.logger import logger


WELCOME_MESSAGE = (
    "Namaste! 🙏 Welcome to *Indian Kitchen Foods!* ❤️\n\n"
    "Craving delicious Indian food?\n\n"
    "Enjoy authentic Indian flavours with our range of ready-to-eat meals, "
    "prepared in minutes and delivered to your doorstep.\n\n"
    "🍛 Delicious meals. Authentic taste. Zero hassle!\n\n"
    "*What would you like to explore today?*"
)

MENU_OPTIONS = {
    "shop_now": "Great choice! 🛍️ Let's start shopping. Our product catalogue is coming up next.",
    "explore_bestsellers": "⭐ Discover our most-loved Indian Kitchen Foods products! Our bestseller collection is coming soon.",
    "view_offers": "🔥 Stay tuned for exciting offers and deals from Indian Kitchen Foods!",
    "explore_products": "📦 Explore our delicious range of ready-to-eat Indian meals! Our product catalogue is coming soon.",
    "contact_support": "👨‍💻 We're here to help! Please share your question and our team will assist you.",
}


class MessageHandler:
    """Handles incoming WhatsApp messages and implements bot logic"""
    
    def __init__(self):
        self.whatsapp = WhatsAppService()
        self.db = Database()
    
    async def process_message(self, message: Dict, value: Dict):
        """
        Process an incoming message
        
        Args:
            message: Message object from webhook
            value: Value object containing metadata
        """
        claimed = False
        message_id = message.get("id")
        try:
            message_type = message.get("type")
            from_number = message.get("from")
            message_id = message.get("id")
            timestamp = message.get("timestamp")

            if not message_id or not from_number:
                logger.warning("Ignoring message without an ID or sender")
                return

            if not await self.db.claim_message(message_id):
                logger.info(f"Ignoring duplicate message: {message_id}")
                return
            claimed = True
            
            logger.info(f"Processing {message_type} message from {from_number}")
            
            try:
                await self.whatsapp.mark_as_read(message_id)
            except Exception as e:
                logger.warning("Could not mark message %s as read: %s", message_id, e)
            
            # Save message to database
            await self.db.save_message({
                "message_id": message_id,
                "from": from_number,
                "type": message_type,
                "timestamp": timestamp,
                "data": message
            })
            
            # Route to appropriate handler based on message type
            if message_type == "text":
                await self.handle_text_message(message, from_number)
            elif message_type == "image":
                await self.handle_image_message(message, from_number)
            elif message_type == "document":
                await self.handle_document_message(message, from_number)
            elif message_type == "audio":
                await self.handle_audio_message(message, from_number)
            elif message_type == "video":
                await self.handle_video_message(message, from_number)
            elif message_type == "location":
                await self.handle_location_message(message, from_number)
            elif message_type == "interactive":
                await self.handle_interactive_message(message, from_number)
            else:
                logger.warning(f"Unsupported message type: {message_type}")

            await self.db.complete_message(message_id)

        except Exception as e:
            logger.error(f"Error processing message: {e}", exc_info=True)
            if claimed:
                await self.db.release_message(message_id)
            raise
    
    async def handle_text_message(self, message: Dict, from_number: str):
        """
        Handle text messages - Implement your bot logic here
        
        Args:
            message: Message object
            from_number: Sender's phone number
        """
        text = message.get("text", {}).get("body", "").strip()
        text_lower = text.lower()
        
        logger.info(f"Received text: {text}")
        
        if text_lower in ["hello", "hi", "hey"]:
            await self.send_main_menu(from_number, include_welcome=True)
        
        elif text_lower == "help":
            help_message = """
🤖 *WhatsApp Bot Commands*

• hello - Greet the bot
• help - Show this help message
• menu - Show interactive menu
• buttons - Demo button message
• info - Get bot information

Type any command to get started!
            """
            await self.whatsapp.send_text_message(
                to=from_number,
                message=help_message
            )
        
        elif text_lower == "menu":
            await self.send_main_menu(from_number)
        
        elif text_lower == "buttons":
            await self.whatsapp.send_buttons(
                to=from_number,
                body_text="Choose an action:",
                buttons=[
                    {"id": "btn_1", "title": "Button 1"},
                    {"id": "btn_2", "title": "Button 2"},
                    {"id": "btn_3", "title": "Button 3"}
                ],
                header_text="Demo Buttons",
                footer_text="Select one option"
            )
        
        elif text_lower == "info":
            info_message = """
ℹ️ *Bot Information*

Name: WhatsApp Bot Starter
Version: 1.0.0
Built by: BotDev Community

This is a production-ready template for building WhatsApp bots using FastAPI and WhatsApp Cloud API.

GitHub: github.com/botdev-community
            """
            await self.whatsapp.send_text_message(
                to=from_number,
                message=info_message
            )
        
        else:
            await self.whatsapp.send_text_message(
                to=from_number,
                message="Please select an option from the menu, or type 'menu' to see it again."
            )

    async def send_main_menu(self, from_number: str, include_welcome: bool = False):
        """Send the welcome text when requested, followed by the main menu."""
        if include_welcome:
            await self.whatsapp.send_text_message(
                to=from_number,
                message=WELCOME_MESSAGE,
            )

        await self.whatsapp.send_list(
            to=from_number,
            body_text="What would you like to explore today?",
            button_text="Explore Menu",
            sections=[
                {
                    "title": "Indian Kitchen Foods",
                    "rows": [
                        {
                            "id": "shop_now",
                            "title": "🛍️ Shop Now",
                            "description": "Start shopping our delicious meals",
                        },
                        {
                            "id": "explore_bestsellers",
                            "title": "⭐ Explore Bestsellers",
                            "description": "Discover our most-loved products",
                        },
                        {
                            "id": "view_offers",
                            "title": "🔥 View Offers",
                            "description": "See our latest deals",
                        },
                        {
                            "id": "explore_products",
                            "title": "📦 Explore Products",
                            "description": "Browse our ready-to-eat meals",
                        },
                        {
                            "id": "contact_support",
                            "title": "👨‍💻 Contact Support",
                            "description": "Get help from our team",
                        },
                    ],
                }
            ],
        )
    
    async def handle_image_message(self, message: Dict, from_number: str):
        """Handle image messages"""
        image = message.get("image", {})
        caption = image.get("caption", "")
        
        logger.info(f"Received image with caption: {caption}")
        
        await self.whatsapp.send_text_message(
            to=from_number,
            message="📸 I received your image! Image processing is not implemented yet."
        )
    
    async def handle_document_message(self, message: Dict, from_number: str):
        """Handle document messages"""
        document = message.get("document", {})
        filename = document.get("filename", "unknown")
        
        logger.info(f"Received document: {filename}")
        
        await self.whatsapp.send_text_message(
            to=from_number,
            message=f"📄 I received your document: {filename}"
        )
    
    async def handle_audio_message(self, message: Dict, from_number: str):
        """Handle audio messages"""
        logger.info("Received audio message")
        
        await self.whatsapp.send_text_message(
            to=from_number,
            message="🎵 I received your audio message!"
        )
    
    async def handle_video_message(self, message: Dict, from_number: str):
        """Handle video messages"""
        logger.info("Received video message")
        
        await self.whatsapp.send_text_message(
            to=from_number,
            message="🎥 I received your video!"
        )
    
    async def handle_location_message(self, message: Dict, from_number: str):
        """Handle location messages"""
        location = message.get("location", {})
        latitude = location.get("latitude")
        longitude = location.get("longitude")
        
        logger.info(f"Received location: {latitude}, {longitude}")
        
        await self.whatsapp.send_text_message(
            to=from_number,
            message=f"📍 I received your location:\nLat: {latitude}\nLon: {longitude}"
        )
    
    async def handle_interactive_message(self, message: Dict, from_number: str):
        """Handle interactive message responses (buttons, lists)"""
        interactive = message.get("interactive", {})
        interactive_type = interactive.get("type")
        
        if interactive_type == "button_reply":
            button_reply = interactive.get("button_reply", {})
            selection_id = button_reply.get("id")
        
        elif interactive_type == "list_reply":
            list_reply = interactive.get("list_reply", {})
            selection_id = list_reply.get("id")

        else:
            selection_id = None

        logger.info("Interactive option selected: %s", selection_id)

        if selection_id in MENU_OPTIONS:
            await self.whatsapp.send_text_message(
                to=from_number,
                message=MENU_OPTIONS[selection_id],
            )
        else:
            await self.whatsapp.send_text_message(
                to=from_number,
                message="Please select an option from the menu, or type 'menu' to see it again.",
            )
    
    async def process_status(self, status: Dict):
        """
        Process message status updates
        
        Args:
            status: Status object from webhook
        """
        try:
            message_id = status.get("id")
            status_type = status.get("status")
            timestamp = status.get("timestamp")
            
            logger.info(f"Message {message_id} status: {status_type}")
            
            # Update message status in database
            await self.db.update_message_status(message_id, status_type, timestamp)
            
        except Exception as e:
            logger.error(f"Error processing status: {e}", exc_info=True)
