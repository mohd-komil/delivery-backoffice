# Calendar workspace

The calendar keeps Month (default), Week and Day periods, with Calendar, Agenda and Resources displays. It uses the shared backend on port 3031; the frontend runs with `npm run dev:shared` on port 3030.

## Open a day or visit

Selecting a Month date or its More action opens Day view with all appointments for that date that match the current filters. Agenda and the appointments table use the shared ten-row pagination.

Selecting an event, an Agenda row or an appointment in the table opens Delivery Details directly. Booked appointments open in Visits & tasks. Started and recorded appointments open in History. Both focus the exact appointment, including when the Picking has several visits. Participant calendars use the same exact-visit navigation.

The calendar remains mounted while the drawer is open. Closing it preserves the calendar period, filters, pagination, and scroll, and returns keyboard focus to the opening control. Refresh retains mounted content, and a failed refresh can be retried from the calendar status row.

## Remembered context

Validated version-one local preferences are scoped to the authenticated operator and this browser/device: date, period, display, filters, last selected appointment, Agenda page and calendar grid scroll. Corrupted, oversized, foreign-user or unavailable storage falls back to defaults. Only UI preferences and identities are stored; fetched deliveries, participant profiles, documents and credentials are excluded.

Reset calendar view returns to today's Month, clears filters and selection, and resets grid scroll. This is current-context restoration, not a library of named saved views or cross-device synchronization.

The workspace uses the application's four translations. Browser machine translation is disabled within the Calendar subtree so that external DOM rewriting cannot leave dynamic counters or appointment labels stale.

## People and vehicle occupancy

Resources reads the authenticated `/calendar/resources` HTTP API. People and Vehicles have their own search, bookings filter and ten-row server pagination. Visit geography/customer filters remain saved for Calendar and Agenda; Resources has a separate filter scope. Resource preferences share the existing validated, operator-specific calendar context. Returning from the original visit or route retains the mounted resource view and unsent search text; a reload restores submitted filters.

Day shows precise intervals on an elapsed-time axis, Week shows compact event cards, and Month shows daily summaries with full day details on selection. Rome midnights determine the bounds, including 23/25-hour daylight-saving days. Resource labels stay visible during horizontal scrolling. An inactive or unavailable vehicle is marked separately from its bookings. A blank lane or missing shift never proves availability.

Recorded shifts, breaks and absences come from Planning references. Availability notes, source references and personal contact details are not included in the occupancy response. Visits use the people saved on each appointment; later changes to a regular crew roster do not move historical work to other people. Selecting a visit opens the exact appointment in Delivery Details. Selecting a route opens its existing workflow.

A published route reserves its planned departure-to-return interval and turnaround buffer. Once departed, its people and vehicle remain reserved until actual return is recorded, including when the last stop has finished or the estimate is overdue. Such a hold has an unknown end and is labelled accordingly. An actual return closes it at the recorded return plus buffer. Route child visits remain visible for context; their time is not added to the same reservation twice. Overlapping intervals are combined in the display's reserved-time summary, which is not a feasibility decision or actual working-time report.

The resource view is read-only. Routes and the existing scheduling rules remain authoritative for conflicts, confirmation, release and changes. It does not create visits, edit shifts or reschedule work.

## Verification scope

Relevant regressions live in `test/calendar-*.test.ts`, `test/participant-calendar.test.ts` and `test/refresh.test.ts`. They cover Rome/DST boundaries, exact appointment and order-line identity, retained Refresh content, stale request cancellation, pagination, operator-isolated context restoration, and focus when opening and closing the delivery drawer. Production builds should use a separate local copy while `next dev` is running, as required by the project's type-generation script.

Local verification on 2026-11-23 passed: 52 relevant Calendar/participant/Refresh/i18n tests, full typed lint, strict TypeScript and the complete current-source production build. Chrome checks used the shared backend and existing demo records: Month day inspection, the two different MTO/OUT/00893 visit scopes, exact History focus, booked visit resources, Agenda, retained Refresh disclosure and reload context, repeated source-dialog button/Escape cycles, and light/dark layouts including a 768px tablet viewport. No operational records or database schema were changed. Physical-device acceptance remains outside this check.

Resource implementation verification on 2026-11-25 passed: 66 combined frontend Calendar/participant/Refresh/i18n regressions and 13 final resource regressions after the focus/anchor refinements, full typed lint, strict TypeScript and a complete current-source production build in an isolated copy. The backend passed 15 isolated PostgreSQL regressions, strict TypeScript, typed lint and its build. API reads on the shared database checked three people and one vehicle on November 18 and November 25, including an existing overdue departed route with no actual return, saved visit identities, route-child deduplication, shifts/breaks and no-store headers.

The shared Docker backend on port 3031 runs image `delivery-odoo-customerdev-backend:resource-calendar-20261125`; the existing database, migrations, deliveries and route were preserved. Twelve clearly labelled DEMO calendar entries (six shifts and six breaks) were added through the normal authenticated API, with duplicate-safe reruns. They are teaching data, not confirmed company working hours. Backoffice and Crew continue with shared `next dev` servers on ports 3030 and 3032.

Native Chrome was opened to the shared Calendar, but Computer Use was stopped with physical Escape before the new Resources view was inspected. Visual/theme/tablet acceptance of this extension is therefore pending; the November 23 browser evidence covers only phase 1. No physical-device acceptance was performed.

Quick booking/rescheduling proposals, automatic suitable-slot suggestions and broader operational attention filters remain subsequent work. Existing Routes and Planning references keep authority over availability and resource release.
