import { sql } from 'drizzle-orm';
import { check,index,integer,tenantTable,text,uniqueIndex } from '@tx-agent-kit/runtime/schema';
export const features = tenantTable('feature_requests', {
  id: text('id').primaryKey(), tenantId: text('tenant_id').notNull(), userId: text('user_id').notNull(), title: text('title').notNull(), description: text('description').notNull().default(''),
  status: text('status', { enum: ['planned', 'in_progress', 'done', 'open'] }).notNull().default('open'), createdAt: integer('created_at').notNull()
}, t => [index('features_tenant_idx').on(t.tenantId, t.createdAt), uniqueIndex('features_tenant_id_idx').on(t.tenantId, t.id), check('feature_status_valid', sql`${t.status} in ('planned','in_progress','done','open')`), check('feature_title_valid', sql`length(trim(${t.title})) between 1 and 200`)]);
export const votes = tenantTable('feature_votes', {
  id: text('id').primaryKey(), tenantId: text('tenant_id').notNull(), featureId: text('feature_id').notNull(), userId: text('user_id').notNull(), createdAt: integer('created_at').notNull()
}, t => [uniqueIndex('feature_vote_unique').on(t.tenantId, t.featureId, t.userId)]);
export const tenantTables = { features, votes };
