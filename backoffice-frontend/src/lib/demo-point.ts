import { z } from 'zod';

export const demoPointLabelSchema = z.string().trim().max(200).regex(/^DEMO · \S.*$/u);
