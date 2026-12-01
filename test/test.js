import GLBench from '../dist/gl-bench.module.js';
import { test } from 'https://cdn.jsdelivr.net/npm/zora@3.0.3/dist/bundle/module.js';

function drawTriangle(canvas, gl) {
  gl.viewport(0,0,canvas.width,canvas.height);
  const vertShader = gl.createShader(gl.VERTEX_SHADER);
  gl.shaderSource(vertShader, 'attribute vec3 c;void main(void){gl_Position=vec4(c, 1.0);}');
  gl.compileShader(vertShader);
  const fragShader = gl.createShader(gl.FRAGMENT_SHADER);
  gl.shaderSource(fragShader, 'void main(void){gl_FragColor=vec4(0,1,1,1);}');
  gl.compileShader(fragShader);
  const prog = gl.createProgram();
  gl.attachShader(prog, vertShader);
  gl.attachShader(prog, fragShader);
  gl.linkProgram(prog);
  gl.useProgram(prog);
  gl.clearColor(1, 0, 1, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  const vertexBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([ -0.5,0.5,0.0,  -0.5,-0.5,0.0,  0.5,-0.5,0.0 ]), gl.STATIC_DRAW);
  const coord = gl.getAttribLocation(prog, "c");
  gl.vertexAttribPointer(coord, 3, gl.FLOAT, false, 0, 0);
  gl.enableVertexAttribArray(coord);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

test('CPU', async (t) => {
  let tfps = null, tcpu = null;
  const bench = new GLBench(null, {
    withoutUI: true,
    paramLogger: (i, cpu, gpu, mem, fps) => {
      tfps = fps;
      tcpu = cpu;
    }
  });
  for(let frameId = 0; frameId < 25; frameId++) {
    bench.nextFrame();
    bench.begin();
    await new Promise(resolve => setTimeout(resolve, 100));
    bench.end();
  }
  t.ok(tfps != null, 'fps = ' + (tfps != null ? tfps.toFixed(1) : 'null'));
  t.ok(tcpu != null, 'cpu = ' + (tcpu != null ? tcpu.toFixed(1) : 'null'));
});

test('Memory', async (t) => {
  let tmem = null;
  const bench = new GLBench(null, {
    withoutUI: true,
    paramLogger: (i, cpu, gpu, mem, fps) => {
      tmem = mem;
    }
  });
  for(let frameId = 0; frameId < 25; frameId++) {
    bench.nextFrame();
    bench.begin();
    await new Promise(resolve => setTimeout(resolve, 100));
    bench.end();
  }
  t.ok(tmem != null, 'mem = ' + (tmem != null ? tmem.toFixed(1) : 'null'));
});

test('WebGL1', async (t) => {
  let tfps = null, tcpu = null, tgpu = null;
  const canvas = document.querySelector('canvas');
  const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
  const bench = new GLBench(gl, {
    trackGPU: true,
    withoutUI: true,
    paramLogger: (i, cpu, gpu, mem, fps) => {
      tfps = fps;
      tcpu = cpu;
      tgpu = gpu;
    }
  });
  for(let frameId = 0; frameId < 100; frameId++) {
    bench.nextFrame();
    bench.begin();
    drawTriangle(canvas, gl);
    await new Promise(resolve => setTimeout(resolve, 30));
    bench.end();
  }
  t.ok(tfps != null, 'fps = ' + (tfps != null ? tfps.toFixed(1) : 'null'));
  t.ok(tcpu != null, 'cpu = ' + (tcpu != null ? tcpu.toFixed(1) : 'null'));
  t.ok(tgpu != null, 'gpu = ' + (tgpu != null ? tgpu.toFixed(1) : 'null'));
});

test('WebGL2', async (t) => {
  let tfps = null, tcpu = null, tgpu = null;
  const canvas = document.querySelectorAll('canvas')[1];
  const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
  const bench = new GLBench(gl, {
    trackGPU: true,
    withoutUI: true,
    paramLogger: (i, cpu, gpu, mem, fps) => {
      tfps = fps;
      tcpu = cpu;
      tgpu = gpu;
    }
  });
  for(let frameId = 0; frameId < 100; frameId++) {
    bench.nextFrame();
    bench.begin();
    drawTriangle(canvas, gl);
    await new Promise(resolve => setTimeout(resolve, 30));
    bench.end();
  }
  t.ok(tfps != null, 'fps = ' + (tfps != null ? tfps.toFixed(1) : 'null'));
  t.ok(tcpu != null, 'cpu = ' + (tcpu != null ? tcpu.toFixed(1) : 'null'));
  t.ok(tgpu != null, 'gpu = ' + (tgpu != null ? tgpu.toFixed(1) : 'null'));
});
  
test('UI', async (t) => {
  let tfps = null, tcpu = null, tgpu = null, tmem = null;
  const canvas = document.querySelectorAll('canvas')[2];
  const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
  const bench = new GLBench(gl, {
    trackGPU: true,
    paramLogger: (i, cpu, gpu, mem, fps) => {
      tfps = fps;
      tcpu = cpu;
      tgpu = gpu;
      tmem = mem;
    }
  });
  for(let frameId = 0; frameId < 100; frameId++) {
    bench.nextFrame();
    bench.begin();
    drawTriangle(canvas, gl);
    await new Promise(resolve => setTimeout(resolve, 30));
    bench.end();
  }
  let fpsUI = null, cpuUI = null, gpuUI = null, memUI = null;
  const benchNode = document.querySelector('#gl-bench');
  if (benchNode) fpsUI = benchNode.querySelector('.gl-fps');
  if (benchNode) cpuUI = benchNode.querySelector('.gl-cpu');
  if (benchNode) gpuUI = benchNode.querySelector('.gl-gpu');
  if (benchNode) memUI = benchNode.querySelector('.gl-mem');
  if (fpsUI) fpsUI = fpsUI.innerHTML;
  if (cpuUI) cpuUI = cpuUI.style.strokeDasharray;
  if (gpuUI) gpuUI = gpuUI.style.strokeDasharray;
  if (memUI) memUI = memUI.innerHTML;
  t.ok(fpsUI != null, 'fps ui = ' + fpsUI);
  t.ok(cpuUI != null, 'cpu ui = ' + cpuUI);
  t.ok(gpuUI != null, 'gpu ui = ' + gpuUI);
  t.ok(memUI != null, 'mem ui = ' + memUI);
  t.ok(tfps != null, 'fps = ' + (tfps != null ? tfps.toFixed(1) : 'null'));
  t.ok(tcpu != null, 'cpu = ' + (tcpu != null ? tcpu.toFixed(1) : 'null'));
  t.ok(tgpu != null, 'gpu = ' + (tgpu != null ? tgpu.toFixed(1) : 'null'));
  t.ok(tmem != null, 'mem = ' + (tmem != null ? tmem.toFixed(1) : 'null'));
});

// ---------------------------------------------------------------------------
// Regression suite for the GPU attribution / drain reset rework and the
// deterministic begin/end lifecycle. These cases use a mock WebGL context
// and a manual GPU readback queue so completion order is fully controlled.
// ---------------------------------------------------------------------------

function approx(a, b, eps = 1e-6) {
  return typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= eps;
}

function createGpuTestHarness(settings = {}) {
  let clock = 0;
  const queue = [];
  const gl = {
    drawArrays() { },
    drawElements() { },
    getError() { return 0; },
    getExtension() { return null; }
  };
  const reports = [];
  const bench = new GLBench(gl, Object.assign({
    withoutUI: true,
    trackGPU: true,
    chartHz: 0,
    now: () => clock,
    paramLogger: (i, cpu, gpu, mem, fps, totalTime, frameId) => {
      reports.push({ i, cpu, gpu, mem, fps, totalTime, frameId });
    }
  }, settings));
  // Replace the zero-delay timer with a manual queue: tests decide when each
  // asynchronous readback completes (and in which order).
  bench._scheduleGpuReadback = (cb) => { queue.push(cb); };
  return {
    bench, gl, queue, reports,
    setClock: (value) => { clock = value; },
    fire: (index) => { queue[index](); },
    flush: () => { while (queue.length) queue.shift()(); },
    clearQueue: () => { queue.length = 0; }
  };
}

test('GPU attribution captures owners at initiation and survives reversed completion order', async (t) => {
  const h = createGpuTestHarness();
  const { bench, gl, queue } = h;

  // Item 'a' is open while two draws are issued in the same frame, then the
  // measurement switches to 'b' for one more draw.
  h.setClock(0);
  bench.begin('a');
  h.setClock(10);
  gl.drawArrays();                 // S1 initiated at t=10, owners=[a]
  h.setClock(20);
  gl.drawArrays();                 // S2 initiated at t=20, owners=[a]
  h.setClock(30);
  bench.end('a');
  bench.begin('b');
  h.setClock(40);
  gl.drawArrays();                 // S3 initiated at t=40, owners=[b]
  h.setClock(50);
  bench.end('b');

  t.ok(queue.length === 3, 'three GPU readbacks scheduled, got ' + queue.length);

  // Complete the callbacks in reverse initiation order with different clocks.
  h.setClock(100); h.fire(2);      // S3 dt = 100-40 = 60  -> b
  h.setClock(200); h.fire(1);      // S2 dt = 200-20 = 180 -> a
  h.setClock(300); h.fire(0);      // S1 dt = 300-10 = 290 -> a

  t.ok(approx(bench.gpuAccums[0], 470),
    'item a receives only its own two samples (180+290=470), got ' + bench.gpuAccums[0]);
  t.ok(approx(bench.gpuAccums[1], 60),
    'item b receives only its own sample (60), got ' + bench.gpuAccums[1]);
  t.ok(approx(bench.cpuAccums[0], 30), 'CPU interval of a is exactly 30ms, got ' + bench.cpuAccums[0]);
  t.ok(approx(bench.cpuAccums[1], 20), 'CPU interval of b is exactly 20ms, got ' + bench.cpuAccums[1]);
  t.ok(bench.gpuPending.length === 0, 'all samples settled and left gpuPending');
  t.ok(bench.finished.length === 0, 'finished promise list is pruned after settle');
});

test('GPU bank is cleared uniformly after all pending samples drain, without cross-window wipe', async (t) => {
  const h = createGpuTestHarness();
  const { bench, gl, reports } = h;

  h.setClock(0);
  bench.nextFrame(0);              // frame 1 only sets the param baseline

  h.setClock(100);
  bench.begin('a');
  gl.drawArrays();                 // S0 = queue[0], owners=[a]
  h.setClock(200);
  h.fire(0);                       // S0 completes before the boundary: +100 to bank A
  bench.end('a');                  // CPU a = 100ms

  h.setClock(300);
  bench.begin('b');
  gl.drawArrays();                 // S1 = queue[1], owners=[b], still pending at boundary
  h.setClock(400);
  bench.end('b');                  // CPU b = 100ms

  bench.nextFrame(1000);           // reporting boundary, duration = 1000ms

  t.ok(reports.length === 2, 'paramLogger invoked once per item at the boundary, got ' + reports.length);
  const reportA = reports.find(r => r.i === 0);
  const reportB = reports.find(r => r.i === 1);
  t.ok(approx(reportA.cpu, 10) && approx(reportA.gpu, 10),
    'item a reports cpu=10% gpu=10% (cpu=' + reportA.cpu + ', gpu=' + reportA.gpu + ')');
  t.ok(approx(reportB.cpu, 10) && approx(reportB.gpu, 0),
    'item b reports cpu=10% while its sample is still pending (cpu=' + reportB.cpu + ', gpu=' + reportB.gpu + ')');

  const liveBank = bench.gpuAccums;
  const pendingAtBoundary = bench.gpuPending.slice();
  t.ok(pendingAtBoundary.length === 1, 'exactly one old-bank sample is still pending');
  const oldBank = pendingAtBoundary[0].bank;
  t.ok(oldBank !== liveBank, 'the reported bank is detached and a fresh live bank is installed');
  t.ok(liveBank[0] === 0 && liveBank[1] === 0, 'the new live bank starts at zero');

  // New-window activity happens while the old bank has not drained yet.
  h.setClock(1100);
  bench.begin('a');
  gl.drawArrays();                 // S2 = queue[2], credits the LIVE bank
  h.setClock(1200);
  h.fire(1);                       // S1 completes: dt=900 -> OLD bank item b
  h.setClock(1300);
  h.fire(2);                       // S2 completes: dt=200 -> LIVE bank item a

  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setTimeout(resolve, 0));

  t.ok(approx(liveBank[0], 200),
    'new-window credit for a survives the old bank unified clear (live a=' + liveBank[0] + ')');
  t.ok(approx(liveBank[1], 0), 'new-window item b stays zero (live b=' + liveBank[1] + ')');
  t.ok(approx(oldBank[0], 0) && approx(oldBank[1], 0),
    'old bank is zeroed as one whole after every sample drained: [' + oldBank.join(',') + ']');
  t.ok(bench.gpuPending.length === 0, 'no samples remain pending after the mixed-order drain');
});

