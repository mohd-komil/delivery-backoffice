import * as content from './messages/dispatcher-content';
import type { Locale } from './config';

const fixedText = new Map<string, keyof typeof content.en>([
  ["Correct the placeholder address", 'titlePlaceholderAddress'],
  ["Complete the delivery address", 'titleIncompleteAddress'],
  ["Wait for the address lookup", 'titlePendingAddress'],
  ["Review the suggested map point", 'titleReviewAddress'],
  ["Verify an address that was not found", 'titleNotFoundAddress'],
  ["Retry the address lookup", 'titleFailedAddress'],
  ["Configure address lookup", 'titleUnconfiguredAddress'],
  ["Review the source address", 'titleSourceAddress'],
  ["Ask for a real delivery address in the source workflow. Placeholder addresses must not be geocoded.", 'descriptionPlaceholderAddress'],
  ["Confirm the missing street, city or country in the source workflow before locating this destination.", 'descriptionIncompleteAddress'],
  ["Locate the current address, then confirm the destination and unloading entrance in the delivery.", 'descriptionNotRequestedAddress'],
  ["An address lookup is already running. Refresh its status before requesting another lookup.", 'descriptionPendingAddress'],
  ["Review the suggested point or confirm the unloading entrance in the delivery before planning on the map.", 'descriptionReviewAddress'],
  ["Check the address spelling and postal code in the source workflow, then retry lookup or confirm the unloading entrance.", 'descriptionNotFoundAddress'],
  ["Review the lookup failure and retry when allowed, or confirm the unloading entrance in the delivery.", 'descriptionFailedAddress'],
  ["Ask an administrator to configure address lookup, or confirm a known unloading entrance in the delivery.", 'descriptionUnconfiguredAddress'],
  ["Resolve the pending source review before locating or confirming the current delivery address.", 'descriptionSourceAddress'],
  ['Review customer signature refusal', 'titleRefusal'],
  ['Review the report and evidence in History before closing the delivery.', 'descriptionRefusal'],
  ['Review source and accepted work', 'titleSource'], ['Locate the delivery address', 'titleAddress'], ['Review problem and repeat readiness', 'titleReadiness'], ['Resolve the reported problem', 'titleIssue'], ['Confirm readiness for another visit', 'titleHold'], ['Review completion evidence', 'titleEvidence'], ['Record warehouse receipt', 'titleReceipt'], ['Review returned cargo', 'titleCargo'],
  ['Compare the source update with the accepted plan and recorded work before continuing.', 'descriptionSource'], ['Confirm the destination and unloading entrance before planning the remaining work on a map.', 'descriptionAddress'], ['The damaged product remains blocked until the dispatcher records readiness in its original workflow.', 'descriptionHold'], ['Review the effective report and its signatures or photos in History. A queue note does not approve missing evidence.', 'descriptionEvidence'], ['Verified cargo remains to be received through the route warehouse workflow.', 'descriptionReceipt'], ['Confirm the cargo quantity and custody in the route reconciliation.', 'descriptionCargo'],
]);
export function dispatcherContentKey(value: string): keyof typeof content.en | undefined {
  const fixed = fixedText.get(value); if (fixed) return fixed;
  return isContentKey(value) ? value : undefined;
}
function isContentKey(value: string): value is keyof typeof content.en {
  return Object.hasOwn(content.en, value);
}
export function dispatcherContentText(value: string, locale: Locale): string {
  const key = dispatcherContentKey(value);
  return key ? content[locale][key] : value;
}
export function dispatcherValueKey(value: string) {
  const entries = [['unknown', 'unknownValue'], ['signed', 'signedValue'], ['missing', 'missingValue'], ['refused', 'refusedValue'], ['unavailable', 'unavailableValue'], ['warehouse', 'warehouseValue'], ['vehicle', 'vehicleValue'], ['awaiting_receipt', 'receiptValue'], ['customer', 'customerValue'], ['awaiting_replacement', 'replacementValue']] as const;
  return entries.find(([key]) => key === value)?.[1];
}
