# Meta WhatsApp Cloud API Research

Research date: 2026-09-28. These are the first-party sources used for the implementation.

## Sources and decisions

| Area | Official source | Decision |
| --- | --- | --- |
| Product/API overview | https://developers.facebook.com/docs/whatsapp/cloud-api/ | Use Cloud API and Graph API resource IDs, not the deprecated On-Premises API. |
| Graph versioning | https://developers.facebook.com/docs/graph-api/changelog and https://developers.facebook.com/docs/graph-api/guides/versioning | Keep the API version configurable and explicitly default this project to `v26.0`. Meta's current WhatsApp examples may show an older version, so the configured version should be verified against the account before deployment. |
| Authentication | https://developers.facebook.com/documentation/business-messaging/whatsapp/access-tokens | Temporary user tokens are for testing; system-user tokens are the production credential path. Send them only as `Authorization: Bearer ...`. |
| Permissions | https://developers.facebook.com/documentation/business-messaging/whatsapp/permissions | Messaging uses `whatsapp_business_messaging`; WABA management and subscription use `whatsapp_business_management`. |
| Messages | https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/whatsapp-business-phone-number/message-api | Send and mark read with `POST /{PHONE_NUMBER_ID}/messages`. |
| Text/media | https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages, https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/text-messages, https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/image-messages, and https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/document-messages | Centralize payloads using the documented `messaging_product`, `to`, `type`, and type-specific object structure. |
| Interactive messages | https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-reply-buttons-messages and https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-list-messages | Buttons use reply buttons, with at most three; lists use sections and rows. |
| Templates | https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview | Templates must be approved and are the message type intended for outside the customer-service window. |
| Mark read | https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/mark-message-as-read | Use `status=read` and the received webhook `message_id`; a read failure must not stop business processing. |
| Webhook verification | https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint and https://developers.facebook.com/docs/graph-api/webhooks/getting-started | GET compares `hub.verify_token` and returns the exact challenge. POST verifies `X-Hub-Signature-256` as HMAC-SHA256 over the raw body using the App Secret. |
| Webhook events | https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages and https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status | `value.messages` are customer messages; `value.statuses` are outgoing delivery events such as sent, delivered, read, and failed. |
| WABA subscription | https://www.postman.com/meta/whatsapp-business-platform/collection/13382743-84d01ff8-4253-4720-b454-af661f36acc2 | The explicit management edge is `POST /{WABA_ID}/subscribed_apps`; this project exposes a helper but never runs it automatically. |
| Error handling | https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes and https://developers.facebook.com/docs/graph-api/guides/error-handling | Log HTTP status, `error.code`, `error.type`, `error.message`, and `fbtrace_id`; never log tokens or secrets. |
| Official Postman workspace | https://www.postman.com/meta/whatsapp-business-platform/ | Use Meta's Cloud API collection for request shape checks and manual setup operations. |
| Official WhatsApp GitHub organization | https://github.com/WhatsApp | No repository in the organization superseded the current Cloud API documentation for this integration. |

## Credential separation

`WHATSAPP_API_TOKEN`, `WEBHOOK_VERIFY_TOKEN`, and `WHATSAPP_APP_SECRET` are independent values. The first authorizes Graph API calls, the second completes GET webhook verification, and the third authenticates POST webhook bodies.

## Version compatibility note

The general Graph API documentation identifies `v26.0` as current on the research date, while some WhatsApp pages and Postman examples expose older versioned examples. This application therefore makes `v26.0` explicit and configurable rather than embedding a legacy fallback. Confirm the selected version in Meta's dashboard/API reference when promoting a deployment.