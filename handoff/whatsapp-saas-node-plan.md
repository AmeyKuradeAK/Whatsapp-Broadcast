# WhatsApp multi-tenant SaaS in Node.js and Next.js on free AWS: research and implementation plan

Repo: `c:\Dev-Drive\Whatsapp-Broadcast-`, `main` at `ff40af7` (single-tenant Python, FastAPI + aiohttp + MongoDB, 434 test functions, 619 collected tests).
Date of every check in this report: **2026-12-23** (the environment clock reads `2026-12-23 14:55 +05:30`; the previous reports used the same date).
Status: **plan only**. No source, config, git state or AWS resource was changed. No Meta API was called. The only AWS CLI calls made were `aws sts get-caller-identity`, `aws --version`, local `help` output, `aws freetier get-account-plan-state` and `aws freetier get-free-tier-usage`. The only file written is this one.

Reader note: you are a developer, not a Meta partner expert. Terms are explained where they first matter. Facts are tagged **[V]** (read in an official page on 2026-12-23, URL given) or **[U]** (not verified; do not rely on it). A fact marked **[C]** was read the same day in the earlier design report (`.agents/tasks/whatsapp-multitenant-design.md`) and was not re-fetched in this session.

---

## 1. Summary and recommendation

### The stack in one paragraph
A pnpm TypeScript monorepo (Node 24) with one DynamoDB table in ap-south-1 (provisioned 25 WCU / 25 RCU, the free tier), four small Lambda functions (webhook, events, worker, api; two of them reached through Lambda Function URLs), EventBridge Scheduler for the worker tick, two SQS queues for webhook buffering, SSM Parameter Store for secrets, Cognito (Essentials) for sign-in, and a Next.js 16 dashboard on Amplify Gen 3 (Basic plan) that talks to our API through a thin server-side proxy. Infrastructure is AWS CDK in its own `wbsaas-*` stacks. Clients onboard through Embedded Signup **v5** (including WhatsApp Business app Coexistence); each client pays Meta directly. The Python repo stays frozen under `legacy-python/` until the TypeScript version passes the same behaviours.

### What it costs
**Realistic AWS bill for the pilot: 0 USD plus a few cents at most.** Every service used has an always-free allowance that covers the pilot (section 10). The things that are **not** free: the domain, SES email (0.10 USD per 1,000), point-in-time recovery for DynamoDB (0.228 USD per GB-month), any DynamoDB capacity above 25/25 (0.54 USD per extra WCU-month, 0.108 per extra RCU-month in Mumbai), and CloudWatch alarms (the account already uses all 10 free alarms; each extra alarm is 0.10 USD a month, so the plan uses none).

### Top findings (all verified 2026-12-23 unless marked)
1. **Amplify Gen 3 is available in ap-south-1 for server-side rendering** (official SSR page lists Asia Pacific (Mumbai)). The regional table also lists "AWS Amplify" in ap-south-1. The CLI error `Amplify is not available in the <region> Region` is the final proof, and the plan checks it with `aws amplifygen3 create --region ap-south-1` as Phase 0 step P0.5 (not run now, because `app list` is a list call that the safety rules forbid).
2. **Amplify Basic compute is tiny: 5 vCPU-hours and 400 GB-hours of memory a month, shared by builds and server rendering.** When it runs out, builds and server-rendered pages stop until next month, and content delivery (100 GB, 1M requests) pauses. Therefore **nothing that must keep running may live on Amplify**: webhooks, the campaign worker and the API run in Lambda in our own stack, and the dashboard is deployed as a **prebuilt** artifact so that builds cost no Amplify compute.
3. **The DynamoDB free tier is provisioned capacity only** (25 WCU, 25 RCU, 25 GB, Standard table class, per Region per payer account). On-demand tables are billed from the first request. Every GSI has its own capacity that comes out of the same 25 units. The design therefore uses **zero GSIs in v1**, no Auto Scaling (its CloudWatch alarms would cost money) and no Streams. A campaign message costs about **6.3 write units**; the free ceiling is about **4 messages per second sustained** (about 2.5 per second after reserving capacity for webhooks and housekeeping), far above what Meta lets a new client send (250 unique recipients a day at first). Section 4.5 has the math.
4. **Embedded Signup v5 changed the session info shape**: `messaging_account_ids`, `primary_waac_ids`, `is_on_biz_app` replace `waba_id`; Coexistence is on by default; `sessionInfoVersion` is ignored. v2 and v3 stopped on 2026-10-15. The previous design said the v5 shape was unread; it is now read (section 2.1).
5. **The account model keeps changing**: Phase 2 (H1 2027) fills `primary_waac_ids`; Phase 3 (H1 2028) forces WhatsApp-account IDs into every API path that now holds a phone number ID. The Graph client builds paths through one function so that switch touches one file.
6. **New 2026 platform facts that change the product**: service (non-template) messages are charged again from 2026-10-01 after 1,000 free per phone number per month, which matters for inbound automation; business portfolio pacing can hold or drop large template sends (`held_for_quality_assessment`, error `135000`); `131049` becomes `131066` for some cases from March 2027; prepaid billing by UPI exists in India; BSUIDs are mandatory and phone numbers may be missing from webhooks.
7. **The AWS account is on the PAID plan with 0 USD of credits**, and `sts get-caller-identity` shows the **root user**. Free tier here means "always-free allowances only"; there is no credit cushion. The plan requires a non-root deployer role and a region guard before any deployment (section 3.1).
8. **Neither Docker nor Java is installed on this machine**, so DynamoDB Local cannot run yet (Phase 0, P0.4).

### Biggest risks (full list in section 12)
- Meta App Review needs a **privacy policy URL**; the domain is not bought yet. Real client onboarding is blocked until that exists.
- The ES login configuration and token expiry are partly unverified (Embedded Signup template is named "60 Expiration Token").
- A single free table means the whole product shares 25 write units; a history sync or status storm must be rate-limited by design.
- India billing currency deadline (INR by 2026-12-31 for eligible customers) was carried from the earlier report and not re-found in the pages read today.

### Effort
About **109 developer-days** (108.5) in total for the 36 tasks in section 11, about **42 working days** on the critical path with four to five parallel tracks, plus Phase 0 non-code work and Meta or counsel waiting time. The internal-pilot subset (Tasks 1 to 22 and 32) is about 74 developer-days.

---

## 2. Verification log

All entries checked on **2026-12-23**. "Fetched" means read in this session; the URL is the page read.

### 2.1 Meta (WhatsApp Business Platform)

