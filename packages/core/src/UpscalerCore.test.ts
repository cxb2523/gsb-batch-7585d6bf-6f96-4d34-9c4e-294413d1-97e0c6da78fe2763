import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    UpscalerCore, depthInputError, everyTexelGate, everyTexelSupported, optionalPassTransition, type OptionalPass,
} from './UpscalerCore';
import { FLAG_PERSPECTIVE, FLAG_RESET, FLAG_REVERSED_DEPTH, FLAG_SHADING_CHANGE, FLAG_SHADING_PRIME } from './shaders/common';
import { DebugView } from './types';
import { generateJitterSequence } from './math/halton';
import type { CoreTexture, CoreTextureDescriptor } from './textures';

//* Mock Device — answers every create* call with a stub so the core runs
// end to end without a GPU or an engine (raw GPUTexture inputs only).

function mockDevice() {
    const writes: Uint32Array[] = [];
    // Per compute pass: its label and the workgroup counts of its dispatches.
    const passes: Array<{ label?: string; dispatches: number[][] }> = [];
    // The label of each writeBuffer target, parallel to `writes`.
    const writeTargets: Array<string | undefined> = [];
    // Every GPU resource the mock handed out, so a test can assert disposal.
    // 'object' covers the GC-managed WebGPU types (samplers, pipelines,
    // layouts, bind groups, shader modules) that have no destroy() method.
    const created: Array<{
        kind: 'texture' | 'buffer' | 'object';
        label?: string;
        destroy: ReturnType<typeof vi.fn>;
    }> = [];
    const resource = (kind: 'texture' | 'buffer' | 'object', descriptor: { size?: number; label?: string } = {}) => {
        const res = {
            label: descriptor.label,
            width: 16,
            height: 16,
            sampleCount: 1,
            format: 'rgba16float',
            getBindGroupLayout: () => ({}),
            createView: () => ({}),
            getMappedRange: () => new ArrayBuffer(descriptor.size ?? 4),
            unmap: () => {},
            destroy: vi.fn(),
        };
        created.push({ kind, label: descriptor.label, destroy: res.destroy });
        return res;
    };
    const layoutResource = (descriptor: { label?: string } = {}) => resource('object', descriptor);
    const encoder = {
        beginComputePass: (descriptor: { label?: string } = {}) => {
            const pass = { label: descriptor.label, dispatches: [] as number[][] };
            passes.push(pass);
            return {
                setPipeline() {}, setBindGroup() {}, end() {},
                dispatchWorkgroups: (...counts: number[]) => { pass.dispatches.push(counts); },
            };
        },
        finish: () => ({}),
    };
    const device = {
        lost: new Promise<GPUDeviceLostInfo>(() => {}),
        features: new Set<string>(),
        limits: { maxComputeInvocationsPerWorkgroup: 256, maxComputeWorkgroupSizeX: 256, maxBindGroups: 4 },
        // The every-texel metering creates its layouts and buffers inside error
        // scopes; its pipelines go through createComputePipelineAsync.
        pushErrorScope: vi.fn(),
        popErrorScope: vi.fn(async (): Promise<GPUError | null> => null),
        createBindGroupLayout: layoutResource,
        createPipelineLayout: layoutResource,
        createComputePipeline: vi.fn(layoutResource),
        queue: {
            writeBuffer: vi.fn((buffer: { label?: string }, _offset: number, data: ArrayBuffer) => {
                writeTargets.push(buffer.label);
                writes.push(new Uint32Array(data.slice(0)));
            }),
            writeTexture: vi.fn(),
            submit: vi.fn(),
        },
        createShaderModule: layoutResource,
        createComputePipelineAsync: vi.fn(async (descriptor: { label?: string } = {}) => layoutResource(descriptor)),
        createSampler: layoutResource,
        createBuffer: vi.fn((descriptor: { label?: string } = {}) => resource('buffer', descriptor)),
        createTexture: vi.fn((descriptor: { label?: string } = {}) => resource('texture', descriptor ?? {})),
        createBindGroup: vi.fn(layoutResource),
        createCommandEncoder: vi.fn(() => encoder),
    };
    return {
        device, writes, writeTargets, encoder, passes, created,
        gpu: (label: string) => resource('texture', { label }) as unknown as GPUTexture,
    };
}

// The flags word of the most recent constants upload (ConstantsBuffer u32[20]).
const lastFlags = (writes: Uint32Array[]) => writes[writes.length - 1][20];

