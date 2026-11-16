import { z } from 'zod';
import { UploadSchema } from './evidence/files';
import { StagedUploadReference, StagedUploadRequest, StagedUploadResponse } from './evidence/staged-upload';
import { AppointmentSchema, DeliverySchema, LineServiceStatusSchema, MAX_VISIT_EVIDENCE, ResponsibleParticipantSchema, ScopeReviewReasonSchema, SkillIdsSchema, SourceSchema, TaskTemplateSchema, ViewSchema } from './domain/model';
import { CREW_FINISH_JSON_MAX_BYTES, CREW_FINISH_PHOTOS_MAX_BYTES, CREW_VISIT_LIST_LIMIT, CrewAttemptFailureInput, CrewChecklistInput, CrewFinishInput, CrewIssueInput, CrewLoginInput, CrewLogoutInput, CrewLogoutResult, CrewProfileSchema, CrewStartInput, CrewVisitDetailSchema, CrewVisitListSchema } from './crew/contracts';
import { CREW_SESSION_COOKIE } from './identity/crew-identity';
import { AssignInput, AuditSchema, AvailabilitySchema, BookInput, CALENDAR_MAX_DAYS, ChangeServiceInput, CreateParticipantInput, CrewCreateInput, CrewSchema, CrewUpdateInput, FileSchema, ImportSchema, InstructionsInput, MoveInput, ParticipantCalendarSchema, ParticipantSchema, ParticipantSkillsInput, ReasonInput, ResolveInput, ResponsibleParticipantInput, SkillCreateInput, SkillSchema, SkillUpdateInput, StaffingInput, TaskTemplateUpdateInput, TRANSPORT_MAX_DAYS, TransportAvailabilitySchema, TransportCancelInput, TransportCreateInput, TransportReplaceInput, UpdateParticipantInput, VehicleCreateInput, VehicleSchema, VehicleUpdateInput, VersionSchema } from './operations/contracts';
import { RouteCreateInputSchema, RoutePreviewInputSchema, RouteSuggestInputSchema, RouteUpdateInputSchema } from './routing/contracts';
import { PublicationDetailSchema, PublicationReviewInputSchema, PublicationReviewSchema, PublicationSummarySchema, PublishInputSchema } from './routing/publication-contracts';
import { RouteActionInputSchema, RouteAmendInputSchema, RouteAmendReviewInputSchema, RouteAmendReviewSchema, RouteCancelInputSchema, RouteCloseInputSchema, RouteOperationsSchema, RouteReasonInputSchema, RouteReconcileInputSchema, RouteReturnInputSchema, RouteRevisionSchema, RouteWarehouseReceiptInputSchema } from './routing/lifecycle-contracts';
import { AddressSuggestionInputSchema, AddressSuggestionResponseSchema } from './routing/address-suggestion';
import { ConfirmEntranceInputSchema, EntranceResponseSchema } from './routing/entrances';
import { GeocodingAcceptInputSchema, GeocodingInputSchema, GeocodingResponseSchema } from './routing/geocoding';
import { RouteDetailSchema, RouteDraftListSchema, RouteJobsSchema, RoutePreviewSchema, RouteSuggestionSchema } from './routing/http-contracts';
import { DeliveryListQuerySchema, DeliveryListSchema, DeliveryMapQuerySchema } from './operations/delivery-list';
import { DeliveryMapSchema } from './routing/delivery-map';
import { ChangeWorkQuantitiesInput, ChangeWorkTimesInput, ConfirmPriorWorkInput, DirectoryDeletionSchema, SignatureRefusalReviewInput, WorkReadinessInput, WorkScopeInput } from './operations/contracts';
import { LineWorkTimeStatusSchema, PriorWorkStatusSchema } from './domain/model';
import { SourceReviewInputSchema, SourceReviewSchema } from './integration/source-review';
import { DispatcherDetailSchema, DispatcherListSchema, DispatcherOwnerSchema, DispatcherQuerySchema, DispatcherUpdateSchema } from './dispatcher/contracts';
import { ApplyTimeStandardSchema, CreateTimeStandardSchema, TimeStandardDetailSchema, TimeStandardSchema, UpdateTimeStandardSchema } from './planning/time-standard-contracts';
import { PlanningLocationCreateSchema, PlanningLocationDetailSchema, PlanningLocationIdSchema, PlanningLocationsSchema, PlanningLocationUpdateSchema } from './planning/location-contracts';
import { CalendarCreateSchema, CalendarDetailSchema, CalendarListSchema, CalendarQueryFieldsSchema, CalendarUpdateSchema } from './planning/calendar-contracts';
import { DeliveryGeographySchema } from './domain/delivery-geography';
import { CalendarFilterOptionsSchema } from './operations/calendar-filters';