| # | Fact | Status | URL |
|---|---|---|---|
| M1 | Latest Embedded Signup version is `v5` (released 2026-10-20, "available until TBD"). `v4` (2025-10-08) still works. v2 and v3 and their previews were deprecated 2026-10-15 and are served as v4. | [V] fetched | https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/versions |
| M2 | v5 extras: `extras: { version: "v5" }`. Coexistence ("WhatsApp Business app onboarding") is **on by default**; opt out with `features: [{ name: "whatsapp_business_app_onboarding", enabled: false }]`. `sessionInfoVersion` is not an input (always 5). Products (for example Marketing Messages API) come from the Facebook Login for Business configuration. | [V] | .../embedded-signup/versions and .../embedded-signup/version-5 |
| M3 | v5 session info on finish: `{type:"WA_EMBEDDED_SIGNUP", event:"FINISH"` (or `"FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING"`), `data:{ phone_number_id, is_on_biz_app, messaging_account_ids:[…], primary_waac_ids:[] (empty until Phase 2), page_ids, catalog_ids, dataset_ids, business_id, instagram_account_ids }}`. `event` is the coexistence value when `is_on_biz_app` is true. Cancel and error events are unchanged: `CANCEL` with `data.current_step`; `ERROR` with `error_message`, `error_code`, `session_id`, `timestamp`. | [V] | .../embedded-signup/version-5 (session info) and .../implementation |
| M4 | Exact JS: load `https://connect.facebook.net/en_US/sdk.js`; `FB.init({appId, autoLogAppEvents:true, xfbml:true, version:'v27.0'})`; `FB.login(cb, {config_id, response_type:'code', override_default_response_type:true, extras:{setup:{}, version:'v5'}})`; the code is `response.authResponse.code`; **the code lives 5 minutes**. Closing the pop-up on the last screen counts as success but returns no code. Meta's sample checks `event.origin.endsWith('facebook.com')` (too loose; use exact origins). | [V] | https://developers.facebook.com/docs/whatsapp/embedded-signup/implementation |
| M5 | App Dashboard setup: Facebook Login for Business > Settings: Client OAuth login, Web OAuth login, Enforce HTTPS, Embedded Browser OAuth Login, strict redirect URIs, Login with the JavaScript SDK all **Yes**; allowed domains and valid OAuth redirect URIs must be HTTPS pages hosting the flow. Create a configuration (template "WhatsApp Embedded Signup Configuration With 60 Expiration Token" or a custom one with the "WhatsApp Embedded Signup" variation) and keep its `config_id`. | [V] | .../implementation (steps 1 and 2) |
| M6 | Post-signup server-to-server steps for a Tech Provider: (1) `GET /oauth/access_token?client_id&client_secret&code` returns `{access_token, token_type}` (a business token); (2) `POST /<WABA_ID>/subscribed_apps` with `Authorization: Bearer <business token>`; (3) `POST /<PHONE_NUMBER_ID>/register` with `{"messaging_product":"whatsapp","pin":"<6 digits>"}` (**skip for coexistence**); (4) optional test message; (5) optional Calling; (6) the client adds a payment method in WhatsApp Manager. The `<WABA_ID>` in the path is now the **Messaging account ID**. Solution Partner order adds credit-line sharing between 2 and 3 (not used in v1). | [V] | https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-customers-as-a-tech-provider |
| M7 | Coexistence: after onboarding you have **24 hours** to request contact sync (`POST /<PHONE_NUMBER_ID>/smb_app_data` with `sync_type:"smb_app_state_sync"`) and history sync (`sync_type:"history"`); **each can be requested once**; otherwise offboard and redo. Subscribe to `account_update`, `history`, `smb_app_state_sync`, `smb_message_echoes`. Check state with `GET /<PHONE_NUMBER_ID>?fields=is_on_biz_app,platform_type`. Companion devices are unlinked at onboarding (Windows and WearOS clients are unsupported). | [V] fetched (partial: setup, sync steps, devices) | .../embedded-signup/onboarding-business-app-users |
| M8 | Coexistence details carried from the earlier report: Business app version 2.24.17 or higher; 180 days of history in three phases (0 to 1, 1 to 90, 90 to 180 days) with `chunk_order`, `phase`, `progress`; payload up to 3 MB; group chats excluded; decline error `2593109`; edits and revokes supported since 2025-11-25; unsupported Business-app features on Cloud API; offboarding reasons in `account_update` `PARTNER_REMOVED`. | [C] | same page |
| M9 | **Throughput**: default **80 messages per second** per phone number, automatic upgrade to 1,000 mps (needs unlimited messaging limit, 100K unique recipients in 24 h, quality yellow or better). Coexistence numbers have a **fixed 20 mps**. Webhook servers should handle 3x outgoing traffic; median latency under 250 ms; less than 1% over 1 s; retries for up to **7 days** with exponential backoff. | [V] | https://developers.facebook.com/documentation/business-messaging/whatsapp/throughput |
| M10 | **Pair rate limit**: 1 message every 6 seconds to the same user (about 10 a minute), bursts up to 45 in 6 s that borrow future quota; error `131056`; retry after `4^X` seconds. **Graph request limits**: 200 requests per hour per app per Messaging account for management endpoints by default, **5,000** per hour for active accounts with a registered number. | [V] | https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform |
| M11 | **Per-user marketing limit**: WhatsApp may stop delivering marketing templates to a user who has received too many; error `131049`; wait at least 24 h; repeated retries within 24 h can block further attempts for up to 24 h; messages inside an open service window do not count; **marketing templates are not delivered to US (+1) numbers**. From March 2027 `131066` is returned instead of `131049` when a marketing message is not delivered because of template quality or (for max-price templates) price. | [V] | .../templates/marketing-templates/per-user-limits and .../support/error-codes |
| M12 | **Business portfolio pacing** (Dec 2025, rolling out): portfolios with fewer than 500K template messages in 365 days, or under monitoring, may have a large send held in batches; the send response `message_status` is `held_for_quality_assessment`; if feedback looks bad, the rest are dropped with status `failed`, code `135000`, and the portfolio may be blocked from sending or creating templates. | [V] | .../templates/portfolio-pacing |
| M13 | **Messaging limits** are per business portfolio, unique recipients in a moving 24 h, start at 250, rise to 2,000, 10,000, 100,000, unlimited; field `whatsapp_business_manager_messaging_limit`. | [C] | https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits |
| M14 | **Pricing** is per delivered message, by category (marketing, utility, authentication, service, Meta Business Agent) and recipient country. Rate cards are published in CSV and PDF per currency, **INR exists**. **Service (non-template) messages are charged again from 2026-10-01 after the first 1,000 per business phone number per month**; free entry point windows (7 days after a click-to-WhatsApp ad) are free. Rates change only on the first day of a quarter; INR rates for India are unchanged on 2027-01-01. **INR rate values were not read** (CSV links not machine-readable here). | [V] categories and rules; [U] INR values | https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing |
| M15 | **Prepaid billing exists in India**: INR, funded by UPI in Billing Hub, chosen the first time a Messaging account sets up a payment method; not for accounts billed through a Solution Partner credit line. A send can be rejected for insufficient funds either on the send call or as a status webhook with `failed` and code `131042`. | [V] | .../pricing/prepaid-billing |
| M16 | **Currency migration API** (clone a Messaging account into another currency): **Coexistence Messaging accounts are not eligible**. | [V] | .../pricing/change-billing-currency |
| M17 | **India INR deadline** (all Messaging accounts of "eligible customers" in INR by 2026-12-31; delivery stops from 2027-01-01 for non-INR accounts). | [C] only; **not found in pages read today** | (earlier report section 3.11) |
| M18 | **Account model**: Messaging account (templates, billing, webhook subscriptions) vs WhatsApp account/WAAC (phone number, profile). Existing `waba_id` = Messaging account ID. Phase 1 (H2 2026, live) phone-number-first Embedded Signup creates a Messaging account per partner; Coexistence converts the client's existing account instead. Phase 2 (H1 2027): `primary_waac_ids` filled, new Graph version. Phase 3 (H1 2028): `messaging_account_id` required in multi-account cases, and APIs that take a phone number ID in the path must use the WAAC ID. | [V] | https://developers.facebook.com/documentation/business-messaging/whatsapp/account-model-evolution/onboarding |
| M19 | **Graph API latest documented version: `v27.0`** (used in the current docs' SDK init and curl examples). | [V] | .../embedded-signup/implementation, .../access-tokens |
| M20 | **Token types**: partners use **business tokens** (Business Integration System User tokens) for client data; a Solution Partner uses a system-user token only to share a credit line (needs `business_management`, Finance editor). Business tokens "default to never expire", can be invalidated by the client removing the app under Business Settings > Integrations > Connected apps. `GET /me?fields=client_business_id` returns the client business. `POST /<CLIENT_BUSINESS_ID>/system_user_access_tokens` (needs `business_management`, `appsecret_proof`) can fetch an existing token (`fetch_only`) or mint granular tokens; `set_token_expires_in_60_days` exists. The configuration screen lets you choose the token type and expiration. Tokens are opaque and variable length. | [V] | .../access-tokens and https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business |
| M21 | **Partner types**: Solution Partner (credit line, can bill clients), Tech Provider (client adds own payment method, Meta bills the client), Tech Partner. **Advanced access** to `whatsapp_business_messaging` and `whatsapp_business_management` is required (App Review) or the permissions do not appear in Embedded Signup and calls return error `200`. App Review needs **app icon, privacy policy, app category**, and two videos (send a message, create a template) or API Setup cURL recordings. A verified business is required first. | [V] | .../solution-providers/overview and .../solution-providers/get-started-for-tech-providers |
| M22 | **Webhooks**: one app-level callback; subscribe each Messaging account with `POST /<WABA_ID>/subscribed_apps`; override only for `messages`-type fields, not for template or account webhooks; signature `X-Hub-Signature-256` with the app secret; late, duplicate and out-of-order events happen. | [C] | .../webhooks/overview, .../webhooks/override, .../solution-providers/manage-webhooks |
| M23 | **BSUID**: `user_id` in all message webhooks since April 2026, format `IN.<up to 128 alphanumerics>`, unique per portfolio and user, changes when the user changes number (`user_changed_number`, `user_changed_user_id` system messages). `wa_id` is missing for users with a username. Sending to a BSUID is supported from July 2026 (`recipient` field); not for one-tap, zero-tap or copy-code authentication templates. Phone numbers and related data are kept at most 30 days on Meta's side. `REQUEST_CONTACT_INFO` button asks users for a phone number. Business usernames can be reserved since 2026-06-29; error `147006` if the number is also used with the Business app. | [V] | https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids |
| M24 | **Error codes read today** (for the classifier): `130429` throughput, `80007` account rate limit, `131056` pair limit, `131048` spam restriction, `131049` per-user marketing limit, `131050` user stopped marketing, `131042` payment problem (also insufficient prepaid funds), `131047` outside window, `131026` undeliverable, `131063` marketing disabled on Cloud API, `131064` classification violations, `131057` maintenance (throughput upgrade), `132000/132001/132007/132012/132015/132016` template errors, `133016` too many register attempts, `135000` dropped by pacing or bad parameters. | [V] | https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes |
| M25 | **Hosted Embedded Signup** exists as a simpler alternative that needs no hosted code; Solution Partners can run partner-initiated account creation; a "Reconnect offboarded coexistence clients" flow exists. Not used in v1. | [V] listed in the docs index (pages not read) | https://developers.facebook.com/documentation/business-messaging/whatsapp/llms.txt |
| M26 | **Local Storage** (message content at rest in India, `data_localization_region: "IN"`) needs an unregistered number; **No Storage** option added 2025-12-01. Coexistence compatibility unknown. | [C] | .../local-storage |
| M27 | **DPDP Rules 2025** notified 2025-11-13/14; most duties from 2027-05-13 per secondary sources; clients are data fiduciaries, we are probably a processor. Not legal advice. | [C] secondary sources only | https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf |

### 2.2 AWS (ap-south-1 unless stated)

| # | Fact | Status | URL / source |
|---|---|---|---|
| A1 | **Amplify Gen 3 SSR is available in Asia Pacific (Mumbai)** (list: N. Virginia, Ohio, Oregon, Mumbai, Sydney, Tokyo, Ireland, London, Stockholm). Server code runs on Node.js 24 in the region where the app is deployed; one compute function per app; no per-route runtime. The regional table lists "AWS Amplify" in ap-south-1 (it does not separate Gen 3). | [V] | https://docs.aws.amazon.com/amplify/latest/userguide/ssr-supported-features.html and https://api.regional-table.region-services.aws.a2z.com/index.json |
| A2 | **Basic plan** (free, up to 25 apps and 2 backends): 5 vCPU-hours of compute and 400 GB-hours of memory for hosting (builds and server renders share the pool), 100 GB data transfer, 1M CDN requests, 1 GB database storage per backend. **At the limit on Basic, compute pauses until next month (server-rendered pages and builds fail, cached static pages keep serving) and content delivery pauses (the site stops serving).** Amplify never bills on Basic. Notifications at 50, 80, 100%. Pro is 20 USD, Pro Plus 45 USD. | [V] | https://aws.amazon.com/amplify/pricing/ |
| A3 | Next.js adapter `@aws-amplifygen3/adapter-nextjs` (npm version 1.1.1) builds Next.js 15.5.15+ and 16.0+; 16.2+ recommended; the adapter is the build command (`npx @aws-amplifygen3/adapter-nextjs`), output directory `.amplify`; Node 22+ needed locally, builds run on Node 24. | [V] (skill reference + npm) | `C:\Users\ameyk\.kiro\skills\aws-amplify\references\getting-started.md`; `npm view @aws-amplifygen3/adapter-nextjs version` |
| A4 | Runtime limits: function timeout **60 s** (request returns 502 at 60 s but code keeps running), request body 6 MB, **no WebSockets** (400), no cron, middleware 10 s, env vars 4 KB total, session policy limit 2,048 bytes in `scoped` mode. | [V] (skill reference) | `…\aws-amplify\references\troubleshooting-runtime.md`, `troubleshooting-errors.md`, `core-var.md` |
| A5 | **Server code reaches AWS only through integrations**: first-party `s3`, `dsql`, `bedrock`; everything else (DynamoDB, SQS, Lambda) needs a `custom` integration, which requires `--role-permissions-mode full` and, in the default CLI-made role, exposes `PowerUserAccess`. The documented safe pattern is "role first": a least-privilege role you write, trusting `amplifygen3.amazonaws.com` for one app and environment, attached with `env edit --role-arn`. Server code runs in Amplify's own accounts. | [V] (skill reference) | `…\integration-custom.md`, `integration-overview.md`, `core-app.md` |
| A6 | Prebuilt deploy (`deploy --prebuilt`) skips the server-side build; secrets via `var set <KEY> --secret` (server only); custom domains: apex or subdomain, certificate managed by Amplify, no wildcard; CLI-created roles carry **PowerUserAccess** and the build runs with the whole environment role. | [V] (skill reference) | `…\deployment-ci-cd.md`, `core-var.md`, `domains.md`, `what-not-to-do.md` |
| A7 | **DynamoDB free tier**: 25 WCU, 25 RCU, 25 GB storage per month **per Region per payer account**, **provisioned capacity and Standard table class only**. Mumbai prices beyond free: 0.00074 USD per WCU-hour, 0.000148 per RCU-hour, storage 0.285 USD per GB-month beyond 25 GB, on-demand 0.71 USD per million write units and 0.1425 per million read units, PITR 0.228 USD per GB-month, on-demand backup 0.114 per GB-month, restore 0.171 per GB. | [V] | https://aws.amazon.com/dynamodb/pricing/ and https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonDynamoDB/current/ap-south-1/index.json (publication 2026-12-10) |
| A8 | DynamoDB: provisioned limits apply to a table **and all its GSIs together** against the account quota; TTL deletes do not consume WCU but happen "typically within a few days" after expiry (filter expired items in reads); `dynamodb:LeadingKeys` is a supported IAM condition key; item limit 400 KB. | [V] | https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html , ServiceQuotas.html , specifying-conditions.html |
| A9 | **Lambda**: free tier 1M requests and 400,000 GB-seconds per month (always free); runtimes include `nodejs22.x`, `nodejs24.x`, `nodejs26.x`; synchronous payload 6 MB; Function URLs support `AuthType NONE`; no extra charge for Function URLs beyond Lambda. | [V] | https://aws.amazon.com/lambda/pricing/ , https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtimes.html , https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html |
| A10 | **SQS**: 1M requests a month always free; max message size **1 MiB** (so Meta payloads up to 3 MB must be split); retention up to 14 days; Lambda event source mapping in standard mode runs at least 2 pollers when idle (about 260K polling requests a month per queue, my estimate from "as few as 2 concurrent invokes"). | [V] limits; [U] estimate | https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/quotas-messages.html , https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-scaling.html |
| A11 | **EventBridge Scheduler**: 14,000,000 invocations a month free; 1.00 USD per million after. | [V] | https://aws.amazon.com/eventbridge/pricing/ |
| A12 | **SSM Parameter Store**: standard parameters at no additional charge; advanced parameters 0.05 USD each. SecureString encrypted with the AWS managed key `alias/aws/ssm` has no key fee (KMS fee applies only to customer managed keys). | [V] standard; [U] SecureString key fee (spot check in Phase 0) | https://aws.amazon.com/systems-manager/pricing/ |
| A13 | **Cognito**: Essentials and Lite tiers have a **free tier of 10,000 MAU per account, not time-limited**; Essentials is the default for new pools and adds Managed Login and passkeys; Plus has no free tier; SAML/OIDC federation only 50 free MAU; no free tier for machine-to-machine token requests. Default email limit per day not confirmed. | [V] | https://aws.amazon.com/cognito/pricing/ |
| A14 | **SES** has no always-free allowance (0.10 USD per 1,000 emails; new accounts get credits). **API Gateway** HTTP/REST free tier is 12 months for new customers only. **KMS**: 20,000 requests a month always free; customer managed keys 1 USD a month (earlier report). **Secrets Manager** 0.40 USD per secret (earlier report). | [V] SES, API Gateway; [C] KMS key and Secrets Manager prices | https://aws.amazon.com/ses/pricing/ , https://aws.amazon.com/api-gateway/pricing/ |
| A15 | **CloudWatch Logs and metrics free tier** (always): 5 GB ingestion and 5 GB storage, 10 custom metrics, 10 alarms, 1M API requests. | [V] via `aws freetier get-free-tier-usage` | `aws freetier get-free-tier-usage` |
| A16 | **This account**: `accountPlanType PAID`, status ACTIVE, remaining credits **0 USD**; caller is the **root user** (`arn:aws:iam::<aws-account-id>:root`). Free-tier usage today shows only always-free items already in use: EventBridge scheduled invocations (ap-south-1, 1,893), Lambda (451 GB-s, 1,935 requests), SQS (16 requests), **CloudWatch alarms 10 of 10 used**, CloudWatch metrics 3.0 of 10, Logs ingestion 0.24 of 5 GB, SNS, KMS 601 of 20,000 requests, Glue. **No DynamoDB usage is listed** (so no provisioned DynamoDB table is likely in use in any Region; the call reports only services with usage). | [V] | `aws freetier get-account-plan-state`, `aws freetier get-free-tier-usage`, `aws sts get-caller-identity` |
| A17 | **Toolchain versions on npm today**: next 16.5.3, react 19.3.1, typescript 7.1.2, tailwindcss 4.3.5, shadcn 4.24.1, vitest 5.1.2, @playwright/test 1.66.1, hono 5.0.5, zod 4.6.7, @aws-sdk/lib-dynamodb 3.1196.0, aws-cdk-lib 2.279.0 (CLI `aws-cdk` 2.1152.0), aws-jwt-verify 5.2.1, @tanstack/react-table 9.3.7, react-hook-form 7.94.0, next-intl 4.17.4, msw 3.0.13, @axe-core/playwright 4.14.1, pnpm 12.30.1, turbo 2.11.17, @biomejs/biome 2.6.12, esbuild 0.28.2, electrodb 3.9.3, dynamodb-toolbox 2.11.2. Local: Node v26.13.1, AWS CLI 2.43.4, **no Docker, no Java**. | [V] | `npm view <pkg> version` |

### 2.3 Unverified list (do not rely on these)
1. Which Facebook Login for Business configuration gives a **non-expiring** business token for WhatsApp, and how a 60-day token is refreshed without the client signing in again (M20). Build both paths.
2. Whether `*.amplify.app` is accepted by Meta as an Embedded Signup allowed domain and OAuth redirect host (public suffix handling). Fallback: the custom domain.
3. Whether Meta requires the privacy policy URL to be reachable on the final domain at App Review time (it requires "privacy policy" as a basic setting; the page text did not say which URL form).
4. INR rate card values and whether a client-owned Messaging account created through Tech Provider Embedded Signup is an "eligible customer" for the India INR deadline (M14, M17).
5. Whether messages sent from the Business app count toward the unique-recipient messaging limit; whether Local Storage works with Coexistence numbers; whether Business app greeting/away messages still fire after onboarding.
6. Whether `X-Hub-Signature-256` signs override-URL webhooks with the app secret (not used in v1).
7. How to recover a Messaging account if the 5-minute `code` is lost (the "get shared WABA ID with access token" call exists in `manage-accounts`, page not read).
8. `granular_scopes` field names in `debug_token` responses for a business token (check against a real response).
9. Amplify Gen 3 availability in ap-south-1 **for the Gen 3 control plane** (docs say yes for SSR; confirmed only by running `create --region ap-south-1`).
10. Amplify Basic compute accounting: how much of 5 vCPU-hours a build and a request consume ("Active CPU"); measure in Task 29.
11. Lambda account concurrency limit in this account (new accounts can start at 10; reading it needs a Lambda API call that the safety rules forbid now).
12. Cognito default email sender daily limit; whether TOTP MFA is available on the free Essentials tier without SMS (expected yes).
13. SQS idle polling request count per queue (estimate only), and the exact free-tier treatment of CloudFront (not used in v1).
14. TypeScript 7.1.2 compatibility with Next.js 16.5, Vitest 5, typescript-eslint/Biome and the AWS CDK (pin a version after the Task 1 smoke test).
15. Whether DynamoDB Local reports `ConsumedCapacity` accurately enough for capacity-budget tests (Task 3 verifies; the fallback is a computed estimator).
16. Bedrock, Flows, calling, payments, MM Lite: out of scope; not researched.

---

## 3. Architecture

### 3.1 AWS safety rules (hard rules for whoever implements this)

The account already runs servers in us-east-1, eu-central-1 and ap-south-1. These rules protect them.

1. **Never** touch, list, describe, tag, modify or delete any existing resource in any Region. No `describe-*`, `list-*` or `get-*` against services you did not create. The only account-level reads allowed are `aws sts get-caller-identity`, `aws freetier get-account-plan-state` and `aws freetier get-free-tier-usage`, and `aws <service> help` (local text).
2. **Region: ap-south-1 only.** Every command passes `--region ap-south-1` or runs under a profile pinned to it. The one unavoidable exception is global services (IAM, Budgets) and anything CloudFront-related, which needs a separate written go-ahead. Do **not** use CloudFront with a custom domain in v1 (its certificate must live in us-east-1).
3. **New resources only, unique prefix.** Every name starts with `wbsaas-` (stacks, tables, queues, functions, roles, log groups, SSM paths `/wbsaas/…`, Cognito pool). Every resource carries tags `app=wbsaas`, `env=pilot`, `owner=<name>`, `managed-by=cdk`.
4. **Own IaC stacks.** All resources are created by CloudFormation stacks named `wbsaas-*`, deployed by CDK. No console clicking, no ad-hoc `aws ... create-*`. Stack policy and termination protection on the data stack; `RemovalPolicy.RETAIN` on the table.
5. **No deploying as root.** The account's current identity is the root user. Before any deploy, the owner creates an IAM deployer role (or IAM Identity Center permission set) limited by a permissions boundary to: region `ap-south-1` (`aws:RequestedRegion`), resource names matching `wbsaas-*`, and the services in section 10. `cdk bootstrap` uses a **custom qualifier and toolkit stack name** (`--qualifier wbsaas --toolkit-stack-name wbsaas-cdk-toolkit`) so it cannot reuse or collide with an existing bootstrap.
6. **Amplify is part of the rules.** `aws amplifygen3 create` makes IAM roles with `PowerUserAccess`. Create the app with the "role first" procedure (`…\aws-amplify\references\integration-custom.md`): a CDK-made role that only writes its own logs, attached with `env edit --role-arn`, then delete the unused CLI-made roles after the owner approves. Deploy the dashboard with `deploy --prebuilt`, so no build runs under a powerful role.
7. **Free means free.** Any step that would create a billable resource (capacity above 25/25, a customer managed KMS key, a CloudWatch alarm, SES sending, PITR, a NAT gateway, API Gateway, S3 beyond the CDK bootstrap bucket) needs the owner's written yes first. The account is on the PAID plan with no credits.
8. **Tell the owner before each deploy** what will be created (`cdk diff` output) and wait for a yes before `cdk deploy`. Never run a destructive command (`cdk destroy`, `delete-*`) without a yes.
9. **Budget safety net (recommended, needs a yes):** a 1 USD cost budget with an email alert. Budgets is a global service, so it is the one allowed exception to rule 2.

### 3.2 Monorepo layout (pnpm workspaces + Turborepo)

```
/                         (branch node-saas; main stays Python until cutover)
├─ legacy-python/         frozen copy of app/, tests/, deployment/, requirements*.txt, pytest.ini  (parity oracle)
├─ packages/
│  ├─ core/               pure domain, no I/O: states, error classifier, phone, privacy, rate limiter math,
│  │                      template validation + payload builder, flow engine, segment DSL, opt-out, campaign rules
│  ├─ meta/               Graph client, onboarding server steps, webhook zod schemas, signature, path builder
│  ├─ db/                 DynamoDB tenant-scoped data layer, key builders, repos, leases, capacity accounting
│  ├─ security/           token vault (AES-GCM, HKDF, AAD), config loader (SSM), session crypto, log redaction
│  ├─ services/           use-case layer (templates, contacts, campaigns, send, status, onboarding, flows)
│  ├─ ui/                 design tokens + shadcn-based components (no app logic)
│  ├─ fake-meta/          in-process and standalone fake Graph + webhook emitter + Embedded Signup browser stub
│  └─ testing/            shared fixtures, DynamoDB Local harness, recorded Meta payloads, tenant fixtures
├─ apps/
│  ├─ webhook/            Lambda: Meta webhook receiver (Function URL)
│  ├─ events/             Lambda: SQS consumer that processes routed events
│  ├─ worker/             Lambda: campaign worker tick + maintenance jobs
│  ├─ api/                Lambda: Hono HTTP API for the dashboard (Function URL)
│  ├─ web/                Next.js 16 dashboard (Amplify Gen 3)
│  └─ cli/                operator CLI (parity with python -m app.cli)
├─ infra/                 CDK app: stacks wbsaas-data, wbsaas-messaging, wbsaas-compute, wbsaas-auth, wbsaas-amplify-role
├─ docs/                  runbooks, DESIGN.md, ADRs
└─ .agents/               plans and reports
```

Dependency rule (enforced by a lint test): `core` imports nothing from other packages; `meta`, `db`, `security` import only `core`; `services` imports those four; apps import `services` and below; `web` imports only `ui` and generated API types. Nothing outside `packages/db` imports `@aws-sdk/*` DynamoDB clients.

### 3.3 What runs where, and why

| Component | Runs on | Why |
|---|---|---|
| Dashboard pages, sign-in redirect, thin proxy `/api/v1/*` | **Amplify Gen 3 (Next.js)** | Free static hosting plus small server code; nothing critical depends on it, so a monthly pause only hides the dashboard |
| Meta webhook receiver | **Lambda + Function URL** (our account) | Must be up 24/7 for Meta's 7-day retry rules; must answer in well under 250 ms median; Amplify's pause behaviour would drop events |
| Event processing (messages, statuses, templates, account events, history chunks) | **Lambda** consuming SQS | Back-pressure against the 25 WCU budget; DLQ; retries |
| Campaign worker and maintenance | **Lambda** started by **EventBridge Scheduler** every minute (and hourly/daily jobs) | Amplify has no cron and a 60 s limit; Lambda allows 15 minutes per run |
| API for the dashboard | **Lambda + Function URL** (Hono) | Needs DynamoDB access and IAM; keeps AWS credentials out of Amplify so Amplify's role can be minimal |
| Auth | **Cognito** (Essentials) | 10,000 MAU free, no password storage |
| Data | **DynamoDB** (one table) | Free tier; no server |
| Secrets | **SSM Parameter Store SecureString** | Free; Secrets Manager costs 0.40 USD per secret |

Dashboard-to-API path: browser → Amplify (Next.js route handler `/api/v1/[...path]`) → API Lambda Function URL. The route handler adds a shared-secret header and the session id; the API Lambda checks both. Amplify never receives AWS credentials and never talks to DynamoDB. This avoids the documented `custom` integration that forces `full` role mode.

### 3.4 Diagrams

System context:

```mermaid
flowchart LR
  subgraph Browser
    B[Client or platform admin]
  end
  subgraph Meta
    FB[Embedded Signup pop-up]
    G[Graph API v27.0]
    WH[Webhook sender]
  end
  subgraph Amplify_Gen3_ap_south_1
    N[Next.js dashboard + proxy]
  end
  subgraph Our_AWS_ap_south_1
    API[Lambda api]
    HOOK[Lambda webhook]
    Q[(SQS events, SQS history, DLQ)]
    EV[Lambda events]
    WK[Lambda worker]
    SCH[EventBridge Scheduler]
    DDB[(DynamoDB wbsaas-main)]
    SSM[SSM SecureString]
    COG[Cognito]
  end
  B --> N
  B --> FB
  N --> API
  N --> COG
  API --> DDB
  API --> SSM
  API --> G
  WH --> HOOK --> Q --> EV --> DDB
  EV --> G
  SCH --> WK --> DDB
  WK --> G
```

Webhook path:

```mermaid
sequenceDiagram
  participant M as Meta
  participant H as Lambda webhook
  participant R as Route cache / DDB ROUTE items
  participant Q as SQS events
  participant E as Lambda events
  participant D as DynamoDB
  M->>H: POST /webhook (raw body, X-Hub-Signature-256)
  H->>H: HMAC check over raw bytes (constant time)
  H->>R: resolve tenant+account per entry (phone_number_id or waba_id)
  alt unknown account
    H->>Q: quarantine message (unrouted)
  else known
    H->>Q: one message per (entry, account), split if over 200 KB
  end
  H-->>M: 200 (503 only if SQS send failed, so Meta retries)
  Q->>E: batch (ReportBatchItemFailures)
  E->>D: conditional updates (rank, lease, dedupe), tenant-scoped
  E-->>Q: failed items return; 5 receives then DLQ
```

Campaign worker:

```mermaid
flowchart TD
  T[Scheduler tick every minute] --> W[Lambda worker]
  W --> A[Query ACTIVE partition: accounts with running campaigns]
  A --> L{Account lease free?}
  L -- no --> S[skip]
  L -- yes --> E{Eligible: tenant active, circuit closed, window open, budget left}
  E -- no --> S
  E -- yes --> C[Claim up to quantum recipients: queued -> sending]
  C --> X[Send via Graph with per-account token bucket]
  X --> U[Update recipient + contact; counters per batch]
  U --> R[Renew lease, next account (round robin)]
  R --> D{Deadline 13 min or no work?}
  D -- no --> A
  D -- yes --> Z[Release leases, return]
```

Embedded Signup onboarding:

```mermaid
sequenceDiagram
  participant U as Client owner (browser)
  participant N as Next.js /connect
  participant A as API Lambda
  participant F as Meta (pop-up + Graph)
  U->>N: open /connect
  N->>A: POST onboarding/start (session id, state nonce)
  U->>F: FB.login(config_id, extras {version:"v5"})
  F-->>U: message event FINISH / FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING (hint ids)
  F-->>U: authResponse.code (5 min)
  U->>A: POST onboarding/{id}/complete (code, hints)
  A->>F: GET /oauth/access_token (server to server)
  A->>A: encrypt + store token first
  A->>F: debug_token, GET /me?fields=client_business_id, list phone numbers (verify hints)
  A->>F: POST /{messaging_account}/subscribed_apps
  alt not coexistence
    A->>F: POST /{phone_number}/register (PIN)
  else coexistence
    A->>F: POST /{phone_number}/smb_app_data (contacts), then (history)
  end
  A->>F: sync profile, limits, quality, currency, templates
  A-->>U: active + checklist (payment method, verification)
```

### 3.5 Webhook receiver design

- One Lambda (`nodejs24.x`, arm64, 256 MB, timeout 10 s) behind a Function URL (`AuthType NONE`). Same URL answers `GET` (verification: compare `hub.verify_token` in constant time, echo `hub.challenge`) and `POST`.
- Read the raw body bytes (Function URL gives `body` plus `isBase64Encoded`). Compute HMAC-SHA256 with the app secret(s) from SSM (cached for the container lifetime, refreshed every 5 minutes). Compare with `crypto.timingSafeEqual`. Reject with 403 on mismatch. Parse JSON only after the check.
- For each `entry` and `change`, find the account key: `value.metadata.phone_number_id` (messages, history, smb_*), `value.waba_info.waba_id` (account_update), else `entry.id` (templates, alerts). Look it up as `ROUTE#PN#<id>` or `ROUTE#WABA#<id>` (one GetItem, 0.5 RCU; cached 60 s per container). Unknown keys are sent to the `unrouted` message type and an operator alert (rate limited), never dropped silently.
- Build one SQS message per (body hash, entry index, account). Messages over 200 KB (history chunks up to 3 MB) are split by `messages[]` groups into pieces under 200 KB (SQS maximum is 1 MiB). Send with `SendMessageBatch`. If SQS fails, return 503 so Meta retries.
- Return 200 as soon as SQS accepted. No DynamoDB writes on the hot path, so a write throttle cannot slow the ack. Target p50 under 100 ms.
- Logs: ids and counts only. Never the body, names, numbers or message text.
- Concurrency: the receiver has no reserved concurrency (an unknown account limit, see U11). Abuse control is the HMAC check (cost: microseconds) and Lambda's own scaling.

### 3.6 Event processor and worker design

- **Events Lambda** (SQS event source mapping, batch 10, `ReportBatchItemFailures`, `MaximumConcurrency` 5; history queue `MaximumConcurrency` 2, which is the minimum allowed). Each message runs inside a `TenantContext`. Handlers are idempotent: status updates use a conditional write on rank, inbound claim uses `attribute_not_exists`, template events are upserts. Within a batch, status events for the same `wamid` are collapsed to the highest rank before writing.
- **Worker Lambda** (512 MB, timeout 15 min). Started every minute. Per tick: Query `ACTIVE` partition (about 0.5 RCU); for each account with work, take the account lease; loop with deficit round robin (quantum 10); stop at 13 minutes or when no account has work for two loops. Leases are conditional writes on `LEASE#ACC#<id>` with `leaseUntil` (60 s, renewed every loop). Two overlapping ticks never send for the same account.
- **Maintenance jobs** (same Lambda, event `{job:"maintenance"}` from a 5-minute schedule; hourly and daily variants): stale-lease recovery (`sending` with expired lease → `unknown`), unknown reconciliation (60 minutes), deferred promotion, campaign finalization, hourly account sync (quality, limit, currency), hourly template sync (staggered per account), daily token validation (`debug_token`), DLQ depth check and operator alert (replaces a CloudWatch alarm), onboarding reconciler, coexistence deadline reminders.
- No in-memory state is trusted across invocations except caches; the token bucket is per invocation and per account, so a restart can never exceed the account rate by more than one second of burst.

### 3.7 Auth and dashboard session

- Cognito user pool (Essentials), app client **with** PKCE, managed login domain `wbsaas-<random>`. Hosted pages are used for sign-in, MFA (TOTP) and recovery. Self sign-up is **off**; users are created by invitation (Cognito `AdminCreateUser` from the API Lambda).
- Flow: browser → Next.js `/login` → Cognito managed login → redirect to `/api/auth/callback` → Next.js forwards `code` and `code_verifier` to the API Lambda → the API exchanges the code, verifies the ID token (`aws-jwt-verify`: issuer, audience, `token_use`, expiry), creates a **server-side session item in DynamoDB** (`SESS#<random 256-bit>`, TTL 12 h, idle timeout 60 min, rotated every 15 min) and returns only the opaque session id. Next.js stores it in a `__Host-sid` cookie (`HttpOnly; Secure; SameSite=Lax; Path=/`).
- Every API request carries the session id and the shared secret header. The API Lambda reads the session (1 RCU), then reads the membership item to get tenant and role. **Tenant and role never come from a client-supplied header or token claim.** CSRF: state-changing routes require `Origin` equal to the dashboard origin plus a per-session CSRF token header.
- Platform admins: Cognito group `wbsaas-platform-admins` plus `PLATFORM_ADMIN` flag on the user item; mandatory TOTP; session lifetime 4 h; routes under `/platform`.

### 3.8 IaC choice

| Option | Fit with the safety rules | Verdict |
|---|---|---|
| **AWS CDK v2 (TypeScript)** | Same language as the app; produces CloudFormation; naming, tags, RETAIN and permissions boundary are code; `cdk diff` is the owner's review artifact. Needs a bootstrap stack (small S3 bucket and roles), which must use a custom qualifier. | **Chosen** |
| SAM | Good for Lambda only; does not model Cognito, Scheduler, SSM, Amplify role well; also needs an artifact bucket | Rejected |
| Terraform | No bootstrap bucket, but another tool, local state file risk, and not in this team's toolchain | Rejected |
| Amplify Gen 3's own mechanisms | By design Amplify makes IAM roles with PowerUserAccess and cannot create our DynamoDB, SQS or Lambda | Rejected for everything except hosting |

CDK constructs avoid every `fromLookup` (no context lookups, so `cdk synth` makes no AWS calls). The skills `aws-cdk` and `aws-cloudformation` drive this part (section 11, Task 9).

---

## 4. DynamoDB data model

### 4.1 Table and conventions

One table, `wbsaas-pilot-main`: partition key `pk` (S), sort key `sk` (S), **provisioned 22 WCU and 22 RCU**, Standard table class, TTL attribute `ttl` (epoch seconds), **no GSI, no Stream, no Auto Scaling**, deletion protection on, point-in-time recovery off until the first paying client (open question 3). A second table `wbsaas-pilot-test` with 3 WCU and 3 RCU is created only on demand for an integration run against real DynamoDB and deleted afterwards, so the account total stays at 25/25.

Key rules:
- Every tenant item has `pk` equal to `T#<tenantId>` or `T#<tenantId>#<scope>`. `tenantId` is a 12-character random id (not guessable, not an email). No raw phone number ever appears in a key: a contact key is `c_<first 22 chars of base32(HMAC-SHA256(tenantPepper, e164))>`.
- Platform items use `PLATFORM`, `ROUTE#…`, `USER#…`, `SESS#…`, `ACTIVE`, `LEASE#…`.
- Items stay under 1 KB where possible (one WU per write). Hard limit 400 KB; history chunk items are capped at 300 KB.
- Timestamps are ISO-8601 UTC strings in attributes and zero-padded epoch seconds inside sort keys.
- Every item has `v` (schema version) and `t` (item type). The data layer rejects an item whose `pk` does not carry the active tenant.

### 4.2 Entities

| Entity | pk | sk | Main attributes | Notes |
|---|---|---|---|---|
| Tenant | `T#<tid>` | `META` | name, status, country, defaultCountryCode, timezone, services{}, limits{}, billing{mode}, retention{}, pepperId | `status != active` blocks sends |
| Tenant listing | `PLATFORM` | `TENANT#<tid>` | name, status, createdAt, accountCount | for platform admin list (one extra write on change) |
| User | `USER#<cognitoSub>` | `PROFILE` | email, name, platformAdmin, status | |
| Membership | `USER#<sub>` | `MEM#<tid>` | role (`owner`/`member`) | one read after session lookup |
| Member list | `T#<tid>` | `MEM#<sub>` | role, email, invitedBy | duplicate of membership, written in one transaction |
| Invite | `INVITE#<sha256(token)>` | `INVITE` | tid, email, role, ttl 7 d | token only as hash |
| Session | `SESS#<id>` | `SESS` | sub, tid(optional), createdAt, lastSeen, csrf, ttl | |
| WhatsApp account | `T#<tid>` | `ACC#<accId>` | messagingAccountId, phoneNumberId, businessId, waacId(null), displayNumber, verifiedName, coexistence, qualityRating, messagingLimit{}, billingCurrency, tokenRef{ciphertext,nonce,keyVersion,issuedAt,expiresAt,status}, webhook{}, onboarding{}, rate{mps,window,tz,margin}, circuit{open,reason,code,at} | one per number |
| Route (unique) | `ROUTE#PN#<phoneNumberId>` | `ROUTE` | tid, accId | conditional put = "one number, one tenant" |
| Route (unique) | `ROUTE#WABA#<messagingAccountId>` | `ROUTE` | tid, accId | |
| Template | `T#<tid>` | `TPL#<accId>#<name>#<lang>` | status, category, quality, components, params, metaId, lastSyncAt | account scoped; fixes the Python sync bug |
| Contact | `T#<tid>` | `C#<contactKey>` | phoneE164, bsuid, name, language, tz, tags[], optIn{status,source,text,at,categories,ref}, optOut{at,keyword}, suppressed{}, lastInboundAt, lastOutboundAt, lastCampaign{cid,seq,wamid,at}, source | `lastCampaign` replaces the Python wamid lookup |
| BSUID alias | `T#<tid>` | `BS#<bsuid>` | contactKey | written when a BSUID is first seen |
| Campaign | `T#<tid>` | `CMP#<ulid>` | name, accId, template{name,lang}, paramMap, segmentSpec, status, scheduleAt, counts{}, cursor, total, createdBy, startedAt | ULID sorts by time; list newest first |
| Recipient | `T#<tid>#CMP#<cid>` | `R#<seq8>` | contactKey, state, attempts, nextAttemptAt, leaseUntil, clientRef, wamid, status, errors[], pricing{}, timestamps | one partition per campaign |
| Retry queue | `T#<tid>#CMP#<cid>` | `Q#<epoch10>#<seq8>` | seq | sparse; put on defer, delete on claim |
| Active campaigns | `ACTIVE` | `<accId>#<cid>` | tid, since | worker discovery (no GSI) |
| Lease | `LEASE#ACC#<accId>` / `LEASE#JOB#<name>` | `LEASE` | owner, leaseUntil | conditional put |
| Budget | `T#<tid>#BUD#<portfolioId>` | `H#<yyyymmddhh>` | newUnique count, ttl 3 d | 24 hourly buckets; sum for the moving window |
| Unique-recipient marker | `T#<tid>#BUD#<portfolioId>` | `U#<contactKey>` | lastAt, ttl 2 d | decides "new unique in window" |
| Inbound message | `T#<tid>#CONV#<contactKey>` | `M#<epoch10>#<wamid>` | direction, type, textRedacted?, state(`processing`/`done`), leaseUntil, attempts, ttl 90 d | claim = conditional put |
| Flow | `T#<tid>` | `FLOW#<accId>#<version>` and `FLOW#<accId>#PUBLISHED` | content (section 6.5) | |
| Suppression log | `T#<tid>` | `SUP#<contactKey>#<epoch10>` | reason, source, category, actor | |
| Onboarding session | `T#<tid>` | `ONB#<sid>` | state, failedStep, retryable, hints, attempts, errors[](codes), ttl 7 d | code never stored |
| Notification | `T#<tid>` | `NTF#<epoch10>#<ulid>` | kind, text, readAt, ttl 90 d | dashboard banner |
| Audit | `T#<tid>` or `PLATFORM` | `AUD#<epoch10>#<ulid>` | actor, action, target, requestId, ip, details | ttl 400 d |
| Unrouted event | `PLATFORM` | `UNR#<epoch10>#<hash>` | reason, entry summary (ids only), ttl 7 d | |
| History chunk | `T#<tid>#HIST#<accId>` | `P<phase>#<chunk4>` | gzip bytes (≤300 KB), counts, progress, ttl 30 d (configurable) | rate limited (4.6) |
| Dedupe marker | `T#<tid>` | `DD#<eventHash>` | ttl 7 d | only for handlers that are not naturally idempotent |

### 4.3 Access patterns

| # | Pattern | Operation | Cost per call |
|---|---|---|---|
| 1 | Resolve webhook entry to tenant and account | GetItem `ROUTE#PN#…` (cached 60 s) | 0.5 RCU |
| 2 | Load session, membership | GetItem x2 | 1 RCU |
| 3 | List my accounts | Query `T#<tid>`, `begins_with ACC#` | about 1 RCU |
| 4 | List campaigns, newest first | Query `T#<tid>`, `begins_with CMP#`, backwards, limit 25 | 1 to 2 RCU |
| 5 | Campaign detail and counts | GetItem | 0.5 RCU |
| 6 | Claim next recipients | Query `T#<tid>#CMP#<cid>` from `cursor`, then conditional UpdateItem per recipient (`state = queued` → `sending`, `leaseUntil`) | 1 RCU + 1 WU each |
| 7 | Defer or retry | Put `Q#…` then on claim delete it | 2 WU |
| 8 | Status event → recipient | UpdateItem by key from `biz_opaque_callback_data` (`tid.cid.seq`), condition `rank(new) > rank(current)` | 1 WU |
| 9 | Inbound reply → campaign attribution | GetItem contact (`lastCampaign.wamid == context.id`) | 0.5 RCU |
| 10 | Contact by phone | compute key, GetItem | 0.5 RCU |
| 11 | Contact by BSUID | GetItem `BS#…` then GetItem contact | 1 RCU |
| 12 | Contacts list | Query `T#<tid>`, `begins_with C#`, filter by tag or opt-in, page 50 (hash order, no sort) | 2 to 25 RCU |
| 13 | Templates for an account | Query `begins_with TPL#<accId>#` | 1 RCU |
| 14 | Discover work | Query `ACTIVE` | 0.5 RCU |
| 15 | Account lease | conditional PutItem | 1 WU |
| 16 | Daily budget used | Query 24 `H#` items (range) | 3 RCU |
| 17 | Campaign report | Query all recipients of the campaign, aggregate in memory (cached into the campaign item for 60 s) | 0.5 RCU per 8 recipients |
| 18 | Platform: list tenants | Query `PLATFORM`, `begins_with TENANT#` | 1 RCU |
| 19 | Delete tenant data | Query each tenant partition prefix and BatchWriteItem deletes | per item 1 WU |
| 20 | Audit and notifications | Query by prefix, backwards | 1 RCU |

Everything in the list uses base-table keys. If search or sort by name is required (open question 8), add **one** sparse GSI later and carve its capacity from the 22/22 table budget.

### 4.4 TTL, retention, deletion, backup

- TTL deletes are free and may lag by days (A8). Reads of TTL'd items must also filter `ttl > now` in the data layer (a built-in filter), so expired items are never returned.
- Defaults (confirm in open questions): webhook dedupe 7 d, inbound messages 90 d, history chunks 30 d, notifications 90 d, audit 400 d, onboarding sessions 7 d. Outbound campaign records stay until the tenant deletes them (default cleanup 12 months by a monthly job).
- Hard delete of a tenant: a registry `TENANT_PARTITIONS` (list of key patterns) drives a Query-and-delete job; a unit test fails when a new entity is added without a registry entry.
- Backup without cost: until the first paying client, the pilot has no production data, so none is taken. From the first client: enable PITR (0.228 USD per GB-month; a table under 1 GB costs about 0.23 USD a month at most) and a monthly on-demand export decision (open question 3). Backups keep deleted data until they expire; the terms must say so.

### 4.5 Free-tier capacity math

Rules (A7, A8): 25 WCU and 25 RCU in total across every table and GSI in ap-south-1. One write unit = up to 1 KB written; one read unit = one strongly consistent read of up to 4 KB (0.5 for eventually consistent). Unused capacity is banked for 300 seconds (burst).

**Write units per outbound campaign message (target budget 6.3):**

| Step | Operation | WU |
|---|---|---|
| Claim | UpdateItem recipient `queued` → `sending` | 1 |
| After Graph response | UpdateItem recipient → `accepted`, wamid | 1 |
| Contact bookkeeping | UpdateItem contact (`lastOutboundAt`, `lastCampaign`) | 1 |
| Status `sent`, `delivered`, `read` | 3 conditional UpdateItem on the recipient | 3 |
| Counters | one ADD per campaign per event batch (about 0.3 per message) | 0.3 |
| Total | | **6.3** |

A failed message costs about 3 WU. A campaign needs also one budget-bucket write per new unique recipient (+1, only the first send to a person in 24 h): **7.3 WU** worst case.

**Ceiling.** Table 22 WCU, minus 4 WU/s reserved for webhooks of inbound messages, API writes and the worker's lease and maintenance writes, leaves about 18 WU/s for campaigns: **about 2.5 messages per second sustained** (9,000 per hour, 216,000 per day), with the 300 second burst bank absorbing spikes (6,600 WU = about 900 messages at once). Meta will not allow more for a new client anyway: portfolio limits start at 250 unique recipients a day (M13) and a typical new client reaches 2,000 to 10,000. The first limit that bites is the DynamoDB ceiling only above the 100,000-per-day tier. Raising it later costs 0.54 USD per extra WCU-month in Mumbai (22 more WCU ≈ 12 USD a month).

**Reads.** About 1 RCU per message for claim and contact read, so 22 RCU supports about 20 messages a second; reads are never the bottleneck.

**Burst sources and how the design stays inside the budget**

| Burst | Size | Control |
|---|---|---|
| Status webhooks (3 per message) | 3 x send rate | batch collapsing by `wamid` per SQS batch; conditional write by rank; events Lambda `MaximumConcurrency` 5; throttled writes raise `ProvisionedThroughputExceededException`, the SQS message returns to the queue, nothing is lost |
| Coexistence history sync | 20,000 to 200,000 messages per client | history queue `MaximumConcurrency` 2; importer writes **compressed chunks** (≤ 300 KB, billed by KB) and stops when `consumed capacity in the last 10 s` exceeds 8 WU/s (tracked in-process via `ReturnConsumedCapacity`); per client at most 8 WU/s, so 20,000 messages of 1 KB take about 40 minutes |
| Contact import (CSV) | 5,000 contacts | importer processes 10 rows per second (10 WU/s) |
| Template sync | tens of items | negligible |
| Many tenants starting at once | n x worker | deficit round robin plus a global write limiter inside the worker (max 14 WU/s) |

**Alerts on the budget.** The maintenance Lambda reads the table's `ConsumedWriteCapacityUnits` from `cloudwatch:GetMetricData` once an hour (API requests are free up to 1M) and notifies the platform admin above 70% of 22 WCU (no alarm needed).

### 4.6 Item size and write-cost rules (enforced by tests)

- A recipient item stays under 1 KB (no raw payloads, error text capped at 200 characters, at most 3 errors).
- A contact item stays under 1 KB (tags max 10, name 80 characters); more attributes go to a separate `CX#…` item only when a tenant needs them.
- Capacity-budget tests (section 9) assert: send flow ≤ 7.3 WU, status event ≤ 1 WU, inbound text message with a flow reply ≤ 8 WU.

### 4.7 Tenant isolation in data code

1. `TenantContext` (an `AsyncLocalStorage`) holds `{tenantId, accountId?, actor}`. It is set only by three entry points: the API authentication middleware, the events Lambda after route resolution, and the worker when it takes an account lease. Reading it without a value throws `NoTenantContext`.
2. `packages/db` exposes `tenantRepo(ctx)` only. Its methods build keys from the context (`T#${ctx.tenantId}…`) and **never accept a caller-supplied partition key**. The raw `DynamoDBDocumentClient` is imported in one file, `platformDb.ts`, used only by named platform modules (routing, sessions, tenants, accounts, leases, active list).
3. Lint rule (Biome plugin or a small ESLint rule) plus a unit test that greps the repo: `@aws-sdk/lib-dynamodb` and `@aws-sdk/client-dynamodb` may appear only in `packages/db/src`.
4. Cross-tenant leak tests (section 9.4) run on every commit.
5. Optional defense in depth (Task 27, behind a flag): the API Lambda assumes a role per tenant with session tag `tenantId`; the role's policy has `ForAllValues:StringLike dynamodb:LeadingKeys ["T#${aws:PrincipalTag/tenantId}","T#${aws:PrincipalTag/tenantId}#*"]`. STS calls are free; credentials are cached for 15 minutes per tenant. Policy text must be validated with IAM Access Analyzer `validate-policy` (the `aws-iam` skill makes that mandatory) before use.

---
## 5. Module mapping (Python → TypeScript)

Paths are relative to the Python repo root. "Preserve" lists the behaviour that a port must keep and a test must prove. Multi-tenant changes from the earlier audit (`whatsapp-multitenant-design.md` section 4) are applied everywhere: every service takes a `TenantContext`, and the seven cross-tenant defects (template sync marks other templates `DELETED`, template webhooks keyed by name only, single `"primary"` account state, global daily budget, raw Mongo audience filter, global unique contacts and opt-outs, FIFO worker queue) are fixed by construction.

### 5.1 Source modules

| Python module (lines) | TypeScript target | Preserve and notes |
|---|---|---|
| `app/config.py` (83) | `packages/security/src/config.ts` (zod schema; env for secrets-free values, SSM for secrets) and per-tenant settings on the tenant and account items | Every setting has a default; startup validates **app-level** values only (app id, app secret, verify token, API version `v27.0`, base URL); zero tenants is valid. Defaults kept: `OPT_OUT_KEYWORDS=stop,unsubscribe,cancel,end,quit,optout`, `SEND_RATE_PER_SECOND=5`, `PER_RECIPIENT_MIN_INTERVAL_SECONDS=6`, `DAILY_LIMIT_FALLBACK=250`, `DAILY_LIMIT_SAFETY_MARGIN=0.8`, window 09:00 to 21:00 `Asia/Kolkata`, `SENDING_LEASE_SECONDS=120`, `UNKNOWN_RECONCILE_MINUTES=60`, `BLOCK_MARKETING_TO_US_NUMBERS=true`, `OUTBOUND_ENABLED=false` kill switch (platform) plus per-tenant flag. Coexistence accounts cap at 20 mps |
| `app/main.py` (122) | `apps/api/src/app.ts`, `apps/webhook/src/handler.ts`, Lambda init code | `/health` returns a generic body and 503 when storage is down; CORS off (proxy is same-site); startup failure when the app secret is missing; the old lifespan sweeper becomes the maintenance job |
| `app/models/schemas.py` (53) | `packages/db/src/keys.ts`, `entities.ts` | collection names become key patterns (section 4.2) |
| `app/models/states.py` (79) | `packages/core/src/states.ts` | **State machine rank**: `accepted(0) < sent(1) < delivered(2) < read(3)`; lower never overwrites higher; `read` without `delivered` valid; `failed` terminal, never overwrites `delivered` or `read`; `nextMessageStatus` returns null for duplicate, out-of-order, unknown. Recipient transitions table verbatim (`sending` may jump to any delivery state; `unknown` resolves to queue or a delivery state). Property test over random orderings |
| `app/routers/webhook.py` (73) | `apps/webhook` | GET verify token; signature required unless `ALLOW_UNSIGNED_WEBHOOKS` (kept for local only, refused when `STAGE=pilot`); 503 only when the event could not be stored |
| `app/routers/admin.py` (164) | `apps/api/src/routes/{templates,contacts,campaigns,testsend}.ts` | Routes kept: `GET /templates`, `POST /templates/sync`, `POST /templates`, `POST /contacts/import` (5 MB cap), `POST /campaigns`, `POST /campaigns/:id/dry-run`, `start`, `pause`, `cancel`, `GET /campaigns/:id/report`, `POST /send-test`. `X-API-Key` replaced by session auth; Meta error text no longer returned to the caller (safe summary + request id) |
| `app/services/account_events.py` (226) | `packages/services/src/accountEvents.ts` | Per **account**: circuit open/close with reason and code, quality rating apply, limit parse (`parse_limit`), hourly `sync_account_state`; handles `phone_number_quality_update`, `account_update`, `account_alerts`, `business_capability_update`; add `account_offboarded`, `account_reconnected`, `partner_solutions`, `history`, `smb_*`. Closing a circuit needs owner or platform admin and an audit entry |
| `app/services/admin_actions.py` (123) | `packages/services/src/adminActions.ts` | Test-send allowlist **per tenant**; kill switch check; campaign spec validation; `launch_campaign` |
| `app/services/alerts.py` (41) | `packages/services/src/alerts.ts` | Never throws; platform alerts to a Slack-compatible webhook, tenant alerts to `NTF#` items; tenant id on every alert |
| `app/services/campaigns.py` (563) | `packages/services/src/campaigns.ts`, `packages/core/src/campaignRules.ts`, `packages/db/src/campaignRepo.ts` | Idempotent `enqueue_audience` (recipient key = sequence plus unique contact guard), `dry_run` never calls Meta, start/pause/cancel, **atomic claim** (conditional update with lease), `mark_send_started`, stale-lease recovery (`sending` past lease → `unknown`), `reconcile_unknown` (60 min), `promote_due_deferred`, `finalize_campaigns`. **Audience is a validated segment DSL** (tags, language, opt-in category, attributes equal/in, created range), never a raw query. Round robin across accounts, then across campaigns of one account |
| `app/services/contacts.py` (313) | `packages/services/src/contacts.ts`, `packages/core/src/csvImport.ts` | Upsert by phone or BSUID and link them; whitelist updatable fields; `record_opt_in`; **CSV import rejects rows without consent evidence**; attestation record per import (user, time, file hash, counts); per-tenant default country code |
| `app/services/database.py` (476) | `packages/db` | Indexes become key design. `claim_message` / `complete_message` / `release_message` (lease-based inbound claim) become conditional puts on `M#…`. Wamid-keyed status update becomes callback-data keyed update. **Delete the legacy helpers** (`get_user_messages`, `users`, `get_message_stats`): unused cross-tenant read surface |
| `app/services/events.py` (285) | `apps/webhook` (persist = SQS send), `apps/events` (dispatch), DLQ drain in maintenance | Store first, acknowledge, process later; dispatch table by `change.field`; lease and backoff become SQS visibility and redrive; 8 attempts becomes `maxReceiveCount` 8 then DLQ; dead event alert names the tenant |
| `app/services/flow.py` (144) | `packages/core/src/flowEngine.ts`, `packages/services/src/inboundFlow.ts` | Welcome once per contact, menu list, attribution of replies to campaigns, handover. No brand text in code; neutral default flow |
| `app/services/message_handler.py` (313) | `packages/services/src/inbound.ts` | Branches for text, interactive, button, reaction, sticker, contacts, order, system, unsupported; claim then complete or release with re-raise; mark as read (not for coexistence, see 6.4); BSUID identity |
| `app/services/meta_errors.py` (114) | `packages/core/src/metaErrors.ts` | **Error classifier table** kept (`130429`, `80007`, `131056` THROTTLE; `131047` WINDOW_CLOSED; `131049` DEFER_24H; `131050` OPT_OUT+suppress; `131048`, `131042`, `368`, `190` PAUSE_ALL/AUTH; `131026` UNDELIVERABLE; `132000/132012` BUILDER_BUG; `132001` TEMPLATE_RESYNC; `132007/132016` TEMPLATE_DISABLED; `132015` TEMPLATE_PAUSED; HTTP 429/401/5xx fallbacks). **Add today's codes**: `131063`, `131064`, `131057` (retry after 60 s), `133016`, `135000` (dropped by pacing → PAUSE_ALL + alert), `131066` (from 2027-03, DEFER_24H), send response `held_for_quality_assessment` (not an error: keep `accepted`, never resend) |
| `app/services/optout.py` (172) | `packages/services/src/optout.ts` | Exact-match keywords (case and spacing ignored), exactly **one confirmation**, `user_preferences` webhook for `131050` style stops; per-tenant keywords, platform minimum set cannot be emptied |
| `app/services/outbound.py` (600) | `packages/core/src/templatePayload.ts`, `packages/services/src/send.ts` | `build_template_payload` (positional and named params), `check_eligibility` consent gate (no consent, no marketing), US marketing block, **outbound record written before the Meta call and wamid after**, error classifier actions (suppress on `131050` and repeated `131026`; 24 h defer on `131049`; circuit on `131048`, `131042`, `190`, `368`), `biz_opaque_callback_data` set to `<tid>.<cid>.<seq>` |
| `app/services/preflight.py` (340) | `packages/services/src/preflight.ts`, `apps/cli`, dashboard "Account health" | **Preflight checks** kept: env/config names present (names only), token valid, not expired, scopes `whatsapp_business_management` and `whatsapp_business_messaging`, phone number belongs to the Messaging account, phone status, quality rating, messaging limit, account review status, app subscription and webhook fields, templates list. Payment method stays a WARN (API does not expose it). New: `is_on_biz_app`/`platform_type`, billing currency, token type and expiry, history sync deadline |
| `app/services/rate_limiter.py` (210) | `packages/core/src/rateLimiter.ts`, `packages/services/src/budget.ts` | Token bucket per account, **per-recipient 6 s pacing**, **daily unique-recipient budget over a moving 24 h** with safety margin 0.8 and fallback 250 (hourly buckets, section 4.2), `4^X` backoff with jitter, send window and time zone (utility ignores the window, marketing waits), `next_window_start` |
| `app/services/reporting.py` (96) | `packages/services/src/reporting.ts` | Counts by state, failures by Meta code, billable messages by category (from `pricing`), replies, template quality |
| `app/services/status.py` (262) | `packages/services/src/status.ts` | Idempotent by rank; resolves `unknown` sends via callback data; stores errors, pricing, timestamps; applies the classifier to `failed`; **verify the tenant in callback data equals the routed tenant** before writing |
| `app/services/suppression.py` (91) | `packages/services/src/suppression.ts` | Category-aware suppression, `set_marketing_block` until a time, audit rows |
| `app/services/templates.py` (682) | `packages/core/src/templateValidation.ts`, `packages/services/src/templates.ts` | **Template validation**: name `^[a-z0-9_]{1,512}$`, language `^[a-z]{2,3}(_[A-Za-z]{2,4})?$`, placeholders `{{n}}` or `{{name}}` (all positional or all named), body ≤ 1024, header text ≤ 60, button text ≤ 25, ≤ 10 buttons, URL ≤ 2000, header image ≤ 5 MB, examples required for variables, v1 components only (body, text or image header, quick reply, URL buttons). Sync marks missing templates `DELETED` **only for that account**; webhook handlers update by account |
| `app/services/whatsapp.py` (332) | `packages/meta/src/client.ts` | Token provider per account (decrypt on demand, cache minutes), retry only on throttle codes with jitter, non-JSON becomes retryable error, alert and account `token_invalid` on 190/401, shared HTTP agent, paths built by `account.paths` (phone number ID today, WAAC ID in 2028) |
| `app/utils/clock.py`, `phone.py`, `privacy.py`, `logger.py` | `packages/core/src/{clock,phone,privacy}.ts`, `packages/security/src/log.ts` | E.164 strict (default country optional), phone masking, structured JSON logs with `tenantId`, `accountId`, `requestId`; Powertools Logger or a 40-line own logger |
| `app/workers/campaign_worker.py` (289) | `apps/worker/src/handler.ts` | Per-account leases instead of one lock, kill switch, circuit check, graceful stop at deadline, hourly sync and template resync staggered per account, concurrent in-flight sends per account (default 4) |
| `app/cli.py` (229) | `apps/cli/src/index.ts` (`commander` or `node:util.parseArgs`) | Commands kept: `preflight [--json]`, `templates sync|list|create|upload`, `send-test --to --template --language`, `contacts import --file`, `campaign create|dry-run|start|pause|cancel|report`, `worker` (runs the worker loop locally). `--tenant` required. Talks to the service layer directly against DynamoDB Local or the API |
| `deployment/Dockerfile`, `docker-compose.yml` | `infra/` (CDK) plus `docker-compose.dev.yml` for DynamoDB Local | No container hosting in production |
| `docs/meta-whatsapp-api-research.md`, `README.md`, `CONTRIBUTING.md`, `.env.example` | `docs/`, new `README.md`, `.env.example` | `tests/test_env_docs.py` idea kept: a test checks that every env var read is listed in `.env.example` and README |

### 5.2 Test files (434 test functions, 619 collected)

| Python test file (functions) | TypeScript target | What it must re-prove |
|---|---|---|
| `test_states.py` (4) | `packages/core/test/states.test.ts` | rank, terminal failed, transitions |
| `test_meta_errors.py` (15) | `packages/core/test/metaErrors.test.ts` | every table row, HTTP fallbacks, new codes |
| `test_phone.py` (6), `test_privacy.py` (4) | `packages/core/test/{phone,privacy}.test.ts` | E.164, default country, masking |
| `test_config.py` (7), `test_env_docs.py` (4) | `packages/security/test/config.test.ts`, `docs.test.ts` | defaults, validation, docs lists |
| `test_database.py` (20) | `packages/db/test/*.test.ts` | unique guards (conditional puts), TTL filter, lease claim/complete/release, status update by rank |
| `test_outbound_payload.py` (23), `test_outbound_send.py` (23), `test_outbound_integration.py` (1) | `packages/core/test/templatePayload.test.ts`, `packages/services/test/send.test.ts` | payload shapes, consent gate, record-before-call, classifier actions |
| `test_templates.py` (28) | `packages/core/test/templateValidation.test.ts`, `packages/services/test/templates.test.ts` | validation limits, sync scoped to one account, status and quality webhooks |
| `test_contacts.py` (10), `test_optout.py` (13), `test_suppression.py` (9) | `packages/services/test/{contacts,optout,suppression}.test.ts` | import evidence rule, one confirmation, per-category suppression |
| `test_rate_limiter.py` (17) | `packages/core/test/rateLimiter.test.ts`, `packages/services/test/budget.test.ts` | bucket, 6 s pacing, moving 24 h budget, window, backoff |
| `test_campaigns.py` (25), `test_campaign_worker.py` (35) | `packages/services/test/campaigns.test.ts`, `apps/worker/test/worker.test.ts` | idempotent enqueue, dry run, claim atomicity, stale lease, unknown reconcile, kill switch, circuit, deadline, **fairness (new)** |
| `test_status.py` (13), `test_reporting.py` (3), `test_account_events.py` (15), `test_alerts.py` (5) | `packages/services/test/{status,reporting,accountEvents,alerts}.test.ts` | idempotent statuses, report numbers, circuit and quality, alert never throws |
| `test_events.py` (16), `test_webhook.py` (14) | `apps/events/test`, `apps/webhook/test` | persist-first, lease/dead letter equivalents (SQS), signature, verify, 503 rule |
| `test_message_handler.py` (5), `test_flow_handover.py` (18) | `packages/services/test/{inbound,inboundFlow}.test.ts` | branches, welcome once, attribution, handover, STOP payload |
| `test_preflight.py` (22) | `packages/services/test/preflight.test.ts` | every PASS/FAIL/WARN/SKIP row |
| `test_whatsapp.py` (25) | `packages/meta/test/client.test.ts` | retry on throttle only, non-JSON, auth alert, headers, callback data |
| `test_admin_api.py` (17), `test_main.py` (13), `test_cli.py` (12) | `apps/api/test`, `apps/cli/test` | routes, 503/health, CLI output and exit codes (auth tests rewritten for sessions) |
| `test_fake_meta.py` (12), `fake_meta.py` (298), `conftest.py`, `fixtures/meta/*` | `packages/fake-meta/test`, `packages/testing` | fake server contract; two tenants in every fixture |

---

## 6. Tenancy, onboarding, token vault, inbound flows, services

### 6.1 Tenant, roles, services

- `tenants` as in 4.2. Roles: **platform admin** (tenants, health, queues, unrouted events, suspend, kill switch; cannot read message text or contacts by default; any break-glass read needs a reason and is audited), **client owner** (everything in the tenant, including connect/disconnect, team, deletion), **client member** (templates, contacts, campaigns, flows; cannot connect, disconnect or manage the team).
- **Services registry** in code: `SERVICES = { outbound_campaigns: {…}, inbound_flow: {…} }` with `key`, `title`, `defaultEnabled`, `limits`. `tenant.services[key] = {enabled, since, limits}`. A `requireService("outbound_campaigns")` guard protects API routes and worker entry points; the dashboard hides what is off. Outbound is on by default; inbound is on by default for the internal tenant and opt-in per client. A later service adds one registry entry, routes and its own key patterns; no billing code in v1, but `limits` and `billing.mode` exist.

### 6.2 Embedded Signup v5 onboarding (updated from the earlier design)

Front end (client owner only): the `/connect` page loads the Facebook SDK and calls `FB.login` with `config_id` from server config, `response_type:'code'`, `override_default_response_type:true`, `extras:{setup:{}, version:'v5'}` (add the opt-out `features` entry only for a tenant that must not use Coexistence). The page registers a `message` listener that accepts only `https://www.facebook.com` and `https://business.facebook.com` origins (**exact match, not `endsWith`**; confirm the actual origins in the first live test) and posts the parsed event to the API as a *hint*.

Back end state machine (stored on `ONB#<sid>`; each step idempotent, with attempts and Meta error code):

```
started
 -> code_received        (code kept in memory only, exchange within 5 minutes, never stored)
 -> token_stored         (token encrypted and written BEFORE anything else)
 -> verified             (debug_token: is_valid, app_id, scopes incl. both whatsapp_* permissions;
                          granular scope targets include the claimed Messaging account;
                          GET /me?fields=client_business_id; phone number listed under the Messaging account;
                          unique guard: ROUTE items for the number and the account must be free or ours)
 -> subscribed           (POST /{messaging_account}/subscribed_apps)
 -> registered | skipped (register with PIN unless is_on_biz_app; PIN stored encrypted for retries)
 -> profile_synced       (phone details, platform_type, is_on_biz_app, quality, messaging limit, currency, templates)
 -> [coexistence] contacts_sync_requested -> history_sync_requested -> history_syncing
 -> active               (account item + ROUTE items written in one transaction; ACTIVE only after this)
failed(step, retryable)   abandoned (ES CANCEL)   expired
```

v5 specifics: read `messaging_account_ids[0]` and `primary_waac_ids` (empty today; store when present) instead of `waba_id`; for `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` (`is_on_biz_app: true`) skip register, start the 24 hour clock (`deadlineAt = now + 24 h`) and request contacts then history in order, saving each `request_id`. Multiple `messaging_account_ids` are possible: onboard each one as its own account (v1 UI supports one and shows a clear message if more arrive).

Reconciler (maintenance job, every 5 minutes): retries retryable failures with backoff for 30 minutes; at +1 h with no `smb_app_state_sync` webhook and at +12 h with incomplete history it creates tenant and operator notifications; after the deadline it marks `needs_reonboarding`. A `PARTNER_ADDED` `account_update` with no matching session is stored as an `orphan` for the operator (recovery without the code is U7).

Client checklist on the last screen: payment method added in WhatsApp Manager (INR; prepaid by UPI is allowed in India, M15), business verification for higher limits, display name approved, Business app kept open during sync (coexistence). The checkbox `paymentMethodAck` is stored.

### 6.3 Coexistence importers

- `smb_app_state_sync` → contacts with `source:"business_app"` and `optIn.status:"pending"`. **Not marketing consent.**
- `history` webhooks → split by the receiver, stored as compressed chunk items ordered by `(phase, chunk_order)`, `progress == 100` closes the sync; the importer never triggers flows, welcome messages or opt-out handling; declined history (`2593109`) is a normal state.
- `smb_message_echoes` → stored as outbound `source:"business_app"`; sets `contact.lastHumanReplyAt` so the bot pauses (6.5). Edits and revokes update the stored message.
- `account_update` reasons (`PARTNER_REMOVED`, `ACCOUNT_DISCONNECTED`, `PRIMARY_INACTIVITY`, `COMPANION_INACTIVITY`, …) mark the account `disconnected`, cancel queued recipients with reason `account_disconnected`, delete the token ciphertext, and notify the owner. We never call Deregister on a client's number.
- Limits to show in the dashboard: fixed 20 mps, no broadcast lists, no groups, no disappearing messages on Cloud API for that chat, messages sent from the Business app do not extend Cloud API windows.

### 6.4 Token vault (free options only)

- Master key: 32 random bytes in SSM Parameter Store `/wbsaas/pilot/vault/master-v1` (SecureString, AWS-managed key, free). Read once per Lambda container, cached in memory.
- Per-tenant key: `HKDF-SHA256(master, salt = tenantId, info = "wa-token-v1")`. Token encryption: AES-256-GCM, 96-bit random nonce, **AAD = `tenantId|accountId|keyVersion`**, so a ciphertext copied to another tenant fails authentication (test).
- Stored on the account item: `ciphertext`, `nonce`, `keyVersion`, `issuedAt`, `expiresAt` (if Meta returns it; else null), `lastValidatedAt`, `status`. Never returned by any API, never logged.
- Rotation: add `master-v2`, re-encrypt tokens one tenant at a time in a maintenance job, keep v1 until done. Revocation: delete ciphertext, `status = revoked`, unsubscribe webhooks, tell the client to remove the app under Connected apps.
- App secret, verify token, Cognito client settings and the shared proxy secret live in SSM SecureString too. Amplify holds only its own secrets via `var set --secret` (session cookie signing key, proxy secret, API URL).
- Deliberate trade-off against the earlier KMS design: no customer managed key (1 USD a month, and a KMS request cost) means no separate key policy or per-use CloudTrail trail for the master key. Acceptable for the pilot; revisit before the first paying client (open question 2).
- Optional hardening: send `appsecret_proof` on Graph calls and enable "Require App Secret" for the app (behaviour unverified, U in earlier list).

### 6.5 Inbound flows as data

`FLOW#<accId>#<version>` content (validated with zod; list limits taken from the Messages API reference at implementation time, not assumed here):

```
businessName, language
welcome:  { text }
menu:     { enabled, bodyText, buttonText, sections:[{ title, rows:[{ id, title, description, reply }] }] }
fallback: { text }   help: { text }   info: { text }
optOut:   { keywords:[], confirmationText }
handover: { mode: none | humanOnly, awayText, pauseBotHours (default 12), businessHours? }
```

`reply` is `{type:"text", text}`, `{type:"handover"}` or later `{type:"template", name}`. One published version per account, cached 60 s. **No brand text in code.** The old "Indian Kitchen Foods" texts become the seed of the internal tenant. Safe default: "Thanks for contacting {businessName}. We got your message and will reply soon. Reply STOP to stop receiving messages." plus a one-row menu that triggers handover. The bot pauses for `pauseBotHours` after `smb_message_echoes` shows a human reply. **Cost note** (M14): replies to inbound messages are service messages; each number gets 1,000 free per month and is charged after that, so the flow editor shows the free allowance and the dashboard shows monthly service-message counts per account.

### 6.6 Opt-in and consent

The consent gate stays: no consent, no marketing send; evidence fields are mandatory; dashboard CSV import needs an attestation tick-box stored in the audit log; opt-out keywords and `user_preferences` are tenant scoped; Coexistence contacts and history never create consent; terms must make the client responsible (policy source: https://whatsappbusiness.com/policy/, [C]).

### 6.7 Billing and currency

- v1 is Tech Provider mode: the client adds a payment method in WhatsApp Manager; we store `billingCurrency` and the acknowledgement. The code keeps `tenant.billing.mode = client_pays_meta` and a disabled `shareCreditLine` step so a Solution Partner credit line can be added later without a data migration. Prepaid UPI accounts are for accounts **not** on a partner credit line (M15).
- New account check: read the Messaging account `currency` after signup. If not `INR` for an India client, show a warning (M17, U4). Coexistence Messaging accounts cannot be migrated with the currency API (M16).
- `131042` can mean "insufficient prepaid funds": classify as PAUSE_ALL with a tenant notification, not as a platform fault.

---
## 7. Dashboard

### 7.1 People and jobs

| Person | Job to be done | Typical device |
|---|---|---|
| Client owner (small Indian business) | Connect my WhatsApp number once; see if it is healthy; send a template to customers who agreed; see who got it and who replied | Phone browser first, laptop second |
| Client member | Upload contacts with consent evidence, prepare and run campaigns, edit the auto-reply menu | Laptop |
| Platform admin (us) | See every client's health, spot failed onboarding, pause a bad actor, read unrouted events and queue depth | Laptop |

### 7.2 Screens and information architecture

Navigation (client): Overview · Campaigns · Contacts · Templates · Auto-reply · WhatsApp number · Team · Settings. Platform: Tenants · Health · Events (unrouted, dead) · Audit.

| Screen | MVP | Later |
|---|---|---|
| Sign in, accept invite, MFA enrol | MVP | SSO |
| **Connect WhatsApp** (Embedded Signup button, progress steps, coexistence guidance, checklist, history sync progress) | MVP | multi-number |
| **WhatsApp number / account health** (status, quality, messaging limit and used today, billing currency, token status, template counts, circuit state, last webhook, free service-message count) | MVP | history charts |
| Overview (today: sent, delivered, read, failed; next scheduled; what needs attention) | MVP | trends |
| **Templates** (list with status, category, quality; sync; create from the supported set with live preview and validation messages; delete) | MVP | carousel, flows, media headers beyond image |
| **Contacts** (import wizard with evidence columns and attestation, rejected rows download, opt-in status filter, exact search by phone, tag filter, opt-out list) | MVP | segments saved, export, manual add |
| **Campaigns** (create: template, audience segment, parameter mapping, send window, schedule; dry run with exact counts; start, pause, cancel; report with state counts, failures by Meta code and plain-language reason, billable counts by category, replies) | MVP | A/B, repeat, calendar |
| **Auto-reply** (welcome, menu rows, fallback, STOP text, handover hours; WhatsApp-style preview) | MVP | visual builder, template replies |
| Team (invite, role, remove) | MVP | audit view per user |
| Notifications and banners (token invalid, template rejected, quality down, limit change, circuit open, coexistence disconnected, history deadline) | MVP | email via SES after the domain exists |
| Inbox (replies to campaigns, threads) | later | agent handover |
| Platform: tenants, health table, unrouted events, dead events, suspend, service toggles, audit | MVP (thin) | usage and billing |
| Settings, data export, delete my data | MVP (export, delete) | API keys |

### 7.3 Build approach

- Next.js 16 App Router, TypeScript, React 19. Pages are static shells with client data loading; **server rendering is limited to the proxy route handler, the auth callback and a few cached public pages**, because Amplify Basic gives 5 vCPU-hours a month (A2). `cacheComponents` off unless measured (the skill notes Partial Prerender renders per request on Amplify).
- Components: **shadcn/ui** (copy-in source, Tailwind v4, Radix primitives; `shadcn` CLI 4.24.1 on npm; the skills search shows the official `shadcn-ui/ui@shadcn` skill at 469.8K installs). Check the CLI's current "base" choice during Task 20 (a `migrate-radix-to-base` skill exists, so Base UI is an option; **[U]** which is default now). Data tables with TanStack Table (current 9.3.7; confirm the v9 API before use), forms with react-hook-form + zod, dates with `Intl` (no date library), icons from one set (Lucide), no emoji as icons.
- Design tokens in `packages/ui/src/tokens.css` as CSS variables in OKLCH, mapped with Tailwind v4 `@theme`: colour roles (surface, surface-raised, ink, ink-muted, line, accent, accent-ink, success, warning, danger, info + their soft backgrounds), type scale, spacing scale (4 px base), radius (two values), elevation (two), motion (durations and easings). Light theme first; dark theme tokens defined from day one but shipped after MVP. `docs/DESIGN.md` records the decisions (what the `frontend-design-deslop` and `impeccable` skills both ask for).
- Fonts: self-hosted through `next/font` (variable files in the repo), one text family plus one mono for IDs and numbers, plus a Devanagari family loaded only when the Hindi locale is on (Noto Sans Devanagari is the safe default). Do **not** default to Inter or the system UI stack by reflex; choose in the Task 20 design brief.
- State: server data through TanStack Query or plain `fetch` in route-level loaders; no global store.
- API types: generated from zod schemas in `packages/services` (`zod-to-openapi` or a hand-rolled type export) so the web app never imports server code.

### 7.4 Design direction (a starting brief, to be confirmed in Task 21)

Mode (per the `impeccable` skill): **Operate**, not Persuade. These are tools used daily by busy owners, so ambition shows as precision, clarity and restraint. Three adjectives to test with the user: *calm, exact, trustworthy*. Information density moderate; numbers right-aligned and tabular; status always shown with colour, icon and text (never colour alone); India formats everywhere (`en-IN` digit grouping 1,00,000; ₹; IST with timezone label; phone numbers as `+91 98765 43210`).

### 7.5 Anti-slop rules for this product (checked in review by `no-ai-design-slop`)

1. No purple or blue-purple gradients, no gradient text, no glass cards, no decorative blobs.
2. No identical three-card feature rows or hero-style marketing sections inside the app. The first screen after login is the overview with real numbers, not a welcome banner.
3. No emoji in labels, headings, empty states or buttons. No "Welcome back 👋". Empty states say what to do next and give one action.
4. No default "WhatsApp green plus white" costume. The accent colour is chosen from the brief, used for the primary action and focus only; success green is separate and used for status.
5. Real content in every mock and test: Indian business names, rupee amounts, Hindi labels, long template names, 40-character display names, empty and error states.
6. One border radius pair, one shadow pair, one icon set, one spacing scale. Cards are not the default container; use rows, rules and whitespace first.
7. Motion: only for feedback and state change (150 to 220 ms), honours `prefers-reduced-motion`.
8. Copy follows `antislop-copywriting`: plain verbs, no "seamless", "unlock", "supercharge", no "not X, it's Y" lines.
9. Every table has loading, empty, error and partial states designed, plus keyboard operation.

### 7.6 Accessibility

Target WCAG 2.2 AA. Contrast checked from tokens (not by eye); visible focus ring on every control; full keyboard flow for the connect wizard, tables, dialogs and menus; labels tied to inputs; error messages linked with `aria-describedby`; live regions for progress (onboarding, import); minimum target size 24 px (aim for 40 px on touch); reduced motion; zoom to 400% without horizontal scroll for forms; `axe` runs in Playwright on every screen (Task 28).

### 7.7 Internationalisation

English first, Hindi ready from the first screen: every string through `next-intl` message files (`en`, `hi`), ICU plurals, `Intl.NumberFormat('en-IN')`, `Intl.DateTimeFormat` with tenant time zone, layouts tolerate 30 to 40% longer text, Devanagari font loaded on demand, no text inside images. A CI check fails when `hi.json` lacks keys that `en.json` has (shows English fallback in the UI with a marker in dev). Template and flow content authored by the client is stored as given (no translation).

### 7.8 Performance

Budget per screen (`core-web-vitals`): LCP ≤ 2.5 s on a mid-range phone over 4G, INP ≤ 200 ms, CLS ≤ 0.1; JS per route ≤ 150 KB gzip; no chart library until needed; table pages of 50 rows; images static. Amplify delivery allowance (100 GB, 1M requests) is ample at pilot scale.

### 7.9 Which skills drive which part
See section 14.1.

---

## 8. Security and compliance

### 8.1 Threat model (STRIDE style, for this system)

| Threat | Where | Mitigation |
|---|---|---|
| Cross-tenant read or write | data layer, API, events, worker | `tenantRepo(ctx)` only; partition key built in code; ownership checks on every id; 404 on foreign ids; leak test matrix; optional IAM LeadingKeys |
| Forged webhook | webhook Lambda | HMAC-SHA256 on raw bytes, constant-time compare, 403 on failure; unknown account quarantine; callback data tenant must equal routed tenant |
| Replay or duplicate webhook | events | idempotent conditional writes; dedupe markers (7 d) |
| Token theft | SSM, DynamoDB, logs | AES-GCM with tenant AAD; master key in SSM only; token never logged or returned; revocation path; granular tokens possible later |
| Session hijack, CSRF | dashboard | opaque `__Host-sid`, server-side session with idle and absolute timeout, rotation, `SameSite=Lax`, Origin check plus CSRF header |
| Direct hit on the API Function URL | API Lambda | shared secret header from the proxy (constant-time), session required, strict JSON size limit 1 MB, per-IP and per-session counters on auth routes; no CORS |
| Embedded Signup spoofing | `/connect` | `postMessage` origin exact match; IDs treated as hints and re-derived with the token; `debug_token` app id check; one number, one tenant by conditional put |
| Mass-sending abuse by a client | campaigns | consent evidence gate, per-tenant plan limits, kill switches (platform and tenant), circuit breaker, daily budget, quality monitoring |
| Webhook flood or history flood | webhook, events | SQS buffering, history queue concurrency 2, write limiter, 25 WCU ceiling alert |
| Secrets in the repo | everything | pre-commit and CI secret scan; `.env` ignored; only `.env.example` |
| Dependency compromise | build | pnpm lockfile, `pnpm audit` and OSV scan in CI, `--ignore-scripts` for installs, Renovate or manual monthly bumps |
| Insider (platform admin) | admin screens | no message text or contact reads by default; audit every admin action; MFA |
| Account takeover of a client user | Cognito | TOTP MFA required for owners; password policy; no self sign-up; lock after failures (Cognito default) |
| Amplify build with broad IAM | Amplify | role-first procedure (3.1 rule 6); prebuilt deploys |

### 8.2 PII, retention and deletion

- PII held: contact phone numbers (E.164) and BSUIDs, names, tags, opt-in evidence text, inbound message bodies (90 d), campaign recipients, history chunks (30 d default). Phone numbers are stored as attributes (not keys). Logs carry only masked numbers (`utils/privacy` port) and ids.
- Meta keeps phone numbers for BSUID-only users at most 30 days (M23): contacts keyed by BSUID continue to work; a merge happens when the phone appears.
- Per-tenant export (JSON/CSV of contacts with evidence, campaigns, reports) before deletion; hard delete by key-pattern registry; deletion audited; terms state backup retention.
- Retention defaults in 4.4; configurable per tenant within platform maximums.

### 8.3 Audit log

Events: login, role change, invite, connect or disconnect an account, token revoked, contact import (with attestation: user, time, file hash, row counts), campaign start/pause/cancel, template create/delete, circuit close, tenant suspend, service toggle, platform admin reads, export, deletion. Fields: actor, tenant, action, target ids, request id, IP (truncated), user-agent hash, no PII values. Sensitive actions fail if the audit write fails.

### 8.4 Meta policy and India law

- WhatsApp Business Messaging Policy: the business is solely responsible for opt-in and lawful basis; opt-outs must be honoured; automation needs a clear route to a human (policy page [C]). The platform enforces evidence fields and blocks sends without consent; it cannot prove consent. Terms must put this on the client.
- DPDP Rules 2025: **secondary sources only** (M27). Clients are data fiduciaries, we are probably a processor; expect notice, security safeguards, breach reporting and erasure duties from 2027-05-13. Get counsel before the first paying client. Not legal advice.
- Data residency: DynamoDB, Lambda and Cognito are in Mumbai. Meta processes outside India unless Local Storage is enabled per number (M26); Coexistence compatibility unknown.
- Privacy policy and terms pages are required by Meta App Review (M21); they are written when the domain exists (Phase 0, P0.3).

### 8.5 Application hardening checklist

HTTPS only; HSTS; CSP via Next `headers()` allowing only own origin, Facebook SDK origin for `/connect` only, Cognito domain; `X-Content-Type-Options`, `Referrer-Policy`, `frame-ancestors 'none'` (the ES pop-up is a window, not an iframe); input validation with zod at every trust boundary; parameterised keys (never string-built from user input without validation); CSV formula and size limits (5 MB, 20,000 rows); JSON body limit; output encoding by React; error responses without internals; structured logs; `aws-security`, `aws-iam` and `aws-observability` skills drive the review (Task 30 and 34).

---

## 9. Testing strategy

### 9.1 Layers

| Layer | Tool | Scope |
|---|---|---|
| Unit | Vitest 5 | `core` (pure), `meta` (with mocked fetch), zod schemas, key builders |
| Data and service integration | Vitest + **DynamoDB Local** (official Java jar or Docker image; neither is installed here, P0.4) | conditional writes, leases, transactions, TTL filter, capacity accounting, every `services` function with two tenants |
| API and Lambda handlers | Vitest, Hono `app.request`, handler invocation with Function URL event fixtures | auth, routes, webhook signature |
| Contract | Recorded and hand-built Meta payloads in `packages/testing/fixtures/meta/**` (from `tests/fixtures/meta/*`, the Meta docs, and the first live sandbox captures) validated by the same zod schemas used in production | every webhook field and every Graph response we read |
| Fake Meta | `packages/fake-meta` | ES token exchange, `debug_token`, `subscribed_apps`, `register`, `smb_app_data`, phone numbers, templates, messages, statuses, history chunks, echoes, errors by code, signing |
| E2E | Playwright 1.66 + `@axe-core/playwright` against the Next.js app + API + fake Meta + DynamoDB Local | sign-in, connect (Embedded Signup browser stub), import, template, campaign, report, flow editor, tenant switch, a11y |
| Security | cross-tenant matrix, crypto AAD, header checks, dependency audit | section 9.4 |
| Load and capacity | script with fake Meta | 10,000 message campaign plus status storm within 22 WU/s; history import within 8 WU/s |

DynamoDB Local does not enforce provisioned throughput; **capacity-budget tests** wrap the client with a counter of `ConsumedCapacity` (request `ReturnConsumedCapacity: 'TOTAL'`; if Local does not report it faithfully, U15, use a deterministic estimator from item sizes) and assert the budgets in 4.6. A pure in-memory repository implementing the same interface is used for fast `services` unit tests; it is checked against DynamoDB Local with a shared contract test suite so the two cannot drift.

### 9.2 Fake Meta server

Port `tests/fake_meta.py` (298 lines, routes for templates, messages, phone numbers, debug_token) and extend: `/oauth/access_token` (single-use code with 5-minute expiry), `/me`, `/<id>/subscribed_apps` (POST, GET, DELETE), `/<phone>/register` (PIN rules, error `133005` etc.), `/<phone>/smb_app_data` (once only, then emits `smb_app_state_sync` and `history` webhooks in the documented chunks and phases), `/<phone>?fields=is_on_biz_app,platform_type,throughput`, multiple tenants and Messaging accounts, `account_update` events (`PARTNER_ADDED`, `PARTNER_REMOVED` with reasons), `message_echoes` events, per-user and pacing errors (`131049`, `131056`, `135000`, `held_for_quality_assessment`), BSUID-only users, signed webhook delivery with duplicates and reordering, 3 MB payloads. A small static page (`/es-stub`) mimics `FB.login` and `postMessage` so Playwright can run the connect flow without Facebook.

### 9.3 Real-Meta checks (manual, Phase 0 and Task 34)
Run only with a Meta test number and our own phones: one Embedded Signup per mode (Cloud API number, Business app number), one template send, one status chain, one history sync. Record sanitized payloads into fixtures. No automated test calls the live Meta API.

### 9.4 Cross-tenant leak tests (run on every commit)

- Fixture: tenants A and B, each with account, contacts, templates, campaigns, recipients, messages, flows; **same phone number, same template name, same campaign name** in both.
- Matrix: for every exported `services` function and every HTTP route, call as A with ids or filters taken from B; assert not found, empty or 403, and that B's items are byte-identical afterwards (hash of the whole `T#B*` key range).
- Injection: segment DSL with `tenantId` fields, `$`-style operators, huge arrays, CSV rows with formulas; ids with `#` characters; attempts to build a foreign partition key through any parameter.
- Webhook: a body with entries for A, B and an unknown account; each entry reaches only its tenant; unknown goes to quarantine; callback data naming B inside a status for A is rejected.
- Worker: A's template sync never touches B; STOP from A's customer never suppresses the same number in B; budgets, circuits and leases never cross; **fairness**: A queues 10,000, B queues 10, B finishes within a bounded number of loop iterations independent of A's size.
- Crypto: ciphertext moved between tenants fails to decrypt.
- Static: no `@aws-sdk/*-dynamodb` import outside `packages/db`; every entity has a deletion-registry entry.
- Property test: random operation sequences on two tenants never change a tenant's range hash unless called in that tenant's context.

### 9.5 Contract and replay tests
For each webhook field in the dispatch table keep at least one real or doc-derived payload per shape (text, button, interactive, image, reaction, sticker, order, system, unsupported, status sent/delivered/read/failed, template status and quality, `account_update` variants, `history` chunk, `smb_app_state_sync`, `smb_message_echoes`, `user_preferences`). The same fixtures replay through webhook → SQS (in-memory) → events → DynamoDB Local and assert resulting state.

### 9.6 Parity checklist (the 619 Python tests, re-proved)
Each row is "done" when the listed TypeScript test exists, passes, and a reviewer has compared it with the Python test names. A script (`pnpm parity`) lists Python test function names (`legacy-python/tests`) next to a manual mapping file `docs/parity.csv` and fails when a Python test has no mapped TypeScript test or an explicit "dropped, because …" note.

| Behaviour group | Python tests | TS proof |
|---|---|---|
| State machine and recipient transitions | 4 (+ parametrized) | states property test |
| Error classifier table and fallbacks | 15 | table test + new codes |
| Template validation limits and payload shapes | 28 + 23 | validation and payload tests |
| Consent gate and eligibility | in 23 + 23 | send tests |
| Record-before-call and crash safety | in 23 + 35 | worker crash test: kill after `sending` write, lease expires → `unknown` → reconcile |
| Rate limiter, pacing, window, moving 24 h budget | 17 | core + budget tests |
| Lease claim, stale recovery, unknown reconcile | 25 + 35 | campaigns and worker tests on DynamoDB Local |
| Status webhooks idempotency and ordering | 13 | status tests incl. batch collapsing |
| Opt-out single confirmation and user preferences | 13 + 9 | optout and suppression tests |
| CSV import evidence rule | 10 | contacts tests |
| Inbound branches, welcome once, attribution, handover | 5 + 18 | inbound tests |
| Event persistence, retry, dead letter | 16 + 14 | SQS-based equivalents (visibility, DLQ) |
| Account events, circuit, quality, tiers | 15 | accountEvents tests |
| Preflight rows | 22 | preflight tests |
| Meta client behaviours | 25 | client tests |
| Admin routes, CLI, health | 17 + 12 + 13 | api and cli tests |
| Config and env docs | 7 + 4 | config and docs tests |
| Fake Meta | 12 | fake-meta tests |

---

## 10. Cost table (pilot: 3 to 10 tenants, up to 50,000 template messages a month in total)

"Pauses" means the service stops at its limit with no bill; "bills" means the next unit costs money.

| Service (ap-south-1) | Free allowance (always free unless noted) | Expected pilot use | At the limit |
|---|---|---|---|
| Amplify Gen 3 Basic | 5 vCPU-h, 400 GB-h memory (builds + SSR), 100 GB transfer, 1M requests, 25 apps | prebuilt deploys (0 build); proxy and callback only; well under 1M requests | **Pauses** compute and builds, then delivery, until next month. Never bills |
| DynamoDB | 25 WCU, 25 RCU, 25 GB, provisioned, Standard class, per Region | 22/22 provisioned, under 1 GB | **Bills** only if we raise capacity or storage; on-demand would bill from the first request, so it is not used |
| Lambda | 1M requests, 400,000 GB-s (shared with existing 1,935 requests and 451 GB-s) | about 100K to 250K requests, about 5,000 GB-s | **Bills** beyond; keep an eye on idle ticks (43,200 per month per schedule) |
| EventBridge Scheduler | 14M invocations | 3 schedules, about 55,000 | **Bills** 1 USD per million beyond |
| SQS | 1M requests | about 600,000 including idle polling of two queues (estimate U) plus traffic | **Bills** 0.40 USD per million (check in Task 30; merge queues if close) |
| SSM Parameter Store | standard parameters free | about 15 parameters | would need advanced parameters (0.05 USD each) only above 4 KB |
| Cognito Essentials | 10,000 MAU | under 100 | **Bills** per MAU above 10,000 |
| CloudWatch Logs and metrics | 5 GB ingest and storage, 10 custom metrics (3 used), **10 alarms (10 used)** | 14-day retention, info level, about 0.3 GB | alarms **bill** 0.10 USD each: the plan uses none |
| Lambda Function URLs | no extra charge | 2 URLs | none |
| SES | **none** (0.10 USD per 1,000 emails) | 0 in the pilot (auth emails by Cognito default sender; alerts in dashboard and an operator webhook) | bills cents once email notifications start; needs the domain |
| KMS | 20,000 requests free; **customer managed key 1 USD a month** | not used (SSM AWS-managed key) | |
| S3 | not used by the app | CDK bootstrap bucket only (a few MB) | cents at most |
| API Gateway, CloudFront, NAT, WAF, Secrets Manager | not free or not needed | **not used** | |
| DynamoDB PITR | **not free** 0.228 USD per GB-month | off until the first paying client | about 0.23 USD a month for a table under 1 GB |

**Not free and outside AWS:** the domain name (bought separately), SES once used, legal review, Meta message charges (paid by each client directly to Meta, in INR), any paid Amplify plan. **Estimated pilot bill: 0.00 USD, worst case under 1 USD** (a few cents of S3 and SQS). The account has no credits, so there is no cushion; a Budget alert (3.1 rule 9) is the safety net.

**What stops first, in order, if usage grows:** DynamoDB writes (about 2.5 messages a second sustained) → Amplify compute (dashboard) → SQS idle polling → Lambda GB-seconds. None of them can silently run up a large bill without us changing a capacity number or adding a service.

---
## 11. Implementation plan

Conventions: every task builds on earlier ones, leaves a runnable demo, and ships its own tests. "Owns" lists the paths a task may change; tasks on different tracks never share an owned path, so parallel tracks do not collide. Estimates are developer-days for one experienced developer. Tracks: **A** domain and services, **B** Meta and fake Meta, **C** data, security and infra, **D** Lambdas, API, CLI, **E** web, **Q** quality. The Python implementation is the behavioural oracle: when a task says "port", read the cited Python file and its tests first.

### Phase 0: non-code prerequisites (owner and implementer, mostly before Task 5 deploys)

| Step | What | Who | Blocks |
|---|---|---|---|
| P0.1 | **AWS safety setup**: create an IAM deployer role or Identity Center permission set (not root) limited to ap-south-1 and `wbsaas-*`; set `AWS_REGION=ap-south-1` in the project profile; create a 1 USD Budget alert (global service, needs yes); decide who runs `cdk bootstrap --qualifier wbsaas --toolkit-stack-name wbsaas-cdk-toolkit` | owner | Tasks 5, 18, 32 |
| P0.2 | **Meta app configuration** in the App Dashboard (partner business portfolio, verified): app with the WhatsApp use case; Tech Provider onboarding page; permissions `whatsapp_business_management` and `whatsapp_business_messaging`; Facebook Login for Business settings (M5); create the **ES configuration** (token type and expiration choice: pick a non-expiring system-user token if offered, else 60 days; note which, U1) and record `config_id`; webhook fields to subscribe at app level: `messages`, `message_template_status_update`, `message_template_quality_update`, `message_template_components_update`, `phone_number_quality_update`, `phone_number_name_update`, `account_update`, `account_review_update`, `account_alerts`, `business_capability_update`, `user_preferences`, `history`, `smb_app_state_sync`, `smb_message_echoes` (and `partner_solutions` if offered); callback URL = webhook Function URL (after Task 9 deploys) and a verify token; Meta test numbers and a test business app number for Coexistence | owner | Tasks 9 (live), 20 (live), 34 |
| P0.3 | **Domain and policy pages**: buy the domain; write the privacy policy and terms (counsel for India DPDP, M27); App Review needs app icon, privacy policy, category and two videos (M21). Until then use the Amplify default URL for development only and test whether Meta accepts it (U2) | owner | App Review, real clients |
| P0.4 | **Dev machine**: install a Java runtime (Temurin zip, no admin) or Docker Desktop for DynamoDB Local; Node 24 LTS (local Node is v26.13.1, Lambda runs `nodejs24.x`, so develop on 24 with `.nvmrc`); pnpm; AWS CDK CLI; Playwright browsers | implementer | Task 3 |
| P0.5 | **Check Amplify Gen 3 in ap-south-1**: after P0.1, run `aws amplifygen3 create --name wbsaas-web --region ap-south-1` in an empty Next.js folder with the owner's yes (creates app and CLI roles); if it answers `Amplify is not available in the ap-south-1 Region`, stop and report. The fallback needs a written exception to the region rule (static export on Amplify in another region) and is not planned | owner + implementer | Task 32 |
| P0.6 | **SSM parameters** (paths created by the deploy script with `put-parameter --type SecureString`, values entered by the owner, never in git): `/wbsaas/pilot/meta/app-id`, `app-secret`, `verify-token`, `es-config-id`, `/wbsaas/pilot/vault/master-v1` (random 32 bytes, base64), `/wbsaas/pilot/proxy/shared-secret`, `/wbsaas/pilot/ops/alert-webhook` | owner | Tasks 9, 20 |
| P0.7 | **Cognito**: created by Task 18; the owner adds themself as first platform admin and first client owner | owner | Task 18 |
| P0.8 | **Decisions** from section 13 (at least questions 1 to 4) | owner | Tasks 5, 6, 20 |

### Migration note (Python to Node)

There is no production data, so there is no data migration. On a new branch `node-saas`: tag `python-v1-ff40af7`; `git mv` the Python tree (`app/`, `tests/`, `deployment/`, `requirements*.txt`, `pytest.ini`, `.env.example`, `README.md`, `CONTRIBUTING.md`, `docs/`) into `legacy-python/` in Task 1 so the Python tests stay runnable as the parity oracle (`cd legacy-python && pytest`). `main` stays Python until Task 36. The two Meta fixtures of the Python repo (`tests/fixtures/meta/template_status_update.json`, `template_quality_update.json`) are copied, not moved. The internal tenant's flow texts (welcome, menu, help, info) are copied from `message_handler.py` and `flow.py` into seed data in Task 35.

### Rollout order

1. Local only (fake Meta, DynamoDB Local) through Task 19.
2. Deploy `wbsaas-data`, `wbsaas-messaging`, `wbsaas-compute` to ap-south-1 (Tasks 5, 9, 15, 17) with the kill switch **off**.
3. Meta test numbers: one Cloud API number and one Business app number (Task 34).
4. Internal tenant (the business behind the Python version) with outbound enabled for a 5-number allowlist, then 250 recipients, then raise as Meta's tier rises.
5. First friendly client through Embedded Signup after App Review gives Advanced access (needs P0.3).
6. Additional clients; PITR and counsel review before the first paying one.

### The tasks

Task 1: Repository bootstrap and legacy freeze
- Objective: a clean pnpm + Turborepo + TypeScript workspace on branch `node-saas`, with the Python repo preserved and CI running.
- Implementation guidance: tag `python-v1-ff40af7`; create `node-saas`; `git mv` Python files into `legacy-python/`; create `package.json` (`"packageManager"`, `"engines": {"node": ">=24"}`), `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json` (strict, `noUncheckedIndexedAccess`, ESM), Biome config (format + lint), `.nvmrc` (24), `.gitignore` (`.amplify/`, `cdk.out/`, `.env*`, DynamoDB Local data), pre-commit secret scan, GitHub Actions workflow (install with `--ignore-scripts`, typecheck, lint, test, `pnpm audit`), empty package skeletons from section 3.2 with a dependency-rule lint test. Smoke-test the TypeScript version (7.1.2 against the latest 5.x/6.x) with Next, Vitest, Biome and CDK; pin the one that passes (U14).
- Test requirements: `pnpm -r typecheck`, `pnpm -r test` (one trivial test per package), the dependency-rule test fails on a deliberate bad import, `cd legacy-python && pytest -q` still reports 619 passing.
- Demo: `pnpm test` green in CI and `pytest` green in `legacy-python/`.
- Estimate 1.5 d. Depends on: P0.4. Track Q (root). Owns: root config files, `legacy-python/`, `.github/`, package skeletons.

Task 2: Core domain primitives
- Objective: the pure, I/O-free rules of the Python code in TypeScript.
- Implementation guidance: `packages/core/src`: `states.ts` (port `app/models/states.py`), `metaErrors.ts` (port `meta_errors.py` and add `131063`, `131064`, `131057`, `133016`, `135000`, `131066`, held send status), `phone.ts` (E.164, default country), `privacy.ts` (mask), `clock.ts` (injectable now), `rateLimiter.ts` (token bucket, `recipientWaitSeconds`, `inSendWindow`, `nextWindowStart`, `backoffSeconds` with seeded jitter), `ids.ts` (ULID, tenant id, contact key HMAC helper taking a pepper), `result.ts`.
- Test requirements: port `test_states.py`, `test_meta_errors.py`, `test_phone.py`, `test_privacy.py`, `test_rate_limiter.py` math tests; property test for `nextMessageStatus` over all orderings; IST window cases.
- Demo: `pnpm --filter core test` shows at least 55 passing tests; a script prints the classifier result for code 131049 and 135000.
- Estimate 2 d. Depends on: 1. Track A. Owns: `packages/core`.

Task 3: DynamoDB tenant-scoped data layer and test harness
- Objective: the only door to DynamoDB, with tenant scoping, conditional helpers and capacity accounting.
- Implementation guidance: `packages/db/src`: `platformDb.ts` (the one place importing `@aws-sdk/lib-dynamodb`), `tenantContext.ts` (AsyncLocalStorage), `tenantRepo.ts` (key builders from context, get/put/update/query/delete, forced `ttl > now` filter, `attribute_not_exists` and condition helpers, transactional write helper, batch get/write with unprocessed-item retry and jittered backoff), `keys.ts` (all patterns of 4.2), `entities.ts` (zod per entity with `v` and `t`), `capacity.ts` (wraps the client, sums `ConsumedCapacity`, exposes a per-operation tally and an in-process WU limiter), `leases.ts` (acquire/renew/release), `schema.ts` (table definition shared by CDK and the test harness). `packages/testing/src/ddb.ts` starts DynamoDB Local (jar or Docker), creates the table from `schema.ts`, and returns an isolated table per test file.
- Test requirements: unit tests for every key builder; condition failures map to typed errors; TTL filter; lease acquire/steal/renew races (two concurrent acquirers: exactly one wins); `NoTenantContext` thrown; capacity tally matches expectation (or documents the estimator fallback, U15); the **static test** that no other package imports DynamoDB clients.
- Demo: `pnpm --filter db test` against DynamoDB Local; a script writes a tenant item, reads it back and shows consumed WU.
- Estimate 3.5 d. Depends on: 1, P0.4. Track C. Owns: `packages/db`, `packages/testing/src/ddb.ts`.

Task 4: Fake Meta server v1
- Objective: a faithful, scriptable stand-in for Graph and the webhook sender.
- Implementation guidance: `packages/fake-meta/src`: Hono or `node:http` server; port the routes of `tests/fake_meta.py` (message templates CRUD, messages, phone numbers, debug_token, account fields); add `/oauth/access_token`, `/me`, `subscribed_apps`, `register`, `smb_app_data` as stubs returning documented shapes (full scenarios in Task 20); webhook emitter with HMAC signing, duplicate and reorder switches, 3 MB payload generator; error injection by phone number or template name (all codes of M24); a clock hook; per-test isolation via instance ids. Export an in-process `createFakeMeta()` and a CLI `pnpm fake-meta`.
- Test requirements: port `test_fake_meta.py` (12); signature round-trip test; each error code returns the documented body shape.
- Demo: `pnpm fake-meta` serves; a curl sends a template message, then POSTs a signed `delivered` webhook to a local URL.
- Estimate 3 d. Depends on: 1. Track B. Owns: `packages/fake-meta`.

Task 5: Infrastructure v1 (CDK) with safety rails
- Objective: reviewable infrastructure code for data and messaging, with the region, prefix and tag rules enforced in code.
- Implementation guidance: `infra/bin/app.ts` fails unless account and region come from env and region equals `ap-south-1`; an `Aspect` fails synth when a resource name lacks `wbsaas-` or tags `app/env/owner/managed-by` are missing; stacks `wbsaas-data` (table 22/22 provisioned, deletion protection, RETAIN, TTL, no GSI, no Auto Scaling, termination protection) and `wbsaas-messaging` (events queue, history queue, DLQ with 14 day retention, redrive after 8 receives, SSE-SQS); IAM roles per Lambda with least privilege (table actions on the one table ARN, SQS on its queues, `ssm:GetParameter` on `/wbsaas/pilot/*`); log retention of 14 days on every function. SecureString parameters cannot be created by CloudFormation, so `infra/scripts/put-params.ts` creates the paths with `put-parameter --type SecureString` (owner-run). `infra/scripts/deploy.ts` runs `cdk diff`, prints it, waits for typed confirmation, then deploys. No `fromLookup`. Skills: `aws-cdk`, `aws-cloudformation`, `aws-iam`.
- Test requirements: CDK assertion tests (name prefix, tags, region guard, capacity 22/22, no GSI, RETAIN, no wildcard resource in policies); `cdk synth` makes no AWS API call (run offline); policies checked with Access Analyzer `validate-policy` when the owner enables it.
- Demo: `pnpm --filter infra synth` prints the stacks; `cdk diff` shows only new `wbsaas-*` resources. **No deploy without the owner's yes.**
- Estimate 3 d. Depends on: 1, P0.1. Track C. Owns: `infra/` (except files assigned to later tasks).

Task 6: Security package (config, vault, session crypto, logging)
- Objective: secrets, encryption and logs done once and safely.
- Implementation guidance: `packages/security/src`: `config.ts` (zod; app-level settings; SSM loader with in-memory cache and 5 minute refresh; `STAGE`), `vault.ts` (AES-256-GCM, HKDF per tenant, AAD `tenantId|accountId|keyVersion`, key versions, `LocalDevKeyProvider` refused when `STAGE=pilot`), `session.ts` (random ids, HMAC for cookies, CSRF token), `hmac.ts` (constant-time compare, webhook signature verify over bytes), `log.ts` (structured JSON, ALS-bound `tenantId`, `accountId`, `requestId`, redaction of tokens, phone numbers, message text).
- Test requirements: tamper tests (flip a byte, change AAD), cross-tenant decrypt fails, key rotation re-encrypt, redaction snapshot tests, `test_config.py` and `test_env_docs.py` ports.
- Demo: a script encrypts a fake token for tenant A and shows that tenant B's context fails to decrypt it.
- Estimate 2 d. Depends on: 1, 2. Track C. Owns: `packages/security`.
Task 7: Meta client, schemas and path builder
- Objective: one typed Graph client and zod schemas for every webhook we handle.
- Implementation guidance: `packages/meta/src`: `client.ts` (per-account client from a token provider, Graph version `v27.0` from config, retry only for throttle codes with jitter, non-JSON as retryable, `appsecret_proof` option, 4xx classification through `core/metaErrors`, alert hook on 190/401), `paths.ts` (`account.paths.messages()`, `.templates()`, `.phone()`; today phone number ID and Messaging account ID; the switch point for the 2028 WAAC ID, M18), `webhooks/*.ts` (zod for messages, statuses, templates, account events, `history`, `smb_app_state_sync`, `smb_message_echoes`, `user_preferences`, with BSUID fields `user_id`, `parent_user_id`, optional `wa_id`), `signature.ts`, `onboarding.ts` (code exchange, debug_token, subscribed_apps, register, smb_app_data, phone details; no orchestration), `templatesApi.ts`, `messagesApi.ts` (send with `to` or `recipient`, `biz_opaque_callback_data`, response `message_status`).
- Test requirements: port `test_whatsapp.py` (25) against fake Meta; schema tests with the doc-derived fixtures; BSUID-only payloads; path builder snapshot for both account models.
- Demo: a script sends a template through the client to fake Meta and prints the parsed response, including a `held_for_quality_assessment` case.
- Estimate 3 d. Depends on: 2, 4. Track B. Owns: `packages/meta`.

Task 8: Tenancy services (tenants, users, memberships, accounts, routes, audit, services registry)
- Objective: the platform entities of section 4.2 with unique-number guarantees.
- Implementation guidance: `packages/db/src/repos/{tenant,user,membership,account,route,audit,notification,invite}.ts`; `packages/services/src/tenancy/*`: create tenant, invite, accept, change role, create account (one transaction: account item plus two ROUTE items with `attribute_not_exists`; conflict returns typed `NumberAlreadyConnected`), suspend, services registry and `requireService`, audit writer that can fail the action.
- Test requirements: two tenants cannot claim the same number or Messaging account (concurrent test); role checks; an audit failure aborts a sensitive action; tenant deletion registry test.
- Demo: a script creates tenants A and B, tries to connect one phone number to both, and prints the refusal.
- Estimate 2.5 d. Depends on: 3, 6. Track A. Owns: `packages/services/src/tenancy`, tenancy files under `packages/db/src/repos`.

Task 9: Webhook receiver and event processor skeleton
- Objective: signed webhooks routed per tenant, buffered, processed idempotently, deployable.
- Implementation guidance: `apps/webhook` (design 3.5) and `apps/events` (dispatch by `change.field`, tenant context, batch collapsing by `wamid`, handlers registered by later tasks, `batchItemFailures`), routing cache, quarantine to `UNR#` items, payload splitting; the Lambdas, Function URLs and event source mappings go in a new file `infra/lib/compute-stack.ts` owned by this task.
- Test requirements: port the semantics of `test_webhook.py` (14) and `test_events.py` (16); signature failures; GET verification; entries for A, B and unknown; 3 MB history payload split; SQS failure returns 503; a failing handler returns the message and it reaches the DLQ after 8 receives (simulated).
- Demo: send signed fixtures from fake Meta to the local handler, through the queue, into DynamoDB Local; then (owner's yes) deploy and curl the Function URL verification endpoint.
- Estimate 3.5 d. Depends on: 3, 5, 7, 8. Track D. Owns: `apps/webhook`, `apps/events`, `infra/lib/compute-stack.ts`.

Task 10: Templates service
- Objective: template validation, creation, sync and status events, scoped per account.
- Implementation guidance: `packages/core/src/templateValidation.ts` (port the rules of `templates.py` lines 29 to 120), `packages/services/src/templates.ts` (`syncTemplates(account)` marks `DELETED` only items of that account, `createTemplate`, `uploadHeaderMedia` (resumable upload with the app id), `deleteTemplate` scoped, `handleTemplateEvent` for status and quality with alerts on `PAUSED`, `DISABLED`, `REJECTED`, plus `message_template_components_update` and category updates).
- Test requirements: port `test_templates.py` (28) and add two-tenant same-name tests; examples required for variables; named versus positional parameters; sync across 3 pages.
- Demo: sync templates from fake Meta for tenants A and B with the same template name; each sees only its own.
- Estimate 3 d. Depends on: 7, 8. Track A. Owns: `packages/core/src/templateValidation.ts`, `packages/services/src/templates*`.

Task 11: Contacts, consent, opt-out and suppression
- Objective: tenant-scoped contacts with consent evidence and STOP handling.
- Implementation guidance: `packages/core/src/csvImport.ts` (streaming CSV parser with limits 5 MB and 20,000 rows, formula guard, evidence columns), `packages/services/src/{contacts,optout,suppression}.ts` (upsert by phone or BSUID with alias item and merge, `recordOptIn`, `importCsv` with attestation record, `applyOptOut` with exactly one confirmation, `handleUserPreferences`, `setMarketingBlock`), import rate limit of 10 rows per second (10 WU/s).
- Test requirements: port `test_contacts.py` (10), `test_optout.py` (13), `test_suppression.py` (9); a BSUID-only contact then the phone arrives (merge); the same phone in two tenants stays independent; STOP in A leaves B unchanged.
- Demo: import a CSV with 2 bad rows for tenant A through the service; the report shows accepted rows and rejects with reasons; a `STOP` webhook creates the suppression.
- Estimate 3.5 d. Depends on: 8. Track A. Owns: `packages/services/src/{contacts,optout,suppression}*`, `packages/core/src/csvImport.ts`.

Task 12: Send path
- Objective: crash-safe single-message template send with the consent gate and classifier actions.
- Implementation guidance: `packages/core/src/templatePayload.ts` (port `build_components` and `build_template_payload`; `recipient` for BSUID-only contacts where allowed, M23), `packages/services/src/send.ts` (`checkEligibility`; write the outbound intent (recipient `sending` plus lease) **before** the Graph call and the wamid after; classifier actions: suppress on `131050` and repeated `131026`, defer 24 h on `131049`, circuit on `131048`, `131042`, `190`, `368`, template resync; `held_for_quality_assessment` counts as accepted and held; `biz_opaque_callback_data = tid.cid.seq`), `adminActions.sendTest` with a per-tenant allowlist.
- Test requirements: port `test_outbound_payload.py` (23), `test_outbound_send.py` (23), `test_outbound_integration.py` (1); crash test (process dies after the intent write); capacity test: claim, accept and contact update at most 3 WU.
- Demo: send a test template to an allowlisted number through fake Meta; show the three items written and the WU used.
- Estimate 3 d. Depends on: 7, 10, 11. Track A. Owns: `packages/core/src/templatePayload.ts`, `packages/services/src/send.ts`, `packages/services/src/adminActions.ts`.

Task 13: Status, account events and reporting
- Objective: delivery tracking, account health and campaign reports.
- Implementation guidance: `packages/services/src/{status,accountEvents,reporting,alerts}.ts`: status by callback-data key with the rank condition (reject tenant mismatch), batch collapsing, pricing and error capture, `unknown` resolution, classifier on `failed`; per-account circuit open and close with audit; quality and limit events; hourly `syncAccountState`; reporting aggregates from the recipient partition (cached 60 s); alerts to tenant notifications and the operator webhook; counters via one ADD per campaign per batch.
- Test requirements: port `test_status.py` (13), `test_account_events.py` (15), `test_reporting.py` (3), `test_alerts.py` (5); status storm test (30,000 events within the WU budget with collapsing); out-of-order and duplicate delivery.
- Demo: replay a recorded status chain (sent, delivered, read, plus a failed `131049`) and print the campaign report.
- Estimate 3 d. Depends on: 9, 12. Track A. Owns: `packages/services/src/{status,accountEvents,reporting,alerts}*`.

Task 14: Campaign engine
- Objective: campaigns with a segment DSL, idempotent enqueue, claim cursor, daily budget and recovery.
- Implementation guidance: `packages/core/src/segment.ts` (validated DSL, compiled to an in-memory predicate and a DynamoDB filter), `packages/services/src/campaigns.ts` (`createCampaign`, `enqueueAudience` (idempotent, batch writes at most 10 WU/s), `dryRun`, start, pause and cancel with the `ACTIVE` item, `claimBatch` (Query from the cursor plus conditional claims, advance the cursor), `markSendStarted`, `acceptRecipient`, skip, fail, defer, requeue, cancel, `markUnknown`, `recoverStaleLeases`, `reconcileUnknown`, `promoteDueDeferred`, `finalizeCampaigns`), `budget.ts` (hourly buckets and unique markers, safety margin 0.8, fallback 250, reads `whatsapp_business_manager_messaging_limit`).
- Test requirements: port `test_campaigns.py` (25) and the budget half of `test_rate_limiter.py`; concurrent claim race (two workers, no double send); moving-window property test against a brute-force model (overcount allowed, undercount never); DSL injection tests.
- Demo: create a 1,000-contact campaign; the dry run prints exact counts and the first send time inside the window; two simulated workers claim batches without duplicates.
- Estimate 5 d. Depends on: 12. Track A. Owns: `packages/core/src/segment.ts`, `packages/services/src/{campaigns,budget}.ts`, `packages/db/src/campaignRepo.ts`.

Task 15: Worker Lambda and maintenance
- Objective: the fair, crash-safe worker on a schedule.
- Implementation guidance: `apps/worker/src/{handler,loop,maintenance}.ts`: tick (`ACTIVE` query), account lease, eligibility (tenant active and service on, platform and tenant kill switches, circuit, window, budget, token valid), deficit round robin (quantum 10), per-account token bucket (`mps` at most 20 for coexistence, default 5) and in-flight cap 4, global write limiter 14 WU/s, deadline 13 minutes, graceful stop; maintenance variants (5 minute, hourly, daily) from section 3.6; the Scheduler schedules and the Lambda in `infra/lib/worker-stack.ts` (new file).
- Test requirements: port `test_campaign_worker.py` (35); fairness test (A 10,000 versus B 10); crash recovery test; kill switch and circuit stop within one loop; deadline test with a fake clock; at most 7.3 WU per message asserted on a 500-message run.
- Demo: run the worker locally against DynamoDB Local and fake Meta with two tenants; B's small campaign finishes while A's large one continues; print per-tenant sent counts over time.
- Estimate 4 d. Depends on: 13, 14, 5. Track D. Owns: `apps/worker`, `infra/lib/worker-stack.ts`.

Task 16: Inbound flow engine and handler
- Objective: the Python inbound menu flow as per-tenant data, with human handover.
- Implementation guidance: `packages/core/src/flowEngine.ts` (routing: text keywords, list reply ids, button payloads, STOP payload), `packages/services/src/{inbound,inboundFlow}.ts` (claim via conditional put, branches for every message type, welcome once, reply attribution via `lastCampaign`, mark as read only for non-coexistence accounts, handover and `pauseBotHours`, safe default flow, flow versions and publish, 60 s cache), a seed script for the internal tenant from the `message_handler.py` and `flow.py` texts.
- Test requirements: port `test_message_handler.py` (5) and `test_flow_handover.py` (18); BSUID-only sender; no brand strings in code (grep test); an echo pauses the bot; at most 8 WU per inbound text with a reply.
- Demo: replay a customer "Hi", a menu choice and "STOP" for two tenants with different flows; each gets its own texts.
- Estimate 3.5 d. Depends on: 9, 11. Track A. Owns: `packages/services/src/{inbound,inboundFlow}*`, `packages/core/src/flowEngine.ts`.

Task 17: API foundation
- Objective: the authenticated, tenant-bound HTTP API skeleton.
- Implementation guidance: `apps/api/src/{app,middleware,errors,openapi}.ts` with Hono: request id, structured logging, body limit, shared-secret check, session lookup, membership and role load, `TenantContext` binding, `requireRole`, `requireService`, error model (codes, safe messages, no Meta text), idempotency keys for POST starts, rate counters on auth routes, `/health`. Type export for the web app.
- Test requirements: unauthenticated and forged-header tests; cross-tenant id probing returns 404; role matrix; port the relevant parts of `test_main.py` and `test_admin_api.py` (auth part rewritten).
- Demo: `pnpm --filter api dev` serves; curl with no session returns 401; with a session of tenant A asking for tenant B's id returns 404.
- Estimate 3 d. Depends on: 8. Track D. Owns: `apps/api` (except `routes/` and `auth/`).

Task 18: Cognito stack and session flow
- Objective: invite-only sign-in with MFA and server-side sessions.
- Implementation guidance: `infra/lib/auth-stack.ts` (user pool Essentials tier, no self sign-up, TOTP MFA, managed login domain, app client with PKCE, group `wbsaas-platform-admins`), `apps/api/src/auth/{callback,session,logout,invite}.ts` (code exchange, `aws-jwt-verify`, session item, rotation, CSRF, Cognito `AdminCreateUser` for invites with the default email sender), session rules of 3.7. Skill: `aws-auth`.
- Test requirements: token verification negative cases (wrong audience, expired, wrong `token_use`); session fixation and rotation; CSRF; idle and absolute timeout; invite token hash, expiry and single use.
- Demo: sign in through managed login (after the owner's yes to deploy the auth stack) and call `GET /me` with the session; locally the same flow against a stubbed OIDC provider.
- Estimate 3 d. Depends on: 5, 17. Track C/D. Owns: `infra/lib/auth-stack.ts`, `apps/api/src/auth`.

Task 19: API routes
- Objective: the full set of REST routes the dashboard needs, mapped from `admin.py` and extended.
- Implementation guidance: `apps/api/src/routes/{accounts,templates,contacts,campaigns,reports,testsend,flows,team,notifications,platform}.ts` calling `packages/services` only. Routes: the kept admin routes of 5.1 plus list and detail variants, import preview, pause and resume, segment preview, account health, circuit close, notification read, export, delete tenant data, platform tenant list, service toggles, unrouted events view. Zod request and response schemas; pagination cursors from `LastEvaluatedKey` (opaque, signed).
- Test requirements: port the rest of `test_admin_api.py` (17); every route in the cross-tenant matrix; contract tests that response schemas match the web client types; 5 MB import limit; safe error bodies.
- Demo: `pnpm demo:api` walks: sign-in stub, sync templates, import CSV, create and start a campaign against fake Meta, read the report.
- Estimate 4 d. Depends on: 10, 11, 12, 13, 14, 16, 17. Track D. Owns: `apps/api/src/routes` (except `onboarding.ts`).
Task 20: Embedded Signup v5 and Coexistence backend
- Objective: self-service onboarding of a client's number, including Coexistence and history sync.
- Implementation guidance: `packages/services/src/onboarding/*` implementing the state machine of 6.2 (idempotent steps, token encrypted first, verification, subscription, registration PIN generation and encrypted storage, profile sync, coexistence sync requests with deadline, reconciler job, orphan `PARTNER_ADDED`); `packages/services/src/coexistence/{contacts,history,echoes}.ts` importers (6.3); `packages/fake-meta/src/es/*` scenarios: standard Cloud API number, Business app number (`is_on_biz_app:true`), multiple Messaging accounts, expired code, mismatched ids, number already used, register failures, history declined (`2593109`), chunk and phase ordering, `PARTNER_REMOVED` reasons; API routes `POST onboarding/start|event|complete|retry` and `GET onboarding/:id` in `apps/api/src/routes/onboarding.ts`.
- Test requirements: every scenario above; the token is stored before any other call; a second tenant cannot claim the number; the history importer stays within 8 WU/s and is resumable; deadline reminders with a fake clock; origin validation helper unit test.
- Demo: using the browser stub, connect a Cloud API number and a Business app number for two tenants in fake Meta; show the account items, ROUTE items, history progress reaching 100 and contacts imported with `pending` consent.
- Estimate 6 d. Depends on: 6, 7, 8, 9, 13. Track B (with A). Owns: `packages/services/src/{onboarding,coexistence}`, `packages/fake-meta/src/es`, `apps/api/src/routes/onboarding.ts`.

Task 21: Design brief, tokens and app shell
- Objective: a real design foundation before screens are built.
- Implementation guidance: run the `frontend-design-deslop` interview with the owner (adjectives, users, devices, products to avoid copying), then `impeccable` (context, Operate mode) to write `docs/DESIGN.md`; create `packages/ui` with `tokens.css` (OKLCH roles, type, spacing, radius, motion), the Tailwind v4 theme, `shadcn` init with only the components needed first (button, input, label, select, checkbox, dialog, dropdown, tabs, table primitives, toast, skeleton, badge, tooltip, sheet), status chip, empty state, page header, form field wrappers; `apps/web` shell (App Router layouts, nav, tenant switcher placeholder, skip link, error and 404 pages), `next-intl` scaffold (`en`, `hi`), `next/font` setup, security headers in `next.config`. Review with `no-ai-design-slop`, `web-typography`, `better-typography`, `designing-beautiful-websites`.
- Test requirements: visual snapshot test of primitives in the light theme; contrast test computed from tokens (AA); a `/dev/ui` components page excluded from production; `axe` on the shell; bundle budget check.
- Demo: the shell renders at 360, 768 and 1280 px with real Indian sample data on a components page; the owner signs off the look.
- Estimate 3 d. Depends on: 1 (runs in parallel with Tasks 2 to 7). Track E. Owns: `packages/ui`, `docs/DESIGN.md`, the `apps/web` shell and config.

Task 22: Web sign-in, proxy, Connect WhatsApp and account health
- Objective: a user can sign in and connect a number.
- Implementation guidance: `apps/web/src/app/{login,connect,account}`, `app/api/auth/*` (callback forwarding to the API, cookie set), `app/api/v1/[...path]/route.ts` (proxy with shared secret, no body logging, 1 MB limit), the connect wizard (steps, ES launch with the exact-origin listener, polling the onboarding session, coexistence guidance and the "keep the app open" notice, checklist), the account health screen from `GET accounts/:id/health`, banners from notifications. Use `ux-heuristics-audit` on the wizard.
- Test requirements: component tests for the listener (rejects `evilfacebook.com`); Playwright using the fake-meta `/es-stub`: standard flow, coexistence flow, cancel, error event; keyboard-only run; axe clean.
- Demo: locally an owner signs in, connects a fake Business app number, watches history sync progress, and sees account health turn green.
- Estimate 3.5 d. Depends on: 18, 20, 21. Track E. Owns: `apps/web/src/app/{login,connect,account,api}`.

Task 23: Web templates and contacts
- Objective: manage templates and import contacts with evidence.
- Implementation guidance: `apps/web/src/app/{templates,contacts}`: templates list with status chips, create form with live preview and server validation messages, sync button with progress; contacts table (50 per page, filters, exact search), import wizard (file, column mapping, evidence check, attestation checkbox, rejected rows download), opt-out list. Hindi strings added.
- Test requirements: forms with invalid and very long values; import of a file with formula cells; table keyboard navigation; Playwright flows; CLS check on load.
- Demo: create a template, see its status change through a fake webhook, import 200 contacts with 5 rejected rows and download the rejects.
- Estimate 4 d. Depends on: 19, 21. Track E. Owns: `apps/web/src/app/{templates,contacts}`.

Task 24: Web campaigns and overview
- Objective: create, dry-run, run and read campaigns.
- Implementation guidance: `apps/web/src/app/{campaigns,page.tsx}`: campaign builder (template, segment builder with the DSL, parameter mapping with sample values, window and schedule, dry-run result with exact counts and the first send time, start confirmation naming the number of recipients), live progress (poll every 5 s, pause when the tab is hidden), report (state counts, failures by plain-language reason with the Meta code, billable counts by category, replies), and an overview made of a "today" table and an attention list.
- Test requirements: Playwright: build, dry-run, start, pause, cancel; polling stops when hidden; report numbers equal the API; contrast and focus checks.
- Demo: run a 300-message campaign against fake Meta with injected failures and watch the report fill in.
- Estimate 4 d. Depends on: 19, 21. Track E. Owns: `apps/web/src/app/campaigns`, `apps/web/src/app/page.tsx`.

Task 25: Web auto-reply, team, notifications, settings
- Objective: the remaining client screens.
- Implementation guidance: the auto-reply editor (fields of 6.5, limits taken from the Messages API reference at implementation time, WhatsApp-style preview, publish and revert), team (invite, role, remove), notification centre, settings (export, delete tenant data with typed confirmation, retention display, the service-message free allowance note).
- Test requirements: validation of every limit; destructive action confirmations; Playwright flows; axe.
- Demo: edit the welcome and menu, publish, send a fake inbound "Hi", and see the new texts in the fake Meta outbox.
- Estimate 3 d. Depends on: 19, 21. Track E. Owns: `apps/web/src/app/{auto-reply,team,notifications,settings}`.

Task 26: Web platform admin
- Objective: operator view of tenants and health.
- Implementation guidance: `apps/web/src/app/platform/*`: tenants table (status, accounts, quality, circuit, last webhook, messages today), tenant detail (suspend, service toggles, account health), events (unrouted, dead letters, DLQ depth, WU usage), audit viewer. Access only for platform admins (route group guard plus API guard).
- Test requirements: a non-admin gets 404 on every route; actions create audit entries; Playwright.
- Demo: the operator suspends a tenant; its campaign stops within one worker loop; the client sees a banner.
- Estimate 2.5 d. Depends on: 19, 21. Track E. Owns: `apps/web/src/app/platform`.

Task 27: Hindi and theme pass
- Objective: Hindi complete for the MVP screens; dark tokens optional.
- Implementation guidance: translate `hi.json` with a native review (owner arranges), length stress tests, font loading, `lang` attribute, number and date formats; dark theme only if time allows.
- Test requirements: key parity CI check; Playwright run in the `hi` locale on key screens; no truncated buttons at 360 px.
- Demo: switch the language on the campaign screen; every string changes and the layout holds.
- Estimate 1.5 d. Depends on: 23, 24, 25, 26. Track E. Owns: `apps/web/messages`, locale files.

Task 28: Cross-tenant leak suite and optional IAM isolation
- Objective: automated proof that tenants cannot reach each other, plus defense in depth.
- Implementation guidance: `packages/testing/src/tenantLeak/*` implementing 9.4 (matrix over exported service functions and routes), the static checks and the deletion registry test; optional `apps/api/src/tenantCreds.ts` that assumes a per-tenant role with a session tag, and `infra/lib/abac-stack.ts` with the `dynamodb:LeadingKeys` policy behind a feature flag; validate the policy text with Access Analyzer.
- Test requirements: the suite itself, run in CI on every commit; a deliberately broken repository method (test-only) makes the suite fail.
- Demo: `pnpm test:leak` prints the matrix size (functions and routes) and passes; a planted bug is caught.
- Estimate 3 d. Depends on: 19. Track Q. Owns: `packages/testing/src/tenantLeak`, `apps/api/src/tenantCreds.ts`, `infra/lib/abac-stack.ts`.

Task 29: End-to-end, accessibility and capacity tests
- Objective: confidence across the whole chain.
- Implementation guidance: `e2e/` Playwright projects (desktop, 360 px phone, `hi` locale) driving Next.js, the API, fake Meta and DynamoDB Local from one script; axe on every route; a load script: 10,000-message campaign with a status storm plus a 50,000-message history import, reporting WU/s peaks against 22; measure Amplify compute use of one build and 1,000 proxy requests (U10).
- Test requirements: the suites above; failures print the screenshot and trace; a nightly CI job.
- Demo: `pnpm e2e` runs green; the load report shows peak WU/s under 18 for campaigns.
- Estimate 4 d. Depends on: 20, 22, 23, 24, 25, 26. Track Q. Owns: `e2e/`, `packages/testing/src/load`.

Task 30: Observability and operations
- Objective: know what is happening without paid alarms.
- Implementation guidance: structured logs everywhere, 14-day retention, log level by parameter; a watchdog in maintenance (DLQ depth, WU consumption via `GetMetricData`, token expiry horizon, accounts without a webhook for 24 h, onboarding failures) posting to the operator webhook; runbooks in `docs/runbooks/*` (webhook outage, DLQ drain, throttling, token invalid, circuit stuck, tenant deletion, Meta outage); a health section in platform admin. Skills: `aws-observability`, `aws-security`.
- Test requirements: watchdog unit tests with fake clients; log redaction snapshots; a runbook dry-run checklist.
- Demo: induce a DLQ message and a WU spike locally; the watchdog posts both alerts once.
- Estimate 1.5 d. Depends on: 15. Track D. Owns: `apps/worker/src/watchdog.ts`, `docs/runbooks`.

Task 31: Operator CLI
- Objective: parity with `python -m app.cli`.
- Implementation guidance: `apps/cli`: commands listed in 5.1, `--tenant` required, `--json`, exit codes as in `test_cli.py`; talks to the services directly (local) or to the API (remote profile).
- Test requirements: port `test_cli.py` (12).
- Demo: `pnpm cli preflight --tenant t_demo --json` against fake Meta shows the check rows.
- Estimate 2 d. Depends on: 14, 16. Track D. Owns: `apps/cli`.

Task 32: Amplify deployment pipeline
- Objective: safe, repeatable dashboard deploys that cost no build compute.
- Implementation guidance: `infra/lib/amplify-role-stack.ts` (least-privilege environment role that writes only its own logs, no `PowerUserAccess`), `scripts/deploy-web.ts` (build locally or in CI with `@aws-amplifygen3/adapter-nextjs`, then `aws amplifygen3 deploy --prebuilt -e preview`; production only on typed confirmation), `var set --secret` for the cookie key, proxy secret and API URL, preview environment protected with access control, git-connected deploys disabled to avoid builds; document the removal of the CLI-created roles (needs the owner's yes). Skill: `aws-amplify` references `deployment-ci-cd`, `core-var`, `access-control`, `domains`.
- Test requirements: dry-run mode prints the commands; a role policy assertion test; one deploy to preview, one rollback, and the measurement of compute use for U10.
- Demo: the dashboard served from the Amplify preview URL talks through the proxy to the deployed API.
- Estimate 2 d. Depends on: 21, 22, P0.5. Track E/C. Owns: `infra/lib/amplify-role-stack.ts`, `scripts/deploy-web.ts`.

Task 33: Parity run, documentation and ADRs
- Objective: prove the port is complete and leave a handover.
- Implementation guidance: `docs/parity.csv` and `pnpm parity` (9.6), new `README.md`, `.env.example`, `docs/` (architecture, data model, onboarding, runbooks index, security, cost), ADRs for the TypeScript version, KMS versus SSM, no GSI, queue choice, proxy design.
- Test requirements: `pnpm parity` passes (every Python test mapped or justified); a docs test (env vars listed).
- Demo: the parity report: 619 of 619 mapped, the count of new tests, the list of intentional drops.
- Estimate 2 d. Depends on: Tasks 1 to 32. Track Q. Owns: `docs/`, `README.md`, `.env.example`, `scripts/parity`.

Task 34: Live sandbox verification with Meta test numbers
- Objective: replace assumptions with recorded facts.
- Implementation guidance: with P0.2 done: Embedded Signup for one Cloud API number and one Business app number (own phones); verify U1, U2, U7, U8; capture the `debug_token` response, session info and `account_update` payloads; send a template, record the status chain and the `biz_opaque_callback_data` round trip; run a history sync; confirm the account currency is `INR`; confirm the Business app still works after onboarding; sanitize the payloads into `packages/testing/fixtures/meta`; update the verification log of this plan.
- Test requirements: the new fixtures pass the zod schemas; any schema mismatch becomes a bug fixed with a test.
- Demo: a live message sent from the dashboard to the owner's phone and its delivered and read ticks shown in the report.
- Estimate 4 d plus Meta waiting time. Depends on: 20, 22, 32, P0.2. Track Q/B. Owns: fixtures and verification notes.

Task 35: Internal tenant and pilot go-live
- Objective: the existing business runs on the new platform.
- Implementation guidance: seed the internal tenant and its flow from the Python texts; point the Meta app webhook to the Function URL; enable outbound for a 5-number allowlist, then 250 recipients; first friendly client after App Review (P0.3); operator checklist and rollback (switch the webhook URL back, kill switch on).
- Test requirements: preflight all PASS for the account; a rehearsal of kill switch, circuit open, token revoke and offboarding.
- Demo: a real campaign to 5 consenting numbers; the report matches the Meta WhatsApp Manager counts.
- Estimate 3 d. Depends on: 34. Track D. Owns: seed scripts, rollout checklist.

Task 36: Cutover
- Objective: retire the Python service.
- Implementation guidance: merge `node-saas` into `main`, keep `legacy-python/` for one release cycle, then archive by tag only; update the docs.
- Test requirements: CI green on `main`; no references to the old env names.
- Demo: `main` builds and deploys from a clean clone.
- Estimate 0.5 d. Depends on: 35. Track Q. Owns: root docs and tags.
### 11.1 Dependency and parallel plan

```mermaid
flowchart LR
  T1 --> T2 & T3 & T4 & T5 & T21
  T2 --> T6
  T2 & T4 --> T7
  T3 & T6 --> T8
  T3 & T5 & T7 & T8 --> T9
  T7 & T8 --> T10
  T8 --> T11
  T7 & T10 & T11 --> T12
  T9 & T12 --> T13
  T12 --> T14
  T13 & T14 & T5 --> T15
  T9 & T11 --> T16
  T8 --> T17
  T5 & T17 --> T18
  T10 & T11 & T12 & T13 & T14 & T16 & T17 --> T19
  T6 & T7 & T8 & T9 & T13 --> T20
  T18 & T20 & T21 --> T22
  T19 & T21 --> T23 & T24 & T25 & T26
  T23 & T24 & T25 & T26 --> T27
  T19 --> T28
  T20 & T22 & T23 & T24 & T25 & T26 --> T29
  T15 --> T30
  T14 & T16 --> T31
  T21 & T22 --> T32
  T29 & T30 & T31 & T32 --> T33
  T20 & T22 & T32 --> T34
  T34 --> T35 --> T36
```

| Wave | Tasks that can run at the same time | Tracks |
|---|---|---|
| 0 | 1 | Q |
| 1 | 2, 3, 4, 5, 21 | A, C, B, C, E |
| 2 | 6, 7, 8 (6 needs 2; 7 needs 2 and 4; 8 needs 3 and 6, so 8 starts when 6 is merged) | C, B, A |
| 3 | 9, 10, 11, 17 | D, A, A (two developers), D |
| 4 | 12, 16, 18, 20 | A, A, C/D, B |
| 5 | 13, 14, 22 | A, A, E |
| 6 | 15, 19, 31 | D, D, D |
| 7 | 23, 24, 25, 26, 28, 30, 32 | E (four screens), Q, D, E/C |
| 8 | 27, 29 | E, Q |
| 9 | 33, 34 | Q, B |
| 10 | 35, 36 | D, Q |

**Totals.** Sum of the estimates: **108.5 developer-days** (Tasks 1 to 7 = 18; 8 to 15 = 27.5; 16 = 3.5; 17 to 19 = 10; 20 = 6; 21 to 27 = 21.5; 28 to 36 = 22). About **42 working days** on the critical path with four to five parallel tracks (critical path: 1 → 3 → 8 → 9 → 12 → 14 → 15 → 19 → 23 or 24 → 29 → 33 → 34 → 35 → 36), plus Meta review and counsel waiting time. The internal-pilot subset (Tasks 1 to 22 and 32) is about **74 developer-days**.

**File ownership rules so parallel tracks do not collide:** each path in "Owns" has one owning task at a time; `packages/services/src` is split by file prefix (tenancy; templates; contacts, optout, suppression; send and adminActions; status, accountEvents, reporting, alerts; campaigns and budget; inbound and inboundFlow; onboarding and coexistence); `apps/api/src/routes` has one file per task; `infra/lib` has one file per stack (data and messaging: Task 5; compute: Task 9; worker: Task 15; auth: Task 18; abac: Task 28; Amplify role: Task 32); root files belong to Task 1 only, and later root changes go through a small pull request labelled `root`. Two tasks that both need a change in a shared file open a short interface PR first (types only).

---

## 12. Risks and mitigations

| # | Risk | Likelihood / impact | Mitigation |
|---|---|---|---|
| 1 | App Review blocked: privacy policy and domain do not exist yet, so real clients cannot grant permissions | high / high | P0.3 first; keep development on test numbers; try the Amplify URL (U2); App Review needs two videos, which Task 34 can record |
| 2 | Business token expires (60-day configuration) and clients must re-authorise | medium / high | Store `expiresAt`; daily `debug_token`; banner 14 days before; re-connect flow reuses the same account (found by `phone_number_id`); choose the non-expiring option if Meta offers it (U1) |
| 3 | Everything shares one 25 WCU budget | medium / medium | Zero GSIs; batch collapsing; history limiter; capacity-budget tests; hourly watchdog; raising capacity costs about 0.54 USD per WCU-month |
| 4 | Amplify Basic pauses the dashboard mid-month (compute) | medium / low | Prebuilt deploys, tiny proxy, cached static shell; critical work is in Lambda; upgrade to Pro (20 USD) only if needed |
| 5 | Account concurrency limit may be 10 (new-account default) and the existing servers' Lambdas share it | unknown / medium | Use SQS `MaximumConcurrency` (min 2) rather than reserved concurrency; keep total concurrent executions of our functions under 8; read the limit when the owner allows a Lambda API call (U11) |
| 6 | Deploying as root with PowerUserAccess roles created by Amplify could touch existing servers | medium / very high | 3.1 rules 5 and 6; non-root deployer with a boundary; role-first Amplify; owner approval on every `cdk diff` |
| 7 | India INR deadline (2026-12-31) not re-verified; wrong currency stops delivery from 2027-01-01 | medium / high | Check `currency` on every new Messaging account (Task 20) and in the first live test (Task 34); contact Meta Direct Support early; coexistence accounts cannot be migrated by API (M16) |
| 8 | Account model Phase 2 and 3 change IDs in paths | certain / medium | `paths.ts` is the only place that builds Graph paths; store `waacId`; read the Meta announcements monthly |
| 9 | Coexistence 24 hour window missed (worker down, webhook backlog) | medium / medium | Request both syncs inside the onboarding transaction ordering; reminders at +1 h and +12 h; `needs_reonboarding` state with clear text |
| 10 | History flood overwhelms writes | medium / medium | Dedicated queue with concurrency 2; compressed chunks; per-client 8 WU/s limiter; chunk TTL 30 days |
| 11 | Tenant data leak through a missed filter | low / very high | Single data door, static test, leak matrix in CI, optional IAM LeadingKeys, no shared repository handles |
| 12 | TTL deletes lag by days, so retention promises are late | certain / low | Reads filter on `ttl`; hard delete jobs for legal erasure; terms say "within 30 days" |
| 13 | Meta policy enforcement against a client (spam, low quality) affects the whole portfolio | medium / high | Consent gate, evidence import, per-user limit handling (`131049`/`131066`), quality monitoring, circuit breaker, pacing aware (`135000`) |
| 14 | TypeScript 7 or Next 16.5 toolchain surprises | medium / low | Task 1 smoke test and pin; ADR |
| 15 | No DynamoDB Local on the machine (no Java, no Docker) | certain / low | P0.4 before Task 3; CI has it |
| 16 | Cognito free tier or tiers change | low / low | Isolation behind `apps/api/src/auth`; Cognito pricing page read today (A13) |
| 17 | SQS idle polling uses most of the 1M free requests | low / low | Estimate 520K a month for two queues; merge into one queue if Task 30 measures more |
| 18 | Hindi quality | medium / low | Native review in Task 27; English fallback keys |
| 19 | Legal exposure (DPDP, policy) | medium / high | Counsel before the first paying client; terms put opt-in on clients; retention and deletion built in |
| 20 | Service-message charges (since 2026-10-01) surprise inbound-automation clients | medium / medium | Show the free 1,000 per number per month and the monthly count in the dashboard; document in onboarding |

---

## 13. Open questions (ranked by importance; each has a default I will use unless told otherwise)

1. **ES configuration token expiry.** Which token option does the Facebook Login for Business configuration offer for WhatsApp (non-expiring system user token or 60 days)? *Default:* create the configuration with the non-expiring option if the dashboard allows it, otherwise 60 days and build the re-authorisation reminder (Task 20).
2. **Token vault key.** SSM SecureString (free) now, or a customer managed KMS key (1 USD a month) from day one? *Default:* SSM now, KMS before the first paying client.
3. **Backups.** PITR from day one (about 0.23 USD a month for a table under 1 GB) or only from the first paying client? *Default:* off during the pilot (no real data), on before the first paying client.
4. **Domain and privacy pages.** When will the domain exist, and may App Review use pages on the Amplify default domain meanwhile? *Default:* write the pages as part of the dashboard, host them on the Amplify URL for testing, move to the domain when bought (U2, U3).
5. **Webhook URL.** Lambda Function URL for the pilot (free, long random URL) or API Gateway with a custom domain (cents, adds a service)? *Default:* Function URL; revisit when the domain exists. CloudFront is excluded because its certificate must be in us-east-1.
6. **History sync depth.** Store full 180-day bodies, or contacts plus metadata plus the last 30 days of bodies? *Default:* contacts, per-conversation summary and 30 days of bodies as compressed chunks with a 30-day TTL, configurable per tenant.
7. **Raw payload retention for debugging.** Keep none (DLQ and quarantine only) or 14 days? *Default:* none, because payloads hold names, numbers and message text.
8. **Contact search and sorting.** The free-tier design has no GSI, so the list is in hash order with exact phone search and tag filter. Is that acceptable for the MVP, or is search by name needed (one GSI costing part of the 22/22 budget)? *Default:* accept for the MVP; add `gsi1` when a client needs name search.
9. **AWS environments.** One deployed environment (`pilot`) plus local development, or a second deployed `staging` splitting the 25 units (for example 19/19 and 3/3)? *Default:* one deployed environment and a 3/3 on-demand test table only for rare real-DynamoDB runs.
10. **TypeScript major version.** 7.1.2 (native compiler) or 5.x/6.x if a tool breaks? *Default:* whichever passes the Task 1 smoke test; record in an ADR.
11. **Platform admin access to client content.** None in v1 (default) versus a break-glass read with a reason and audit.
12. **Our own pricing and invoicing (GST) for the SaaS fee.** Not built. *Default:* none in the pilot; add `billing` and plan limits when the first paying client is agreed.

---

## 14. Skills

### 14.1 Skill-to-phase table (skills already available here; I read the `SKILL.md` or reference files of the ones marked *read*)

| Phase / task | Use | Why (what the skill contributes) |
|---|---|---|
| 0, P0.1, Task 5 | `aws-iam` *(listed, not read in full)*, `aws-cdk`, `aws-cloudformation`, `signing-in-to-aws` | non-root deployer, least-privilege policies with Access Analyzer validation, CDK stack structure, no context lookups |
| 0, P0.5, Task 32 | `aws-amplify` *(read: SKILL.md and references `getting-started`, `core-app`, `integration-*`, `core-var`, `domains`, `troubleshooting-runtime`, `deployment-ci-cd`)* | Gen 3 CLI, region behaviour, adapter rules, role-first pattern, prebuilt deploys, 60 s limit, no WebSockets |
| Architecture (3, 4) | `architect-for-startups` (used in the earlier report), `aws-database` *(read: DynamoDB card)*, `aws-serverless` *(read: SKILL.md, `api-gateway`, `event-sources`, `orchestration`, `concurrency`)* | pool tenancy, startup-stage framing, Function URL vs API Gateway, SQS ESM settings, Scheduler for cron |
| Tasks 3, 8 to 16 | `aws-sdk-js-v3-usage` *(description read)*, `aws-database` | DynamoDB document client usage, retries, error handling, single-table rules |
| Task 18 | `aws-auth` *(description read; used in the earlier report)* | Cognito tiers, PKCE, tokens, no client secret in browsers |
| Task 20 and onboarding | none installed for Meta; external suggestion below | Meta docs are the source |
| Tasks 21 to 27 | `frontend-design-deslop` *(read)*, `impeccable` *(read)*, `designing-beautiful-websites` *(read)*, `no-ai-design-slop` *(read)*, `better-typography`, `web-typography`, `bento` (only for the overview layout if it fits), `microinteractions`, `product-designer`, `ux-heuristics-audit` *(read)*, `web-design-guidelines` *(read)*, `core-web-vitals`, `antislop-copywriting` | brief and tokens first, Operate-mode restraint, anti-slop gates, typography, state and feedback design, heuristic audits, Vercel Web Interface Guidelines fetched fresh at review time, performance budgets, plain copy |
| Task 28, 8.x | `aws-security`, `aws-iam`, `architect-for-startups` (multi-tenant isolation reference) | isolation tests, threat model |
| Task 29 | `ux-audit` (live walkthrough with proof of interaction), `ux-heuristics-audit`, `web-design-guidelines` | e2e and audit evidence |
| Task 30 | `aws-observability`, `aws-security` | logs, metrics, watchdog checks without paid alarms |
| Costs (every deploy) | `cost-regression-check`, `aws-billing-and-cost-management` | write a price check into CI for infra changes; keep list prices and free-tier math honest |
| Task 33 | `aws-well-architected-review` (optional, after deploy) | review against the framework |

Skills I did **not** use or recommend: `aws-compute`, `aws-containers` (no servers or containers), `launch-with-aws` (not a vibe-coded migration), the motion and video skills (not needed).

### 14.2 External skills found with `npx skills find` (search only, nothing installed). **Suggestions only.**

Search run 2026-12-23 against skills.sh. Counts are installs as printed by the CLI. Only skills from recognisable sources or with large install counts are listed; I did not read their contents, so quality is **unverified**.

| Need | Skill (install command is `npx skills add <source>`; not run) | Installs | Source | Relevance |
|---|---|---|---|---|
| shadcn/ui usage | `shadcn-ui/ui@shadcn` | 469.8K | the shadcn project | high: component conventions for Task 21 |
| shadcn migration (Radix to Base UI) | `shadcn-ui/ui@migrate-radix-to-base` | 65K | the shadcn project | medium: relevant if the CLI defaults to Base UI (U in 7.3) |
| Accessibility | `addyosmani/web-quality-skills@accessibility` | 84.5K | Addy Osmani | high for Tasks 21 to 29 |
| Frontend UI engineering | `addyosmani/agent-skills@frontend-ui-engineering` | 102.8K | Addy Osmani | medium |
| Tailwind design system | `wshobson/agents@tailwind-design-system` | 80.7K | wshobson | medium: tokens with Tailwind v4 |
| Next.js App Router | `wshobson/agents@nextjs-app-router-patterns` | 36.4K | wshobson | medium |
| DynamoDB (official AWS) | `aws/agent-toolkit-for-aws@amazon-dynamodb` | 7.2K | AWS | high for Task 3; check it agrees with this plan's provisioned-capacity constraint |
| DynamoDB toolbox patterns | `giuseppe-trisciuoglio/developer-kit@dynamodb-toolbox-patterns` | 4K | individual author | low (the plan uses a thin own layer) |
| Lambda TypeScript | `giuseppe-trisciuoglio/developer-kit@aws-lambda-typescript-integration` | 4K | individual author | low to medium |
| Zod | `pproenca/dot-skills@zod` | 10.1K | individual author | medium |
| React Hook Form | `pproenca/dot-skills@react-hook-form` | 5.8K | individual author | medium |
| Next.js best practices | `sickn33/agentic-awesome-skills@nextjs-best-practices` | 7.7K | community collection | low to medium |
| WhatsApp Cloud API | `bellopushon/whatsapp-cloud-api@whatsapp-cloud-api` | 870 | individual author | low: under 1K installs, treat with suspicion; Meta docs outrank it |
| Multi-tenant SaaS | `magnus919/agent-skills@multi-tenant-saas-architecture` | 273 | individual author | low: under 1K installs |
| Node backend | `bobmatnyc/claude-mpm-skills@nodejs-backend-typescript` | 745 | individual author | low |
| UI/UX dashboard | `github/awesome-copilot@penpot-uiux-design` | 13.1K | GitHub | low (Penpot-specific) |

The searches for "data table" and "dashboard ui ux" returned nothing relevant from a trusted source. Review each skill's contents before installing; the `find-skills` guidance asks for 1K or more installs and a reputable source.

---

## 15. What was not checked (final list)

Everything in 2.3, plus: the contents of the external skills; the INR rate values; whether any existing AWS resource (Lambda concurrency, DynamoDB tables in other Regions, a prior CDK bootstrap, Budgets) exists, because the safety rules forbid reading them; Docker and Java availability beyond this machine; and the behaviour of Meta's live Embedded Signup with a real client. No code was written and no AWS resource was created or changed.