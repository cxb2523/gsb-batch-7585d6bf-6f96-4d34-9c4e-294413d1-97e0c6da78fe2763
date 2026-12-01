import { describe, expect, test } from 'vitest';
import { given } from './query';
import {
    AGGREGATE_TABLE_BINDING_START,
    FILTER_TABLE_BINDING_START,
    TABLE_BINDING_GROUP,
    mapTablesToBindings,
    planTableBindings,
} from './bindings';

// These tests exercise the shared binding/packing rules without a real GPU device:
// they compare the WGSL text each path generates against the binding numbers the
// runtime bind-group code will use.

type StorageDecl = { group: number; binding: number; name: string; type: string };

/** Pull the table storage-buffer declarations out of generated WGSL. */
function storageDecls(code: string): StorageDecl[] {
    return [...code.matchAll(/@group\((\d+)\) @binding\((\d+)\) var<storage,read> (\w+): array<([^>]+)>;/g)].map(
        (m) => ({ group: Number(m[1]), binding: Number(m[2]), name: m[3]!, type: m[4]! })
    );
}

const tables = {
    cells: { A: 'vec2f', B: 'u32' },
    edges: { E: 'vec2u', str: 'f32', Q: 'vec3f' },
} as const;

function filterShader() {
    const { column, clause, select } = given(tables).from('edges');
    return select('$index')
        .where(clause(column('Q.x'), '>', 'threshold'))
        .shaderOnly();
}

function aggregationShader() {
    const { column, table, groupBy } = given(tables).from('edges');
    // group by a pair of u32 components off a vector column, aggregate a scalar and a count
    return groupBy(table('cells').at('E.x').dot('B'), table('cells').at('E.y').dot('B')).sum(
        column('str'),
        '$count',
        '$unused',
        '$unused'
    );
}

describe('shared table binding plan', () => {
    test('filter and aggregation agree on relative binding assignment', () => {
        const filter = storageDecls(filterShader());
        const aggregate = storageDecls(aggregationShader().shader().code);

        // every field of every table gets one binding, in stable declaration order
        expect(filter.map((d) => d.name)).toEqual(['cells_A', 'cells_B', 'edges_E', 'edges_str', 'edges_Q']);
        expect(aggregate.map((d) => d.name)).toEqual(['cells_A', 'cells_B', 'edges_E', 'edges_str', 'edges_Q']);

        // filter reserves 0,1,2; aggregation reserves 0 - otherwise the offsets match exactly
        expect(filter.map((d) => d.binding - FILTER_TABLE_BINDING_START)).toEqual(
            aggregate.map((d) => d.binding - AGGREGATE_TABLE_BINDING_START)
        );
        expect(filter.map((d) => d.binding)).toEqual([3, 4, 5, 6, 7]);
        expect(aggregate.map((d) => d.binding)).toEqual([1, 2, 3, 4, 5]);
    });

    test('scalar and vector columns keep the same shader declaration type in both paths', () => {
        const filter = Object.fromEntries(storageDecls(filterShader()).map((d) => [d.name, d.type]));
        const aggregate = Object.fromEntries(
            storageDecls(aggregationShader().shader().code).map((d) => [d.name, d.type])
        );
        expect(filter).toEqual(aggregate);
        expect(filter).toMatchObject({
            cells_A: 'vec2f',
            cells_B: 'u32',
            edges_E: 'vec2u',
            edges_str: 'f32',
        });
    });

    test('both paths declare every table binding in group 1', () => {
        for (const d of storageDecls(filterShader())) {
            expect(d.group).toBe(TABLE_BINDING_GROUP);
        }
        for (const d of storageDecls(aggregationShader().shader().code)) {
            expect(d.group).toBe(TABLE_BINDING_GROUP);
        }
    });
});

