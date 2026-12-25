# 1. What to set up in the Meta developer account

What to configure in the agency's Meta app so the WhatsApp broadcast dashboard can onboard clients through Embedded Signup and receive webhooks. The values to bring back are in [02-values-to-collect.md](02-values-to-collect.md).

Based on Meta's documentation as read on 25 December 2026 (sources at the end). Meta renames menus often. If a menu below does not exist, use the search box at the top of the App Dashboard, or open the linked doc page, which shows the current path.

Start at **https://developers.facebook.com/apps**, sign in with the account that owns or administers the agency's app, and click the app.

> **Two menu layouts.** Apps created with the **"Connect with customers through WhatsApp"** use case keep their WhatsApp pages under **Use cases > Customize (pencil icon) > Customize** on the WhatsApp use case. Older apps show a **WhatsApp** item in the left menu. Both are written below as "WhatsApp area".

---

## Step 1. Add yourself to the app (do this first)

1. Left menu: **App roles > Roles**.
2. Click **Add People**, choose **Administrator** (or **Developer**), and enter your Facebook name.
3. Accept the invite from your own Facebook notifications.

Why: until App Review grants Advanced access, only people with a role on the app can run Embedded Signup. With a role you can also finish the remaining steps from home.

## Step 2. Check Tech Provider status

