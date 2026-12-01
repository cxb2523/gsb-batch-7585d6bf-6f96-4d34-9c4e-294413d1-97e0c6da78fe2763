import type { vec4 } from '@alleninstitute/vis-geometry';
import type { BufferTables, Tables } from '../types';
import {
    AGGREGATE_TABLE_BINDING_START,
    TABLE_BINDING_GROUP,
    mapTablesToBindings,
    planTableBindings,
} from '../bindings';
import * as wgh from 'webgpu-utils';

export function buildRunner<Ts extends Tables>(
    device: GPUDevice,
    tables: Ts,
    pipe: { defs: wgh.ShaderDataDefinitions; pipeline: GPURenderPipeline },
    // callers may pass the lookups used to generate the shader text so the runtime
    // bind groups agree with the declarations by construction
    sharedLookups?: Record<string, Record<string, number>>
) {
    // otherwise derive the same plan the shader generator uses
    const safeLookups =
        sharedLookups ??
        planTableBindings(tables, {
            group: TABLE_BINDING_GROUP,
            bindingStart: AGGREGATE_TABLE_BINDING_START,
        }).lookups;

    const runner = (
        enc: GPUCommandEncoder,
        inputSets: { tables: BufferTables<Ts>; count: number | GPUBuffer; elements?: GPUBuffer }[],
        outputDimensions: GPUBuffer,
        results: GPUTextureView,
        clear?: vec4,
        timestampWrites?: GPURenderPassTimestampWrites
    ) => {
        const { pipeline } = pipe;
        // create some bind groups...
        const bg0 = device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: outputDimensions }],
        });
        const bg1l = pipeline.getBindGroupLayout(1);
        const bg1s = inputSets.map((s) => {
            return device.createBindGroup({
                layout: bg1l,
                entries: mapTablesToBindings(s.tables, safeLookups),
            });
        });
        const desc: GPURenderPassDescriptor = {
            colorAttachments: [
                {
                    clearValue: clear ? [...clear] : [0, 0, 0, 0],
                    view: results,
                    loadOp: clear !== undefined ? 'clear' : 'load',
                    storeOp: 'store',
                },
            ],
        };
        if (timestampWrites) {
            desc.timestampWrites = timestampWrites;
        }
        const pass = enc.beginRenderPass(desc);
        pass.setPipeline(pipeline);
        // bind all the stuff...
        pass.setBindGroup(0, bg0);
        for (let i = 0; i < inputSets.length; i++) {
            pass.setBindGroup(1, bg1s[i]);
            const { elements, count } = inputSets[i];
            if (elements) {
                pass.setIndexBuffer(elements, 'uint32');
                if (typeof count === 'number') {
                    pass.drawIndexed(count);
                } else {
                    pass.drawIndexedIndirect(count, 0);
                }
            } else {
                if (typeof count === 'number') {
                    pass.draw(count);
                } else {
                    pass.drawIndirect(count, 0);
                }
            }
        }
        pass.end();
    };
    return runner;
}
