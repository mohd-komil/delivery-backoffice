import path from 'node:path';
import { z } from 'zod';
import { rows, type Executor } from '../database/database';
import { MAX_CURRENT_DOCUMENTS } from '../domain/model';

const PositiveId = z.number().int().positive();
export const SourceInstructionSchema = z.object({
  pickingId: PositiveId, sourceLineId: PositiveId, productId: PositiveId,
  configurationId: PositiveId, attachmentId: PositiveId,
  applicability: z.enum(['sale_configuration', 'product_configuration']),
  key: z.string().min(1).max(2048), revision: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type SourceInstruction = z.infer<typeof SourceInstructionSchema>;
export type SourceInstructions = { supported: boolean; documents: SourceInstruction[] };
export type SourceInstructionPickings = { supported: boolean; pickingIds: number[] };
const InstructionFrom = `FROM stock_move m
  JOIN product_product p ON p.id=m.product_id
  JOIN product_configuration c ON c.product_prod_id=p.id
  JOIN product_configuration_attachment a ON a.product_conf_id=c.id`;
const InstructionFilter = "m.state<>'cancel' AND a.type='istr_montaggio'";

/** A product relationship is not proof that its configuration was selected on the sales line. */
export class OdooInstructionsReader {
  private available: { tables: boolean; saleConfiguration: boolean } | undefined;
  constructor(private readonly executor: Executor) {}

  private async shape(): Promise<{ tables: boolean; saleConfiguration: boolean }> {
    if (!this.available) {
      const [shape] = await rows(this.executor, z.object({ tables: z.boolean(), saleConfiguration: z.boolean() }), `
        SELECT to_regclass('product_configuration') IS NOT NULL
          AND to_regclass('product_configuration_attachment') IS NOT NULL AS tables,
          EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('sale_order_line')
            AND attname='product_conf_id' AND NOT attisdropped) AS "saleConfiguration"`);
      if (!shape) throw new Error('Assembly document source shape is unavailable');
      this.available = shape;
    }
    return this.available;
  }

  /** Locate only instruction-bearing Pickings before expensive full source/revision reads. */
  async candidatePickings(pickingIds: readonly number[]): Promise<SourceInstructionPickings> {
    const ids = z.array(PositiveId).max(5000).parse(pickingIds);
    const shape = await this.shape();
    if (!shape.tables) return { supported: false, pickingIds: [] };
    if (!ids.length) return { supported: true, pickingIds: [] };
    // DISTINCT plus the bounded input guarantees at most 5,000 rows without truncating discovery.
    const found = await rows(this.executor, z.object({ pickingId: PositiveId }), `
      SELECT DISTINCT m.picking_id AS "pickingId" ${InstructionFrom}
      WHERE m.picking_id=ANY($1::integer[]) AND ${InstructionFilter}
      ORDER BY m.picking_id`, [ids]);
    return { supported: true, pickingIds: found.map(({ pickingId }) => pickingId) };
  }

  async forPicking(pickingId: number): Promise<SourceInstructions> {
    const shape = await this.shape();
    if (!shape.tables) return { supported: false, documents: [] };
    // Every association follows real IDs. SKU, product names and order headers are never matching keys.
    const documents = await rows(this.executor, SourceInstructionSchema, `
      SELECT m.picking_id AS "pickingId",m.id AS "sourceLineId",m.product_id AS "productId",
        c.id AS "configurationId",a.id AS "attachmentId",
        CASE WHEN ${shape.saleConfiguration ? 'sl.product_conf_id=c.id' : 'FALSE'}
          THEN 'sale_configuration' ELSE 'product_configuration' END AS applicability,
        a.cloudflare_key AS key,
        encode(sha256(convert_to(to_jsonb(a)::text,'UTF8')),'hex') AS revision
      ${InstructionFrom}
      LEFT JOIN sale_order_line sl ON sl.id=m.sale_line_id
      WHERE m.picking_id=$1 AND ${InstructionFilter}
      ORDER BY m.id,c.id,a.id LIMIT $2`, [PositiveId.parse(pickingId), MAX_CURRENT_DOCUMENTS + 1]);
    if (documents.length > MAX_CURRENT_DOCUMENTS) throw new Error(`Assembly documents exceed the ${MAX_CURRENT_DOCUMENTS}-document delivery limit`);
    return { supported: true, documents };
  }
}

/** Store only public CDN paths. Reject credentials, signed queries, traversal and external origins. */
export function instructionKey(input: string): string {
  let key = input;
  if (input.startsWith('https://')) {
    const url = new URL(input);
    if (url.origin !== 'https://cdn.mohd.it' || url.username || url.password || url.search || url.hash) {
      throw new Error('Unsupported assembly document destination');
    }
    key = url.pathname;
  }
  if (input.includes('..') || !/^\/uploads\/attachments\/product\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_() .-]+\.(?:pdf|png|jpe?g|txt)$/i.test(key)
    || key.length > 2048 || key.split('/').some((segment) => segment.startsWith('.'))) {
    throw new Error('Unsupported assembly document path');
  }
  return key;
}

export function instructionFilename(key: string, attachmentId: number): string {
  const basename = path.posix.basename(instructionKey(key));
  return basename.length <= 120 ? basename : `Assembly instructions ${attachmentId}${path.posix.extname(basename).toLowerCase()}`;
}
