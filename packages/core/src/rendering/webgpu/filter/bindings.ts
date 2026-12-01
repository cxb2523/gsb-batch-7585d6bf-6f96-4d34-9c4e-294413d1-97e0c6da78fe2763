import type { BufferTables, ITable, ScalarType, Tables, WgslType } from './types';

// WebGPU storage buffers cannot contain vec3 columns directly because vec3 has an
// alignment of 16 bytes but a size of 12 - that makes tightly packed arrays of vec3
// impossible in a storage buffer. Instead every vec3 column is uploaded as a flat
// array of scalars (3 per element) and indexed with a *3 stride.
//
// Both the filtering path and the aggregation path must apply that rule, and both
// must agree with the runtime code that builds bind groups. These helpers are the
// single source of truth for:
//   1. which binding number every (table, field) pair gets
//   2. how vec3 columns are declared / indexed in shader text
//   3. how a field's scalar component type is inferred

/** first binding used by table data in the filter shaders (0,1,2 are reserved) */
export const FILTER_TABLE_BINDING_START = 3;
/** first binding used by table data in the aggregation shaders (0 is output dims) */
export const AGGREGATE_TABLE_BINDING_START = 1;
/** all table data lives in bind group 1 in both paths */
export const TABLE_BINDING_GROUP = 1;
/** number of scalars a vec3 column is split into */
export const VEC3_COMPONENTS = 3;

const VEC3_COMPONENT_OFFSET = { x: 0, y: 1, z: 2 } as const;
export type Vec3Component = keyof typeof VEC3_COMPONENT_OFFSET;

export function isVec3Type(type: WgslType): boolean {
    return type.startsWith('vec3');
}

/** the scalar type of a vector type - vec3f -> f32 */
export function componentType(type: WgslType): ScalarType {
    if (type.startsWith('vec')) {
        switch (type.substring(4)) {
            case 'u':
                return 'u32';
            case 'i':
                return 'i32';
            case 'f':
                return 'f32';
        }
    }
    return type as ScalarType;
}

/**
 * The element type used in the WGSL storage-buffer declaration for a column.
 * vec3 columns are split into a flat array of their scalar component type.
 */
export function storageElementType(type: WgslType): WgslType {
    return isVec3Type(type) ? componentType(type) : type;
}

/**
 * Infer the WGSL type of a field reference, applying the same vec3 rule as the
 * storage declarations. A swizzled reference (`Q.x`) is a scalar, a bare vec3
 * reference (`Q`) is still a vec3 in shader expressions (reconstructed from 3
 * scalars in the buffer).
 */
export function fieldType(table: ITable, field: string): WgslType {
    const [column, swizzle] = field.split('.');
    const type = table[column!]!;
    return swizzle ? componentType(type) : type;
}

/** WGSL expression selecting one component of a vec3-packed column */
export function vec3ComponentRef(bufferName: string, index: string, component: Vec3Component | number): string {
    const offset = typeof component === 'number' ? component : VEC3_COMPONENT_OFFSET[component];
    return `${bufferName}[(${index})*${VEC3_COMPONENTS}+${offset}]`;
}

/** WGSL expression reconstructing a vec3 value from a vec3-packed column */
export function vec3Reconstruct(type: WgslType, bufferName: string, index: string): string {
    // the first component is emitted without a "+0" so the generated text stays as it was
    return `${type}(${bufferName}[(${index})*${VEC3_COMPONENTS}],${bufferName}[(${index})*${VEC3_COMPONENTS}+1],${bufferName}[(${index})*${VEC3_COMPONENTS}+2])`;
}

export type FieldBinding = {
    table: string;
    field: string;
    binding: number;
    /** the type as declared in the tables map */
    type: WgslType;
    /** the element type declared in the storage buffer (scalar for vec3) */
    storageType: WgslType;
    /** true when this column is split into a flat scalar array */
    packedVec3: boolean;
};

export type TableBindingPlan = {
    decls: string[];
    bindingLookup: Record<string, number>;
    fields: FieldBinding[];
    numBindings: number;
};

export type BindingPlan = {
    /** shader declarations for every table field, in binding order */
    decls: string;
    /** table name -> field name -> binding number */
    lookups: Record<string, Record<string, number>>;
    fields: FieldBinding[];
    /** the first binding unused after this plan */
    nextBinding: number;
};

/**
 * Assign one binding per (table, field), starting at opts.bindingStart.
 * Fields are taken in stable object-declaration order so that every consumer
 * (shader generation, runtime createBindGroup, type inference) agrees.
 */
export function planTableBinding(
    tableName: string,
    table: ITable,
    opts: { group: number; bindingStart: number }
): TableBindingPlan {
    const { group, bindingStart } = opts;
    const fields: FieldBinding[] = [];
    const bindingLookup: Record<string, number> = {};
    const decls: string[] = [];
    let binding = bindingStart;
    for (const [field, type] of Object.entries(table)) {
        const storageType = storageElementType(type);
        fields.push({
            table: tableName,
            field,
            binding,
            type,
            storageType,
            packedVec3: isVec3Type(type),
        });
        bindingLookup[field] = binding;
        decls.push(
            `@group(${group}) @binding(${binding}) var<storage,read> ${tableName}_${field}: array<${storageType}>;`
        );
        binding += 1;
    }
    return { decls, bindingLookup, fields, numBindings: binding - bindingStart };
}

/** Assign bindings for every field of every table, continuing across tables. */
export function planTableBindings(tables: Tables, opts: { group: number; bindingStart: number }): BindingPlan {
    let bindingStart = opts.bindingStart;
    const lookups: Record<string, Record<string, number>> = {};
    const fields: FieldBinding[] = [];
    let decls = '';
    for (const [tableName, table] of Object.entries(tables)) {
        const plan = planTableBinding(tableName, table, { group: opts.group, bindingStart });
        lookups[tableName] = plan.bindingLookup;
        fields.push(...plan.fields);
        decls += `\n //${tableName}\n${plan.decls.join('\n')}\n`;
        bindingStart += plan.numBindings;
    }
    return { decls, lookups, fields, nextBinding: bindingStart };
}

/**
 * Pair each runtime buffer with the binding number the shader declares for it,
 * using the same plan that produced the shader text.
 */
export function mapTablesToBindings<Ts extends Tables>(
    tables: BufferTables<Ts>,
    lookups: Record<string, Record<string, number>>
): { resource: GPUBuffer; binding: number }[] {
    return Object.entries(tables).flatMap(([name, table]) =>
        Object.entries(table as Record<string, GPUBuffer>).flatMap(([field, buffer]) => {
            const binding = lookups[name]?.[field];
            return binding === undefined ? [] : [{ resource: buffer, binding }];
        })
    );
}
