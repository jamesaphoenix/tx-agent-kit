import type { DatabaseBinding } from "@tx-agent-kit/runtime";
import { controlTables } from '@tx-agent-kit/organization';
import { createAuth } from '@tx-agent-kit/application';

// Offline schema generation only. No queries run against this binding.
export const auth = createAuth({ schemaOnly:true, control: {} as DatabaseBinding, organizationSchema: controlTables, secret: 'offline-schema-generation-not-a-runtime-secret', baseURL: 'http://localhost:3310' });
