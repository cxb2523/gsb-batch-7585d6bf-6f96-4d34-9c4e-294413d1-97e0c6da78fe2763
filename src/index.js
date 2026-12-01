import UISVG from './ui.svg';
import UICSS from './ui.css';

export default class GLBench {

  /** GLBench constructor
   * @param { WebGLRenderingContext | WebGL2RenderingContext } gl context
   * @param { Object | undefined } settings additional settings
   */
  constructor(gl, settings = {}) {
    this.css = UICSS;
    this.svg = UISVG;
    this.paramLogger = () => {};
    this.chartLogger = () => {};
    this.chartLen = 20;
    this.chartHz = 20;

    this.names = [];
    this.cpuAccums = [];
    this.gpuAccums = [];
    this.activeAccums = [];
    // Per-item timestamp (this.now() time base) of the currently open
    // begin/end interval. Parallel to names/cpuAccums/activeAccums.
    this.cpuStarts = [];
    // Deterministic lifecycle warnings: { code, name, message, at }.
    this.warnings = [];
    // GPU samples whose asynchronous readback has not settled yet.
    this.gpuPending = [];
    // Promises of the pending GPU samples (kept as an introspection hook
    // equivalent to the old `finished` list).
    this.finished = [];
    this.chart = new Array(this.chartLen);
    this.now = () => (performance && performance.now) ? performance.now() : Date.now();
    this.updateUI = () => {
      if (!this.nodes || !this.nodes['gl-gpu-svg']) return;
      [].forEach.call(this.nodes['gl-gpu-svg'], node => {
        node.style.display = this.trackGPU ? 'inline' : 'none';
      })
    }

    Object.assign(this, settings);
    this.detected = 0;
    this.isFramebuffer = 0;
    this.frameId = 0;

    // 120hz device detection
    let rafId, n = 0, t0;
    let loop = (t) => {
      if (++n < 20) {
        rafId = requestAnimationFrame(loop);
      } else {
        this.detected = Math.ceil(1e3 * n / (t - t0) / 70);
        cancelAnimationFrame(rafId);
      }
      if (!t0) t0 = t;
    }
    requestAnimationFrame(loop);

    // attach gpu profilers
    if (gl) {
      const self = this;

      // One GPU sample is created synchronously when a wrapped draw call is
      // issued. The owning measurement ids are captured at that moment, so
      // the delayed getError()/dt callback can only credit those items —
      // later begin/end switches and callbacks arriving in any order cannot
      // move the time to another measurement.
      const addProfiler = (fn, target) => function() {
        const t = self.now();
        fn.apply(target, arguments);
        if (self.trackGPU) self._startGpuSample(t, gl);
      };

      ['drawArrays', 'drawElements', 'drawArraysInstanced',
        'drawBuffers', 'drawElementsInstanced', 'drawRangeElements']
        .forEach(fn => { if (gl[fn]) gl[fn] = addProfiler(gl[fn], gl) });

      gl.getExtension = ((fn) => function() {
        let ext = fn.apply(gl, arguments);
        if (ext) {
          ['drawElementsInstancedANGLE', 'drawBuffersWEBGL']
            .forEach(fn => { if (ext[fn]) ext[fn] = addProfiler(ext[fn], ext) });
        }
        return ext;
      })(gl.getExtension);
    }

    // init ui and ui loggers
    if (!this.withoutUI) {
      if (!this.dom) this.dom = document.body;
      let elm = document.createElement('div');
      elm.id = 'gl-bench';
      this.dom.appendChild(elm);
      this.dom.insertAdjacentHTML('afterbegin', '<style id="gl-bench-style">' + this.css + '</style>');
      this.dom = elm;
      this.dom.addEventListener('click', () => {
        this.toggleTrackGPU();
      });

      this.paramLogger = ((logger, dom, names) => {
        const classes = ['gl-cpu', 'gl-gpu', 'gl-mem', 'gl-fps', 'gl-gpu-svg', 'gl-chart'];
        const nodes = Object.assign({}, classes);
        classes.forEach(c => nodes[c] = dom.getElementsByClassName(c));
        this.nodes = nodes;
        return (i, cpu, gpu, mem, fps, totalTime, frameId) => {
          nodes['gl-cpu'][i].style.strokeDasharray = (cpu * 0.27).toFixed(0) + ' 100';
          nodes['gl-gpu'][i].style.strokeDasharray = (gpu * 0.27).toFixed(0) + ' 100';
          nodes['gl-mem'][i].innerHTML = names[i] ? names[i] : (mem ? 'mem: ' + mem.toFixed(0) + 'mb' : '');
          nodes['gl-fps'][i].innerHTML = fps.toFixed(0) + ' FPS';
          logger(names[i], cpu, gpu, mem, fps, totalTime, frameId);
        }
      })(this.paramLogger, this.dom, this.names);

      this.chartLogger = ((logger, dom) => {
        let nodes = { 'gl-chart': dom.getElementsByClassName('gl-chart') };
        return (i, chart, circularId) => {
          let points = '';
          let len = chart.length;
          for (let i = 0; i < len; i++) {
            let id = (circularId + i + 1) % len;
            if (chart[id] != undefined) {
              points = points + ' ' + (55 * i / (len - 1)).toFixed(1) + ','
                + (45 - chart[id] * 22 / 60 / this.detected).toFixed(1);
            }
          }
          nodes['gl-chart'][i].setAttribute('points', points);
          logger(this.names[i], chart, circularId);
        }
      })(this.chartLogger, this.dom);
    }
  }