describe('vec3 packing is shared by filter and aggregation', () => {
    test('filter declares vec3 columns as flat scalar arrays and indexes them by *3', () => {
        const shader = filterShader();
        const q = storageDecls(shader).find((d) => d.name === 'edges_Q');
        expect(q).toEqual({ group: 1, binding: 7, name: 'edges_Q', type: 'f32' });
        expect(shader).not.toContain('array<vec3f>');
        // the predicate reads Q.x from the packed array
        expect(shader).toContain('edges_Q[(element)*3+0]');
    });

    test('aggregation declares vec3 columns as flat scalar arrays too', () => {
        const code = aggregationShader().shader().code;
        const q = storageDecls(code).find((d) => d.name === 'edges_Q');
        expect(q).toEqual({ group: 1, binding: 5, name: 'edges_Q', type: 'f32' });
        expect(code).not.toContain('array<vec3f>');
    });

    test('aggregation reads vec3 components with the same *3 stride', () => {
        const { column, table, groupBy } = given(tables).from('edges');
        // Q.x (f32) as the summed value; the layout accepts scalar-typed subjects
        const mod = groupBy(table('cells').at('E.x').dot('B'), table('cells').at('E.y').dot('B')).sum(
            column('Q.x'),
            '$count',
            '$unused',
            '$unused'
        );
        const code = mod.shader().code;
        expect(code).toContain('edges_Q[(element)*3+0]');
        expect(code).not.toContain('array<vec3f>');
    });
});

describe('multi-table, multi-field binding plans', () => {
    test('bindings are unique, contiguous, and start where each path expects', () => {
        const filterPlan = planTableBindings(tables, {
            group: TABLE_BINDING_GROUP,
            bindingStart: FILTER_TABLE_BINDING_START,
        });
        const aggregatePlan = planTableBindings(tables, {
            group: TABLE_BINDING_GROUP,
            bindingStart: AGGREGATE_TABLE_BINDING_START,
        });

        const count = Object.values(tables).reduce((n, t) => n + Object.keys(t).length, 0);
        expect(filterPlan.fields).toHaveLength(count);
        expect(aggregatePlan.fields).toHaveLength(count);

        const filterBindings = filterPlan.fields.map((f) => f.binding);
        const aggregateBindings = aggregatePlan.fields.map((f) => f.binding);
        expect(new Set(filterBindings).size).toBe(count);
        expect(new Set(aggregateBindings).size).toBe(count);
        expect(filterBindings).toEqual([3, 4, 5, 6, 7]);
        expect(aggregateBindings).toEqual([1, 2, 3, 4, 5]);
        expect(filterPlan.nextBinding).toBe(8);
        expect(aggregatePlan.nextBinding).toBe(6);
    });

    test('shader declarations match the plan binding numbers exactly', () => {
        const plan = planTableBindings(tables, {
            group: TABLE_BINDING_GROUP,
            bindingStart: FILTER_TABLE_BINDING_START,
        });
        const declared = new Map(storageDecls(filterShader()).map((d) => [d.name, d.binding]));
        const expected = new Map(plan.fields.map((f) => [`${f.table}_${f.field}`, f.binding]));
        expect(declared).toEqual(expected);
    });

    test('runtime bind groups use the same numbers the shader declares', () => {
        const shader = aggregationShader().shader();
        const plan = planTableBindings(tables, {
            group: TABLE_BINDING_GROUP,
            bindingStart: AGGREGATE_TABLE_BINDING_START,
        });
        // the shader carries the exact lookups buildRunner will use at runtime
        expect(shader.bindingLookups).toEqual(plan.lookups);

        // stand-ins for GPUBuffers - mapTablesToBindings only pairs resources with numbers
        const fakeBuffers = Object.fromEntries(
            Object.entries(tables).map(([t, fields]) => [
                t,
                Object.fromEntries(Object.keys(fields).map((f) => [f, { id: `${t}.${f}` }])),
            ])
        ) as unknown as Parameters<typeof mapTablesToBindings>[0];

        const runtime = mapTablesToBindings(fakeBuffers, shader.bindingLookups);
        const declared = storageDecls(shader.code);
        expect(runtime).toHaveLength(declared.length);
        for (const d of declared) {
            const match = runtime.find(
                (r) => (r.resource as unknown as { id: string }).id === d.name.replace('_', '.')
            );
            expect(match, `no runtime binding for ${d.name}`).toBeDefined();
            expect(match!.binding).toBe(d.binding);
        }
    });
});
