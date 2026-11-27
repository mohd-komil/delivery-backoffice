import { z } from 'zod';

export const planningReferenceManagement = {
  canDelete: z.boolean().default(false),
  deleteBlockers: z.array(z.enum(['referenced', 'deleted'])).default([]),
};

export const planningReferenceDeleteSchema = z.object({
  id: z.string().min(1), version: z.number().int().positive(), deleted: z.literal(true),
}).strict();
