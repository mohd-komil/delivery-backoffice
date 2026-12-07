import { z } from 'zod';

export const publicationStatusSchema = z.enum(['published', 'in_progress', 'returning', 'returned', 'closed', 'cancelled']);
export const savedRouteStatusSchema = z.union([z.literal('draft'), publicationStatusSchema]);
