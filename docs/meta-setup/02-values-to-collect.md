# 2. What to collect from the Meta developer account

The exact values to copy out of the agency's Meta app, where each one is, and where it goes. Setup steps are in [01-configure-meta-app.md](01-configure-meta-app.md). Based on Meta's documentation as read on 25 December 2026.

> **Never put secrets in this repository, in chat, in email or in WhatsApp.** Values marked **SECRET** go only into `.secrets/meta.env` on the deploying laptop. That file is never committed. Share them in person or through a password manager.

## A. Values for `.secrets/meta.env`

| # | Value | Exact place in Meta | Field in `.secrets/meta.env` | Secret? |
|---|---|---|---|---|
| 1 | **App ID** | https://developers.facebook.com/apps > the app. Shown at the top of the App Dashboard, and in **App settings > Basic > App ID**. | `META_APP_ID` | No |
| 2 | **App secret** | **App settings > Basic > App secret**, click **Show** and re-enter your Facebook password. | `META_APP_SECRET` | **SECRET** |
| 3 | **Embedded Signup Configuration ID** | **Facebook Login for Business > Configurations**, the row of the configuration from sheet 01 Step 7. The ID is shown in the list or after opening it. | `META_ES_CONFIG_ID` | No |
| 4 | **Webhook verify token** | Not in Meta: you invent it. Use a long random string, for example from a password generator, 32 or more characters. Paste the same string into **WhatsApp area > Configuration > Verify token** (sheet 01 Step 10). | `META_WEBHOOK_VERIFY_TOKEN` | **SECRET** |
| 5 | Ops alert webhook (optional) | Not in Meta: a Slack or Discord incoming-webhook URL, if you want alerts. | `OPS_ALERT_WEBHOOK_URL` | **SECRET** |

The deploy creates the app's own vault key and proxy secret. You do not collect those.

## B. Facts to note (not secret, needed in chat with the agent)

| # | Fact | Where |
|---|---|---|
| 6 | Token expiry chosen in the configuration (Never or 60 days) | **Facebook Login for Business > Configurations >** open the configuration. |
| 7 | Business verification status | **Use cases > Customize > Customize > Tech Provider onboarding**, or Business Settings > **Security Center**. |
| 8 | Advanced access granted? (`whatsapp_business_messaging`, `whatsapp_business_management`) | **App Review > Permissions and features**. |
| 9 | App mode (Development or Live) | **App Mode** toggle at the top of the App Dashboard. |
| 10 | Domain of the privacy policy and terms pages | **App settings > Basic > Privacy Policy URL**. |
| 11 | Can the dashboard use a subdomain like `app.<agency-domain>`, and who can add a DNS record? | Ask the agency. |

## C. Test values (for the live test with Meta's test number)

| # | Value | Exact place in Meta | Where it goes |
|---|---|---|---|
| 12 | **Test WhatsApp Business Account ID** | WhatsApp area **> API Setup**, shown under the Messaging account selector. | The dashboard's Connect WhatsApp form (paste option). |
| 13 | **Test phone number** and its **Phone number ID** | WhatsApp area **> API Setup > From** drop-down. The ID is shown next to the number. | Only to recognise it in the dashboard. |
| 14 | **Access token** for the test (**SECRET**) | Preferred, a permanent system-user token: **Business Settings** (https://business.facebook.com/latest/settings) **> Users > System users > Add**, then **Assign assets**: the app (Manage app) and the WhatsApp account (Full control). Then **Generate token**, select the app, choose expiry, and tick `whatsapp_business_messaging`, `whatsapp_business_management` and `business_management`. For a quick test only, the temporary token from **API Setup > Generate access token** works but expires within hours. | Paste into the dashboard's Connect WhatsApp form. **Never into chat or files.** |
| 15 | Your verified test recipient number | WhatsApp area **> API Setup > To > Manage phone number list**. | Dashboard **Overview > Test numbers**. |

## D. After the deploy: bring these back to Meta

The deploy (Task 9) prints two addresses. They go into Meta, not into `.secrets/meta.env`:

| Value from the deploy | Where in Meta |
|---|---|
| Dashboard address (Amplify or `app.<agency-domain>`) | **Facebook Login for Business > Settings > Allowed domains for the JavaScript SDK** and **Valid OAuth redirect URIs**. Also **App settings > Basic > App Domains**. |
| Webhook callback URL (`https://<id>.lambda-url.ap-south-1.on.aws/`) | WhatsApp area **> Configuration > Callback URL**, with the verify token from row 4, then the six webhook fields from sheet 01 Step 10. |

## E. For clients who use the paste option instead of Embedded Signup

A client who pastes their account details into the dashboard needs two values from their own Meta Business account:

1. **WhatsApp Business Account ID:** https://business.facebook.com/wa/manage/home/ (WhatsApp Manager). It's shown in the account details, or in **Business Settings > Accounts > WhatsApp accounts**.
2. **Permanent access token:** **Business Settings > Users > System users**: create a system user, **Assign assets** (their WhatsApp account with full control, and the app), then **Generate token** with `whatsapp_business_messaging` and `whatsapp_business_management`. They paste it straight into the dashboard.

## Checklist before leaving the agency

- [ ] You have a role on the app (sheet 01 Step 1), so you can do the rest remotely.
- [ ] Rows 1 to 4 are typed into `.secrets/meta.env` on your laptop, or held safely in a password manager.
- [ ] Facts 6 to 11 are noted.
- [ ] Test values 12, 13 and 15 are noted. Token 14 is in a password manager.
