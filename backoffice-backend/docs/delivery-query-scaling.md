# Complete delivery reads

The delivery list, calendars and Routes/Nearby no longer depend on the first 5,000 delivery aggregates. Source import and dispatcher safety limits are separate explicit errors; this change does not silently raise those limits or alter the source contract.

## Read behaviour

- `DeliveryStore.scan` reads deterministic 250-row keyset batches ordered by `(source_id, id)`. UUID is the tie-breaker when different source instances share a Picking number. The scan has no total-row cutoff.
- A repeatable-read, read-only transaction covers all batches and their geography lookups. Inserts or edits between batches cannot create missing/duplicate rows or make page counts disagree within that response.
- The list keeps the requested ten rows and distinct facet counters, rather than retaining every delivery aggregate. The page validator allows pages beyond 500. Counts, geographic choices and operational filters still use the existing authoritative domain rules.
- Calendar reads filter the requested interval and optional assigned participant in PostgreSQL before decoding aggregates. Their existing overlap/status and public-projection rules remain in effect.
- Routes search considers the complete snapshot. Nearby keeps the nearest 100 matching jobs inside the requested radius; the existing result-size contract stays at 100. An anchor after row 5,000 is looked up directly and is no longer mistaken for unavailable work.
- `DeliveryStore.all` remains for the existing map response, which intentionally returns all map rows. It now scans the complete snapshot. No map UI or missing-coordinate-list redesign is included.

`DeliveryReadOrdering1793702200000` adds only the `delivery_read_order` btree index on `(source_id,id)`. It does not update delivery data. Use the normal reviewed migration process and a current backup before applying it to a retained stand.

## Verification

`test/delivery-list-scan.test.ts` uses a dedicated PostgreSQL test database and a random owned schema. It inserts 6,005 synthetic deliveries and verifies authenticated list page 601, complete counts/facets, exact search and geography filters, shared/personal calendars and Routes/Nearby for the final records. A concurrent connection inserts another row during a scan; the original snapshot remains stable. A second source with the same Picking number checks UUID tie-breaking. Test cleanup affects only that owned schema.

Run with the established isolated test configuration; never point tests at the working application database:

```powershell
npx --no-install tsx --test --test-concurrency=1 test/delivery-list-scan.test.ts test/delivery-planning.test.ts test/participant-calendar.test.ts test/delivery-view-filters.test.ts test/route-nearby.test.ts test/delivery-map.test.ts
npm run typecheck
npm run lint
npm run build
```

Verified on 20 November 2026 against a separate PostgreSQL 18.6 container: the full backend suite passed **458 tests, zero failures/skips**; typecheck, typed lint and build also passed. Synthetic source roles and credentials belonged only to the isolated test runner. The retained application database and source copy were not seeded, migrated or changed by these checks.

## Performance boundary

This is a complete, bounded-working-set read implementation, not a fully materialized SQL read model. Counts and service-dependent filters still evaluate every delivery through the shared TypeScript domain rules, so CPU and read I/O remain proportional to the dataset. Distinct facet choices and calendar/map response sizes can also grow. Representative load measurement should precede a projection/read-model migration; duplicating business rules in ad-hoc SQL would risk inconsistent remaining-work and status calculations. The global scheduling write lock is unchanged.
