# PRO edition — WhatsApp Offer Broadcast (spec)

Branch: `pro/whatsapp-broadcast` (from `phase5-fixes` @ 341d35d). The free edition stays on `phase5-fixes` and must not change.
Follow `erp-audit/_FIX-RULES.md` (worktree + node_modules junction, throwaway DBs, LF endings, commit rules).

## Goal (shop-owner view)
The owner opens **Send Offer**, picks the photo of the new collection from the PC, types a short message, chooses which customers get it (all who agreed / an area / birthdays or anniversaries this month / hand-picked), presses **Send**, and watches a simple progress list ("Sent 42 of 60 · 3 failed — Retry failed"). No keys, links or technical words on this screen.

## Provider decision: Meta WhatsApp Cloud API (direct)
- Only provider route found that lets a desktop app **upload the photo from the PC** (`POST /{phone-number-id}/media`, returns a media id). Indian BSPs (AiSensy, Interakt) need a public image URL, which an offline shop PC doesn't have.
- No BSP monthly fee; Meta charges per delivered marketing message (third-party sources put India at about ₹0.86 in 2026 — verify on Meta's rate card before quoting a price).
- One-time setup is done by the vendor, not the owner (Meta Business account, a dedicated number, one approved MARKETING template with an IMAGE header).

## One-time vendor setup (Settings → "WhatsApp Offers (Pro)", owner only)
Fields: **Phone number ID**, **Access token** (permanent system-user token; stored encrypted with Electron `safeStorage` exactly like `electron/gdrive.cjs` stores Drive credentials — never in plain text, never returned to the renderer after save; show "saved ✓" + a Replace button), **Template name**, **Template language code** (default `en`), **Graph API version** (default `v21.0`, editable, with a note to keep it current). Button **Send test to my number** (asks for one mobile) — sends the template with a sample photo/text and shows success or the plain-English reason.

## Template contract (documented for the vendor in the Settings panel help text)
MARKETING template, header = IMAGE, body with exactly 2 variables, e.g. `Namaste {{1}}, {{2}} — <Shop name>`. `{{1}}` = customer's first name (fallback "ji"), `{{2}}` = the owner's message. Before sending, normalise the owner's text for Meta's variable rules: replace newlines/tabs with " · ", collapse 4+ spaces, trim, max 900 characters (show a counter).

## Consent
Additive column `party.whatsapp_offers INTEGER NOT NULL DEFAULT 0` (db.cjs addCol). Only customers with it set and a valid WhatsApp/mobile number are sendable. Customers screen gets an "OK to send offers on WhatsApp" tick; the Send Offer screen can also tick/untick selected customers (with a clear confirmation "Only tick customers who have agreed to receive offers"). Anyone who replies STOP is unticked by the owner (no webhook in this version — say so in help text).

## Data
Additive tables: `wa_broadcast(id, created_at, actor, message, image_name, template, lang, total, sent, failed, status)` and `wa_broadcast_recipient(id, broadcast_id, party_id, phone, status 'PENDING'|'SENT'|'FAILED', wa_message_id, error, sent_at)`. Image file copied into `<userData>/broadcasts/<id>/` so a retry can re-upload.

## Sending (main process, `electron/wa-broadcast.cjs`)
- Inject the HTTP client (default global `fetch`) so tests never touch the network.
- Upload the image once → media id. Then send sequentially (≈ 1 message/second, configurable constant), POST `/{phone-number-id}/messages` with `{messaging_product:'whatsapp', to:<E.164 without +>, type:'template', template:{name, language:{code}, components:[{type:'header', parameters:[{type:'image', image:{id}}]}, {type:'body', parameters:[{type:'text', text:name},{type:'text', text:message}]}]}}`.
- Record each recipient's result. Stop the whole run on auth/permission errors (401/403, OAuth error codes) with a plain message ("WhatsApp setup needs attention — call your vendor"); per-recipient errors (invalid number, not on WhatsApp, rate limit) mark that row FAILED and continue; honour 429 with a back-off.
- Never send twice to the same recipient of one broadcast; "Retry failed" only resends FAILED rows; closing the app mid-run leaves PENDING rows that "Continue" resumes.
- Internet required; offline → clear message, nothing marked failed.
- Reuse the existing phone normaliser (`phoneE164` in electron/main.cjs — move it to a shared helper if needed, no behaviour change for the free edition paths).

## IPC + permissions
Channels `waBroadcast:settings|saveSettings|test|preview|start|status|retryFailed|resume|list` (owner/manager for start/retry/resume/list/preview; owner only for settings/saveSettings/test). Add to CHANNEL_PERMISSION, preload, `src/global.d.ts`. Staff never see the screen.

## UI
New nav item "Send Offer" (owner/manager) + page `src/pages/SendOffer.tsx`: photo picker with preview, message box with counter, audience filter (All who agreed / Area / Birthday this month / Anniversary this month / Pick), live count "60 customers will get this", Send (confirm dialog shows count and approximate cost "about ₹0.86 each, charged by WhatsApp" — label as approximate), progress list, Retry failed, history of past broadcasts. Settings panel as above. Plain shopkeeper English.

## Edition marking
`package.json` `productName` stays; add `"edition": "pro"` field and show "Pro" next to the app name in the sidebar. (Free branch unchanged.)

## Tests (`test/pro-wa-broadcast.cjs`, fake HTTP client, throwaway DB)
Consent filter; audience filters; message normalisation; media uploaded once; exact request bodies; 1/sec pacing via injectable clock/sleep; per-recipient failure continues; 401 stops the run; 429 back-off; no duplicate send on resume/retry; token stored encrypted and never returned; staff denied on every channel; owner-only settings. Plus rerun: p5-perms, mobile, e2e, auth, tsc, scratch vite build.

## Non-goals
Webhooks / delivery receipts / STOP auto-handling, two-way chat, scheduling, multiple templates, video/PDF, BSP adapters.

## IPC contract (fixed — backend and UI build against this)
- `waBroadcast:settings()` → `{ configured: boolean, phoneNumberId: string, templateName: string, lang: string, apiVersion: string, tokenSaved: boolean }` (never the token)
- `waBroadcast:saveSettings({ phoneNumberId, templateName, lang, apiVersion, token? })` → same shape as settings(); `token` omitted = keep the saved one
- `waBroadcast:test({ mobile, imagePath, message })` → `{ ok: true } | throws Error(plain English)`
- `waBroadcast:preview({ audience: 'ALL'|'AREA'|'BIRTHDAY_MONTH'|'ANNIV_MONTH'|'PICK', area?, partyIds? })` → `{ count, customers: [{ id, name, phone }] , skippedNoConsent, skippedNoPhone }`
- `waBroadcast:setConsent({ partyIds, value: 0|1 })` → `{ updated }`
- `waBroadcast:start({ imagePath, message, audience, area?, partyIds? })` → `{ broadcastId }` (sending continues in the background in the main process)
- `waBroadcast:status({ broadcastId })` → `{ id, status: 'SENDING'|'DONE'|'STOPPED'|'PAUSED', total, sent, failed, pending, error?, recipients: [{ name, phone, status, error }] }`
- `waBroadcast:retryFailed({ broadcastId })` / `waBroadcast:resume({ broadcastId })` → `{ broadcastId }`
- `waBroadcast:list()` → `[{ id, created_at, message, image_name, total, sent, failed, status }]`
- `waBroadcast:pickImage()` → `{ path, name, dataUrl } | null` (native file dialog, jpg/png ≤ 5 MB; dataUrl for preview)
- `edition` for the UI: `window.api.app.info()` gains `edition: 'pro' | 'free'`.

## Contract v2 (after Sol review — supersedes conflicting parts above)
- `waBroadcast:ready()` → `{ configured: boolean }` — owner + manager. `waBroadcast:settings/saveSettings/test` are OWNER ONLY again.
- `waBroadcast:preview(...)` → `{ count, customers: [{ id, name, phone /* canonical +E.164 shown to the user */ }], skippedNoConsent, skippedNoPhone, skippedDuplicate }` — deduplicated by canonical destination.
- `waBroadcast:start({ imagePath, message, partyIds /* EXACTLY the confirmed preview list */, clientKey /* one per confirmed offer */ })` → `{ broadcastId }`. Same clientKey → same broadcast (idempotent). The backend re-validates each id but never adds customers that were not confirmed.
- Recipient statuses: `PENDING` (not attempted) · `SENDING` (claimed, in flight) · `ACCEPTED` (Meta returned a wamid) · `FAILED` (confirmed rejection) · `UNKNOWN` (may have been sent — excluded from Continue and Retry) · `SKIPPED` (consent withdrawn / number changed / no longer a customer at send time; `error` holds the reason).
- `waBroadcast:status` recipients: `{ name, phone, status, error, next }` where `next` is a plain-English next step.
- `waBroadcast:resendUnknown({ broadcastId, recipientIds })` → owner/manager, explicit manual resend after the owner checked WhatsApp.
- `app:edition()` → `{ edition: 'pro' | 'free' }` — allowed BEFORE sign-in / before the default-password change (no data).

## Sending route (Dec 2026)
Offers are sent through Meta's **Marketing Messages API** (`POST /{phone-number-id}/marketing_messages`, same body and response as `/messages`). Meta ends marketing templates on the plain Cloud API route on **13 Oct 2027** (sends will error). Vendor setup gains one step: complete Marketing Messages API onboarding for the business in Meta Business Manager. Errors 131062/131063 stop the run with the setup message. Default Graph API version v27.0 (Meta announcement 4 Nov 2026).

## Contract v3 (after Sol re-review 2 — supersedes conflicting parts above)
- `waBroadcast:start({ imagePath, message, recipients: [{ id, phone }] /* the exact confirmed preview rows, phone = canonical +E.164 shown */, clientKey })` → `{ broadcastId }`. A recipient whose current canonical number differs from the confirmed `phone`, or who lost permission, is queued as SKIPPED with the reason. Same clientKey → the SAME broadcast (the UI retries start with the same key after a lost/failed IPC response; no new key until the owner starts a different offer).
- New statuses: `ARCHIVED` broadcast status = history only (restored from a backup, or a legacy queue that could not be reconciled); no Continue/Retry/Resend. Recipient status `OPTED_OUT` = Meta reported a marketing opt-out (131050); never retried, consent turned off.
- `waBroadcast:status` totals add `unknown` and `skipped`.
- `waBroadcast:test` returns `{ ok: true, messageId }` only for a real `wamid.` id; sends with `product_policy: "STRICT"` like broadcasts.
- `app:edition` is also shown on the Login screen (sign-in and first-run password change).
