import { controlTables } from '@tx-agent-kit/organization';
import { createAuth } from '@tx-agent-kit/application';

// Offline schema generation only: schemaOnly auth never opens a database.
export const auth = createAuth({ schemaOnly:true, organizationSchema: controlTables, secret: 'offline-schema-generation-not-a-runtime-secret', baseURL: 'http://localhost:3310' });