  /**
   * Explicit UI add
   * @param { string | undefined } name
   */
  addUI(name) {
    if (this.names.indexOf(name) == -1) {
      this.names.push(name);
      if (this.dom) {
        this.dom.insertAdjacentHTML('beforeend', this.svg);
        this.updateUI();
      }
      this.cpuAccums.push(0);
      this.gpuAccums.push(0);
      this.activeAccums.push(false);
      this.cpuStarts.push(0);
    }
  }

  /**
   * Record a deterministic lifecycle warning. Warnings never alter
   * accumulators; they make malformed begin/end usage observable to tests
   * and host applications.
   * @param { string } code stable machine-readable code
   * @param { string | undefined } name measurement name
   * @param { string } message human readable description
   */
  _warn(code, name, message) {
    const warning = { code, name, message, at: this.now() };
    this.warnings.push(warning);
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[gl-bench] ' + message);
    }
    return warning;
  }

  /**
   * Resolve a measurement id, registering the name (and its rings and
   * accumulators) on first use.
   * @param { string | undefined } name
   * @returns { number } measurement index
   */
  _resolveName(name) {
    let nameId = this.names.indexOf(name);
    if (nameId == -1) {
      nameId = this.names.length;
      this.addUI(name);
    }
    return nameId;
  }

  /**
   * Schedule the deferred GPU readback. The default is a zero-delay timer
   * (the original non-blocking gl.getError() sync). Tests may replace this
   * hook with a manual queue to make completion order deterministic.
   * @param { Function } callback
   */
  _scheduleGpuReadback(callback) {
    setTimeout(callback, 0);
  }

  /**
   * Create and schedule one GPU sample. `owners` is a snapshot of the
   * measurement ids open at initiation; the asynchronous callback credits
   * only those items and writes into the accumulator bank current here.
   * @param { number } t timestamp captured immediately before the GL call
   * @param { WebGLRenderingContext | WebGL2RenderingContext } gl
   * @returns { Object } sample record
   */
  _startGpuSample(t, gl) {
    const owners = [];
    for (let i = 0; i < this.names.length; i++) {
      if (this.activeAccums[i]) owners.push(i);
    }
    const sample = {
      t,
      gl,
      owners,
      bank: this.gpuAccums,
      voided: false,
      settled: false,
      resolve: null,
      promise: null
    };
    sample.promise = new Promise(resolve => { sample.resolve = resolve; });
    this.gpuPending.push(sample);
    this.finished.push(sample.promise);
    this._scheduleGpuReadback(() => this._completeGpuSample(sample));
    return sample;
  }

  /**
   * Complete a GPU sample: perform the deferred gl.getError() sync and add
   * the elapsed time to exactly the owners captured at initiation.
   * @param { Object } sample
   */
  _completeGpuSample(sample) {
    if (sample.settled) return;
    sample.settled = true;

    let pendingId = this.gpuPending.indexOf(sample);
    if (pendingId != -1) this.gpuPending.splice(pendingId, 1);
    let finishedId = this.finished.indexOf(sample.promise);
    if (finishedId != -1) this.finished.splice(finishedId, 1);

    // A sample voided by toggling GPU tracking off after initiation must
    // never write into GPU totals.
    if (!sample.voided) {
      try {
        sample.gl.getError();
      } catch (e) {
        // Context loss or a mocked context without getError: attribution
        // math below still runs for test doubles.
      }
      const dt = this.now() - sample.t;
      for (const owner of sample.owners) {
        sample.bank[owner] = (sample.bank[owner] || 0) + dt;
      }
    }
    sample.resolve();
  }

  /**
   * Close the GPU accumulator bank of the reporting window that was just
   * logged. A fresh zeroed bank becomes the live one; samples still in
   * flight keep crediting the bank they were born into, so a late callback
   * can never clear or contaminate the next window. Once every sample of
   * the closed bank has settled, the whole old bank is zeroed in a single
   * pass — never per item and never because one item finished first.
   * @returns { number[] } the closed bank
   */
  _closeGpuBank() {
    const bank = this.gpuAccums;
    const jobs = this.gpuPending.filter(sample => sample.bank === bank);
    this.gpuAccums = new Array(this.names.length).fill(0);
    if (jobs.length > 0) {
      Promise.all(jobs.map(sample => sample.promise)).then(() => {
        for (let i = 0; i < bank.length; i++) bank[i] = 0;
      });
    }
    return bank;
  }

  /**
   * Resolve once every GPU sample currently in flight has completed its
   * asynchronous callback.
   * @returns { Promise }
   */
  whenGpuIdle() {
    return Promise.all(this.gpuPending.map(sample => sample.promise));
  }

  /**
   * Toggle GPU tracking (the UI click path). Turning tracking off voids
   * all samples that are still pending, so their delayed callbacks cannot
   * write GPU totals after the switch; the ring column visibility is then
   * synced to the new state.
   * @param { boolean | undefined } enabled optional explicit state
   * @returns { boolean } the resulting trackGPU value
   */
  toggleTrackGPU(enabled) {
    this.trackGPU = typeof enabled === 'boolean' ? enabled : !this.trackGPU;
    if (!this.trackGPU) {
      for (const sample of this.gpuPending) sample.voided = true;
    }
    this.updateUI();
    return this.trackGPU;
  }

  /**
   * Auto-close measurements still open at a frame boundary. Their elapsed
   * CPU time is folded into the window being reported and a warning is
   * recorded; subsequent end() calls for them are treated as unmatched and
   * cannot pollute any accumulator.
   * @param { number } t frame timestamp on the this.now() time base
   */
  _closeOpenMeasurements(t) {
    for (let i = 0; i < this.names.length; i++) {
      if (this.activeAccums[i]) {
        const start = this.cpuStarts[i] || t;
        this.cpuAccums[i] += Math.max(0, t - start);
        this.activeAccums[i] = false;
        this.cpuStarts[i] = 0;
        this._warn(
          'unclosed-measurement',
          this.names[i],
          'measurement "' + this.names[i] + '" was still open at nextFrame; auto-closed and counted for the current window'
        );
      }
    }
  }

  /**
   * Increase frameID
   * @param { number | undefined } now
   */
  nextFrame(now) {
    this.frameId++;
    const t = now ? now : this.now();

    // params
    if (this.frameId <= 1) {
      this.paramFrame = this.frameId;
      this.paramTime = t;
    } else {
      let duration = t - this.paramTime;
      if (duration >= 1e3) {
        const frameCount = this.frameId - this.paramFrame;
        const fps = frameCount / duration * 1e3;

        // Fold in (and deterministically close) any measurement left open
        // across the reporting boundary before reading the totals.
        this._closeOpenMeasurements(t);

        for (let i = 0; i < this.names.length; i++) {
          const cpu = this.cpuAccums[i] / duration * 100,
            gpu = this.gpuAccums[i] / duration * 100,
            mem = (performance && performance.memory) ? performance.memory.usedJSHeapSize / (1 << 20) : 0;
          this.paramLogger(i, cpu, gpu, mem, fps, duration, frameCount);
          this.cpuAccums[i] = 0;
        }

        // Swap to a fresh GPU bank and schedule the unified reset of the
        // reported bank only after all its pending samples settle.
        this._closeGpuBank();

        this.paramFrame = this.frameId;
        this.paramTime = t;
      }
    }

    // chart
    if (!this.detected || !this.chartFrame) {
      this.chartFrame = this.frameId;
      this.chartTime = t;
      this.circularId = 0;
    } else {
      let timespan = t - this.chartTime;
      let hz = this.chartHz * timespan / 1e3;
      while (--hz > 0 && this.detected) {
        const frameCount = this.frameId - this.chartFrame;
        const fps = frameCount / timespan * 1e3;
        this.chart[this.circularId % this.chartLen] = fps;
        for (let i = 0; i < this.names.length; i++) {
          this.chartLogger(i, this.chart, this.circularId);
        }
        this.circularId++;
        this.chartFrame = this.frameId;
        this.chartTime = t;
      }
    }
  }

  /**
   * Begin named measurement. begin/end form a paired lifecycle:
   *  - an unknown name is registered automatically;
   *  - a repeated begin for an already-open name is ignored and recorded as
   *    a `duplicate-begin` warning (the original interval keeps running, so
   *    no time is double counted and no other item is affected).
   * @param { string | undefined } name
   * @returns { number } measurement index
   */
  begin(name) {
    const nameId = this._resolveName(name);
    if (this.activeAccums[nameId]) {
      this._warn(
        'duplicate-begin',
        name,
        'begin("' + name + '") called while the measurement is already open; the duplicate begin was ignored'
      );
      return nameId;
    }
    this.activeAccums[nameId] = true;
    this.cpuStarts[nameId] = this.now();
    return nameId;
  }

  /**
   * End named measure.
   *  - end() for a name that was never begun (unknown or already closed) is
   *    a deterministic no-op for accumulation and records an
   *    `end-without-begin` warning; the name is still registered so its
   *    ring exists;
   *  - a properly paired end closes the interval and adds its CPU time to
   *    exactly that measurement.
   * @param { string | undefined } name
   * @returns { number } measurement index
   */
  end(name) {
    let nameId = this.names.indexOf(name);
    if (nameId == -1) {
      nameId = this._resolveName(name);
      this._warn(
        'end-without-begin',
        name,
        'end("' + name + '") called for a measurement that was never begun; the name was registered but no time was counted'
      );
      return nameId;
    }
    if (!this.activeAccums[nameId]) {
      this._warn(
        'end-without-begin',
        name,
        'end("' + name + '") called without a matching begin; the unmatched end was ignored'
      );
      return nameId;
    }
    const dt = this.now() - this.cpuStarts[nameId];
    this.cpuAccums[nameId] += Math.max(0, dt);
    this.activeAccums[nameId] = false;
    this.cpuStarts[nameId] = 0;
    return nameId;
  }

}