test('Begin/End lifecycle handles duplicate begin, unmatched end and unclosed measurements', async (t) => {
  const h = createGpuTestHarness();
  const { bench, reports } = h;

  h.setClock(0);
  bench.begin('x');
  h.setClock(10);
  bench.begin('x');                // duplicate begin while open -> ignored + warning
  h.setClock(40);
  bench.end('x');                  // the original interval closes: x = 40ms

  bench.end('ghost');              // end for a name never begun -> register + warning
  h.setClock(50);
  bench.end('x');                  // end after close -> unmatched + warning

  h.setClock(60);
  bench.begin('y');
  bench.begin('y');                // duplicate begin
  h.setClock(90);
  bench.end('y');                  // y = 30ms

  h.setClock(100);
  bench.nextFrame(100);            // baseline frame
  h.setClock(200);
  bench.begin('z');                // deliberately left open
  h.setClock(1500);
  bench.nextFrame(1500);           // boundary must auto-close z at t=1500 (1300ms)

  const codes = bench.warnings.map(w => w.code);
  t.ok(codes.filter(c => c === 'duplicate-begin').length === 2,
    'two duplicate-begin warnings, got: ' + codes.join(','));
  t.ok(codes.filter(c => c === 'end-without-begin').length === 2,
    'two end-without-begin warnings, got: ' + codes.join(','));
  t.ok(codes.filter(c => c === 'unclosed-measurement').length === 1,
    'one unclosed-measurement warning, got: ' + codes.join(','));
  t.ok(bench.activeAccums.every(active => active === false),
    'every measurement is inactive after the boundary auto-close');
  t.ok(bench.cpuAccums.every(value => value === 0), 'CPU accumulators are cleared after reporting');

  const id = {};
  bench.names.forEach((name, i) => { id[name] = i; });
  const lastReport = (name) => reports.filter(r => r.i === id[name]).pop();

  t.ok(approx(lastReport('x').cpu, 40 / 1400 * 100),
    'x counted only the original 40ms interval: cpu=' + lastReport('x').cpu);
  t.ok(approx(lastReport('y').cpu, 30 / 1400 * 100),
    'y counted its 30ms interval: cpu=' + lastReport('y').cpu);
  t.ok(approx(lastReport('z').cpu, 1300 / 1400 * 100),
    'unclosed z was auto-closed and counted for 1300ms: cpu=' + lastReport('z').cpu);
  t.ok(approx(lastReport('ghost').cpu, 0),
    'never-begun ghost never accumulated: cpu=' + lastReport('ghost').cpu);

  const warningCountBeforeLateEnd = bench.warnings.length;
  bench.end('z');                  // late end after auto-close
  t.ok(bench.warnings.length === warningCountBeforeLateEnd + 1 &&
       bench.warnings[warningCountBeforeLateEnd].code === 'end-without-begin',
    'late end after auto-close records an end-without-begin warning');
  t.ok(bench.activeAccums[id.z] === false, 'z stays closed after the late end');
  t.ok(approx(bench.cpuAccums[id.z], 0), 'late end adds no CPU time to z');
});

