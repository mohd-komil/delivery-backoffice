# HTTPS for Crew and customer confirmation

Use an isolated application database, synthetic Odoo data, and a local mail transport for acceptance testing. The HTML page and its API can share a public HTTPS origin while the API itself listens only on the private interface.

| Exposure | Configuration |
| --- | --- |
| Crew | Set `CREW_FRONTEND_ORIGIN` in Nest to the exact external HTTPS origin, including any non-default port. Serve Crew through that origin and set its server-side `CREW_API_ORIGIN` to the existing private API address. Forward the browser's Origin header intact. |
| Customer confirmation | Set `publicUrl` in the private visit email settings to the exact external HTTPS origin. Build the Backoffice frontend for this host with `NEXT_PUBLIC_API_URL=<confirmation-origin>/api`. Serve `/confirm-visit` and its Next.js assets. Forward only the confirmation `preview` and `confirm` API POSTs. |
| Backoffice staff | Keep the staff frontend and API on their existing configured origins. The customer confirmation origin has access only to the public token endpoints. |

Terminate TLS at the ingress with a certificate trusted on the devices used in the pilot. Forward the external host and HTTPS scheme to Next.js. The Crew cookie is issued with `Secure`, `HttpOnly`, and `SameSite=Strict` when its configured origin uses HTTPS. The development HTTP LAN origin is incompatible with HTTPS Crew.

Use separate Crew and customer hostnames for a shared environment. During loopback testing with two ports on the same hostname, use a fresh browser profile so the Crew cookie does not overlap with an existing development session.

Verify that opening a synthetic customer invitation shows the appointment with no change to its status. Confirm it in the browser, then check History for the email confirmation and verify that **Start visit** becomes available for the assigned participant. Check the Crew cookie attributes and verify that the customer host cannot reach staff endpoints.