const User=z.object({id:z.string().uuid(),name:z.string(),role:z.enum(['admin','operator'])});
const Detail=z.object({delivery:DeliverySchema,views:z.array(ViewSchema),progress:z.enum([...ViewSchema.options,'awaiting_closure']),coverage:z.object({assigned:z.number(),total:z.number()}),deliveredQuantities:z.array(z.object({sourceLineId:z.number(),deliveredMilli:z.number()})),lineServices:z.array(LineServiceStatusSchema),lineWorkTimes:z.array(LineWorkTimeStatusSchema),priorWork:PriorWorkStatusSchema,appointmentPlanning:z.array(z.object({appointmentId:z.string().uuid(),reviewReason:ScopeReviewReasonSchema,canEdit:z.boolean()})),closureBlockers:z.array(z.string()),files:z.array(FileSchema),history:z.array(AuditSchema)});
const List=DeliveryListSchema;
const Calendar=z.array(z.object({deliveryId:z.string().uuid(),pickingName:z.string(),customerName:z.string(),geography:DeliveryGeographySchema,appointment:AppointmentSchema}));
const TaskTemplateHttp=TaskTemplateSchema.extend({requiredSkillIds:SkillIdsSchema});
const routeLifecycleResponses: Record<string, z.ZodType> = {
  '/routes/reconciliation-owners': z.array(ResponsibleParticipantSchema),
  '/routes/{id}/operations': RouteOperationsSchema,
  '/routes/{id}/revisions/{version}': RouteRevisionSchema,
  '/routes/{id}/depart': RouteOperationsSchema,
  '/routes/{id}/amend-review': RouteAmendReviewSchema,
  '/routes/{id}/amend': RouteOperationsSchema,
  '/routes/{id}/cancel': RouteOperationsSchema,
  '/routes/{id}/abort': RouteOperationsSchema,
  '/routes/{id}/returning': RouteOperationsSchema,
  '/routes/{id}/return': RouteOperationsSchema,
  '/routes/{id}/reconcile': RouteOperationsSchema,
  '/routes/{id}/warehouse-receipts': RouteOperationsSchema,
  '/routes/{id}/close': RouteOperationsSchema,
  '/routes/{id}/stops/{appointmentId}/skip': RouteOperationsSchema,
  '/crew/routes': z.object({ routes: z.array(RouteOperationsSchema) }),
  '/crew/routes/{id}': RouteOperationsSchema,
  '/crew/routes/{id}/depart': RouteOperationsSchema,
  '/crew/routes/{id}/returning': RouteOperationsSchema,
  '/crew/routes/{id}/return': RouteOperationsSchema,
};
const routeDescriptions: Record<string, string> = {
  '/planning/time-standards': 'List or create versioned work-time standards with explicit service, unit, time basis, source, assumptions and examples. Drafts are permitted. Confirmation requires applicable operation rates and a documented time basis. No fabricated company standards are seeded.',
  '/planning/time-standards/{id}': 'Read the current standard and immutable history or update it with a reason, optimistic version and actor-bound idempotent request. Disabling preserves historical use. Edits never rewrite rates already copied to delivery lines.',
  '/deliveries/{id}/work-times/standard': 'Explicitly copy the reviewed standard version to one exact source line through existing work-time rules. Requires matching service and unit, an enabled confirmed elapsed-team standard, a reason, current delivery version and actor-bound request ID. Person-minutes are never divided by crew size. Immutable standard provenance is retained on the line and in History; source data and other orders are untouched.',
  '/planning/locations': 'Shared versioned departure/return locations. Operators create explicit address or unloading points; no external geocoder is called. Existing four demonstration points retain their identifiers and demo label. Disabled locations remain in history. Repeated actor-bound request IDs return the original result.',
  '/planning/locations/{id}': 'Read location and immutable revisions or replace its editable fields with a mandatory reason and optimistic version. No hard deletion. Non-demo coordinates need operator confirmation before route publication. Catalogue changes require fresh route review before departure; published snapshots and already-started execution remain preserved.',
  '/planning/calendar': 'Dated participant shifts, breaks and absences, independent of default crews. Reads require an explicit offset-bearing range up to 366 days. Normal Backoffice operators may create entries with mandatory source and reason. Shift intervals are up to 48 hours, breaks up to 24 hours, absences up to 366 days. Actor-bound request IDs prevent duplicate commands. Shared route mode uses these entries for the entire departure-to-return interval; missing shifts remain unknown.',
  '/planning/calendar/{id}': 'Read the entry and immutable history in one database snapshot, or replace its editable fields with optimistic version, request ID and reason. The participant is immutable; use archive and a new entry to change participant. Archive/restore retains history. Relevant calendar revisions invalidate route reviews and require amendment before departure. Already-started visit reports and actual returns remain available. No recurrence engine or automatic break insertion is provided.',
  '/dispatcher/queue': 'Read-only derived source, address, issue, evidence and returned-cargo cases. GET creates no records and calls no external provider. Page size is 10; counts cover all cases before filtering. Resolved history retains coordinated cases whose original condition is no longer active. Scan limits fail explicitly rather than infer false resolution from partial input.',
  '/dispatcher/queue/{key}': 'Assigns only the follow-up coordinator, next action and note, with optimistic coordination version, current-facts fingerprint and actor-bound idempotent request ID. Original issue, source, evidence and warehouse workflows retain authority. Existing workflow owner/action is separate. Underlying workflow resolves the case automatically; resolved history is read only.',
  '/routes/reconciliation-owners': 'Admin/operator directory of dispatcher IDs and names for explicit remaining-work ownership. No credentials or participant logins are returned.',
  '/routes/{id}/operations': 'Current published-route projection: version, stop sequence, exact order-line actuals and remaining work, resource snapshots, permission/readiness capabilities, actual return, manual reconciliation, warehouse receipts and revision history. Missing source or packaging information stays explicit. Travel remains labelled as estimated.',
  '/routes/{id}/revisions/{version}': 'Read an immutable published-route revision and its captured runtime, preserving the author and reason in route history. The version path parameter is a positive integer, not an appointment or delivery version.',
  '/routes/{id}/depart': 'Admin/operator records actual route departure with a required reason. Requires a ready confirmed next stop and people/vehicle returned from prior trips including their turnaround buffer. Later unconfirmed stops do not prevent departure; each Start still enforces its own confirmation.',
  '/routes/{id}/amend-review': 'Read-only review of an unstarted, unloaded published route. Explicitly confirms no departure or loading, rechecks exact remaining work, resources and full trip feasibility, and returns a fingerprint plus visits requiring renewed customer confirmation. Does not reserve or modify anything.',
  '/routes/{id}/amend': 'Atomically apply the reviewed route version, reason, fingerprint and estimate acknowledgement. Rechecks future stops, responsible participants, vehicle/driver and availability including return. Records old and new revisions, updates reservations and resets affected customer confirmations. Replaced participants lose current access. Started work or loaded cargo requires the exception workflow instead.',
  '/routes/{id}/cancel': 'Cancel an unstarted route only after explicit no-departure and no-loading confirmations. Visits created by publication are cancelled. Attached visits retain their standalone booking by default; cancelAttachedAppointmentIds explicitly opts them into cancellation. Restoration and reservation release are atomic. Existing reports and history are preserved.',
  '/routes/{id}/abort': 'Admin/operator interrupts a loaded or departed route with a reason and moves it to returning. Preserves the actual stop states, reports and cargo uncertainty; it does not invent a departure or free resources before actual return.',
  '/routes/{id}/stops/{appointmentId}/skip': 'Admin/operator skips one unstarted stop with a reason. Releases that future work without inventing delivered quantities. Started or reported work remains protected; route transport and people remain occupied until actual return.',
  '/routes/{id}/returning': 'Admin/operator records the return journey with a reason, including exceptions with unfinished stops. This is distinct from physical return and does not release the people or vehicle.',
  '/routes/{id}/return': 'Record actual physical return with an explicit timestamp and optional note, even when reports are late or missing. Preserves real stop states, releases route resources using the actual time plus declared turnaround buffer, and leaves reconciliation pending. Does not confirm warehouse receipt or close a Picking.',
  '/routes/{id}/reconcile': 'Admin/operator records a manual declaration for every exact visit/source line, with an owner and next action for each remaining operation. Captures cargo location or explicit unknown, and validates readiness and existing repeat bookings. Does not credit work, bypass damage holds, create repeat bookings or receive goods at the warehouse.',
  '/routes/{id}/warehouse-receipts': 'Record a separate, versioned warehouse receipt for exact visit/source-line cargo quantities. Actual return is required. Collection at the customer and warehouse acceptance remain distinct facts; quantities cannot be received twice beyond the declared available cargo.',
  '/routes/{id}/close': 'Admin/operator closes a returned route after reconciliation and its checks. Any permitted exception requires an explicit exceptionReason and remains in history. Unfinished obligations stay on their original Pickings; closing a route does not finish deliveries or silently mark goods received.',
  '/crew/routes': 'Up to 200 recent published routes for the currently enabled actual participant. Draft and cancelled routes are excluded. Current assignments and file access are enforced by the backend; removed participants lose access.',
  '/crew/routes/{id}': 'Authorized assigned-route queue with current version, exact work scope, saved unloading entrances, customer windows, estimated ETA, vehicle, responsible participant and action capabilities. Existing protected visit cards expose scoped instructions, drawings and reports.',
  '/crew/routes/{id}/depart': 'Only the route responsible participant or assigned participant-driver records departure. The next stop must be ready and customer-confirmed; prior trips and return buffers must permit it. Linked visit Start remains blocked before departure and outside the current stop order.',
  '/crew/routes/{id}/returning': 'Only the route responsible participant or assigned participant-driver starts the return journey after all stops are terminal. An unfinished stop needs a dispatcher decision. Resources remain occupied until actual return.',
  '/crew/routes/{id}/return': 'Only the route responsible participant or assigned participant-driver records physical return. An actual timestamp and optional note may be sent even with missing reports. Return and warehouse acceptance are separate; missing reports remain visible for dispatcher reconciliation.',
  '/routes/publication-capability': 'Reports the default-off rollout gate. Publication review is read-only and remains available. Enable publication only after departure, cancellation and actual-return controls have passed acceptance on the intended stand.',
  '/routes/{id}/publication-review': 'Review every saved route stop as an exact new scope or explicit booked appointment. Includes tasks, actual participants, responsibility, approximate timeline and live feasibility. Does not reserve or mutate anything; returns a fingerprint for Publish.',
  '/routes/{id}/publish': 'Admin/operator atomic publication under the shared scheduling lock. Requires a saved draft version, exact reviewed work/appointment selections, fresh fingerprint, stable request ID and estimate acknowledgement. Creates all visits, memberships and full-trip reservations or none. Customer confirmation remains separate; same successful command retries without duplicated effects. The default-off rollout flag must be explicitly enabled after route execution acceptance.',
  '/routes/{id}/publication': 'Read the immutable publication identity, current status and exact linked visit IDs, or null when still a draft.',
  '/routes': 'List recent draft routes and teaching depots. Creating a draft does not book visits or reserve resources. Repeating the original request ID and input returns the current draft.',
  '/routes/jobs': 'Open delivery, installation and collection by source line. With an anchor, returns geocoded jobs in straight-line radius order. remainingWorkEstimate shares the list estimator: local team minutes per source unit, or explicitly provisional source-total minutes scaled by equally weighted remaining unit-operations, rounded up. Mixed provenance, missing rates and stale local contexts remain explicit. suggestedWorkMinutes is null for unknown, zero or over-1440-minute work; the full estimate is retained.',
  '/routes/preview': 'Recalculate ETA, selected-work duration and return. Explicit per-stop window semantics distinguish arrival from work completion; missing semantics remain unknown. Feasibility checks actual participants, task skills, date-specific declared shifts/breaks/absences, external confirmations and live resource reservations through the return, plus an explicit transfer buffer. Legacy drafts remain readable but missing data never means feasible. workFingerprint identifies the current selected work and its relevant local rates. remaining_estimate recomputes selected remaining quantities using local operation rates, or an explicitly provisional source-total proportional fallback, with local/mixed/source provenance; stale or missing required rates stay unknown. manual preserves the entered duration. This preview never books resources.',
  '/routes/suggest-order': 'Read-only bounded comparison of stop orders with the same directed travel matrix and live feasibility inputs. Keeps all selected work, people, vehicle, depots and windows. The configured objective is explicit; initial UI uses travel_minutes. Manual estimates require comparable reviewed directions. No Google provider, booking, save or automatic apply. Results are estimates, not a proof of optimality; compare fingerprint and recheck after resource or work changes.',
  '/routes/{id}': 'Read a saved draft with current remaining work or update it using its current version.',
  '/deliveries': 'The list redacts drawn signatures as null. planning describes operational status, active visits and crew snapshots, and a provisional remaining-work estimate. Filters apply before pagination and sidebar counts reflect all deliveries. Geographic missing flags cannot accompany a value for the same field. Outside the Inbox, search matches customer, Picking and sales order references. crewId and inclusive Europe/Rome dateFrom/dateTo match the same visit. Planned and Assigned use booked visits, In progress uses started visits, and other open views use non-cancelled visits. Completed uses the delivery completion date and completed visit assignments. Issues supports issueType for open issues, and Return visit required supports returnStatus for unresolved requests. In operational views, geographic choices use the local delivery catalogue. Their counts and team counts are scoped to the current view and other applicable filters before pagination and can be zero. Teams come from the directory and relevant visit history. Geographic options cascade from city to province to postal code. matchingGeographyFacets uses the full geographic catalogue in operational views for dependent choices. Inbox area bounds require all four coordinates, south<north and west<east. The map area uses confirmed entrances before references. area.excludedMissingCoordinates counts otherwise matching deliveries without usable points. Inbox geographic facets ignore search and keep explicit missing values. Synthetic province and postal-code data applies only to its current source customer and address.',
  '/deliveries/map': 'All matching Inbox jobs in the existing 5000-record local dataset limit, without list pagination. Uses the same geographic/search/area filters as the list. Current confirmed entrances override reference coordinates. Without area bounds, unusable coordinates remain in missingCoordinates. With bounds, they are excluded and reported in area.excludedMissingCoordinates; total is the number inside the area. Overlapping points retain separate delivery IDs. No geocoding, map tiles, external routing or Google calls are performed.',
  '/deliveries/{id}/entrance': 'Read or explicitly confirm an independently verified unloading point for the current source customer and address. Confirmation requires the current delivery and entrance versions and is reused by route planning for matching destinations.',
  '/deliveries/{id}/entrance/suggestion': 'Get a transient address reference point. The server resolves the current address from the authorized delivery, and rejects an outdated address key. The suggested point is never persisted by this operation.',
  '/deliveries/{id}/geocoding': 'GET reads saved address geocoding without external requests. POST locates the current authorized source address through Geoapify, reusing cached results and enforcing persistent rate/daily limits. Only a high-confidence building match is accepted automatically. Approximate candidates need explicit review. Coordinates remain in the application database; Odoo and delivery versions are unchanged.',
  '/deliveries/{id}/geocoding/accept': 'Accept the saved approximate address candidate using its record version and the current delivery version/address key. This does not confirm the unloading entrance and cannot supply arbitrary coordinates.',
  '/calendar': 'Calendar entries include resolved destination city, province and postal code, using the same address-bound geography as the delivery list. Missing values remain null. Results redact drawn signatures as null. Authorized delivery details retain the original signatures.',
  '/calendar/filter-options': 'Read-only global calendar filter catalogue, independent of date range, appointments, delivery status and pagination. Destination triplets aggregate all local deliveries case-insensitively, with counts of deliveries. Includes every current crew, including disabled and unassigned crews. Contains no participant credentials, customer contacts or signatures.',
  '/crew/visits': `Up to ${CREW_VISIT_LIST_LIMIT} assigned visits. Booked and in-progress visits come first, earliest start first. Completed and failed visits then appear most recent first. Cancelled visits are hidden.`,
  '/crew/visits/{id}': 'Only actual participants can open this visit. Tasks and crew names are scoped to their assignment. Current transport uses active allocations. The confirmation status is derived from the current visit window; legacy started/completed visits may have no confirmation record. The version is the current delivery version for mutations. A finish result must explain every planned source-line operation whose actual quantity is below the visit plan; omitted actual quantities count as zero.',
  '/crew/visits/{id}/start': 'Starts a booked visit after recorded customer confirmation and current work-scope review. A linked route must have departed and this must be its next unfinished stop. Occupied resources and actual-return buffers also block standalone starts. Installation requires stock already at the customer plus delivery planned on this same visit; other future visits do not count as delivered stock.',
  '/crew/visits/{id}/checklist/{checklistId}': 'Sets one item on the participant’s own assignment during an in-progress visit. Items waived by an operator are locked.',
  '/crew/visits/{id}/issues': 'Reports a problem during an in-progress visit with one required JPEG or PNG photo, encoded as bare base64 and limited to 5 MiB decoded. The attachment is available only through the existing private Backoffice file route.',
  '/crew/visits/{id}/attempt-failure': 'The selected responsible participant closes a started visit because the customer was absent and no goods or work were handed over. A reason is required. The failure credits zero goods, needs no signatures or completion photos, and stays in delivery history. Any linked return request becomes eligible for booking again.',
  '/crew/visits/{id}/documents/{fileId}': 'Downloads a private document for a booked or in-progress visit. Requires a current assignment and scope covering the delivery, visit and linked product line.',
  '/deliveries/{id}/services': 'Sets the default service or overrides one unprocessed product line. A null line override inherits the default. Recorded line work preserves its service. The plan is locked while a visit is in progress.',
  '/deliveries/{id}/work-times': 'Sets local team elapsed minutes per source unit for each required operation of this exact source line. Nullable integer rates are 1–1440; all-null clears the override. Uses the delivery version and operator authorization. Local values survive reimport; quantities rescale while product, order, UoM or destination changes require review and re-save. Closed deliveries, source review and work currently in progress are protected. Source snapshots, published route timings and prior reports remain unchanged. lineWorkTimes returns saved inputs, current remaining estimates and their provenance.',
  '/deliveries/{id}/source-review': 'Shows the accepted source and one deduplicated pending update with exact differences, source revision coverage and reconciliation blockers. External source documents are not mapped. Admin/operator may accept a compatible candidate or explicitly keep the accepted scope with a reason, current delivery version and stable request ID. Older row revisions cannot regress accepted data; missing/ineligible/incomplete records cannot be approved. Published or started work must finish its lifecycle before source acceptance. Started Crew reports continue against accepted work; new planning/start/closure waits for review. Local work choices, signed results and published snapshots remain preserved.',
  '/deliveries/{id}/work-quantities': 'Sets the total required quantities for each operation of one exact order line. Uses integer milli-quantities, current delivery version and an operator explanation. Null restores the line service defaults. Totals must cover completed and reserved work. History records the prior and new totals and the source line.',
  '/deliveries/{id}/prior-work': 'Confirms work completed before this application for this exact physical picking line. Requires an operator, optimistic version, idempotent requestId, explicit current-picking acknowledgement, source reference and explanation. Integer milli-quantities replace the previous confirmed balance through an immutable revision; they are never inferred from Odoo order totals or summed across revisions. Unknown differs from confirmed zero. Planned or recorded local work locks edits. Source identity, UoM and quantity conflicts block further planning and closure. Crew reports and their signatures remain separate; a fully confirmed opening balance may close without an invented visit.',
  '/deliveries/{id}/work-readiness/{sourceLineId}': 'An authenticated backoffice operator explicitly releases all current damage holds on this source line with a required explanation. Preserves the report and issue history; resolving an issue does not release the hold. Booking and starting affected work remain blocked until this confirmation. New damage creates a new hold.',
  '/crew/visits/{id}/finish': `Only the responsible participant can finish a started visit. Send actual work in thousandths of a source-line unit and the responsible participant drawing. Send either a distinct named customer drawing or signatureRefusal with a reason and at least one positive actual operation. Include one to ${MAX_VISIT_EVIDENCE} private JPEG or PNG completion photos as bare base64, up to 5 MiB per file and ${CREW_FINISH_PHOTOS_MAX_BYTES / (1024 * 1024)} MiB decoded in total. If the customer prohibited photos, provide signatureRefusal.noPhotoReason and an empty photo list. The JSON body limit is ${CREW_FINISH_JSON_MAX_BYTES / (1024 * 1024)} MiB. A legacy started visit without a recorded start requires an explicit UTC/offset actual start. Crew responses omit drawings and photo contents. An unreviewed refusal blocks delivery closure.`,
  '/deliveries/{id}/appointments/{appointmentId}/results/{resultId}/signature-refusal-review': 'A Backoffice administrator or operator confirms the original Crew result or records lower verified quantities for its original lines. Provide the current version, stable request ID and reason. Review preserves the original report, photos and Crew signature and does not create a customer signature.',
  '/deliveries/{id}/appointments/{appointmentId}/responsible': 'Backoffice administrators and operators explicitly choose one enabled participant from the actual staffing for a booked or in-progress visit. Removing that participant through a staffing change clears the designation.',
  '/deliveries/{id}/appointments': 'Book an explicit nonempty list of source-line operations and quantities in thousandths of a source-line unit. The atomic booking reserves available remaining work; simultaneous visits cannot reserve the same quantity twice. Installation-only work requires an explicit customer-stock confirmation. Future installation may be planned before delivery, but starting it requires available goods. Existing unreviewed legacy visits block guessing their reserved work.',
  '/deliveries/{id}/appointments/{appointmentId}/work-scope': 'Review or change a booked visit using the current delivery version, a stable request ID and a reason. An unscoped legacy in-progress visit with no results may be explicitly reviewed; existing started scopes are immutable. Revalidates remaining work, stores source/service snapshots, and invalidates prior customer confirmation. Completed history is never assigned an invented plan.',
};

