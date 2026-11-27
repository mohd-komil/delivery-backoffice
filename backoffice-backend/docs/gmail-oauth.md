# Gmail API OAuth pilot

Gmail API is the primary transport for the working customer-development stand as of 20 November 2026, following Komil's explicit choice. It preserves the existing visit-confirmation queue, confirmation links, team/member snapshots, expiry, idempotent acceptance and History. Mailpit has been retired from the working configuration and its container removed. Authenticated external SMTP remains an alternative transport. No Odoo write or new database migration is required.

The first pilot authorizes one named Google sender and sends one explicit connection-test message to an approved address. It does not switch all synthetic customer recipients to real delivery. Gmail mode requires a nonempty exact recipient allowlist; it rejects other recipients before contacting Google and never rewrites a customer address into the test address.

## Google setup

1. Create or select a project in [Google Cloud Console](https://console.cloud.google.com/).
2. Open **APIs & Services → Library**, find **Gmail API**, and enable it.
3. In **Google Auth Platform → Branding**, enter an application name and support/developer contact email.
4. In **Audience**, use **External / Testing** for a personal Gmail account and add the intended sender under **Test users**. **Internal** is appropriate only for users of the same eligible Workspace organization.
5. In **Data Access**, request only `https://www.googleapis.com/auth/gmail.send`. Do not add inbox-reading, mailbox-management or deletion permissions.
6. In **Clients**, create a **Desktop app** OAuth client and download its JSON. This local installed-app flow uses a loopback redirect; no manually registered web redirect URI is needed.
7. Save the downloaded JSON as `.local/email/gmail-oauth-client.json` in this backend project. Keep that directory private to the current OS account. Never commit the JSON or put its contents into chat, Notion, screenshots or logs.

For external projects in Testing, refresh tokens for Gmail permissions expire after seven days under Google's testing policy. This configuration is for a controlled pilot; arrange the appropriate publishing/verification or internal Workspace configuration before relying on unattended customer delivery. See [Google's native application flow](https://developers.google.com/identity/protocols/oauth2/native-app), [token expiration](https://developers.google.com/identity/protocols/oauth2#expiration) and [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes).

## Authorize the sender locally

From `backoffice-backend`, run:

```powershell
npm run gmail:connect -- `
  --credentials .local/email/gmail-oauth-client.json `
  --sender YOUR_GOOGLE_EMAIL `
  --token .local/email/gmail-token.json
```

Open the printed Google authorization URL in the normal browser. Choose the exact configured sender account and grant the requested send permission yourself. The callback listens only on `127.0.0.1:4387` for up to ten minutes, with random state and PKCE. The CLI saves the refresh token in the existing private directory and closes its callback server. It never requests your Google password. A normal connection will not overwrite an existing token; use `--replace` only when intentionally reconnecting.

The token file's sender is the configured identity, not a profile lookup. The only scope is `gmail.send`; the application does not read Gmail profile or inbox data to identify the account. Selecting the correct account and checking the sender of the received test message are part of this pilot.

## Send one diagnostic message

Create an ignored private settings file `.local/email/gmail-host-settings.json`:

```json
{
  "mode": "gmail_api",
  "publicUrl": "http://127.0.0.1:3030",
  "from": "YOUR_GOOGLE_EMAIL",
  "tokenSecret": "PRESERVE_THE_EXISTING_64_HEX_CONFIRMATION_SECRET",
  "gmail": {
    "credentialsFile": "ABSOLUTE_PATH_TO_PRIVATE_CLIENT_JSON",
    "tokenFile": "ABSOLUTE_PATH_TO_PRIVATE_TOKEN_JSON",
    "allowedRecipients": ["YOUR_APPROVED_TEST_EMAIL"]
  }
}
```

Use the existing confirmation secret privately when switching a live visit transport, so previously issued confirmation links are not invalidated. The diagnostic message itself contains no visit-confirmation link and changes no visit or customer record.

```powershell
npm run gmail:test -- `
  --settings .local/email/gmail-host-settings.json `
  --to YOUR_APPROVED_TEST_EMAIL
```

The command makes one explicit send attempt, with a single renewed-token retry only for a Google `401`. It reports Google's acceptance separately from mailbox receipt. Check that the recipient receives **MOHD Delivery - Gmail connection test** and that its sender is correct. A lost network response can leave acceptance uncertain; do not automatically repeat the command and claim exactly-once email delivery.

## Working Docker application transport

Keep the current base, geocoding and road-routing overrides, and add `docker/gmail-api.compose.yaml` last. Omit the old mailbox override. Provide absolute local paths in `GMAIL_SETTINGS_PATH`, `GMAIL_CLIENT_PATH`, and `GMAIL_TOKEN_PATH`. The first points to a private Docker-specific settings file whose Gmail paths are `/run/secrets/gmail_oauth_client.json` and `/run/secrets/gmail_token.json`. These files are mounted read-only; short-lived access tokens refresh in memory. No credential is copied into an image or database.

The startup helper chooses the Gmail overlay from the settings file's `mode: "gmail_api"`. Use the existing private Docker settings and OAuth files:

```powershell
./scripts/docker-odoo-start.ps1 `
  -ProjectName delivery-odoo-customerdev `
  -GeocodingSettingsFile .local/maps/geoapify.json `
  -RoadRouting `
  -VisitEmailSettingsFile .local/email/gmail-docker-settings.json `
  -GmailClientFile .local/email/gmail-oauth-client.json `
  -GmailTokenFile .local/email/gmail-token.json
```

Add `-ValidateOnly` to check the Compose configuration, private paths and resource ownership without building or starting services. The OAuth file arguments can be omitted when both files use their default names beside the Gmail settings. The helper rejects the retired `local` Mailpit configuration. For an external SMTP configuration, use `mode: "smtp"`; `docker/visit-email.compose.yaml` now defines only backend settings and starts no mailbox service.

Validate with `docker compose ... config --quiet` before recreating only the backend. Keep `allowedRecipients` explicit. Existing teaching addresses are not real customer recipients. Real customers also need a reachable HTTPS confirmation page and correctly configured API access; the local `127.0.0.1` link opens only on this computer. The optional overlay is not activated by the diagnostic command.

## Verification boundaries

Transport tests use synthetic private files and stubbed Google responses. OAuth tests use an owned loopback server and a fake code exchanger. They verify headers/MIME, refresh and send failures, recipient restrictions, PKCE/state, expiry/replay and file-preservation behavior without sending real email. A real authorized Google connection and received message must be recorded separately; passing these tests is not proof of live Gmail delivery.

On 19 November 2026, backend typecheck, full typed lint and build passed. Thirteen Gmail transport/OAuth tests passed offline. A Docker tools run using the existing isolated PostgreSQL test database passed 73 tests covering these additions, the existing visit-confirmation persistence/guards and domain/work-scope rules. The backend image was updated while retaining Mailpit as the selected transport. Read-only checks matched all 790 delivery snapshots, the existing in-progress route and its runtime, and the saved confirmation invitation before and after rollout. No migration, import or seed was run.

The user subsequently supplied the downloaded Desktop OAuth JSON. It was validated and copied to the private configured path. Initial `403 access_denied` and Cloud Console MFA prerequisites were resolved: two-step verification works, and the exact sender is saved under Audience → Test users. The user completed Google's test-app warning and send-only consent. The CLI successfully saved the refresh token privately; client and token files are excluded from Git.

On 19 November at 16:33 Europe/Rome, the explicit diagnostic command made one successful Gmail API send to the approved sender's own mailbox. Chrome verified the exact **MOHD Delivery - Gmail connection test** message in Gmail **Inbox**, from and to the intended account. This establishes both Google's acceptance and actual mailbox receipt. The private verification directory contains the receipt screenshot and bounded operational evidence. No diagnostic retry was needed, and this message created, started or confirmed no visit.

At the 19 November checkpoint, the working backend still selected Mailpit. The explicit switch below supersedes that transport selection. Complete the verified-recipient/public-HTTPS and Google publishing prerequisites before unattended external customer delivery.

## Gmail selected and Mailpit removed · 20 November 2026

Only the existing backend container was recreated, without a build or dependency recreation, using the base, geocoding, roads and Gmail overlays. The runtime validated `mode: "gmail_api"`; the settings, Desktop client and token are mounted read-only. The previous confirmation signing secret and public origin were preserved. OAuth credentials and token files remain ignored by Git.

One diagnostic message, **MOHD Delivery - Gmail is now the primary transport**, was sent from the running backend at 14:05 Europe/Rome. Gmail accepted it and the connected recipient mailbox returned it with the INBOX label. This verifies actual delivery through the selected Docker configuration; no visit was created, started or confirmed. The existing exact recipient allowlist still contains only the approved pilot mailbox. Synthetic customer recipients are neither enabled nor rewritten.

Mailpit was stopped, its persisted mailbox copied to a private local archive, and its stopped container removed. Its service, dependency, port and network definitions are absent from the current tracked email overlays; port 8025 no longer responds. The archived mail volume remains offline as recovery material. No database/file volume or unrelated container was removed.

Read-only full-row digests matched before and after for all 790 deliveries, the route, eight file records, 1,474 audit events and the saved confirmation invitation. Backend typecheck, full typed lint, build and 13 Gmail/OAuth regressions passed. PowerShell parsing and Gmail Compose validation passed. The backend, database and OSRM remain healthy; Backoffice 3030 and Crew 3032 still share API 3031. The private `.local/email/gmail-switch-20261120` directory records preservation checks and the retired mailbox archive.
