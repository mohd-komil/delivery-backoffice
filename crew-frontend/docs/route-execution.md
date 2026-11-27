# Crew route execution — stages 07–09

11 November 2026. The Crew application now has **My routes** alongside **My visits**. Route screens are Next.js pages with the existing authenticated HTTP proxy, resource refresh behavior, Geist styling and English/Italian/Russian/Uzbek messages. No database connection, extra state library or paid map API was added.

## Crew flow

- `/routes` separates active trips, future published trips and history. An overdue trip in progress remains active. A returned, closed or cancelled route never appears as upcoming just because its planned date is in the future.
- `/routes/:id` shows the current plan version, vehicle/plate, driver, route responsible participant, origin and return destination, approximate schedule and recorded actual events. A changed plan appears in a notice without remounting the entered return note.
- Stops retain their route sequence, customer window meaning, saved unloading entrance and responsible participant. Distinct source lines and orders remain separate even for an identical SKU. **Open visit and work** uses the existing protected visit card, including its exact work, instructions, drawings, checklist, photos and report.
- **We have departed** uses the server's permission and readiness checks. Each visit still needs customer confirmation and the route's next-stop rule. The old visit card links back to its route and explains why Start is unavailable.
- **Start return journey** is distinct from **We have returned**. Actual return can be recorded when the backend permits it even if a report is missing. It requires an explicit physical-return checkbox; the optional note stays intact on Refresh or conflict. Warehouse acceptance remains a dispatcher action, not a Crew checkbox or a side effect of return.
- Amendments, cancellation, resource substitution, dispatcher skips, reconciliation and warehouse receipt remain in Backoffice. Crew sees updated assignment access and state through the live projection; it cannot call these operator endpoints through its proxy.

For uncertain network results, a retry preserves the original request ID, expected route version, exact JSON bytes and actual-return timestamp. The durable outbox now retains definitive conflicts for manual review and reloads current data, preserving entered text; it never rebases the command onto a new plan automatically. Refresh updates data without a page reload; transient failures keep the last read with an error notice, whereas revoked access clears the protected content.

Map buttons are user-initiated external directions links using the saved entrance coordinates when present. They do not make Google API requests from the application. Published ETA remains an estimate; the road geometry and its separate driving estimate are described below.

## Offline execution · 23 November 2026

Crew persists approved versioned route and visit actions in a participant-scoped IndexedDB outbox before attempting the network call. It replays the original JSON bytes, version and request ID after a lost response. Server authorization, receipts, next-stop rules and resource checks still decide whether the action can be accepted. A storage failure is visible and blocks sending a command that was not saved durably.

There is at most one unconfirmed action per route or visit. A queued action does not optimistically change the displayed server status. Wait for its successful synchronization and refreshed state before the next action on that route or visit: an offline departure does not authorize a visit Start, and an offline Start does not authorize a Finish. Issue descriptions/type/product/photo bytes, failed-attempt notes and Finish work/photos/signatures have separate validated device drafts retained for seven days. A matching successful command clears only its saved form revision; later edits remain available.

Synchronization runs when Crew is open and reconnects, returns to the foreground or the user retries. `/auth/me` must confirm the queued participant before each synchronization pass. Expired sessions pause work for reauthentication; another account cannot send those commands. Transient failures use bounded retries/backoff. Conflicts, revoked access and invalid current plans require explicit review instead of automatic version changes. Commands older than seven days stop automatic replay and remain retained for review. Removing a local copy does not cancel a server action that might already have committed.

Production HTTPS enables offline reopening of previously visited visit/route page shells and static assets. Validated assignment snapshots are stored separately in participant-scoped IndexedDB for at most 24 hours and are visibly marked as potentially stale. API/customer responses never enter the service worker's CacheStorage. First login, unvisited pages and current authorization checks need connectivity. On a phone using the current HTTP LAN `next dev` server, an already loaded tab can preserve drafts and queue actions, but full offline reload/PWA behavior requires a production HTTPS build.

Street-map tiles, externally linked documents and external navigation need network access. Italy's full map is not downloaded for offline use. iOS may suspend or close Crew, so foreground synchronization is supported; reliable synchronization while the app is closed is not promised. Reopen Crew when connectivity returns.

An offline tap time is not automatically the recorded work time. Visit Start has no client timestamp and currently records server processing time in `startAssignedVisit`; delayed synchronization therefore produces a later recorded start. The queue's saved-at timestamp does not override it. Physical return explicitly carries `actualReturnedAt` captured on the first tap and preserves that value through retries. Review actual report times after delayed connectivity rather than treating all queued actions as having happened when tapped.

## Published trip map · 18 November 2026

The route screen shows completion progress, the saved estimated return, and an interactive Leaflet 1.9.4 map. Start and return use the published location snapshot. Numbered stops retain their exact appointment identity and published sequence. The next-stop highlight and primary external navigation link follow the server's `nextAppointmentId`; inspecting another pin only opens its details. The remaining stop list and protected visit links stay available below the next-stop card.

Street geometry comes from the backend road result for the current published revision. Crew validates its version, complete ordered leg identities, saved waypoint coordinates and polyline5 geometry, including snapped endpoints. Decoding is bounded to 500,000 encoded characters and 100,000 points. The whole trip is shown, the authoritative next leg is emphasized, and reported legs are subdued. A missing coordinate, stale result, unconfigured service, unreachable road or malformed geometry leaves the saved points with an explicit explanation. No straight-line substitute is drawn.

Distance and estimated driving minutes are labelled with the provider, calculation time and available map-data version. Traffic is not included. Stop ETA continues to show the published plan. The road line includes planned skipped stops and does not claim to be a recorded GPS trace. Google Maps navigation uses a user-initiated universal directions URL, without an SDK or API key.

