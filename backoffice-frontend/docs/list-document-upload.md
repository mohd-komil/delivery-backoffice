# Quick document upload from delivery lists

Task 44 adds a document upload action directly to delivery rows. The dialog opens for the selected Picking and shows its customer. The dispatcher can attach a document to the whole delivery or choose an exact product line, identified by its order and source line rather than by SKU alone.

Before submitting, review the destination, file, document purpose and version. The same upload form and rules serve the delivery details and list action. Supported purposes remain general document, instruction and drawing. Existing documents can receive a new version without changing their delivery, visit, product-line or issue associations. Previous versions and document snapshots in submitted reports remain available.

## Drafts and list state

Opening, saving or closing the dialog keeps the delivery list in place, including its filters, current page and scroll position. Background refresh updates data without replacing the mounted form or clearing the selected file and fields. A failed request retains the draft so the dispatcher can correct the input or retry. Closing and reopening the same delivery retains the draft; opening another delivery or leaving the page ends that draft.

Uploads show a success toast or an actionable error. A retry of the same payload reuses its request ID, so an uncertain response does not create a second copy. Changing the payload creates a new request ID. When source data changes, the dispatcher must review a destination line that is no longer available.

## Existing API and storage

The action uses the authenticated `POST /api/deliveries/:id/files` endpoint and validates its delivery-detail response with the existing runtime schema. No database migration or Odoo write is required.

The backend remains responsible for permissions, delivery and line associations, closed-delivery checks, version consistency, duplicate-request handling and file validation. Uploads support PDF, PNG, JPEG and plain text, from one byte to 5 MiB. The server verifies content as well as the declared type. Files use private storage and authenticated downloads.

Uploaded product documents use the existing exact-line association. Assigned Crew members can consult them through the current mobile document interface, subject to the existing visit and file access rules. General delivery documents remain separate from product-specific instructions.

## Running and verification

Use the existing shared customer-development stack: Backoffice at `http://127.0.0.1:3030`, API at `http://127.0.0.1:3031/api` and Crew at `http://127.0.0.1:3032`. Rebuild and start the frontend using the project README and the active stack’s launch configuration; keep its API URL set to port 3031.

Verified on 19 November 2026:

- `npm run typecheck` and `npm run lint` passed. The full `npm test` suite passed 330/330 tests, including five new upload regressions covering exact same-SKU order identities, delivery-wide scope, retained drafts and retry identity, independent row actions and immutable version associations.
- The production build passed with `NEXT_PUBLIC_API_URL=http://127.0.0.1:3031/api`. The working Backoffice runs from `.local/odoo-integration/frontend-list-documents-20261119`; the ignored `frontend-runtime.json` records its process and build. The previous build remains available. The build/source hashes match for all affected application and test files.
- Chrome, signed in as Francesca, uploaded `DEMO-delivery-note.txt` to the header of `MCT/OUT/01125` from page 2 of the Catania-filtered Inbox. Page 2 of 12, the city selection and vertical scroll at approximately 419 px were preserved. Closing, Refresh and reopening preserved the selected file and scope before submission.
- `MCT/OUT/00948`, order `SO086139`, exact line `869757`, received explicitly marked demonstration instructions v1 and v2 through the list action. Documents & evidence retains v1 as Previous version and v2 as Current version. History records the upload events under Francesca. The existing customer confirmation, visit quantities and route were not changed.
- The assigned participant Marco opened the same Picking in Crew on port 3032. Product documents showed the latest instruction v2 after Refresh. Its authenticated download completed; the downloaded bytes have the same SHA-256 as the uploaded file. No visit was started or completed for this check.
- Dark and light themes were inspected. At 320 px the dialog measured approximately 279 px wide with no internal horizontal overflow; vertical scrolling retained access to the remaining controls. The viewport and original System theme were restored. Backoffice and Crew reported no browser warnings or errors in the checked flow.

The local demo added three clearly labelled document files through the existing authenticated API. PostgreSQL, source imports and Odoo were not rebuilt, reseeded or migrated. Backend behavior and schema are unchanged; backend persistence tests were not rerun for this frontend-only change. Physical-phone acceptance remains separate. Existing framework warnings concern `module.register()` deprecation and the nested build copy's inferred workspace root.

To restart this verified build after stopping only the recorded Backoffice process:

```powershell
cd C:/Users/MOHD/Desktop/backoffice/backoffice-frontend/.local/odoo-integration/frontend-list-documents-20261119
node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3030
```

Keep backend 3031 and Crew 3032 running. Do not start a second server on port 3030. Rebuild from the current project source before publishing later changes; the ignored build copy is a local deployment snapshot.
