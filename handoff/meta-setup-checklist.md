# Meta setup checklist (for the owner)

Checked against developers.facebook.com on **2026-12-23**. Menu names can differ slightly in your dashboard; where I could not confirm something it is marked **[UNVERIFIED]**.
Short names for URLs: `WA` = `https://developers.facebook.com/documentation/business-messaging/whatsapp`, `ES` = `WA/embedded-signup`.
Values to copy go into `c:\Dev-Drive\Whatsapp-Broadcast-\.secrets\meta.env` (section F). Never paste secrets into chat.

Keep open: App Dashboard https://developers.facebook.com/apps , Business Settings https://business.facebook.com/latest/settings , WhatsApp Manager https://business.facebook.com/latest/whatsapp_manager/

---

## A. App type, business portfolio, Tech Provider status

Source: `WA/solution-providers/get-started-for-tech-providers` (read 2026-12-23).

1. In the App Dashboard, open your app. Confirm the app was created with the **WhatsApp use case** ("Connect with customers through WhatsApp") and is connected to a **business portfolio** that you control. Source: `WA/get-started` (read 2026-12-23).
2. Confirm the app type is **Business**. The Facebook Login for Business page says to use "a business type app or an app with a use case that supports Facebook Login for Business" (https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business, read 2026-12-23). I did not find a screen that names the type for use-case apps, so if the dashboard does not show "Business", treat it as **[UNVERIFIED]** and do not recreate the app unless Embedded Signup Builder (step C1) is missing.
3. Business verification: use the **Start verification** button in step 4 (the Business Settings menu path is from memory, **[UNVERIFIED]**). Your business must be **verified** before App Review. Needs business name, address, phone, email, website, and possibly documents.
4. Go to **Use cases > Customize (pencil) > WhatsApp > Customize > Tech Provider onboarding**. Each step must show completed: verify business, App Review. This page also offers "Onboard without a partner": choose that (we are a Tech Provider on our own).
5. The business portfolio that owns the app must be **separate from the portfolios of your clients**, and you need full control of it (same Facebook Login for Business page).
6. Limit to know: by default you can onboard **10 new WhatsApp accounts per rolling 7 days**; after Business Verification, App Review and "Access Verification" it rises to 200 (`ES/overview`, read 2026-12-23). What Access Verification involves: **[UNVERIFIED]** (page not found).

## B. App Review: Advanced access

Source: `WA/solution-providers/app-review` and `.../get-started-for-tech-providers` (read 2026-12-23). Average turnaround is "about 24 hours". You can start before Embedded Signup is built.

1. Fill **App settings > Basic** first: App icon (no Meta/WhatsApp logos, no "Facebook"/"FB" in it), Display name (no "WhatsApp", "Facebook", "FB"), Category, Contact email, Privacy Policy URL, Terms of Service URL, User Data Deletion URL (can be a section of the privacy policy), App Purpose. Source: https://developers.facebook.com/docs/development/create-an-app/app-dashboard/basic-settings (read 2026-12-23). Icon, display name, category, contact email, terms and purpose are required to switch to Live mode; the page does not mark the privacy URL as required for Live mode but App Review needs it (get-started-for-tech-providers).
2. Go to **App Review > Permissions and features** (or Tech Provider onboarding > **Begin App Review**). Request **Advanced access** for both:
   - `whatsapp_business_messaging`. Written: explain what messaging features our app gives onboarded clients (broadcast of approved templates, inbound replies). Video: our app, or API Setup cURL, sending a message to a WhatsApp number, with the WhatsApp client showing it arriving.
   - `whatsapp_business_management`. Written: explain how we use it for clients' accounts (templates, phone numbers, webhook subscriptions). Video: our app, or WhatsApp Manager, creating a message template.