const routes=[
  ['get','/auth/me',null],['post','/auth/login',z.object({email:z.string().email(),password:z.string()}).strict()],['post','/auth/logout',z.object({}).strict()],
  ['get','/crew/auth/me',null],['post','/crew/auth/login',CrewLoginInput],['post','/crew/auth/logout',CrewLogoutInput],
  ['get','/crew/visits',null],['get','/crew/visits/{id}',null],
  ['get','/crew/visits/{id}/documents/{fileId}',null],
  ['post','/crew/visits/{id}/start',CrewStartInput],['patch','/crew/visits/{id}/checklist/{checklistId}',CrewChecklistInput],
  ['post','/crew/visits/{id}/issues',z.union([CrewIssueInput, StagedUploadReference])],
  ['post','/crew/visits/{id}/issues/upload',StagedUploadRequest],
  ['post','/crew/visits/{id}/finish',z.union([CrewFinishInput, StagedUploadReference])],
  ['post','/crew/visits/{id}/finish/upload',StagedUploadRequest],
  ['post','/crew/visits/{id}/attempt-failure',CrewAttemptFailureInput],
  ['get','/crew/routes',null],['get','/crew/routes/{id}',null],
  ['post','/crew/routes/{id}/depart',RouteActionInputSchema],['post','/crew/routes/{id}/returning',RouteActionInputSchema],
  ['post','/crew/routes/{id}/return',RouteReturnInputSchema],
  ['get','/deliveries',null],['get','/deliveries/map',null],['get','/deliveries/{id}',null],['patch','/deliveries/{id}/instructions',InstructionsInput],
  ['get','/deliveries/{id}/entrance',null],['patch','/deliveries/{id}/entrance',ConfirmEntranceInputSchema],
  ['post','/deliveries/{id}/entrance/suggestion',AddressSuggestionInputSchema],
  ['get','/deliveries/{id}/geocoding',null],['post','/deliveries/{id}/geocoding',GeocodingInputSchema],
  ['post','/deliveries/{id}/geocoding/accept',GeocodingAcceptInputSchema],
  ['patch','/deliveries/{id}/services',ChangeServiceInput],
  ['patch','/deliveries/{id}/work-times',ChangeWorkTimesInput],
  ['patch','/deliveries/{id}/work-quantities',ChangeWorkQuantitiesInput],
  ['patch','/deliveries/{id}/prior-work',ConfirmPriorWorkInput],
  ['get','/deliveries/{id}/source-review',null],['post','/deliveries/{id}/source-review',SourceReviewInputSchema],
  ['get','/dispatcher/owners',null],['get','/dispatcher/queue',null],['get','/dispatcher/queue/{key}',null],['patch','/dispatcher/queue/{key}',DispatcherUpdateSchema],
  ['get','/planning/locations',null],['post','/planning/locations',PlanningLocationCreateSchema],
  ['get','/planning/locations/{id}',null],['patch','/planning/locations/{id}',PlanningLocationUpdateSchema],
  ['get','/planning/calendar',null],['post','/planning/calendar',CalendarCreateSchema],
  ['get','/planning/calendar/{id}',null],['patch','/planning/calendar/{id}',CalendarUpdateSchema],
  ['get','/planning/time-standards',null],['post','/planning/time-standards',CreateTimeStandardSchema],
  ['get','/planning/time-standards/{id}',null],['patch','/planning/time-standards/{id}',UpdateTimeStandardSchema],
  ['post','/deliveries/{id}/work-times/standard',ApplyTimeStandardSchema],
  ['post','/deliveries/{id}/appointments',BookInput],['patch','/deliveries/{id}/appointments/{appointmentId}',MoveInput],
  ['patch','/deliveries/{id}/appointments/{appointmentId}/work-scope',WorkScopeInput],
  ['post','/deliveries/{id}/appointments/{appointmentId}/assign',AssignInput],['post','/deliveries/{id}/appointments/{appointmentId}/cancel',ReasonInput],
  ['post','/deliveries/{id}/appointments/{appointmentId}/confirm-customer',VersionSchema.strict()],
  ['patch','/deliveries/{id}/appointments/{appointmentId}/responsible',ResponsibleParticipantInput],
  ['get','/deliveries/{id}/appointments/{appointmentId}/transport/availability',null],
  ['post','/deliveries/{id}/appointments/{appointmentId}/transport',TransportCreateInput],
  ['post','/deliveries/{id}/appointments/{appointmentId}/transport/{allocationId}/replace',TransportReplaceInput],
  ['post','/deliveries/{id}/appointments/{appointmentId}/transport/{allocationId}/cancel',TransportCancelInput],
  ['get','/deliveries/{id}/appointments/{appointmentId}/participants',null],['patch','/deliveries/{id}/appointments/{appointmentId}/participants',StaffingInput],
  ['post','/deliveries/{id}/appointments/{appointmentId}/checklist/{checklistId}/waive',ReasonInput],
  ['post','/deliveries/{id}/appointments/{appointmentId}/results/{resultId}/signature-refusal-review',SignatureRefusalReviewInput],
  ['post','/deliveries/{id}/issues',VersionSchema.extend({type:z.enum(['damage','missing_parts','access','other']),description:z.string(),itemIds:z.array(z.number().int()),notes:z.string().nullable().optional(),appointmentId:z.string().uuid().optional()}).strict()],
  ['patch','/deliveries/{id}/work-readiness/{sourceLineId}',WorkReadinessInput],
  ['patch','/deliveries/{id}/issues/{issueId}/notes',VersionSchema.extend({notes:z.string().nullable()}).strict()],
  ['post','/deliveries/{id}/issues/{issueId}/resolve',ResolveInput],['post','/deliveries/{id}/returns',VersionSchema.extend({appointmentId:z.string().uuid(),reason:z.string(),remainingWork:z.string(),notes:z.string().nullable().optional()}).strict()],
  ['patch','/deliveries/{id}/returns/{returnId}/notes',VersionSchema.extend({notes:z.string().nullable(),photoIds:z.array(z.string().uuid())}).strict()],
  ['post','/deliveries/{id}/returns/{returnId}/resolve',ResolveInput],['post','/deliveries/{id}/complete',VersionSchema.strict()],['post','/deliveries/{id}/reopen',ReasonInput],
  ['get','/crews',null],['post','/crews',CrewCreateInput],['patch','/crews/{id}',CrewUpdateInput],
  ['get','/crews/{id}',null],['delete','/crews/{id}',VersionSchema.strict()],
  ['get','/participants',null],['post','/participants',CreateParticipantInput],['patch','/participants/{id}',UpdateParticipantInput],
  ['get','/participants/{id}',null],['delete','/participants/{id}',VersionSchema.strict()],
  ['patch','/participants/{id}/skills',ParticipantSkillsInput],
  ['get','/skills',null],['get','/skills/{id}',null],['post','/skills',SkillCreateInput],['patch','/skills/{id}',SkillUpdateInput],['delete','/skills/{id}',VersionSchema.strict()],
  ['get','/vehicles',null],['get','/vehicles/{id}',null],['post','/vehicles',VehicleCreateInput],['patch','/vehicles/{id}',VehicleUpdateInput],['delete','/vehicles/{id}',VersionSchema.strict()],
  ['get','/participants/{id}/calendar',null],
  ['get','/templates',null],['post','/templates',TaskTemplateSchema.omit({id:true,version:true})],['patch','/templates/{id}',TaskTemplateUpdateInput],
  ['get','/templates/{id}',null],['delete','/templates/{id}',VersionSchema.strict()],
  ['get','/calendar/filter-options',null],['get','/calendar',null],['get','/imports',null],['post','/imports',z.object({}).strict()],
  ['post','/deliveries/{id}/files',z.union([UploadSchema, StagedUploadReference])],
  ['post','/deliveries/{id}/files/upload',StagedUploadRequest],
  ['get','/deliveries/{id}/files/{fileId}',null],
  ['get','/routes',null],['get','/routes/jobs',null],['post','/routes/preview',RoutePreviewInputSchema],['post','/routes/suggest-order',RouteSuggestInputSchema],
  ['get','/routes/{id}',null],['post','/routes',RouteCreateInputSchema],['patch','/routes/{id}',RouteUpdateInputSchema],
  ['get','/routes/publication-capability',null],['get','/routes/{id}/publication',null],
  ['post','/routes/{id}/publication-review',PublicationReviewInputSchema],['post','/routes/{id}/publish',PublishInputSchema],
  ['get','/routes/reconciliation-owners',null],['get','/routes/{id}/operations',null],['get','/routes/{id}/revisions/{version}',null],
  ['post','/routes/{id}/depart',RouteReasonInputSchema],['post','/routes/{id}/amend-review',RouteAmendReviewInputSchema],
  ['post','/routes/{id}/amend',RouteAmendInputSchema],['post','/routes/{id}/cancel',RouteCancelInputSchema],
  ['post','/routes/{id}/abort',RouteReasonInputSchema],['post','/routes/{id}/stops/{appointmentId}/skip',RouteReasonInputSchema],
  ['post','/routes/{id}/returning',RouteReasonInputSchema],['post','/routes/{id}/return',RouteReturnInputSchema],
  ['post','/routes/{id}/reconcile',RouteReconcileInputSchema],['post','/routes/{id}/warehouse-receipts',RouteWarehouseReceiptInputSchema],
  ['post','/routes/{id}/close',RouteCloseInputSchema],
] as const;
export function apiDocument() {
  const paths:Record<string,Record<string,unknown>>={};
  for(const [method,path,body] of routes){
    const parameters:unknown[]=[...path.matchAll(/\{(\w+)\}/g)].map((match)=>({name:match[1],in:'path',required:true,schema:match[1]==='version'?{type:'integer',minimum:1}
      :match[1]==='key'?{type:'string',pattern:'^[a-f0-9]{64}$'}:path==='/planning/locations/{id}'?z.toJSONSchema(PlanningLocationIdSchema):{type:'string',format:'uuid'}}));
    if(path==='/deliveries') for(const [name,schema] of Object.entries(DeliveryListQuerySchema.shape)) parameters.push({name,in:'query',schema:z.toJSONSchema(schema)});
    if(path==='/dispatcher/queue') for(const [name,schema] of Object.entries(DispatcherQuerySchema.shape)) parameters.push({name,in:'query',schema:z.toJSONSchema(schema)});
    if(path==='/planning/calendar') for(const [name,schema] of Object.entries(CalendarQueryFieldsSchema.shape)) parameters.push({name,in:'query',required:name==='startsAt'||name==='endsAt',schema:z.toJSONSchema(schema)});
    if(path==='/deliveries/map') for(const [name,schema] of Object.entries(DeliveryMapQuerySchema.shape)) parameters.push({name,in:'query',schema:z.toJSONSchema(schema)});
    if(path==='/routes/jobs') parameters.push({name:'search',in:'query',schema:{type:'string',maxLength:100}},
      {name:'anchorId',in:'query',schema:{type:'string',format:'uuid'}},
      {name:'radiusKm',in:'query',schema:{type:'number',minimum:1,maximum:50,default:10},description:'Requires an anchor; measured in a straight line.'});
    if(path==='/calendar'||path==='/participants/{id}/calendar') for(const name of ['from','to']) parameters.push({name,in:'query',required:true,schema:{type:'string',format:'date-time'},description:`Explicit offset; half-open range at most ${CALENDAR_MAX_DAYS} days`});
    if(path.endsWith('/transport/availability')) for(const name of ['from','to']) parameters.push({name,in:'query',required:true,schema:{type:'string',format:'date-time'},description:`Explicit offset; half-open transport interval at most ${TRANSPORT_MAX_DAYS} days, covering the complete visit. Current appointment is excluded from conflicts.`});
    const crew=path.startsWith('/crew/');
    const stagedUpload=path.endsWith('/upload');
    const lifecycleResponse=routeLifecycleResponses[path];
    const response=stagedUpload?StagedUploadResponse:lifecycleResponse??(method==='delete'?DirectoryDeletionSchema:path.startsWith('/auth/')?(path==='/auth/logout'?z.object({ok:z.literal(true)}):User)
      :path.startsWith('/crew/auth/')?(path==='/crew/auth/logout'?CrewLogoutResult:CrewProfileSchema)
      :path==='/crew/visits'?CrewVisitListSchema:path.startsWith('/crew/visits/')?CrewVisitDetailSchema
      :path==='/deliveries/{id}/source-review'&&method==='get'?SourceReviewSchema
      :path==='/dispatcher/owners'?z.array(DispatcherOwnerSchema):path==='/dispatcher/queue'?DispatcherListSchema:path==='/dispatcher/queue/{key}'?DispatcherDetailSchema
      :path==='/planning/locations'&&method==='get'?PlanningLocationsSchema:path.startsWith('/planning/locations')?PlanningLocationDetailSchema
      :path==='/planning/calendar'&&method==='get'?CalendarListSchema:path.startsWith('/planning/calendar')?CalendarDetailSchema
      :path==='/planning/time-standards'&&method==='get'?z.array(TimeStandardSchema).max(1000):path==='/planning/time-standards/{id}'&&method==='get'?TimeStandardDetailSchema:path.startsWith('/planning/time-standards')?TimeStandardSchema
      :path==='/deliveries'?List:path==='/deliveries/map'?DeliveryMapSchema:path==='/calendar'?Calendar:path==='/calendar/filter-options'?CalendarFilterOptionsSchema:path==='/participants/{id}/calendar'?ParticipantCalendarSchema
      :path==='/deliveries/{id}/geocoding'||path==='/deliveries/{id}/geocoding/accept'?GeocodingResponseSchema
      :path==='/deliveries/{id}/entrance'?EntranceResponseSchema:path==='/deliveries/{id}/entrance/suggestion'?AddressSuggestionResponseSchema
      :path==='/crews'||path==='/crews/{id}'?(method==='get'&&path==='/crews'?z.array(CrewSchema):CrewSchema)
      :path==='/participants'||path==='/participants/{id}'?(method==='get'&&path==='/participants'?z.array(ParticipantSchema).max(5000):ParticipantSchema)
      :path==='/participants/{id}/skills'?ParticipantSchema
      :path==='/skills'||path==='/skills/{id}'?(method==='get'&&path==='/skills'?z.array(SkillSchema).max(5000):SkillSchema)
      :path==='/vehicles'||path==='/vehicles/{id}'?(method==='get'&&path==='/vehicles'?z.array(VehicleSchema).max(5000):VehicleSchema)
      :path.endsWith('/transport/availability')?TransportAvailabilitySchema
      :path==='/deliveries/{id}/appointments/{appointmentId}/participants'&&method==='get'?AvailabilitySchema
      :path==='/templates'||path==='/templates/{id}'?(method==='get'&&path==='/templates'?z.array(TaskTemplateHttp):TaskTemplateHttp)
      :path==='/routes/publication-capability'?z.object({enabled:z.boolean(),reason:z.string().nullable()}).strict()
      :path==='/routes/{id}/publication-review'?PublicationReviewSchema
      :path==='/routes/{id}/publish'?PublicationSummarySchema:path==='/routes/{id}/publication'?PublicationDetailSchema.nullable()
      :path==='/routes/jobs'?RouteJobsSchema:path==='/routes/preview'?RoutePreviewSchema:path==='/routes/suggest-order'?RouteSuggestionSchema
      :path==='/routes'&&method==='get'?RouteDraftListSchema:path.startsWith('/routes')?RouteDetailSchema
      :path==='/imports'?(method==='get'?z.array(ImportSchema):ImportSchema):Detail);
    const responseSchema=response===Detail?{$ref:'#/components/schemas/DeliveryDetail'}:response===List?{$ref:'#/components/schemas/DeliveryList'}:z.toJSONSchema(response);
    const success={description:'Successful operation',content:{'application/json':{schema:responseSchema}}};
    const crewMutation = crew && method!=='get' && path.startsWith('/crew/visits/');
    const description = stagedUpload
      ? 'Available on Vercel. Request a short-lived private PUT URL for the byte size of the original JSON body. PUT that JSON to the returned URL with application/json, then send uploadId and expiresAt to the corresponding command endpoint.'
      : lifecycleResponse && method!=='get' && path!=='/routes/{id}/amend-review'
      ? `${routeDescriptions[path]} Retrying the identical command with its original request ID, version and timestamp returns the current route without duplicating effects. Changed input requires a new request ID. A stale route version returns a conflict.`
      : crewMutation
      ? `${routeDescriptions[path]} Retrying the same request ID and command returns the current visit without applying the command again. The version may be refreshed on a retry.`
      : routeDescriptions[path];
    const operation={summary:method.toUpperCase()+' '+path,description:method==='delete'?'Admin or operator. Deletes an unused directory record with its current version. References in delivery history, route drafts or resource reservations block deletion; disable the record instead. Participants must first leave their default crew. Deleting an unused crew detaches its roster without deleting people. Historical snapshots are never rewritten.':description,security:path.endsWith('/auth/login')?[]:crew?[{crewSession:[]}]:[{session:[]}],parameters,
      ...(body?{requestBody:{required:true,content:{'application/json':{schema:z.toJSONSchema(body,{io:'input'})}}}}:{}),
      responses:{[method==='post'&&!lifecycleResponse&&!['/routes/preview','/routes/suggest-order','/routes/{id}/publication-review','/routes/{id}/publish','/deliveries/{id}/entrance/suggestion','/deliveries/{id}/geocoding','/deliveries/{id}/geocoding/accept'].includes(path)?'201':'200']:path.endsWith('/{fileId}')?{description:'Private attachment',content:{'application/octet-stream':{schema:{type:'string',format:'binary'}}}}:success,'400':{description:'Invalid input'},'401':{description:'Login required'},'403':{description:'Forbidden role or origin'},'404':{description:'Missing record'},'409':{description:path==='/crews'||path==='/crews/{id}'?'Stale version or participant already belongs to another default crew; the message identifies the participant and crew':'Version, resource or domain conflict'},...(path==='/crew/auth/login'?{'429':{description:'Too many simultaneous login attempts'}}:{}),...(path==='/crew/visits/{id}/finish'?{'413':{description:'Request body exceeds the allowed size'}}:{})}};
    const entry=paths[path]??{};entry[method]=operation;paths[path]=entry;
  }
  return {openapi:'3.1.0',info:{title:'Delivery Backoffice local demo',version:'0.7.0',description:'Synthetic Odoo. Cookies require exact configured Origin for mutations. Crew uses a separate host-only session through the same-origin crew frontend proxy. Actual visit participants can start confirmed appointments, update their own checklist and report a problem with a private photo. The selected responsible participant submits a drawn Crew signature and the customer signature or a reason for refusal. Completion photos are required unless the customer prohibited photography and Crew supplies a separate explanation. Backoffice reviews a refusal before closing the delivery. Authorized Backoffice delivery details retain the immutable drawings and earlier signature history. Backoffice admin and operator access the single demo workspace and public participant profiles; admin and operator manage skills, vehicles, crews, participants, participant skill grants and task templates. Participant credential changes affect only Crew accounts; Backoffice users and roles are not editable through these directories. Participant passwords are write-only; hashes never leave the server. Skills belong to participants. Every actual selected person must cover all required enabled skills when assigned or when booked staffing changes; saved task requirements and qualification snapshots preserve history. Disabled required skills block new planning. Visit staffing is atomic and checks current resource availability. Transport uses known physical company or external vehicles and optional independent drivers. Only unstarted booked visits may change transport, using versioned idempotent commands; replacement/cancellation preserves snapshots and reasons. Transport windows cover the visit and remain reserved through the planned return even after service completion. Cancel active transport explicitly before rescheduling. Vehicle maintenance/disable does not cancel existing reservations.'},servers:[{url:'http://127.0.0.1:3001/api'}],paths,components:{securitySchemes:{session:{type:'apiKey',in:'cookie',name:'backoffice_session'},crewSession:{type:'apiKey',in:'cookie',name:CREW_SESSION_COOKIE}},schemas:{Delivery:z.toJSONSchema(DeliverySchema),DeliveryDetail:z.toJSONSchema(Detail),DeliveryList:z.toJSONSchema(List),Source:z.toJSONSchema(SourceSchema),Crew:z.toJSONSchema(CrewSchema),Participant:z.toJSONSchema(ParticipantSchema),Skill:z.toJSONSchema(SkillSchema),Vehicle:z.toJSONSchema(VehicleSchema),TransportAvailability:z.toJSONSchema(TransportAvailabilitySchema),Availability:z.toJSONSchema(AvailabilitySchema),TaskTemplate:z.toJSONSchema(TaskTemplateHttp),File:z.toJSONSchema(FileSchema),Import:z.toJSONSchema(ImportSchema)}}};
}