describe('UpscalerCore without an engine', () => {
    beforeEach(() => {
        vi.stubGlobal('GPUBufferUsage', { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 });
        vi.stubGlobal('GPUTextureUsage', { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8 });
        vi.stubGlobal('GPUShaderStage', { COMPUTE: 4 });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('allocates the published set through the allocator and returns its handles', async () => {
        const { device } = mockDevice();
        const allocated: CoreTextureDescriptor[] = [];
        const allocateTexture = (descriptor: CoreTextureDescriptor): CoreTexture<{ name: string }> => {
            allocated.push(descriptor);
            return { gpu: device.createTexture() as unknown as GPUTexture, handle: { name: descriptor.label }, destroy: vi.fn() };
        };
        const core = new UpscalerCore({ device: device as unknown as GPUDevice, allocateTexture });
        core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
        await core.prepare();

        expect(core.output).toEqual({ name: 'upscale-output' });
        expect(core.guides.dilatedMotion).toEqual({ name: 'upscale-dilated-motion' });
        expect(core.guides.history).toEqual({ name: 'upscale-history-0' });
        const byLabel = new Map(allocated.map((d) => [d.label, d]));
        expect(byLabel.get('upscale-output')).toMatchObject({ width: 64, height: 32, format: 'rgba16float' });
        expect(byLabel.get('upscale-dilated-depth-0')).toMatchObject({ width: 32, height: 16, format: 'r32float' });
        expect(byLabel.get('upscale-masks')).toMatchObject({ format: 'rgba8unorm' });
    });

    it('defaults to raw GPUTexture handles', async () => {
        const { device } = mockDevice();
        const core = new UpscalerCore({ device: device as unknown as GPUDevice });
        core.configure({ displayWidth: 64, displayHeight: 32, path: 'spatial' });
        expect(core.output).toMatchObject({ label: 'upscale-output' });
    });

    it('stages camera facts from plain frame data', async () => {
        const { device, writes, gpu } = mockDevice();
        const core = new UpscalerCore({ device: device as unknown as GPUDevice });
        core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
        await core.prepare();
        const inputs = { color: gpu('color'), depth: gpu('depth'), velocity: gpu('velocity') };

        core.dispatch(inputs, { near: 0.1, far: 100, perspective: true, reversedDepth: true });
        expect(lastFlags(writes) & (FLAG_PERSPECTIVE | FLAG_REVERSED_DEPTH | FLAG_RESET))
            .toBe(FLAG_PERSPECTIVE | FLAG_REVERSED_DEPTH | FLAG_RESET);

        core.dispatch(inputs, { near: 0.1, far: 100, perspective: false });
        expect(lastFlags(writes) & (FLAG_PERSPECTIVE | FLAG_REVERSED_DEPTH | FLAG_RESET)).toBe(0);
    });

    it("reads the projection type from a denoiser-style camera's matrix", async () => {
        const { device, writes, gpu } = mockDevice();
        const core = new UpscalerCore({ device: device as unknown as GPUDevice });
        core.configure({ displayWidth: 64, displayHeight: 32, path: 'spatial' });
        await core.prepare();
        const perspective = new Float32Array(16);
        perspective[11] = -1; // w = −z
        const orthographic = new Float32Array(16);
        orthographic[15] = 1;

        core.dispatch({ color: gpu('color') }, { near: 0.1, far: 100, projection: perspective });
        expect(lastFlags(writes) & FLAG_PERSPECTIVE).toBe(FLAG_PERSPECTIVE);
        core.dispatch({ color: gpu('color') }, { near: 0.1, far: 100, projection: orthographic });
        expect(lastFlags(writes) & FLAG_PERSPECTIVE).toBe(0);
        expect(() => core.dispatch({ color: gpu('color') }, { near: 0.1, far: 100 })).toThrow(/perspective/);
    });

    it('encodes into a host encoder without submitting', async () => {
        const { device, encoder, gpu } = mockDevice();
        const core = new UpscalerCore({ device: device as unknown as GPUDevice });
        core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
        await core.prepare();
        const camera = { near: 0.1, far: 100, perspective: true };

        core.encodeGuides(encoder as unknown as GPUCommandEncoder, { depth: gpu('depth'), velocity: gpu('velocity') }, camera);
        expect(core.guidesPending).toBe(true);
        core.encodeUpscale(encoder as unknown as GPUCommandEncoder, { color: gpu('color') }, camera);
        expect(core.guidesPending).toBe(false);
        expect(device.createCommandEncoder).not.toHaveBeenCalled();
        expect(device.queue.submit).not.toHaveBeenCalled();
    });

    // Issue #96: `queue.writeBuffer` lands before anything in the encoder
    // executes, so a split frame recorded into one encoder is only correct if
    // each stage reads constants the other stage's write cannot touch.
    it('gives each stage of a split frame its own constants buffer', async () => {
        const { device, writes, writeTargets, encoder, gpu } = mockDevice();
        const core = new UpscalerCore({ device: device as unknown as GPUDevice });
        core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
        await core.prepare();
        const camera = { near: 0.1, far: 100, perspective: true };
        const constantsOf = (call: unknown[]) => {
            const { label, entries } = call[0] as {
                label: string; entries: Array<{ resource: { buffer?: { label?: string } } }>;
            };
            return [label, entries[0].resource.buffer?.label] as const;
        };
        const early = ['upscale-reconstruct', 'upscale-depth-clip'];

        const run = (stage: () => void) => {
            writes.length = 0;
            writeTargets.length = 0;
            device.createBindGroup.mockClear();
            stage();
            return device.createBindGroup.mock.calls.map(constantsOf);
        };

        //* Split frame, both stages in the host's one encoder.
        const guides = run(() => core.encodeGuides(
            encoder as unknown as GPUCommandEncoder, { depth: gpu('depth'), velocity: gpu('velocity') }, camera,
        ));
        expect(guides.map(([label]) => label)).toEqual(early);
        expect(guides.every(([, buffer]) => buffer === 'upscale-constants-early')).toBe(true);
        expect(writeTargets).toEqual(['upscale-constants-early']);

        const late = run(() => core.encodeUpscale(
            encoder as unknown as GPUCommandEncoder, { color: gpu('color'), reactive: gpu('reactive') }, camera,
        ));
        expect(late.length).toBeGreaterThan(0);
        expect(late.every(([, buffer]) => buffer === 'upscale-constants-late')).toBe(true);
        // The late write must not touch what the still-unsubmitted guides read.
        expect(writeTargets).toEqual(['upscale-constants-late']);

        //* Monolithic frame: same split per pass, each buffer written once.
        const frame = run(() => core.dispatch(
            { color: gpu('color'), depth: gpu('depth'), velocity: gpu('velocity') }, camera,
        ));
        for (const [label, buffer] of frame) {
            expect(buffer).toBe(early.includes(label) ? 'upscale-constants-early' : 'upscale-constants-late');
        }
        expect(writeTargets).toEqual(['upscale-constants-early', 'upscale-constants-late']);
        expect(writes[0]).toEqual(writes[1]);
        expect(device.queue.submit).toHaveBeenCalledTimes(1);
    });

    it('writes only the late constants on the paths with no guides stage', async () => {
        const { device, writeTargets, gpu } = mockDevice();
        const core = new UpscalerCore({ device: device as unknown as GPUDevice });
        core.configure({ displayWidth: 64, displayHeight: 32, path: 'spatial' });
        await core.prepare();
        core.dispatch({ color: gpu('color') }, { near: 0.1, far: 100, perspective: true });
        expect(writeTargets).toEqual(['upscale-constants-late']);
    });

    describe('every-texel exposure metering (NEXT-STEPS §17)', () => {
        const camera = { near: 0.1, far: 100, perspective: true };
        type Passes = Array<{ label?: string; dispatches: number[][] }>;
        const exposureDispatches = (passes: Passes) =>
            passes.filter((p) => p.label === 'upscale-exposure').at(-1)!.dispatches;
        const everyTexelLabels = (device: ReturnType<typeof mockDevice>['device']) =>
            device.createComputePipelineAsync.mock.calls
                .map(([d]) => d?.label)
                .filter((label) => label?.includes('every-texel'));

        it('gates on 2^19 render texels (≈960×540)', () => {
            expect(everyTexelGate(960, 540)).toBe(true);
            expect(everyTexelGate(1024, 512)).toBe(true); // exactly 2^19
            expect(everyTexelGate(1025, 512)).toBe(false);
            expect(everyTexelGate(1280, 720)).toBe(false);
        });

        it('needs 256-invocation, 256-wide workgroups and a second bind group', () => {
            const limits = { maxComputeInvocationsPerWorkgroup: 256, maxComputeWorkgroupSizeX: 256, maxBindGroups: 4 };
            const supported = (patch: Partial<typeof limits>) =>
                everyTexelSupported({ limits: { ...limits, ...patch } } as unknown as GPUDevice);
            expect(supported({})).toBe(true);
            expect(supported({ maxComputeInvocationsPerWorkgroup: 128 })).toBe(false);
            expect(supported({ maxComputeWorkgroupSizeX: 128 })).toBe(false);
            expect(supported({ maxBindGroups: 1 })).toBe(false);
        });

        it('meters every texel within the gate and the taps above, compiling only when gated in', async () => {
            const { device, passes, gpu } = mockDevice();
            const core = new UpscalerCore({ device: device as unknown as GPUDevice });
            const inputs = { color: gpu('color'), depth: gpu('depth'), velocity: gpu('velocity') };

            // 1280×720 renders: the taps' single 8×8 workgroup, nothing compiled for the gate.
            core.configure({ displayWidth: 1920, displayHeight: 1080, customUpscaleRatio: 1.5 });
            await core.prepare();
            core.dispatch(inputs, camera);
            expect(exposureDispatches(passes)).toEqual([[1, 1]]);
            expect(everyTexelLabels(device)).toEqual([]);

            // 960×540: 64×64-texel partials (15×9 workgroups), then the combine.
            core.configure({ displayWidth: 1920, displayHeight: 1080, customUpscaleRatio: 2 });
            await core.prepare();
            core.dispatch(inputs, camera);
            expect(exposureDispatches(passes)).toEqual([[15, 9, 1], [1, 1, 1]]);
            expect(everyTexelLabels(device).sort()).toEqual([
                'upscale-exposure-every-texel-combine', 'upscale-exposure-every-texel-partials',
            ]);
            // Every pipeline is created asynchronously (docs/windows-cross-device.md).
            expect(device.createComputePipeline).not.toHaveBeenCalled();
            expect(device.pushErrorScope.mock.calls.map(([filter]) => filter))
                .toEqual(expect.arrayContaining(['validation', 'internal', 'out-of-memory']));
        });

        it('meters with the taps until the every-texel metering is ready, then switches without a reset', async () => {
            const { device, passes, gpu, writes } = mockDevice();
            let release: () => void = () => {};
            const gate = new Promise<void>((resolve) => { release = resolve; });
            const original = device.createComputePipelineAsync.getMockImplementation()!;
            device.createComputePipelineAsync.mockImplementation(async (d = {}) => {
                if (d.label?.includes('every-texel')) await gate;
                return original(d);
            });
            const core = new UpscalerCore({ device: device as unknown as GPUDevice });
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
            await vi.waitFor(() => expect(core.isReady).toBe(true));
            const inputs = { color: gpu('color'), depth: gpu('depth'), velocity: gpu('velocity') };
            core.dispatch(inputs, camera);
            core.dispatch(inputs, camera);
            expect(exposureDispatches(passes)).toEqual([[1, 1]]);
            release();
            await core.prepare();
            core.dispatch(inputs, camera);
            expect(exposureDispatches(passes)).toEqual([[1, 1, 1], [1, 1, 1]]);
            // Switching forms eases the stored exposure; history keeps going.
            expect(lastFlags(writes) & FLAG_RESET).toBe(0);
        });

        it('falls back to the taps for good, warning once, when the compile fails', async () => {
            const { device, passes, gpu } = mockDevice();
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const original = device.createComputePipelineAsync.getMockImplementation()!;
            device.createComputePipelineAsync.mockImplementation(async (d = {}) => {
                if (d.label?.includes('every-texel')) throw new Error('compile failed');
                return original(d);
            });
            const core = new UpscalerCore({ device: device as unknown as GPUDevice });
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
            await core.prepare();
            expect(core.isReady).toBe(true);
            const inputs = { color: gpu('color'), depth: gpu('depth'), velocity: gpu('velocity') };
            core.dispatch(inputs, camera);
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 3 });
            await core.prepare();
            core.dispatch(inputs, camera);
            expect(exposureDispatches(passes)).toEqual([[1, 1]]);
            expect(warn).toHaveBeenCalledTimes(1);
            // Both entry points were tried once, and never again.
            expect(everyTexelLabels(device)).toHaveLength(2);
        });

        it('falls back to the taps when an allocation scope reports an error', async () => {
            const { device, passes, gpu } = mockDevice();
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            // The layout scopes (pops 1–3) pop clean; the buffers' first pop
            // (out-of-memory) does not.
            let pops = 0;
            device.popErrorScope.mockImplementation(async () =>
                (++pops === 4 ? ({ message: 'out of memory' } as GPUError) : null));
            const core = new UpscalerCore({ device: device as unknown as GPUDevice });
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
            await core.prepare();
            core.dispatch({ color: gpu('color'), depth: gpu('depth'), velocity: gpu('velocity') }, camera);
            expect(exposureDispatches(passes)).toEqual([[1, 1]]);
            expect(warn).toHaveBeenCalledTimes(1);
        });

        it('meters nothing when the exposure is fixed or supplied (issue #98)', async () => {
            const { device, passes, gpu } = mockDevice();
            const core = new UpscalerCore({ device: device as unknown as GPUDevice });
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
            await core.prepare();
            const inputs = { color: gpu('color'), depth: gpu('depth'), velocity: gpu('velocity') };
            core.dispatch(inputs, camera);
            expect(exposureDispatches(passes)).toEqual([[1, 1, 1], [1, 1, 1]]);
            // An app-supplied exposure: the taps pipeline, which publishes without metering.
            core.dispatch({ ...inputs, exposureTexture: gpu('exposure') }, camera);
            expect(exposureDispatches(passes)).toEqual([[1, 1]]);
            core.settings.autoExposure = false;
            core.dispatch(inputs, camera);
            expect(exposureDispatches(passes)).toEqual([[1, 1]]);
            core.settings.autoExposure = true;
            core.dispatch(inputs, camera);
            expect(exposureDispatches(passes)).toEqual([[1, 1, 1], [1, 1, 1]]);
        });

        it('keeps the taps at every size without 256-invocation workgroups', async () => {
            const { device, passes, gpu } = mockDevice();
            device.limits.maxComputeInvocationsPerWorkgroup = 128;
            const core = new UpscalerCore({ device: device as unknown as GPUDevice });
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
            await core.prepare();
            core.dispatch({ color: gpu('color'), depth: gpu('depth'), velocity: gpu('velocity') }, camera);
            expect(exposureDispatches(passes)).toEqual([[1, 1]]);
            expect(everyTexelLabels(device)).toEqual([]);
        });
    });

    describe('optional passes turning on mid-history (NEXT-STEPS §18)', () => {
        const camera = { near: 0.1, far: 100, perspective: true };
        const shadingFlags = (writes: Uint32Array[]) => lastFlags(writes) & (FLAG_RESET | FLAG_SHADING_CHANGE | FLAG_SHADING_PRIME);
        const ran = (passes: Array<{ label?: string }>, label: string) => passes.some((p) => p.label === label);

        // A core whose optional passes stay inactive while `held` names them
        // (the bench's late-readiness hook), past one reset first frame.
        async function running(held: Set<OptionalPass>) {
            const mock = mockDevice();
            const core = new UpscalerCore({
                device: mock.device as unknown as GPUDevice,
                _holdOptionalPass: (pass: OptionalPass) => held.has(pass),
            } as ConstructorParameters<typeof UpscalerCore>[0]);
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
            await core.prepare();
            const inputs = { color: mock.gpu('color'), depth: mock.gpu('depth'), velocity: mock.gpu('velocity') };
            core.dispatch(inputs, camera);
            expect(lastFlags(mock.writes) & FLAG_RESET).toBe(FLAG_RESET);
            return { ...mock, core, inputs };
        }

        it('primes only on the frame a stage turns on', () => {
            const off = { shading: false, debug: false, everyTexel: false };
            const on = { shading: true, debug: true, everyTexel: true };
            expect(optionalPassTransition(off, { ...off, shading: true })).toEqual({ primeShading: true });
            expect(optionalPassTransition(on, on)).toEqual({ primeShading: false });
            expect(optionalPassTransition(on, off)).toEqual({ primeShading: false });
            expect(optionalPassTransition(off, { ...off, debug: true, everyTexel: true })).toEqual({ primeShading: false });
        });

        it('primes a late shading-change detector instead of restarting history', async () => {
            const held = new Set<OptionalPass>(['shadingChange']);
            const { core, inputs, writes, passes } = await running(held);
            core.dispatch(inputs, camera);
            expect(shadingFlags(writes)).toBe(0);
            expect(ran(passes, 'upscale-shading-change')).toBe(false);

            held.clear();
            passes.length = 0;
            core.dispatch(inputs, camera);
            // Runs (seeding its history) but nothing consults it, and no reset.
            expect(shadingFlags(writes)).toBe(FLAG_SHADING_PRIME);
            expect(ran(passes, 'upscale-shading-change')).toBe(true);

            core.dispatch(inputs, camera);
            expect(shadingFlags(writes)).toBe(FLAG_SHADING_CHANGE);
        });

        it('still primes on the next good frame when the first active call throws', async () => {
            const held = new Set<OptionalPass>(['shadingChange']);
            const { core, inputs, writes } = await running(held);
            held.clear();
            // Staged with the detector on, then rejected before anything encoded.
            expect(() => core.dispatch({ color: inputs.color }, camera)).toThrow(/depth and velocity/);
            core.dispatchGuides({ depth: inputs.depth, velocity: inputs.velocity }, camera);
            expect(() => core.dispatchGuides({ depth: inputs.depth, velocity: inputs.velocity }, camera)).toThrow(/already ran/);
            expect(() => core.dispatch(inputs, camera)).toThrow(/split frame/);
            core.dispatchUpscale({ color: inputs.color }, camera);
            expect(shadingFlags(writes)).toBe(FLAG_SHADING_PRIME);
            core.dispatch(inputs, camera);
            expect(shadingFlags(writes)).toBe(FLAG_SHADING_CHANGE);
        });

        it('primes the same way when detectShadingChanges is toggled back on', async () => {
            const { core, inputs, writes } = await running(new Set());
            core.dispatch(inputs, camera);
            expect(shadingFlags(writes)).toBe(FLAG_SHADING_CHANGE);
            core.settings.detectShadingChanges = false;
            core.dispatch(inputs, camera);
            expect(shadingFlags(writes)).toBe(0);
            core.settings.detectShadingChanges = true;
            core.dispatch(inputs, camera);
            expect(shadingFlags(writes)).toBe(FLAG_SHADING_PRIME);
            core.dispatch(inputs, camera);
            expect(shadingFlags(writes)).toBe(FLAG_SHADING_CHANGE);
        });

        it('keeps a split frame primed from its guides stage through its upscale stage', async () => {
            const held = new Set<OptionalPass>(['shadingChange']);
            const { core, inputs, writes } = await running(held);
            held.clear();
            core.dispatchGuides({ depth: inputs.depth, velocity: inputs.velocity }, camera);
            held.add('shadingChange'); // frozen at the guides stage
            core.dispatchUpscale({ color: inputs.color }, camera);
            expect(shadingFlags(writes)).toBe(FLAG_SHADING_PRIME);
        });

        it('turns a late debug view or every-texel metering on without a reset', async () => {
            const held = new Set<OptionalPass>(['debug', 'everyTexel']);
            const { core, inputs, writes, passes } = await running(held);
            core.settings.debugView = DebugView.MotionVectors;
            await core.prepare();
            core.dispatch(inputs, camera);
            expect(core.activeDebugView).toBe(DebugView.None);
            held.clear();
            passes.length = 0;
            core.dispatch(inputs, camera);
            expect(core.activeDebugView).toBe(DebugView.MotionVectors);
            expect(ran(passes, 'upscale-debug')).toBe(true);
            expect(passes.find((p) => p.label === 'upscale-exposure')!.dispatches).toHaveLength(2);
            expect(lastFlags(writes) & FLAG_RESET).toBe(0);
        });
    });

    it('advances jitter only on the temporal path with jitter on', async () => {
        const { device } = mockDevice();
        const core = new UpscalerCore({ device: device as unknown as GPUDevice });
        expect(core.beginFrame()).toBeNull();
        core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
        expect(core.beginFrame()).toBe(core.jitter);
        expect(core.jitterPhase).toBe(1);
        core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2, jitter: false });
        expect(core.beginFrame()).toBeNull();
        core.configure({ displayWidth: 64, displayHeight: 32, path: 'spatial' });
        expect(core.beginFrame()).toBeNull();
    });

    describe('linear view-depth input (issue #97)', () => {
        const camera = { near: 0.1, far: 100, perspective: true };
        const pipelineLabels = (device: ReturnType<typeof mockDevice>['device']) =>
            device.createComputePipelineAsync.mock.calls.map(([d]) => d?.label);
        const withFormat = (texture: GPUTexture, format: GPUTextureFormat) =>
            ({ ...texture, format }) as unknown as GPUTexture;

        it('compiles only the hardware reconstruct by default', async () => {
            const { device } = mockDevice();
            const core = new UpscalerCore({ device: device as unknown as GPUDevice });
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
            await core.prepare();
            expect(pipelineLabels(device)).toContain('upscale-reconstruct');
            expect(pipelineLabels(device)).not.toContain('upscale-reconstruct-linear');
        });

        it.each(['temporal', 'guides'] as const)(
            'swaps in the linear reconstruct on the %s path, on the early constants',
            async (path) => {
                const { device, passes, gpu } = mockDevice();
                const core = new UpscalerCore({ device: device as unknown as GPUDevice });
                core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2, path, depthMode: 'linear' });
                await core.prepare();
                expect(core.isReady).toBe(true);
                expect(pipelineLabels(device)).toContain('upscale-reconstruct-linear');
                expect(pipelineLabels(device)).not.toContain('upscale-reconstruct');

                device.createBindGroup.mockClear();
                core.dispatchGuides({ depth: withFormat(gpu('depth'), 'r32float'), velocity: gpu('velocity') }, camera);
                const groups = device.createBindGroup.mock.calls.map(([d]) => d as {
                    label: string; entries: Array<{ resource: { buffer?: { label?: string } } }>;
                });
                expect(groups.map((g) => g.label)).toEqual(['upscale-reconstruct-linear', 'upscale-depth-clip']);
                expect(groups.every((g) => g.entries[0].resource.buffer?.label === 'upscale-constants-early')).toBe(true);
                // The timer/pass label is unchanged: timings stay comparable across modes.
                expect(passes.map((p) => p.label)).toContain('upscale-reconstruct');
            },
        );

        it('re-selects the reconstruct on reconfigure', async () => {
            const { device } = mockDevice();
            const core = new UpscalerCore({ device: device as unknown as GPUDevice });
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2, depthMode: 'linear' });
            await core.prepare();
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
            await core.prepare();
            expect(core.isReady).toBe(true);
            expect(pipelineLabels(device)).toEqual(expect.arrayContaining(['upscale-reconstruct', 'upscale-reconstruct-linear']));
        });

        it('rejects an unknown mode and the hardware-only bench identities', () => {
            const { device } = mockDevice();
            const core = new UpscalerCore({ device: device as unknown as GPUDevice });
            expect(() => core.configure({ displayWidth: 64, displayHeight: 32, depthMode: 'view' as never }))
                .toThrow(/unknown depthMode 'view'/);
            const bench = new UpscalerCore({
                device: device as unknown as GPUDevice,
                _crossFrameReconstruct: { shader: '', cameraCompensated: false },
            } as ConstructorParameters<typeof UpscalerCore>[0]);
            expect(() => bench.configure({ displayWidth: 64, displayHeight: 32, depthMode: 'linear' }))
                .toThrow(/hardware depth only/);
        });

        it('names a depth input that does not fit the mode', async () => {
            expect(depthInputError('r32float', 'linear')).toBeNull();
            expect(depthInputError('rgba16float', 'linear')).toBeNull();
            expect(depthInputError('r16float', 'linear')).toBeNull();
            expect(depthInputError('depth32float', 'linear')).toMatch(/needs depthMode 'hardware'/);
            expect(depthInputError('depth24plus-stencil8', 'linear')).toMatch(/needs depthMode 'hardware'/);
            expect(depthInputError('r32uint', 'linear')).toMatch(/float color texture/);
            expect(depthInputError('rgba8unorm', 'linear')).toMatch(/float color texture/);
            expect(depthInputError('depth32float', 'hardware')).toBeNull();
            expect(depthInputError('depth24plus-stencil8', 'hardware')).toBeNull();
            expect(depthInputError('r32float', 'hardware')).toMatch(/needs depthMode: 'linear'/);

            const { device, gpu } = mockDevice();
            const core = new UpscalerCore({ device: device as unknown as GPUDevice });
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2, path: 'guides', depthMode: 'linear' });
            await core.prepare();
            expect(() => core.dispatchGuides({ depth: withFormat(gpu('depth'), 'depth32float'), velocity: gpu('velocity') }, camera))
                .toThrow(/needs depthMode 'hardware'/);
        });
    });

    //* Held Frames (issue #92) — a frame that begins but never dispatches
    // (an on-demand app redrawing only overlays after the upscaler) must leave
    // the jitter sequence and frame-end bookkeeping as if it never began.
    describe('held frames', () => {
        const camera = { near: 0.1, far: 100, perspective: true };
        // The jitter word pair and frame index of the most recent constants upload.
        const staged = (writes: Uint32Array[]) => {
            const f32 = new Float32Array(writes[writes.length - 1].buffer);
            return { jitter: [f32[8], f32[9]], previous: [f32[10], f32[11]], frameIndex: writes[writes.length - 1][21] };
        };

        async function temporal() {
            const mock = mockDevice();
            const core = new UpscalerCore({ device: mock.device as unknown as GPUDevice });
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
            await core.prepare();
            const inputs = { color: mock.gpu('color'), depth: mock.gpu('depth'), velocity: mock.gpu('velocity') };
            const sequence = generateJitterSequence(core.jitterPhaseCount);
            return { ...mock, core, inputs, sequence };
        }

        it('keeps phases gapless and jitterPrevious on the last dispatched phase', async () => {
            const { core, inputs, writes, sequence } = await temporal();
            // N real, K held, M real — over a cycle boundary (32 phases at 2×).
            const plan = [...Array(30).fill(true), ...Array(5).fill(false), ...Array(6).fill(true),
                false, true, ...Array(3).fill(false), true];
            const dispatched: number[] = [];
            for (const real of plan) {
                core.beginFrame();
                if (!real) continue;
                core.dispatch(inputs, camera);
                const phase = core.jitterPhase;
                const { jitter, previous, frameIndex } = staged(writes);
                expect(jitter).toEqual(sequence[phase].map(Math.fround));
                const last = dispatched.length ? dispatched[dispatched.length - 1] : 0;
                expect(previous).toEqual(sequence[last].map(Math.fround));
                expect(frameIndex).toBe(dispatched.length);
                dispatched.push(phase);
            }
            const expected = dispatched.map((_, i) => (i + 1) % core.jitterPhaseCount);
            expect(dispatched).toEqual(expected);
        });

        it('matches a run without the held frames, upload for upload', async () => {
            const a = await temporal();
            const b = await temporal();
            for (let frame = 0; frame < 12; frame++) {
                a.core.beginFrame();
                a.core.dispatch(a.inputs, camera);
                if (frame % 3 === 1) for (let k = 0; k <= frame % 4; k++) b.core.beginFrame();
                b.core.beginFrame();
                b.core.dispatch(b.inputs, camera);
            }
            expect(b.writes).toEqual(a.writes);
        });

        it('counts the guides stage of a split frame as the dispatch', async () => {
            const { core, inputs, encoder } = await temporal();
            const guides = { depth: inputs.depth, velocity: inputs.velocity };
            core.beginFrame();
            core.dispatchGuides(guides, camera);
            core.dispatchUpscale(inputs, camera);
            core.beginFrame(); // held
            core.beginFrame();
            core.encodeGuides(encoder as unknown as GPUCommandEncoder, guides, camera);
            expect(core.guidesPending).toBe(true);
            core.encodeUpscale(encoder as unknown as GPUCommandEncoder, inputs, camera);
            expect(core.jitterPhase).toBe(2);
        });

        it('keeps a pending reset for the next dispatched frame', async () => {
            const { core, inputs, writes } = await temporal();
            core.beginFrame();
            core.dispatch(inputs, camera);
            expect(lastFlags(writes) & FLAG_RESET).toBe(FLAG_RESET);
            core.beginFrame();
            core.dispatch(inputs, camera);
            expect(lastFlags(writes) & FLAG_RESET).toBe(0);
            core.resetHistory();
            core.beginFrame(); // held: the reset must survive it
            core.beginFrame();
            core.dispatch(inputs, camera);
            expect(lastFlags(writes) & FLAG_RESET).toBe(FLAG_RESET);
            // A reset restarts the cycle at phase 1, held frame or not.
            expect(core.jitterPhase).toBe(1);
        });

        it('starts a fresh history at phase 1 after a reset or configure during a held frame', async () => {
            const { core, inputs } = await temporal();
            for (let i = 0; i < 4; i++) {
                core.beginFrame();
                core.dispatch(inputs, camera);
            }
            core.beginFrame(); // held, then a reset lands before the next frame
            core.resetHistory();
            core.beginFrame();
            expect(core.jitterPhase).toBe(1);
            core.dispatch(inputs, camera);
            core.beginFrame(); // held, then a resize
            core.configure({ displayWidth: 96, displayHeight: 48, customUpscaleRatio: 2 });
            await core.prepare();
            core.beginFrame();
            expect(core.jitterPhase).toBe(1);
        });

        it('does not count a dispatch that throws before staging', async () => {
            const { core, inputs } = await temporal();
            core.beginFrame();
            core.dispatch(inputs, camera);
            core.beginFrame();
            // No split frame in flight: rejected before anything is staged.
            expect(() => core.dispatchUpscale(inputs, camera)).toThrow(/dispatchGuides\(\) first/);
            core.beginFrame();
            expect(core.jitterPhase).toBe(2);
        });

        it('leaves the jitter-off and non-temporal paths at phase 0', async () => {
            const { core } = await temporal();
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2, jitter: false });
            core.beginFrame();
            core.beginFrame();
            expect(core.jitterPhase).toBe(0);
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2, path: 'guides' });
            core.beginFrame();
            expect(core.jitterPhase).toBe(0);
        });
    });

    //* Split-Frame Lifecycle — a split frame whose guides stage ran but whose
    // upscale stage never did must be discarded, never presented as history.
    describe('split frame interruption', () => {
        const camera = { near: 0.1, far: 100, perspective: true };
        const guides = (inputs: { depth: GPUTexture; velocity: GPUTexture }) => ({
            depth: inputs.depth, velocity: inputs.velocity,
        });

        // Private frame bookkeeping, observable only through internal fields —
        // the lifecycle guarantee is exactly what these indices encode.
        interface CoreInternals {
            _guidesPending: boolean;
            _historyIndex: number;
            _depthIndex: number;
            _scatterIndex: number;
            _frameIndex: number;
            _pendingReset: boolean;
            _frameResetRequested: boolean;
            _frameResetSignal: GPUTexture | null;
            _frameUndispatched: boolean;
            _disposed: boolean;
        }
        const internals = (core: UpscalerCore) => core as unknown as CoreInternals;

        async function fixture() {
            const mock = mockDevice();
            const core = new UpscalerCore({ device: mock.device as unknown as GPUDevice });
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
            await core.prepare();
            const inputs = {
                color: mock.gpu('color'), depth: mock.gpu('depth'), velocity: mock.gpu('velocity'),
            };
            return { ...mock, core, inputs };
        }

        // Completes two monolithic frames so every ping-pong half and the
        // scatter buffers hold real state before the interruption.
        async function warmed() {
            const f = await fixture();
            f.core.dispatch(f.inputs, camera);
            f.core.dispatch(f.inputs, camera);
            return f;
        }

        it('keeps history/depth indices fixed when a split frame is interrupted by configure()', async () => {
            const { core, inputs } = await warmed();
            const before = internals(core);
            expect(before._historyIndex).toBe(0);
            expect(before._depthIndex).toBe(0);
            expect(before._frameIndex).toBe(2);

            core.dispatchGuides(guides(inputs), camera);
            const mid = internals(core);
            expect(mid._guidesPending).toBe(true);
            // The guides stage moved the scatter cursor but never the history/depth indices.
            expect(mid._scatterIndex).toBe(1);
            expect(mid._historyIndex).toBe(0);
            expect(mid._depthIndex).toBe(0);

            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
            await core.prepare();
            const after = internals(core);
            expect(after._guidesPending).toBe(false);
            // configure() rebuilds the working set at index 0, and the half
            // frame never flipped either ping-pong.
            expect(after._historyIndex).toBe(0);
            expect(after._depthIndex).toBe(0);
            expect(after._scatterIndex).toBe(0);
            expect(after._pendingReset).toBe(true);
            expect(after._frameResetRequested).toBe(false);
            expect(after._frameResetSignal).toBeNull();
        });

        it('keeps history/depth indices fixed when a split frame is interrupted by resetHistory()', async () => {
            const { core, inputs } = await warmed();
            const before = internals(core);
            const historyBefore = before._historyIndex;
            const depthBefore = before._depthIndex;
            const scatterBefore = before._scatterIndex;

            core.beginFrame();
            core.dispatchGuides(guides(inputs), camera);
            expect(internals(core)._guidesPending).toBe(true);

            core.resetHistory();
            const after = internals(core);
            expect(after._guidesPending).toBe(false);
            // No frame-end bookkeeping happened: the ping-pong halves and the
            // scatter cursor are exactly where the last completed frame left them.
            expect(after._historyIndex).toBe(historyBefore);
            expect(after._depthIndex).toBe(depthBefore);
            expect(after._scatterIndex).toBe(scatterBefore);
            expect(after._pendingReset).toBe(true);
            expect(after._frameResetRequested).toBe(false);
            expect(after._frameResetSignal).toBeNull();
        });

        it('keeps history/depth indices fixed when a split frame is interrupted by dispose()', async () => {
            const { core, inputs } = await warmed();
            const historyBefore = internals(core)._historyIndex;
            const depthBefore = internals(core)._depthIndex;

            core.dispatchGuides(guides(inputs), camera);
            expect(core.guidesPending).toBe(true);
            core.dispose();
            const after = internals(core);
            expect(after._guidesPending).toBe(false);
            expect(after._disposed).toBe(true);
            expect(after._historyIndex).toBe(historyBefore);
            expect(after._depthIndex).toBe(depthBefore);
            expect(after._frameResetRequested).toBe(false);
            expect(after._frameResetSignal).toBeNull();
        });

        it('continues with a clean monolithic dispatch after an interrupted split', async () => {
            const { core, inputs, writes } = await warmed();
            core.dispatchGuides(guides(inputs), camera);
            core.resetHistory();

            // The interrupted half frame must not be finishable or block dispatch.
            expect(core.guidesPending).toBe(false);
            expect(() => core.dispatchUpscale(inputs, camera)).toThrow(/dispatchGuides\(\) first/);
            const frameAtReset = internals(core)._frameIndex;
            core.dispatch(inputs, camera);
            const after = internals(core);
            // One whole frame advanced the bookkeeping exactly once.
            expect(after._frameIndex).toBe(frameAtReset + 1);
            expect(after._historyIndex).toBe(1);
            expect(after._depthIndex).toBe(1);
            expect(after._guidesPending).toBe(false);
            // The reset from resetHistory() lands on this frame, then clears.
            expect(lastFlags(writes) & FLAG_RESET).toBe(FLAG_RESET);
            core.dispatch(inputs, camera);
            expect(lastFlags(writes) & FLAG_RESET).toBe(0);
        });

        it('starts the next frame at phase 1 after an interrupted split followed by a reset', async () => {
            const { core, inputs } = await warmed();
            core.beginFrame();
            const interruptedPhase = core.jitterPhase;
            expect(interruptedPhase).toBeGreaterThan(0);
            core.dispatchGuides(guides(inputs), camera);
            // resetHistory() restarts the sequence; the abandoned half frame
            // must not have consumed an additional phase beyond its own.
            core.resetHistory();
            core.beginFrame();
            expect(core.jitterPhase).toBe(1);
            core.dispatch(inputs, camera);
            // The phase after a normal frame follows on from the restart, gapless.
            core.beginFrame();
            expect(core.jitterPhase).toBe(2);
        });

        it('reuses the interrupted phase across a configure() that keeps the same ratio', async () => {
            const { core, inputs } = await warmed();
            core.beginFrame();
            core.dispatchGuides(guides(inputs), camera);
            // configure() calls resetHistory() internally, so the sequence restarts;
            // the undispatched frame still must not double-advance it.
            core.configure({ displayWidth: 80, displayHeight: 40, customUpscaleRatio: 2 });
            await core.prepare();
            core.beginFrame();
            expect(core.jitterPhase).toBe(1);
            core.dispatch(inputs, camera);
            core.beginFrame();
            expect(core.jitterPhase).toBe(2);
        });

        it('keeps color-dependent flags on the late stage while reset stays on both', async () => {
            const { core, inputs, gpu, writes } = await fixture();
            const reactive = gpu('reactive');
            const exposure = gpu('exposure');
            const n = writes.length;

            // The guides stage sees the reset; the color inputs only exist late.
            core.dispatchGuides({ ...guides(inputs), reset: true }, camera);
            const early = new Uint32Array(writes[n].buffer)[20];
            expect(early & FLAG_RESET).toBe(FLAG_RESET);

            core.dispatchUpscale({ ...inputs, reactive, exposureTexture: exposure }, camera);
            const late = new Uint32Array(writes[n + 1].buffer)[20];
            // Both the frozen reset and this stage's color flags land together.
            expect(late & FLAG_RESET).toBe(FLAG_RESET);
            // FLAG_REACTIVE (256) and FLAG_EXTERNAL_EXPOSURE (1024).
            expect(late & 256).toBe(256);
            expect(late & 1024).toBe(1024);
            // The early stage never carried the late-only color flags.
            expect(early & (256 | 1024)).toBe(0);
        });

        it('leaves the monolithic dispatch reset behavior unchanged', async () => {
            const { core, inputs, writes } = await fixture();
            // First frame: the standing first-frame reset fires exactly once.
            core.dispatch(inputs, camera);
            expect(lastFlags(writes) & FLAG_RESET).toBe(FLAG_RESET);
            core.dispatch(inputs, camera);
            expect(lastFlags(writes) & FLAG_RESET).toBe(0);
            // An explicit one-frame reset fires that frame only.
            core.dispatch({ ...inputs, reset: true }, camera);
            expect(lastFlags(writes) & FLAG_RESET).toBe(FLAG_RESET);
            core.dispatch(inputs, camera);
            expect(lastFlags(writes) & FLAG_RESET).toBe(0);
            // No split state lingers after monolithic frames.
            const state = internals(core);
            expect(state._guidesPending).toBe(false);
            expect(state._frameResetRequested).toBe(false);
        });

        it('freezes the reset verdict at the guides stage so it is neither lost nor re-triggered', async () => {
            const { core, inputs, writes } = await fixture();
            const uploads = () => writes.length;

            // `reset` only on the guides stage: the late stage must still see FLAG_RESET.
            let n = uploads();
            core.dispatchGuides({ ...guides(inputs), reset: true }, camera);
            core.dispatchUpscale(inputs, camera);
            const earlyFlags = new Uint32Array(writes[n].buffer)[20];
            const lateFlags = new Uint32Array(writes[n + 1].buffer)[20];
            expect(earlyFlags & FLAG_RESET).toBe(FLAG_RESET);
            expect(lateFlags & FLAG_RESET).toBe(FLAG_RESET);
            // Frame end consumed the reset: the next frame is clean.
            core.dispatch(inputs, camera);
            expect(lastFlags(writes) & FLAG_RESET).toBe(0);

            // `reset` repeated on the late stage must not arm a second reset.
            n = uploads();
            core.dispatchGuides(guides(inputs), camera);
            core.dispatchUpscale({ ...inputs, reset: true }, camera);
            const lateOnly = new Uint32Array(writes[n + 1].buffer)[20];
            expect(lateOnly & FLAG_RESET).toBe(0);
            const state = internals(core);
            expect(state._pendingReset).toBe(false);
            expect(state._frameResetRequested).toBe(false);
        });

        it('keeps the reset verdict pending for exactly one completed split frame', async () => {
            const { core, inputs } = await fixture();
            core.dispatchGuides({ ...guides(inputs), reset: true }, camera);
            const staged = internals(core);
            expect(staged._guidesPending).toBe(true);
            expect(staged._frameResetRequested).toBe(true);
            // Interrupted: the verdict is dropped along with the half frame.
            core.resetHistory();
            expect(internals(core)._frameResetRequested).toBe(false);

            core.dispatchGuides({ ...guides(inputs), reset: true }, camera);
            expect(internals(core)._frameResetRequested).toBe(true);
            core.dispatchUpscale(inputs, camera);
            const done = internals(core);
            expect(done._guidesPending).toBe(false);
            expect(done._frameResetRequested).toBe(false);
            expect(done._pendingReset).toBe(false);
        });

        it('reuses the guides-stage reset texture in the late stage unless overridden', async () => {
            const { core, inputs, gpu } = await fixture();
            const signal = gpu('cut-signal');
            core.dispatchGuides({ ...guides(inputs), resetTexture: signal }, camera);
            expect(internals(core)._frameResetSignal).toBe(signal);
            core.dispatchUpscale(inputs, camera);
            expect(internals(core)._frameResetSignal).toBeNull();

            // A late-stage override is honored for the late passes only.
            const other = gpu('other-signal');
            core.dispatchGuides(guides(inputs), camera);
            core.dispatchUpscale({ ...inputs, resetTexture: other }, camera);
            expect(internals(core)._frameResetSignal).toBeNull();
        });

        it('discards a split frame encoded into a host encoder the same as a submitted one', async () => {
            const { core, inputs, encoder } = await warmed();
            core.encodeGuides(encoder as unknown as GPUCommandEncoder, guides(inputs), camera);
            expect(core.guidesPending).toBe(true);
            const scatterAtInterrupt = internals(core)._scatterIndex;
            expect(scatterAtInterrupt).toBe(1);

            core.resetHistory();
            const state = internals(core);
            expect(state._guidesPending).toBe(false);
            expect(state._scatterIndex).toBe(0);
            expect(state._frameResetRequested).toBe(false);
            expect(state._frameResetSignal).toBeNull();
            // A fresh monolithic frame completes normally on the same encoder.
            core.encode(encoder as unknown as GPUCommandEncoder, inputs, camera);
            expect(internals(core)._guidesPending).toBe(false);
        });

        it('consumes a guides-path reset without a late stage or a pending marker', async () => {
            const mock = mockDevice();
            const core = new UpscalerCore({ device: mock.device as unknown as GPUDevice });
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2, path: 'guides' });
            await core.prepare();
            const guideInputs = { depth: mock.gpu('depth'), velocity: mock.gpu('velocity') };

            core.dispatchGuides({ ...guideInputs, reset: true }, camera);
            const state = internals(core);
            // The guides path ends its own frame: nothing stays pending.
            expect(state._guidesPending).toBe(false);
            expect(state._frameResetRequested).toBe(false);
            expect(state._pendingReset).toBe(false);
            // And it still flipped the depth index exactly once.
            expect(state._depthIndex).toBe(1);
            expect(lastFlags(mock.writes) & FLAG_RESET).toBe(FLAG_RESET);

            // The next frame carries no reset.
            core.dispatchGuides(guideInputs, camera);
            expect(lastFlags(mock.writes) & FLAG_RESET).toBe(0);
        });

        it('treats a second interruption guard as a no-op once the frame is discarded', async () => {
            const { core, inputs } = await warmed();
            core.dispatchGuides(guides(inputs), camera);
            const scatter = internals(core)._scatterIndex;
            core.resetHistory();
            // The pending split is already gone: resetHistory/configure again
            // must not flip the scatter cursor a second time.
            const afterFirst = internals(core)._scatterIndex;
            core.resetHistory();
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
            const afterSecond = internals(core);
            expect(afterSecond._scatterIndex).toBe(afterFirst);
            expect(afterSecond._scatterIndex).toBe(1 - scatter);
            expect(afterSecond._guidesPending).toBe(false);
        });
    });

    //* Disposal — every allocated GPU resource must be released, repeatedly safely.
    describe('dispose() resource lifecycle', () => {
        const camera = { near: 0.1, far: 100, perspective: true };

        // The resources one temporal configure allocates and dispose() must free.
        const REQUIRED_LABELS = [
            'upscale-output',
            'upscale-exposure-0', 'upscale-exposure-1',
            'upscale-reactive-dummy',
            'upscale-dilated-depth-0', 'upscale-dilated-depth-1',
            'upscale-dilated-motion', 'upscale-masks',
            'upscale-history-0', 'upscale-history-1',
            'upscale-locks-0', 'upscale-locks-1',
            'upscale-reactive-gen', 'upscale-shading-signal',
            'upscale-shading-luma-0', 'upscale-shading-luma-1',
            'upscale-shading-memory-0', 'upscale-shading-memory-1',
        ];

        it('destroys every allocated texture and buffer, including guides and scatter state', async () => {
            const mock = mockDevice();
            const core = new UpscalerCore({ device: mock.device as unknown as GPUDevice });
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
            await core.prepare();
            // Put every resource to work so lazy state is exercised.
            const inputs = {
                color: mock.gpu('color'), depth: mock.gpu('depth'), velocity: mock.gpu('velocity'),
            };
            core.dispatch(inputs, camera);

            // Only textures and buffers own GPU memory with an explicit
            // destroy(); samplers, pipelines, layouts and bind groups are
            // GC-managed in WebGPU and have no destroy method. Caller-supplied
            // inputs (color/depth/velocity) are never the core's to destroy.
            const allocated = mock.created.filter((r) =>
                (r.kind === 'texture' || r.kind === 'buffer') && r.label?.startsWith('upscale-'));
            const labels = new Set(allocated.map((r) => r.label));
            for (const label of REQUIRED_LABELS) expect(labels.has(label)).toBe(true);
            // The two reconstructed-depth scatter buffers (storage, mapped at creation).
            const scatter = allocated.filter((r) => r.label?.startsWith('upscale-reconstructed-depth-'));
            expect(scatter).toHaveLength(2);
            // The two per-stage constants UBOs.
            const constants = allocated.filter((r) => r.label === 'upscale-constants-early' ||
                r.label === 'upscale-constants-late');
            expect(constants).toHaveLength(2);

            core.dispose();
            const leaked = allocated.filter((r) => !r.destroy.mock.calls.length);
            expect(leaked.map((r) => r.label)).toEqual([]);
        });

        it('is safe to call repeatedly without a second destroy', async () => {
            const mock = mockDevice();
            const core = new UpscalerCore({ device: mock.device as unknown as GPUDevice });
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
            await core.prepare();
            const allocated = mock.created.filter((r) =>
                (r.kind === 'texture' || r.kind === 'buffer') && r.label?.startsWith('upscale-'));

            core.dispose();
            const callsAfterFirst = allocated.map((r) => r.destroy.mock.calls.length);
            expect(callsAfterFirst.every((n) => n === 1)).toBe(true);
            core.dispose();
            core.dispose();
            allocated.forEach((r, i) => expect(r.destroy).toHaveBeenCalledTimes(callsAfterFirst[i]));
        });

        it('makes dispatch and the guides bundle unavailable until reconfigured', async () => {
            const mock = mockDevice();
            const core = new UpscalerCore({ device: mock.device as unknown as GPUDevice });
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
            await core.prepare();
            const inputs = {
                color: mock.gpu('color'), depth: mock.gpu('depth'), velocity: mock.gpu('velocity'),
            };
            core.dispose();

            expect(() => core.dispatch(inputs, camera)).toThrow(/disposed/);
            expect(() => core.dispatchGuides({ depth: inputs.depth, velocity: inputs.velocity }, camera))
                .toThrow(/disposed/);
            expect(() => core.dispatchUpscale(inputs, camera)).toThrow(/disposed/);
            expect(core.isReady).toBe(false);
            expect(core.guidesPending).toBe(false);

            // A later configure() revives the instance with a fresh resource set.
            core.configure({ displayWidth: 64, displayHeight: 32, customUpscaleRatio: 2 });
            await core.prepare();
            expect(core.isReady).toBe(true);
            core.dispatch(inputs, camera);
            expect(internalsOf(core)._disposed).toBe(false);
        });

        it('releases the every-texel exposure resources and the bench reproject buffer', async () => {
            const mock = mockDevice();
            const core = new UpscalerCore({
                device: mock.device as unknown as GPUDevice,
                // A bench identity that allocates the camera-compensation uniform.
                _crossFrameReconstruct: { shader: '/* no-op */', cameraCompensated: true },
                _reprojectData: () => new Float32Array(8),
            } as ConstructorParameters<typeof UpscalerCore>[0]);
            core.configure({ displayWidth: 32, displayHeight: 16, customUpscaleRatio: 2 });
            await core.prepare();
            const inputs = {
                color: mock.gpu('color'), depth: mock.gpu('depth'), velocity: mock.gpu('velocity'),
            };
            core.dispatch(inputs, camera);
            const reproject = mock.created.find((r) => r.label === 'upscale-reproject');
            expect(reproject).toBeDefined();

            core.dispose();
            expect(reproject!.destroy).toHaveBeenCalledTimes(1);
            // No destroyable upscale-owned resource survived disposal.
            const owned = mock.created.filter((r) => (r.kind === 'texture' || r.kind === 'buffer') &&
                r.label?.startsWith('upscale-'));
            expect(owned.every((r) => r.destroy.mock.calls.length > 0)).toBe(true);
        });

        function internalsOf(core: UpscalerCore) {
            return core as unknown as { _disposed: boolean };
        }
    });
});