3. Meta requires **one separate video per permission** and a written explanation for each. Screenshots are not accepted. Do not show both permissions in one video. A submission left in **draft** is not reviewed: click Submit.
4. Do not request extra permissions (a common rejection reason).
5. **Amplify default URL as privacy policy/domain: [UNVERIFIED].** No Meta page I read says whether an `*.amplifyapp.com` URL is accepted. Practical advice: put a real privacy policy page and terms page on the Amplify URL now and try; if rejected, wait for the domain (P0.3). Meta only says the URL must be a working privacy policy link.
6. Until Advanced access is granted, the permissions appear in Embedded Signup only for people with an **admin, developer or tester role on the app** while the app is in development mode (`ES/overview`, Permissions). That is enough for our own tests.

## C. Facebook Login for Business and the Embedded Signup configuration

Source: `https://developers.facebook.com/docs/whatsapp/embedded-signup/implementation` (this page still documents v4), `ES/version-5`, `ES/versions`, Facebook Login for Business page (all read 2026-12-23).

1. Confirm the app has **Facebook Login for Business** in the left menu and **WhatsApp > Embedded Signup Builder** (the "integration helper"). If Builder is missing, ask in Developer Support (https://developers.facebook.com/support/).
2. **Facebook Login for Business > Settings > Client OAuth settings.** Set all six to **Yes**: Client OAuth login, Web OAuth login, Enforce HTTPS, Embedded Browser OAuth Login, Use Strict Mode for redirect URIs, Login with the JavaScript SDK.
3. Same page, fill **Allowed domains** and **Valid OAuth redirect URIs** with the HTTPS page(s) hosting the `/connect` flow: first the Amplify default URL (for example `https://main.<appid>.amplifyapp.com/`, exact URL given to you after the Amplify deploy; the domain later). Only HTTPS domains work. Add each development domain too. If the page that opens the flow is not listed, Meta returns no IDs and no code.
4. **Facebook Login for Business > Configurations > Create configuration** (custom; the only preset template is "WhatsApp Embedded Signup Configuration With 60 Expiration Token"). Choose login variation **WhatsApp Embedded Signup**.
5. Token type: choose **System-user access token** (a business integration system user token; clients must log in with a business portfolio). Expiration: the docs say these tokens "default to never expire", and the configuration screen has a token expiration choice. **Pick never-expire if the screen offers it; otherwise 60 days.** I could not see the list of values on the screen, so which options exist is **[UNVERIFIED]**. Write down which you chose (open item U1).
6. Products: select only WhatsApp Cloud API / messaging. Do not add catalogs, pages, Instagram, ads, Marketing Messages API (clients abandon the flow at screens they do not understand).
7. Permissions: `whatsapp_business_management` and `whatsapp_business_messaging`. Nothing else for v1. (`business_management` is only needed for the optional token-fetch call and is **not** requested in v1.)
8. Create it. Copy the **Configuration ID** into `META_ES_CONFIG_ID`.
9. **Coexistence**: in v5 it is **on by default** (no dashboard switch). Our code only opts out per tenant. v4 needed `featureType`; do not use that. Source: `ES/version-5`.
10. Check the launch config: **WhatsApp > Embedded Signup Builder > Check a launch config**, paste `extras: { setup: {}, version: "v5" }` and confirm it reports v5.
11. The app must be in **Live** mode before real clients can use the flow and some webhooks are only sent in Live mode (see D6).

## D. Webhook configuration

Source: `WA/webhooks/overview`, `WA/webhooks/create-webhook-endpoint`, `ES/onboarding-business-app-users` (read 2026-12-23).

1. Choose the verify token now: any long random string. Put it in `META_WEBHOOK_VERIFY_TOKEN`.
2. The webhook Lambda Function URL does not exist yet. **Do nothing in Meta until the agent tells you the URL** (after Task 9 deploys).
3. Then go to **App Dashboard > WhatsApp > Configuration** (for apps created with "Connect with customers through WhatsApp": **Use cases > Customize > Configuration**). Enter **Callback URL** = the Function URL, **Verify token** = your string, click **Verify and save**. Meta sends a GET with `hub.mode`, `hub.challenge`, `hub.verify_token`; our endpoint must answer 200 with the challenge. A save error means the verification failed.
4. After saving, a list of fields appears. **Subscribe** (tick Subscribe) to exactly these 15:
   `messages`, `message_template_status_update`, `message_template_quality_update`, `message_template_components_update`, `phone_number_quality_update`, `phone_number_name_update`, `account_update`, `account_review_update`, `account_alerts`, `business_capability_update`, `user_preferences`, `history`, `smb_app_state_sync`, `smb_message_echoes`, `partner_solutions`.
   All 15 names exist in the current webhooks table. `partner_solutions` is listed (Multi-Partner Solutions); subscribing is harmless if you do not use partner solutions.
5. Do NOT subscribe (not needed in v1, would only add traffic): `calls`, `automatic_events`, `payment_configuration_update`, `security`, `template_category_update`, `message_template_optimization_spec_update`. See "Drift" below for `template_category_update`: a template category change is useful to know; tell the agent if you want it added.
6. Permissions behind the fields: `messages` needs `whatsapp_business_messaging`; all other fields need `whatsapp_business_management`. Some webhooks are not sent when the app is in **Dev** mode: if events do not arrive, switch the app to Live (toggle in the dashboard toolbar) after the Basic settings are complete.
7. Use the dashboard **Test** button next to a field to send a sample payload to the endpoint.
8. Each client's Messaging account is subscribed by our backend with `POST /{messaging_account}/subscribed_apps`; you do nothing for that. You only configure the app-level URL.

## E. Test setup

Sources: `ES/overview` (Sandbox accounts, 555 numbers), `WA/get-started`, `ES/onboarding-business-app-users` (read 2026-12-23).

1. **Meta test number**: App Dashboard > WhatsApp > **API Setup** (or Use cases > Customize > API Setup). Connect or create a Messaging account; Meta creates a **test business phone number**. Under "To", add and verify your own phone as a recipient. How many recipients the test number allows: **[UNVERIFIED]** (the sandbox account card allows 5).
2. **Sandbox account** (to try Embedded Signup without creating real assets): Dashboard > WhatsApp > **Quickstart** > Access Partner Tools > **Partner Tools** > **Claim sandbox account**. Valid 90 days, one at a time, you must stay signed into the developer account that claimed it, sends to up to 5 recipients.
3. **555 numbers**: eligible clients can claim up to two US +1 555 numbers; until the display name is approved they send only 5 messages per 24 h. Handy for an extra test number.
4. **Coexistence test**: a spare phone number with the **WhatsApp Business app version 2.24.17 or later** (it must be a number not used with the regular WhatsApp app). Keep that app open during onboarding. Companion devices will be unlinked, and WhatsApp for Windows and WearOS are unsupported. In Embedded Signup you enter that number, WhatsApp shows a code and you confirm in the app (steps in the onboarding page).
5. Test with your own Facebook account: add yourself and any testers under **App roles > Roles** (admin, developer or tester). Only they can run the flow until Advanced access and Live mode.
6. A test or your real run creates extra portfolios/WABAs/numbers in your own account; the sandbox account avoids that.
7. Real sends in India need a payment method on the client's Messaging account in WhatsApp Manager (INR; UPI prepaid is allowed per plan M15). Test-number messages are free to the test recipients.

## F. What to copy where

| Value | Where in Meta | `.secrets/meta.env` field |
|---|---|---|
| App ID | App settings > Basic > App ID | `META_APP_ID` |
| App secret | App settings > Basic > App secret > Show | `META_APP_SECRET` |
| Verify token | You invent it; paste the same into WhatsApp > Configuration > Verify token | `META_WEBHOOK_VERIFY_TOKEN` |
| Embedded Signup configuration ID | Facebook Login for Business > Configurations | `META_ES_CONFIG_ID` |
| Ops alert URL (optional) | Your Slack/Discord incoming webhook | `OPS_ALERT_WEBHOOK_URL` |
| Note: which token option you chose (never-expire or 60 days) | Configuration screen | tell the agent in chat (not a secret) |
| Webhook callback URL | From the agent after deploy | paste into Meta only, not in the file |

Not in the file, generated by the agent: vault master key, proxy shared secret.

## G. What will NOT work until the domain and privacy policy exist

1. App Review may be rejected or delayed without a proper privacy policy URL and terms (Amplify URL acceptance **[UNVERIFIED]**, see B5).
2. Without Advanced access, **real clients cannot onboard**: the permissions do not appear for them and calls on their accounts return error `200`. Only app admins, developers and testers can.
3. Live mode needs icon, display name, category, contact email, terms and app purpose; some webhooks are not sent in Dev mode.
4. Embedded Signup only runs from HTTPS pages listed in Allowed domains and Valid OAuth redirect URIs; the final domain must be added there when it exists, and the old URL can stay for development.
5. A data deletion URL (or instructions) is a Basic-settings field; have it ready before Live mode (my reading of the Basic settings page, not stated as required there).
6. The app-level webhook cannot be saved until the Lambda Function URL exists and answers the verification GET.
7. Onboarding is capped at 10 new accounts per rolling 7 days until Business Verification, App Review and Access Verification are all complete.

---

## Drift from the plan

Checked 2026-12-23. Nothing in the plan's Meta facts was found wrong; these differences or additions matter.

1. **Webhook fields list in plan P0.2 is correct** (all 15 names exist). The current table also lists fields the plan does not subscribe to: `template_category_update`, `message_template_optimization_spec_update`, `security`, `payment_configuration_update`, `calls`, `automatic_events`. Suggest adding `template_category_update` (category changes affect pricing) as optional; no plan change needed otherwise. URL: `https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview`.
2. **Onboarding limit not in the plan**: 10 new WhatsApp accounts per rolling 7 days by default; 200 after Business Verification, App Review and Access Verification. Relevant to pilot sizing (3 to 10 tenants is within the default). URL: `.../embedded-signup/overview`.
3. **Sandbox account** (Partner Tools, 90 days, 5 recipients) exists and is a simpler test path than the plan's "Meta test numbers"; plan does not mention it. URL: `.../embedded-signup/overview`.
4. **Webhooks may not be sent in Dev mode**; app must be Live for production webhooks. Plan P0.2 does not say this. URL: `.../webhooks/overview` (Troubleshooting).
5. **App Review mechanics are stricter than plan M21 says**: one separate video per permission, written explanation per permission, screenshots rejected, drafts not reviewed, display name and icon must not include Meta/WhatsApp names or logos. URL: `.../solution-providers/app-review` and https://developers.facebook.com/docs/development/create-an-app/app-dashboard/basic-settings.
6. **Where the webhook is configured**: App Dashboard > WhatsApp > Configuration, or Use cases > Customize > Configuration for apps created with the "Connect with customers through WhatsApp" use case. Matches the plan only in effect; the exact menu is new. URL: `.../webhooks/create-webhook-endpoint`.
7. **Embedded Signup `implementation` page (`/docs/whatsapp/embedded-signup/implementation`) still documents v4**: its sample uses `waba_id`, `endsWith('facebook.com')`, and `v27.0`. v5 behaviour is on `.../embedded-signup/version-5`. Plan M1 to M5 are consistent with v5; nothing to change. Graph `v27.0` is still the latest shown.
8. **Token expiration choice**: the docs list a "60 Expiration Token" preset and say system-user business tokens default to never expire; the list of expiration values on the custom configuration screen could not be confirmed (plan U1 stays open). URL: https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business.
9. **Not verified at all**: whether Meta accepts an Amplify default URL for privacy policy and domain fields (plan U2); what Access Verification is; test number recipient cap; the plan's M17 (India INR deadline), which I did not recheck.