Coincident locations retain separate accessible buttons at the same coordinate, including start and return. Map controls support pan, pinch, keyboard zoom and an explicit full-route fit. Refresh and point inspection preserve the map instance and viewport; changed route versions, coordinates or road geometry trigger a new fit. The canvas loads only in the browser, and the list remains available when coordinates or map tiles are unavailable.

OSM tiles are requested directly for the visible map with ordinary browser caching, attribution and an explicit cross-origin referrer policy. Tiles are not prefetched or stored by the service worker. Temporary tile errors retain points and expose an explicit retry. Light and dark controls use the existing semantic theme, and movement avoids animation. The four application languages include the map controls, error states and schematic disclosure.

## Contracts and authorization

The frontend validates the consumed part of the backend's `RouteOperationsSchema` in `src/shared/api/route-contracts.ts`. Backend-owned capability flags support presentation; they do not replace server authorization or domain rules. The proxy allows only:

- `GET /api/crew/routes`
- `GET /api/crew/routes/:id`
- `POST /api/crew/routes/:id/depart`
- `POST /api/crew/routes/:id/returning`
- `POST /api/crew/routes/:id/return`

Route commands require JSON and have a bounded 16 KiB body. Only the Crew session cookie is forwarded. Responses are private/no-store; the existing service worker does not save routes, customer details, reports or API responses. Operator routes, arbitrary hosts, unexpected methods and extra path segments are not proxy targets.

## Local verification

Commands from `crew-frontend`:

```powershell
npm run typecheck
npm run lint
npm test
npm run build
```

The initial implementation passed all four checks and **41/41 tests**. New regressions cover exact same-SKU order lines, lifecycle grouping, server capability display, physical return versus warehouse receipt, retry identity/time, four locales and proxy allowlisting/test-origin isolation. Node's existing `module.register()` deprecation notice is emitted by the installed test toolchain; checks were not suppressed.

Stage 07 was checked in Chrome at a 390 × 844 viewport against the isolated PostgreSQL-backed API on port 3011 on 11 November 2026. The assigned route showed two separate stops and the same-SKU order lines with their exact quantities. The confirmed first visit could not start before departure. Recording departure changed the route to On the road and enabled that first Start; the other unconfirmed visit stayed blocked. Starting the first stop exposed the existing report and checklist controls.

Refresh preserved the selected Upcoming tab, an entered route return note and a visit Work summary. A keyboard-triggered refresh preserved scroll at 738.4 px; the measured page width stayed within the 390 px viewport. The three route tabs were adjusted after the mobile review so the count sits below its label on narrow screens.

Stage 09 was also checked in Chrome at 390 × 844 against the same isolated API. A separate collection route had two completed visits and four exact order lines, each with one collected unit, linked synthetic photos and distinct demo customer/responsible drawings. The reports were submitted through the real authorized HTTP workflow using the backend's `scripts/demo-route-lifecycle-report.ts`; no database or authorization bypass was used. In Crew, **Start return journey** changed the route from On the road to Returning. The entered return note survived that change. Refresh kept both the note and the explicit physical-return checkbox. **We have returned** recorded the actual return and showed Returned · review pending with the separate warehouse-receipt explanation. The route moved to History (Active 0, Upcoming 0, History 1); both completed visits remained under Past visits. Refresh retained the selected History tab.

Operator amendment/cancellation, reconciliation and warehouse acceptance are verified separately through Backoffice and the backend acceptance suite. The Crew return check deliberately sent no warehouse receipt, reconciliation or close command.

Static render tests and a narrow Chrome viewport do not prove behavior on a physical phone. Camera input, physical Android/iPhone PWA installation and a field pilot are separate acceptance work.

## Isolated browser stand

For a separate source copy of this frontend (with its own `.next` output), run:

```powershell
$env:BACKOFFICE_TEST = '1'
$env:CREW_API_ORIGIN = 'http://127.0.0.1:3011'
node node_modules/next/dist/bin/next dev --webpack --hostname 127.0.0.1 --port 3012
```

The backend must separately allow the exact Crew origin `http://127.0.0.1:3012` in its test configuration. Without `BACKOFFICE_TEST=1`, the proxy only permits the ordinary loopback backend on port 3001; no arbitrary API host is accepted. Use the newest ignored demo connection manifest for the generated participant account. Do not put credentials into this document.

Starting this frontend does not migrate or enable publication on the shared backend. Ordinary `npm run dev` continues to use port 3002 and the configured backend on 3001.

To resume the accepted demo, restart the backend with its existing isolated test database configuration, port 3011, Backoffice origin 3010 and Crew origin 3012. From `backoffice-backend`, use:

```powershell
$env:BACKOFFICE_TEST = '1'
npx tsx scripts/demo-route-lifecycle.ts --resume
```

`--resume` reads `.local/lifecycle-browser-demo/connection.json` and reopens that exact owned namespace, keeping its accounts, routes, reports and return history. Starting the harness without `--resume` creates a new namespace and replaces the latest manifest; it does not continue the displayed demonstration. Read the latest manifest for credentials instead of copying old passwords into documentation. The collection-report helper `scripts/demo-route-lifecycle-report.ts` is only for preparing a fresh collection fixture before actual return; it uses authenticated HTTP and deliberately leaves warehouse receipt and closure to the separate acceptance flow.

The 11 November mobile return screenshot is in the ignored backend evidence directory as `.local/lifecycle-browser-demo/crew-stage09-return.jpg`. The live Crew tab uses port 3012; the ordinary workspace build retains the normal backend origin on port 3001.
