import { CreateFeature,FeatureSchema } from '@domains/feature-board';
import { Schema } from 'effect';
import { describe,expect,it } from 'vitest';
describe('Drizzle-derived public contracts', () => {
    it('accepts only bounded non-empty feature titles', () => {
        expect(Schema.decodeUnknownSync(CreateFeature)({ title: 'Ship search', description: 'Search all pages' }).title).toBe('Ship search');
        expect(() => Schema.decodeUnknownSync(CreateFeature)({ title: '', description: '' })).toThrow();
        expect(() => Schema.decodeUnknownSync(CreateFeature)({ title: 'x'.repeat(201), description: '' })).toThrow();
    });
    it('inherits the persisted enum', () => {
        expect(() => Schema.decodeUnknownSync(FeatureSchema)({ id: 'f', tenantId: 'a', userId: 'u', title: 'x', description: '', status: 'invented', createdAt: 1 })).toThrow();
    });
});