1. **Use cases > Customize (pencil)** on the WhatsApp use case **> Customize > Tech Provider onboarding** (left menu).
2. Every step must show as completed:
   - **Verify your business** (Meta Business Verification of the agency's business portfolio).
   - **App Review**.
3. If the page offers **Onboard without a partner** or **Onboard with a Solution Partner**, the agency is its own Tech Provider: choose **Onboard without a partner**.

## Step 3. Check App Review (Advanced access)

1. Left menu: **App Review > Permissions and features**.
2. Both of these must show **Advanced access**:
   - `whatsapp_business_messaging`
   - `whatsapp_business_management`
3. If either shows only Standard access, real clients cannot finish onboarding: calls on their accounts fail with error `200`. Submitting needs two screen-recording videos, one per permission:
   - sending a message that arrives in WhatsApp
   - creating a message template

   The cURL on **API Setup** and WhatsApp Manager are accepted for the videos.
4. Do not request any other permission. Extra permissions are a common reason for rejection.

## Step 4. Basic settings

Left menu: **App settings > Basic**. Fill in or check:

| Field | Note |
|---|---|
| App icon | No Facebook, WhatsApp or Meta logos in it. |
| Display name | Must not contain "WhatsApp", "Facebook" or "FB". |
| Category | Pick the closest one, for example Business and pages. |
| Contact email | Required for Live mode. |
| Privacy Policy URL | A working public page. |
| Terms of Service URL | Required for Live mode. |
| User data deletion | A URL with deletion instructions. A section of the privacy policy is enough. |
| App Domains | Add the dashboard's domain once it is known (see Step 6). |

Click **Save changes**.

## Step 5. Switch the app to Live

Use the **App Mode** toggle at the top of the dashboard: **Development** to **Live**. It only switches when Step 4 is complete. Some webhooks are not sent while the app is in Development mode.

## Step 6. Facebook Login for Business: OAuth settings

1. Left menu: **Facebook Login for Business > Settings**. If it is missing, use **Add product** and add **Facebook Login for Business**.
2. Under **Client OAuth settings**, set all six to **Yes**:
   - Client OAuth login
   - Web OAuth login
   - Enforce HTTPS
   - Embedded Browser OAuth Login
   - Use Strict Mode for redirect URIs
   - Login with the JavaScript SDK
3. **Allowed domains for the JavaScript SDK** and **Valid OAuth redirect URIs:** add the HTTPS address of the dashboard. **This address exists only after the deploy.** It will be either:
   - the Amplify address, `https://main.<id>.amplifyapp.com`, or
   - a subdomain of the agency's domain, for example `https://app.<agency-domain>` (preferred, because it is unclear whether Meta accepts `amplifyapp.com` addresses).

   Leave these two fields for later if the address is not known yet. If the page that opens the signup is not listed here, Meta returns no IDs and no code.
4. Click **Save changes**.

## Step 7. Create the Embedded Signup configuration

1. Left menu: **Facebook Login for Business > Configurations**.
2. Click **Create configuration** for a custom configuration. The alternative is **Create from template**, then **WhatsApp Embedded Signup Configuration With 60 Expiration Token**.
3. For a custom configuration:
   - **Name:** for example `wbsaas embedded signup`.
   - **Login variation:** **WhatsApp Embedded Signup**.
   - **Access token:** **System-user access token**. For expiry, choose **Never** if offered, otherwise 60 days. Write down which one you chose.
   - **Products:** WhatsApp Cloud API only. Do not add Catalogs, Pages, Instagram or ad accounts, because clients give up at screens they do not understand.
   - **Permissions:** `whatsapp_business_management` and `whatsapp_business_messaging` only.
4. Click **Create**, then copy the **Configuration ID** (see sheet 02).

## Step 8. Check the Embedded Signup version

1. WhatsApp area **> Embedded Signup Builder > Check a launch config**.
2. Paste `extras: { setup: {}, version: "v5" }` and confirm it reports **v5**. The dashboard uses v5, where WhatsApp Business app onboarding ("Coexistence") is on by default.

## Step 9. Test number and test recipient

1. WhatsApp area **> API Setup**.
2. Under the Messaging account selector, use the account Meta created for testing (or create one). Note the **WhatsApp Business Account ID** and the **test phone number** (sheet 02).
3. Under **To**, click **Manage phone number list**, add your own WhatsApp number and confirm the code WhatsApp sends you.

## Step 10. Webhooks (after the deploy, not before)

The callback URL is the webhook address that the deploy (Task 9) prints. It looks like `https://<id>.lambda-url.ap-south-1.on.aws/`. Meta checks it while you save, so this step cannot be done before the deploy.

1. WhatsApp area **> Configuration**.
2. **Callback URL:** the address from the deploy.
3. **Verify token:** the long random string you created (sheet 02). It must be identical to the one stored in the app.
4. Click **Verify and save**. If it fails, the URL or token does not match. Do not retry blindly; check both.
5. In the **Webhook fields** list that appears, click **Subscribe** on exactly these:

| Field | Why |
|---|---|
| `messages` | Delivery status of every message, incoming STOP and START, and the Resubscribe button tap. |
| `user_preferences` | A person turning marketing messages off or on in WhatsApp itself. |
| `account_update` | Meta requires it for Embedded Signup: it fires when a client finishes onboarding, and on account bans and offboarding. |
| `history` | Required for Coexistence (clients who keep using the WhatsApp Business phone app). |
| `smb_app_state_sync` | Required for Coexistence. |
| `smb_message_echoes` | Required for Coexistence. |

6. Do not subscribe to the other fields (`calls`, `automatic_events`, `payment_configuration_update`, `security`, template and phone-quality fields and so on). The dashboard does not use them yet, and they only add traffic.
7. Next to `messages`, click **Test** to send a sample. The deploy logs should show it arriving.

You do **not** subscribe each client's account here. The dashboard does that automatically for every client who connects.

## Step 11. Tell clients about payment

Clients pay Meta directly for messages (the agency is a Tech Partner and has no credit line). Each client adds a card or UPI in **WhatsApp Manager > Overview > Add payment method** at https://business.facebook.com/wa/manage/home/ (Meta help: https://www.facebook.com/business/help/488291839463771).

---

## Meta limits to know

- **Daily sending limit.** A new business portfolio can start conversations with 250 unique people in a rolling 24 hours. Business verification of the client, or 2,000 delivered high-quality template messages in 30 days, raises it to 2,000. After that it rises automatically while quality stays high.
- **Coexistence.** The client needs WhatsApp Business app version 2.24.17 or later. After onboarding, the dashboard starts the contact and history sync immediately (Meta allows 24 hours, otherwise the client must redo the flow). The phone app's own broadcast lists become read-only.
- **Onboarding rate.** By default, 10 new client accounts per rolling 7 days. The limit is higher after verification and review.

## Sources (read 25 December 2026)

- Become a Tech Provider: https://developers.facebook.com/docs/whatsapp/solution-providers/get-started-for-tech-providers
- Embedded Signup implementation: https://developers.facebook.com/docs/whatsapp/embedded-signup/implementation
- Embedded Signup versions (v5): https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/versions
- Onboarding as a Tech Provider: https://developers.facebook.com/docs/whatsapp/embedded-signup/onboarding-customers-as-a-tech-provider
- Onboard WhatsApp Business app users (Coexistence): https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users
- Webhooks overview and fields: https://developers.facebook.com/docs/whatsapp/cloud-api/guides/set-up-webhooks
- Create a webhook endpoint: https://developers.facebook.com/docs/whatsapp/webhooks/create-webhook-endpoint
- Basic settings: https://developers.facebook.com/docs/development/create-an-app/app-dashboard/basic-settings
- Messaging limits: https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits
