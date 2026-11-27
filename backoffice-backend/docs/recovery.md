# Educational backup and restore check

**Since 2026-11-04 the active backend uses Docker.** The legacy `postgres-*.ps1` scripts operate only on the preserved native cluster and native `.local/files`; they do not back up current Docker volumes or changes made after switchover. Use the Docker-specific backup below for the active environment. The transfer snapshot and independent verification are recorded in [Docker runbook](docker.md). Do not treat the saved native cluster as an up-to-date Docker backup or restart it to resolve a Docker connection problem.

## Current Docker backup

Use PowerShell 7 from the backend directory. The current shared application is **`delivery-odoo-customerdev`**, not the preserved `delivery-backoffice` teaching stand. Select the source project explicitly; first validate its identity without stopping services or writing a backup:

```powershell
./scripts/test-docker-recovery.ps1
./scripts/docker-backup.ps1 -ProjectName delivery-odoo-customerdev -ValidateOnly

# Observe exact running writers first. Stop only this stand's known writers.
docker ps --filter label=com.docker.compose.project=delivery-odoo-customerdev --format '{{.Names}} {{.Status}}'
docker stop delivery-odoo-customerdev-backend-1
try {
    ./scripts/docker-backup.ps1 -ProjectName delivery-odoo-customerdev -WritersStopped
} finally {
    docker start delivery-odoo-customerdev-backend-1
}
```

Stop any separately running test/demo writers as well; OSRM may remain running because it neither writes application state nor shares database/app-data volumes. Resume only the previously running writers even if verification fails; a failed backup is not a recovery point. `docker start` targets exact existing containers, avoiding migration dependencies. For the old teaching stand, `-ProjectName delivery-backoffice` remains supported.

The helper validates the selected configuration, container/project labels, exact project-owned PostgreSQL/application volumes, mounted connections, immutable source images and inactive local database clients. It requires resolvable image IDs and gives each a backup-specific retention tag so another build cannot orphan the backup's image identity. These local tags are not off-site image archives; retain the Docker image store or separately export the pinned images for host-loss recovery. A completed format-2 manifest covers the three **local** databases (`delivery_backoffice`, `delivery_backoffice_test`, `odoo_mock`), globals, full app-data, private mounted integration settings/OAuth files, source Compose files and runtime configuration references. It records all rows/sequences, schema/index/constraint/ACL metadata, role/password-verifier digests, role/database settings and database ownership/permissions, exact file names/sizes/SHA-256 and archive/configuration hashes. Snapshot queries batch up to 25 validated table identifiers per call, preserving the original row digests while avoiding a Windows Compose process for every table. No password or token is printed. The backup directory has a private owner-only ACL and stays Git-ignored. Retain it as sensitive recovery material.

The approved remote development Odoo database is **not queried or dumped**. Imported Picking snapshots and local planning/report history are preserved inside the application archive. Original source/email/maps configuration is retained privately for a separately approved reconnection; keeping these files does not activate them in the verification stand. Backing up this application does not establish an Odoo-side recovery point or ownership of the external server. The helper never accesses the native cluster or deletes volumes.

## Restore current Docker data to a separate stand

Use PowerShell 7 and an existing verified Docker backup. The new restore helper never targets the running application's database or volumes:

```powershell
./scripts/docker-restore-check.ps1 -BackupDirectory '.local/backups/<completed Docker backup>' -ApiPort 3021
```

Pass `-ValidateOnly` first to verify the complete archive/configuration inventory, source image availability and distinct target port without creating restore resources. Format-1 teaching backups remain supported. Format-2 backups use the immutable image IDs captured from the selected stand, not whichever image tag happens to be current.

A real restore creates a new `delivery-restore-*` Compose project with its own PostgreSQL/app-data volumes and internal database network; collisions are rejected. PostgreSQL has no published host port. Only the API joins a separate project-owned `host-access` bridge for its distinct loopback port. It restores original role definitions under a separate bootstrap account and the three local database archives with their names/owners/privileges, then extracts verified regular files into a new empty volume. It does not migrate, seed, import or remove data.

The restored verification API intentionally uses the isolated local mock source connection, has no active Gmail/SMTP provider and no importer service. Road routing is explicitly `none`; Geoapify points at a nonexistent disabled path, and a read-only `null` settings file masks Google's fallback configuration. This preserves the restored underlying app-data bytes while preventing a copied fallback file from activating a provider. The API verifier accepts only that exact disabled read-only nested mount. Its health response identifies the inert mock source; imported Odoo facts inside deliveries are unchanged. The original external Odoo connection is retained separately as `secrets/original_odoo_database_url`, and original Compose files are under `original-configuration-disabled/`. **Do not apply those files or reconnect providers as part of the restore drill.** Pending confirmation emails remain database facts but cannot be sent by this verification API.

The private `.local/restore-checks/<run>/run.json` records the exact destination, source project, images and disabled external integrations. Database rows/sequences/schema/ACL and format-2 cluster roles/settings/permissions are compared with the backup. A different constraint definition, missing byte or privilege mismatch stops the check and leaves the API stopped; inspect `differences.json` rather than adding a broad normalization exception. Every restored file matches original size/SHA-256 and ready file metadata; pending/failed records retain their state. Migration count comes from the actual restored migrations table rather than a hardcoded historical count.

After successful database/file verification, start and test only the restored backend:

```powershell
$run = Get-Content '.local/restore-checks/<run>/run.json' -Raw | ConvertFrom-Json
docker compose --project-name $run.project --file $run.composeFile --profile restored up -d --no-deps --wait backend
./scripts/docker-restore-api-check.ps1 -ProjectName $run.project -ComposeFile $run.composeFile -BackupDirectory $run.backupDirectory -ApiPort 3021
```

This API check validates the destination and absence of active external provider/source settings before reading credentials or making requests. It defaults to the source project's existing private operator account file; `-CredentialsFile` can select an explicit ordinary private file. It compares delivery versions, reports/signatures and History with the restored database, downloads ready attachments and compares original hashes, and checks anonymous denial and invalid-Origin rejection. Only a cloned authentication session is created and logged out; business data is unchanged. Keep a final independent source-side digest comparison to prove the current stand was preserved.

The format-2 implementation's nonmutating guard tests and active-target preflight are recorded separately from a real restore drill. Do not treat a successful `-ValidateOnly` as proof of restored data. The 12 November exercise below is historical evidence for its old 13-migration stand, not acceptance of the current shared stand.

Separate browser demos can bind host directories over `/app/.local/*-browser-demo`. Those files are outside the main app-data archive. Capture their files while their writer is stopped, with a separate size/SHA-256 manifest; do not claim they are backed up merely because their schema is in `test.dump`. The optional `docker-restore-demo-files.ps1 -RunDirectory '.local/restore-checks/<run>'` restores a verified acceptance-demo supplement into the clone and checks its ready-file references. Browser profiles and unrelated historical demo bindings are outside that supplement.

Keep the separate stand, backup and reports for inspection. They contain private recovery material and stay ignored by Git. Do not use `down -v`, reset the main project, or start the native cluster as part of this exercise. Local recovery does not establish off-site retention, point-in-time recovery or a production disaster-recovery SLA.

## Verified current shared-stand recovery — 2026-11-20

Fresh format-2 backup: `.local/backups/docker_20261120T153443Z_dc5e13c4`. The exact `delivery-odoo-customerdev-backend-1` writer was stopped for the joint database/file snapshot and resumed in a `finally` block. PostgreSQL and OSRM stayed running; the external Odoo database was neither queried nor dumped. Backup-specific image tags retain all three actual image IDs.

Restored project: `delivery-restore-20261120t153514z-13956157`. Private run and evidence directory: `.local/restore-checks/20261120T153514Z_13956157/`. The final reviewed result is `recovery-verification.json`; `api-verification.json`, `constraint-review.json`, complete row/schema snapshots and raw first-pass `differences.json`/`failure.json` are retained alongside it.

Verified results:

- The current application has **22 migrations**, **790 deliveries**, **one route draft**, **one published route** and **eight ready file records**. Every restored local database row digest, sequence, index/column/schema/ownership/ACL and cluster role/password-verifier/settings comparison matched, apart from the exact constraint presentation differences below.
- PostgreSQL reparsing flattened the same associative AND expression in three `person_check1` constraints: the main `public.person` table and two preserved four-stop/refusal test-demo schemas. Original `A OR ((B AND C) AND D)` and restored `A OR (B AND C AND D)` were inspected exactly; every other attribute was identical, and all **81** PostgreSQL three-valued combinations matched. Raw comparison correctly stopped first. `constraint-review.json` approves only these exact three differences for this backup; the helper has no broad normalization exemption.
- The complete app-data archive restored **nine physical files** with identical paths/sizes/SHA-256. All eight ready records have corresponding bytes. The operator-authenticated API compared **790 delivery details, 1,417 delivery History entries and three signed results**. All **eight** private attachments downloaded and matched the original SHA-256, totaling **1,550,626 bytes**. Anonymous reads/downloads and invalid-Origin login were denied; the cloned verification session was logged out.
- External source, email and map-provider configuration was disabled in the clone. Original connection/OAuth/settings and five source configuration files remain private recovery artifacts, not activated settings. The clone used only its inert local mock source connection while retaining imported Odoo facts in delivery history.
- Current application **business table digests and every sequence** remained unchanged relative to the fresh backup. Both other current local databases (`odoo_mock` and `delivery_backoffice_test`) also matched. One additional authentication session appeared on the active stand during the exercise (39 to 40); all original session rows were retained. Its actor/process is unattributed. The verifier authenticated only against the validated clone API on port 3021; source port 3031 received health GET checks only from this exercise. The exact authentication-only delta is recorded rather than claiming byte-identical live authentication tables. Delivery/appointment/resource/route/file/audit digests also matched the verified predeployment baseline, with the authorized migration/index change recorded separately.
- The exact owned clone backend and database were stopped after verification. Its volumes, images and reports were retained; the current backend/database/OSRM remained healthy. No existing volume, database, backup or image was deleted. The separate query-test database belongs to the concurrent test run, not this restore drill.

PowerShell parser/guard checks: `./scripts/test-docker-recovery.ps1` passed **29** checks, including invalid project names, mutable image identities, unsafe private-setting paths and Docker Desktop's alternative host-bind spelling. Live target preflight, actual dump/archive/file checks, full clone restoration and authenticated API checks passed as scoped above. No TypeScript implementation changed for recovery; application checks are recorded with their corresponding features.

Earlier attempts are not substituted for this result: an interrupted `.local/backups/docker_20261120T152542Z_ca501939` has no completed manifest; the older predeployment `.local/backups/docker_20261120T152957Z_86676c69` has verified database/file bytes but its already-orphaned original backend image ID could not be resolved. It is not a complete exact-image rollback claim. The supported backup preflight now rejects unavailable image IDs and retains unique recovery tags before publishing a new manifest.

For a new drill, restore the completed fresh backup into another unique project using the current helper. The retained clone above is stopped and must not be reused as an empty restore destination. Physical phone/PWA tests and off-site/host-loss recovery remain separate acceptance work. Historical clone commands below describe their earlier configuration; create a fresh clone to use the current explicit provider-disable verification guards.

## Verified Docker recovery — 2026-11-12

Fresh backup: `.local/backups/docker_20261112T112639Z_4a94e5e8`. Main API/importer and the separate stage-10 demo writer were stopped for the joint snapshot, then resumed. The snapshot completed at 11:31:30 UTC. The original database and app-data volumes were never used as restore destinations. Source-side `compose start` also restarted its existing migration dependency; it reported `Applied migrations: []`. The runbook now uses exact-container `docker start` to avoid that dependency restart in future.

Retained restored project: `delivery-restore-20261112t113226z-b8796458`. Private Compose file and reports: `.local/restore-checks/20261112T113226Z_b8796458/`. The aggregate result is `recovery-verification.json`; the live restored API health endpoint is `http://127.0.0.1:3021/api/health`. The main API remains on 3001 and the stage-10 demo API on 3011. No frontend was switched to the restored API.

Verified results:

- All **314 tables** across `delivery_backoffice` (26), `odoo_mock` (10) and `delivery_backoffice_test` (278) matched their original row counts and complete row digests. Sequence state matched. Main contains 13 migrations, 27 deliveries, 36 appointments and 19 file records.
- Main/source schema, constraints, indexes, ownership and ACL metadata matched exactly. Role attributes/password digests and database ownership, access privileges and role/database settings matched. The extra recovery bootstrap role is intentionally excluded from the original-role comparison.
- Strict comparison correctly stopped for ten historical test-demo `person_check1` constraints: PostgreSQL flattened `((B AND C) AND D)` to `(B AND C AND D)`. Each exact before/after definition and every other attribute was checked. All **81** PostgreSQL three-valued cases of the surrounding expression matched. `constraint-review.json` resolves this formatting difference; raw `differences.json`, `failure.json` and the initial `verification.json` remain as evidence. No broad constraint-normalization exception was added to the helper.
- All **21 main app-data files** were restored with matching names, sizes and SHA-256. The 18 ready file records have matching bytes; the one failed file record remains failed. Through normal operator authentication, all 27 delivery details, 382 delivery History entries and nine signed results matched the restored database. All 18 ready attachments downloaded successfully and matched SHA-256 (808,827 bytes total). Anonymous reads/downloads and invalid-Origin login were denied; the verification session was logged out.
- A separately captured acceptance-demo supplement restored seven files: four photos and three private metadata files across two captured schemas. Each copied file hash and each ready-file reference matched. This supplements the empty bind-mount placeholder in app-data. Attachments for unrelated historical test schemas are not covered by this supplement.
- The restored source reader can SELECT all source tables. Writes were denied by both the read-only transaction setting and table grants, including after disabling the read-only setting in a disposable clone session. Application-database connection and schema creation are denied.
- Main business-table digests, fake Odoo and all 21 original application-data files remained unchanged. Every one of the original 4,259 audit rows was preserved; only normal `import.started`/`import.finished` entries were appended after resume. Background import/session tables resumed their ordinary activity. Main and restored backend/database containers were healthy; stage-10 API also returned HTTP 200.

The new PowerShell helpers and the shared snapshot helper passed syntax parsing; the live restore, authenticated HTTP checks and source-reader negative checks are the meaningful validation for this change. No TypeScript/TSX implementation changed for recovery, so the application suites were not rerun; their earlier stage-10 results are recorded separately. No images, volumes, databases or backups were deleted. The drill is complete; physical-phone/PWA and wider pilot acceptance remain separate stage-10 work.

Inspect the retained stand without relying on the shell's current Compose project:

```powershell
$run = Get-Content '.local/restore-checks/20261112T113226Z_b8796458/run.json' -Raw | ConvertFrom-Json
docker compose --project-name $run.project --file $run.composeFile --profile restored ps
docker compose --project-name $run.project --file $run.composeFile exec -T db psql -X -U backoffice_local_admin -d delivery_backoffice -c 'SELECT count(*) FROM delivery;'
./scripts/docker-restore-api-check.ps1 -ProjectName $run.project -ComposeFile $run.composeFile -BackupDirectory $run.backupDirectory -ApiPort 3021
```

Fresh restore runs always get new targets. Do not rerun the file supplement against its already-populated destination. See the explicit equivalence review above if a repeat run stops on the same exact test constraint formatting; inspect any different mismatch independently. PostgreSQL documents preservation of database settings and access privileges under [`pg_restore --create`](https://www.postgresql.org/docs/18/app-pgrestore.html); the API's separate host-access network follows Docker's [multiple-network model](https://docs.docker.com/engine/network/).

Latest vehicle-migration backup: `.local/backups/docker_20261104T150953Z_2075f529/docker-backup-manifest.json`, with `independent-vehicle-migration-verification.json`. All previous main rows/schema/ACL, source/test state and complete app-data matched immediately after the additive vehicle migration. The subsequent teaching source seed added only its three new records; all original source rows/schema also matched, including after repetition. Later normal API/import/browser changes are newer than this recovery point. An earlier participant-skills backup remains at `.local/backups/docker_20261104T125802Z_10dabf0b/docker-backup-manifest.json`. These are backup and migration-preservation checks, not a fresh full Docker restore drill. Recovery bundles contain private credentials and hashes; do not publish them. The following native instructions remain available for the preserved native environment only.

These commands apply only to this task-owned local PostgreSQL cluster, the `delivery_backoffice` and `odoo_mock` databases, and the application's private `.local/files` directory. They do not connect to customer infrastructure or perform production recovery.

Use PowerShell 7 in `backoffice-backend`. PostgreSQL 18 tools default to `C:/Program Files/PostgreSQL/18/bin`; both scripts accept `-PostgresBin` and the same task-owned `-Port` as setup. The existing ownership marker, loopback port and actual server data directory are verified before database access.

## Create a usable backup

1. Stop the backend, importer, development scenario and any source-fixture writer. Leave PostgreSQL running. Prevent other clients from writing until the command finishes.
2. Run:

```powershell
./scripts/postgres-backup.ps1 -WritersStopped
```

The flag records that the operator has stopped writers. The script does not kill processes or infer that a browser is idle. It refuses to mark a backup usable without this explicit flag. A PostgreSQL dump has its own consistent database snapshot, but application database, source database and private files have **no shared transaction**. Their joint recovery point relies on the stopped-writer procedure. Do not claim a live run is an atomic backup.

The command creates a unique `.local/backups/<UTC timestamp>_<suffix>/` containing `application.dump`, `source.dump`, `files/` and a manifest. Dumps use PostgreSQL's custom archive format. The manifest records actual table counts, source-filter results, file metadata/lifecycle status, sizes and SHA256 hashes. All ready file records must have matching physical bytes; a missing/incomplete ready file causes failure rather than a false success. Pending and failed uploads remain pending/failed and are not promoted to ready.

The backup is local and ignored by Git. It contains synthetic operational data, password hashes, session hashes and private files; protect it like application data. Credentials themselves are not copied into the backup or printed by the scripts. Keep the existing `.local/postgres-credentials.json` and `.local/demo-accounts.json` privately through your normal local secret process. Hashes detect accidental corruption, not an attacker replacing both files and manifest.

An interrupted backup leaves its unique directory for inspection. Only a directory with a completed `manifest.json` is eligible for a restore check. The scripts do not delete partial artifacts.

## Verify restoration without replacing anything

Pass the exact path printed by backup:

```powershell
./scripts/postgres-restore-check.ps1 -BackupPath '.local/backups/<printed backup directory>'
```

This accepts backups only inside this project's `.local/backups`. It validates archive/file hashes before creating targets, generates new database names, and refuses any collision:

- `delivery_backoffice_restore_<UTC timestamp>_<suffix>`, owned by `delivery_app`;
- `odoo_mock_restore_<UTC timestamp>_<suffix>`, owned by `odoo_seed`;
- `.local/restore-checks/<timestamp>_<suffix>/files` for a new private-file copy.

It does not replace, rename, reset or drop an existing database. It does not overwrite `.local/files`, modify `.env`, switch the running application's connection, or activate restored sessions. Application configuration intentionally permits only the canonical application/test database names; inspecting a clone is a restore check, not an activation flow.

Archives restore with `--no-owner --no-privileges --single-transaction --exit-on-error` under the intended clone owner. The clone database denies PUBLIC connection. Archive roles/privileges do not overwrite the cluster's current roles or passwords.

Verification compares every public table name and exact row count against the manifest, reruns the repository's source filter and compares the exact IDs, compares file-record metadata, verifies every copied file's size/hash, and checks that every ready record has the expected bytes. A `verification.json` records the new names and result. Pending/failed records remain unavailable; the script does not fabricate completed uploads or infer domain completion from restored source states.

New clone databases, restored files, reports and failed restore targets remain available for inspection. Cleanup is a separate, explicitly selected action against exact clone names/paths. These scripts contain no database drop or recursive delete operation. Do not remove the canonical databases or `.local` to “start fresh.”

## Recovery limits

This is a tested local restore exercise. It does not provide encrypted/off-site retention, transaction-log point-in-time recovery, or automatic switchover. It restores the state already backed up: unresolved issues, return requests, missing signatures and pending uploads remain unresolved. Missing ready-file bytes cannot be recreated from database metadata; recover the original private-file snapshot.

If the source changes after backup, its restored clone still represents the recorded teaching source state. Real Odoo schema/version compatibility remains unverified. Reimport is a reconciliation operation and must not erase local history or prior signed snapshots.

PostgreSQL 18 reference: [pg_dump](https://www.postgresql.org/docs/18/app-pgdump.html), [pg_restore](https://www.postgresql.org/docs/18/app-pgrestore.html).

## Verified local exercise — 2026-11-03

Backend/importer/demo/source writers were stopped before backup. Both commands completed successfully on PostgreSQL 18.6:

```powershell
./scripts/postgres-backup.ps1 -WritersStopped
./scripts/postgres-restore-check.ps1 -BackupPath '.local/backups/20261103T111354Z_11ae0fc1'
```

The exercise retained these new targets for inspection:

- Application: `delivery_backoffice_restore_20261103111401_fa28a190` — 20 deliveries.
- Teaching source: `odoo_mock_restore_20261103111401_fa28a190` — 30 pickings; exact filter IDs 1–20.
- Private snapshot: `.local/restore-checks/20261103111401_fa28a190/files` — 2 ready files, 0 pending, 0 failed.
- Report: `.local/restore-checks/20261103111401_fa28a190/verification.json`.

Every restored public table name/count, both dump hashes, source-filter results, file metadata, byte sizes and SHA256 hashes matched the manifest. The canonical databases, live private files and `.env` were unchanged. These named clones are outputs from this initial exercise; the later verified snapshot below captures the final corrected demo state.

### Latest verified snapshot after the signed evidence correction

After the initially generated invalid PNG was preserved as a failed file and replaced through an audited reopen, new evidence, signed corrective result and explicit reclose, all canonical writers were stopped again. The backup and restore check were repeated successfully:

```powershell
./scripts/postgres-backup.ps1 -WritersStopped
./scripts/postgres-restore-check.ps1 -BackupPath '.local/backups/20261103T112634Z_4f83ca86'
```

Latest retained targets:

- Application: `delivery_backoffice_restore_20261103112642_10609c25` — 20 deliveries.
- Teaching source: `odoo_mock_restore_20261103112642_10609c25` — 30 pickings; exact filter IDs 1–20.
- Private snapshot: `.local/restore-checks/20261103112642_10609c25/files` — 3 physical files; 2 ready records, 0 pending, 1 failed.
- Report: `.local/restore-checks/20261103112642_10609c25/verification.json`.

All table counts, archive/file hashes, source-filter IDs and file metadata matched. An additional exact JSON comparison of every restored Delivery aggregate against the canonical database passed, including signed corrective versions, original signed snapshots, completion and reopen history. The preserved invalid original file remains failed; restoration did not promote it to ready. Both exercises and their clones remain available; no database or live file was replaced or deleted.
