# Customer visit confirmation by email

Customer date/time confirmation is shared by Backoffice and Crew through the same backend and application database. Assigning actual participants to a booked visit queues a confirmation email. Booking alone does not send one. The customer must open the link and explicitly confirm; opening a link or an email preview does not confirm the visit.

The message contains the Picking reference, destination, appointment interval in `Europe/Rome`, and the names of each assigned team and its actual visit participants. Participant first and last names are used when available; legacy records fall back to the stored participant name. The ordinary team roster is not substituted for the visit assignment. The email identifies the team composition as a snapshot at sending time because staffing can subsequently change.

Crew's existing Start visit rules remain authoritative on the server. Email confirmation satisfies the same customer-confirmation requirement as the manual Backoffice fallback. Other checks, including assignment, work scope and route restrictions, still apply. History records email confirmation separately from an operator's manual confirmation.

## Primary transport: Gmail API

On 20 November 2026, Komil selected Gmail API as the working transport and requested Mailpit removal. The backend now uses the previously authorized send-only OAuth connection. The exact recipient allowlist contains only the approved pilot mailbox; development-copy customer addresses are not real recipients and are never silently replaced with a test address. Follow [the Gmail OAuth runbook](gmail-oauth.md) for private settings, authorization and verification.

Keep the existing confirmation signing secret in the private Gmail settings so links issued before the switch remain valid. Keep settings and credentials out of Git, logs and Notion.

Start the existing customer-development stand without reseeding, reimporting or resetting its volumes:

```powershell
./scripts/docker-odoo-start.ps1 `
  -ProjectName delivery-odoo-customerdev `
  -GeocodingSettingsFile .local/maps/geoapify.json `
  -RoadRouting `
  -VisitEmailSettingsFile .local/email/gmail-docker-settings.json `
  -GmailClientFile .local/email/gmail-oauth-client.json `
  -GmailTokenFile .local/email/gmail-token.json
```

Use `-ValidateOnly` to check configuration and ownership without starting services. Preserve these arguments on subsequent starts so Gmail, the geocoder and the prepared local road graph remain connected. Frontend processes still run separately: Backoffice on 3030, Crew on 3032, both using API 3031. The public page is `/confirm-visit` on the configured Backoffice origin.

For direct Compose operations, include the existing base, geocoding and road overrides together with `docker/gmail-api.compose.yaml`. Set `GMAIL_SETTINGS_PATH`, `GMAIL_CLIENT_PATH` and `GMAIL_TOKEN_PATH` to absolute private file paths. The backend reads its settings through `VISIT_EMAIL_SETTINGS_FILE`. Mailpit is no longer a service or dependency of the working stand; its retired mailbox is archived privately.

## Delivery, retries and changed appointments

The invitation queue is stored transactionally in PostgreSQL with the visit update. Email sending runs outside that transaction. Failed sends use bounded retries and a stable message ID. A provider acknowledgement can be lost, so at-least-once delivery can produce the same message again; it does not create a second confirmation or a second visit.

Links expire after at most 72 hours and never after the visit ends. A change to customer, destination or appointment interval invalidates the earlier invitation. Cancellation or loss of actual assignments also prevents confirmation. Resending requires an authenticated operator, uses optimistic versioning and invalidates the previous invitation. Ordinary task updates and staffing changes do not repeatedly ask the customer to approve the same appointment window.

Tokens are opaque capabilities carried in the URL fragment and submitted only to the public confirmation API. They are not stored as plaintext in PostgreSQL, returned by staff APIs or logged. Public responses expose only the Picking reference and appointment interval. The normal origin, input-validation and authorization boundaries remain in place.

## Later real email delivery

Gmail API is active for approved pilot recipients. External customers still require verified recipient addresses and a reachable HTTPS confirmation page; a `127.0.0.1` link works only on this computer. Adding recipients is a separate deliberate configuration change.

Authenticated SMTP remains an alternative using `mode: "smtp"` and verified TLS, but is not selected in the working stand. Optional SMTP credentials belong in the private settings under `smtp.auth`. Its Compose overlay contains no Mailpit service.

## Local verification · 19 November 2026

The additive email migration was applied to `delivery-odoo-customerdev` after a private application backup. Immediately before and after migration, the checksums of all 790 deliveries and the existing in-progress shared route matched. Odoo was not written to. A separate application-owned demo team was created through the normal operator API: Marco Romano and Giulia Russo, using the existing imported Picking `MCT/OUT/00948` for a new booked visit on 20 November, 09:00–10:00 Rome time. The source customer and address remain synthetic development-copy values.

Chrome verified normal Backoffice crew assignment, exactly one captured Mailpit email, the team name and both full names in the HTML email, a non-mutating customer preview, explicit confirmation and the email-specific History entry. Crew showed Start visit disabled before confirmation and enabled afterward through its background data refresh, without a page reload. A normal authenticated HTTP Start request before confirmation returned `409 CUSTOMER_CONFIRMATION_REQUIRED`. The demo visit was left booked, ready for manual testing; it was not started or completed.

Backend typecheck, typed lint and production build passed. The dedicated real-PostgreSQL email suite passed 7/7, including two teams, an actual participant subset, full names differing from preferred names, repeated confirmation, changed details, expiry, retry and revoked links. Domain/OpenAPI regressions passed 55/55. The broader backend run on this customer-development configuration passed 375/383: eight checks require the separate mock-source/full integration fixture configuration, its owner secret or a seeded public test schema. Their source-protection guards correctly rejected the external Odoo configuration; this run is not a full-suite success.

Backoffice passed typecheck, typed lint, build and 323 tests. Crew passed typecheck, typed lint, build and 68 tests; the final four-language waiting-hint update also passed ten focused tests. Runtime manifests, screenshots, detailed test output and the demo account are in ignored local directories. Preserve the private token secret with recovery material. Once email confirmations have been recorded, prefer a reviewed forward fix over downgrading to an older application version that cannot read the new confirmation provenance.