test('Nested and interleaved intervals attribute CPU time per measurement', async (t) => {
  const h = createGpuTestHarness();
  const { bench } = h;

  // Nested intervals closed out of order: p (outer) ends before q (inner).
  h.setClock(0);
  bench.begin('p');                // p starts at 0
  h.setClock(10);
  bench.begin('q');                // q starts at 10
  h.setClock(20);
  bench.end('p');                  // p = 20
  h.setClock(30);
  bench.end('q');                  // q = 20 (10 -> 30)

  t.ok(approx(bench.cpuAccums[0], 20), 'outer p gets exactly 20ms despite early end, got ' + bench.cpuAccums[0]);
  t.ok(approx(bench.cpuAccums[1], 20), 'inner q gets its overlapping 20ms, got ' + bench.cpuAccums[1]);

  // Strictly sequential interleaving stays independent.
  const h2 = createGpuTestHarness();
  h2.setClock(0);
  h2.bench.begin('a');
  h2.setClock(5);
  h2.bench.end('a');
  h2.bench.begin('b');
  h2.setClock(15);
  h2.bench.end('b');
  t.ok(approx(h2.bench.cpuAccums[0], 5), 'sequential a = 5ms, got ' + h2.bench.cpuAccums[0]);
  t.ok(approx(h2.bench.cpuAccums[1], 10), 'sequential b = 10ms, got ' + h2.bench.cpuAccums[1]);
});

test('Clicking trackGPU in the UI voids pending samples and keeps rings consistent', async (t) => {
  const gl = { drawArrays() { }, getError() { return 0; }, getExtension() { return null; } };
  const queue = [];
  let clock = 5000;
  const bench = new GLBench(gl, { trackGPU: true, now: () => clock });
  bench._scheduleGpuReadback = (cb) => { queue.push(cb); };

  bench.begin('ui-item');
  gl.drawArrays();                 // pending sample S1 at t=5000
  bench.end('ui-item');

  const gpuSvgs = bench.dom.querySelectorAll('.gl-gpu-svg');
  t.ok(gpuSvgs.length === 1, 'one GPU ring column rendered for the item, got ' + gpuSvgs.length);
  t.ok(gpuSvgs[0].style.display === 'inline', 'GPU ring column visible while trackGPU is on');

  bench.dom.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  t.ok(bench.trackGPU === false, 'click flips trackGPU to false');
  t.ok(gpuSvgs[0].style.display === 'none', 'GPU ring column hidden after clicking off');
  t.ok(bench.gpuPending.length === 1 && bench.gpuPending[0].voided === true,
    'the already pending sample is marked voided on toggle-off');

  queue.forEach(cb => cb());       // deliver the voided asynchronous readback
  t.ok(bench.gpuAccums[0] === 0,
    'voided pending sample must not write GPU totals, got ' + bench.gpuAccums[0]);

  bench.dom.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  t.ok(bench.trackGPU === true, 'second click flips trackGPU back to true');
  t.ok(gpuSvgs[0].style.display === 'inline', 'GPU ring column visible again after clicking on');

  queue.length = 0;
  bench.begin('ui-item');
  gl.drawArrays();                 // new sample S2 after re-enable at clock 5000
  clock = 5100;                    // readback observes a 100ms elapsed time
  queue.forEach(cb => cb());
  t.ok(approx(bench.gpuAccums[0], 100),
    'samples started after re-enable credit the item (100ms), got ' + bench.gpuAccums[0]);

  bench.dom.remove();              // keep the shared test page DOM tidy
});

test('GPU sampling works through the real setTimeout readback path', async (t) => {
  let clock = 0;
  const gl = { drawArrays() { }, getError() { return 0; }, getExtension() { return null; } };
  const bench = new GLBench(gl, {
    withoutUI: true,
    trackGPU: true,
    chartHz: 0,
    now: () => clock
  });
  bench.begin('real-timer');
  clock = 1000;
  gl.drawArrays();                 // schedules the real setTimeout(0) readback
  clock = 1050;                    // advance the injected clock before the callback
  bench.end('real-timer');

  await bench.whenGpuIdle();       // wait for the genuine timer callback
  t.ok(approx(bench.gpuAccums[0], 50),
    'real setTimeout path attributes the captured 50ms, got ' + bench.gpuAccums[0]);
});

