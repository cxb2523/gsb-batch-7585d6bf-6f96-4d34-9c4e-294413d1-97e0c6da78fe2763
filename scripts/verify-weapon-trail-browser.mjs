/**
 * End-to-end verification for the weapon-trail page in a real browser.
 *
 * Starts the production static export (`serve out`), launches the installed
 * Chrome with CDP (SwiftShader/WebGPU software fallback), and drives the real
 * controls while asserting through the page's `window.weaponTrailDebug` handle
 * (which reads the live THREE geometry attached to the actual mesh).
 *
 * Run:  node scripts/verify-weapon-trail-browser.mjs
 *
 * Only processes spawned by this script are terminated (by their PID tree).
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolvePath(dirname(fileURLToPath(import.meta.url)), '..')
const ARTIFACT_DIR = resolvePath(REPO, '..', 'temp', 'trail-verify')
const SHOT_DIR = join(ARTIFACT_DIR, 'shots')
mkdirSync(SHOT_DIR, { recursive: true })

const TRAIL_PORT = Number(process.env.TRAIL_PORT ?? 3123)
const CDP_PORT = Number(process.env.CDP_PORT ?? 9333)
// TRAIL_URL: test an already-running server at this URL instead of starting
// the production static export. TRAIL_SERVER=dev starts `next dev` itself.
const EXTERNAL_URL = process.env.TRAIL_URL ?? null
const DEV_SERVER = process.env.TRAIL_SERVER === 'dev'
const PAGE_URL =
  EXTERNAL_URL ??
  (DEV_SERVER ? `http://127.0.0.1:${TRAIL_PORT}/weapon-trail` : `http://127.0.0.1:${TRAIL_PORT}/weapon-trail.html`)
const READY_TIMEOUT_MS = Number(process.env.TRAIL_READY_TIMEOUT_MS ?? 25_000)

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const results = []
const check = (name, condition, detail = '') => {
  results.push({ name, ok: Boolean(condition), detail })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
}

const findChrome = () => {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ]
  return candidates.find(path => existsSync(path)) ?? null
}

const killTree = pid => {
  if (!pid) return
  try {
    spawnSync('C:\\Windows\\System32\\taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
    })
  } catch {
    /* best effort */
  }
}

const waitForHttp = async (url, timeoutMs = 20_000) => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url)
      if (response.ok) return true
    } catch {
      /* server not up yet */
    }
    await sleep(300)
  }
  return false
}

const waitForCdp = async (timeoutMs = 30_000) => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)
      if (response.ok) return await response.json()
    } catch {
      /* chrome not up yet */
    }
    await sleep(400)
  }
  throw new Error('Chrome CDP endpoint did not become ready')
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl)
    this.nextId = 0
    this.pending = new Map()
    this.pageErrors = []
    this.consoleErrors = []
    this.httpErrors = []
    this.requestUrls = new Map()
  }

  connect() {
    this.ws.addEventListener('message', event => {
      const message = JSON.parse(event.data)
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id)
        this.pending.delete(message.id)
        if (message.error) reject(new Error(`${message.method ?? 'CDP'}: ${JSON.stringify(message.error)}`))
        else resolve(message.result)
        return
      }
      if (message.method === 'Runtime.exceptionThrown') {
        const details = message.params.exceptionDetails
        this.pageErrors.push(`${details.text} ${details.exception?.description ?? ''}`.trim())
      } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        this.consoleErrors.push(message.params.args.map(arg => arg.value ?? arg.description ?? arg.type).join(' '))
      } else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
        this.consoleErrors.push(message.params.entry.text)
      } else if (message.method === 'Network.requestWillBeSent') {
        this.requestUrls.set(message.params.requestId, message.params.request.url)
      } else if (message.method === 'Network.responseReceived') {
        const { response, requestId } = message.params
        if (response.status >= 400) {
          this.httpErrors.push(`${response.status} ${response.url ?? this.requestUrls.get(requestId) ?? 'unknown'}`)
        }
      }
    })
    return new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true })
      this.ws.addEventListener('error', reject, { once: true })
    })
  }

  send(method, params = {}) {
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (result.exceptionDetails) {
      throw new Error(
        `Page eval failed: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`,
      )
    }
    return result.result?.value
  }

  async evalAsync(body) {
    return this.eval(`(async () => { ${body} })()`)
  }

  async screenshot(name) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' })
    const file = join(SHOT_DIR, `${name}.png`)
    writeFileSync(file, Buffer.from(data, 'base64'))
    console.log(`  screenshot → ${file}`)
    return file
  }

  close() {
    try {
      this.ws.close()
    } catch {
      /* ignore */
    }
  }
}

const arraysEqual = (a, b) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i])

const main = async () => {
  const chromePath = findChrome()
  if (!chromePath) throw new Error('No Chrome/Edge binary found')
  console.log(`Using browser: ${chromePath}`)

  // 1) Start the target server (production static export by default, or
  //    `next dev` when TRAIL_SERVER=dev; an external URL skips server startup).
  let server = null
  let serverLog = ''
  if (!EXTERNAL_URL) {
    const serverCommand = DEV_SERVER
      ? [join(REPO, 'node_modules', 'next', 'dist', 'bin', 'next'), 'dev', '-p', String(TRAIL_PORT), '-H', '127.0.0.1']
      : [join(REPO, 'node_modules', 'serve', 'build', 'main.js'), 'out', '-l', String(TRAIL_PORT)]
    server = spawn(process.execPath, serverCommand, {
      cwd: REPO,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NO_UPDATE_NOTIFIER: '1', NEXT_TELEMETRY_DISABLED: '1' },
    })
    server.stdout.on('data', chunk => {
      serverLog += chunk.toString()
    })
    server.stderr.on('data', chunk => {
      serverLog += chunk.toString()
    })
  }

  const serverOk = await waitForHttp(PAGE_URL, DEV_SERVER ? 90_000 : 20_000)
  check(`${DEV_SERVER ? 'next dev' : 'static server'} serves the weapon-trail page`, serverOk, PAGE_URL)
  if (!serverOk) {
    console.log(serverLog.slice(-3000))
    if (server) killTree(server.pid)
    throw new Error('server did not start')
  }

  // 2) Launch Chrome with a dedicated profile and CDP. Retry once on a cold
  //    profile where the debugging endpoint is slow to bind.
  const launchChrome = async attempt => {
    const profileDir = join(ARTIFACT_DIR, `chrome-profile-${process.pid}-${attempt}`)
    const chromeArgs = [
      '--headless=new',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-component-update',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,800',
      `--remote-debugging-port=${CDP_PORT}`,
      '--remote-allow-origins=*',
      `--user-data-dir=${profileDir}`,
      '--enable-unsafe-swiftshader',
      '--use-angle=swiftshader',
      PAGE_URL,
    ]
    const proc = spawn(chromePath, chromeArgs, { stdio: ['ignore', 'pipe', 'pipe'] })
    const logChunks = []
    proc.stderr.on('data', chunk => logChunks.push(chunk.toString()))
    proc.stdout.on('data', chunk => logChunks.push(chunk.toString()))
    try {
      await waitForCdp(25_000)
      await sleep(500)
      const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
      const pageTarget =
        targets.find(target => target.type === 'page' && target.url.includes('weapon-trail')) ??
        targets.find(target => target.type === 'page')
      if (!pageTarget?.webSocketDebuggerUrl) throw new Error('No CDP page target found')
      const client = new CdpClient(pageTarget.webSocketDebuggerUrl)
      await client.connect()
      await client.send('Page.enable')
      await client.send('Runtime.enable')
      await client.send('Log.enable')
      await client.send('Network.enable')
      await client.send('Page.navigate', { url: PAGE_URL })
      return { client, proc, log: logChunks.join('') }
    } catch (error) {
      killTree(proc.pid)
      try {
        proc.kill()
      } catch {
        /* ignore */
      }
      throw error
    }
  }

  let launched
  try {
    launched = await launchChrome(1)
  } catch (error) {
    console.log(`First Chrome launch did not yield CDP (${error.message}); retrying once…`)
    await sleep(2000)
    launched = await launchChrome(2)
  }

  const cdp = launched.client
  const chrome = launched.proc
  const chromeLog = launched.log

  try {
    // 3) Wait for the page + debug handle (set after the Trail mounts).
    const ready = await cdp.evalAsync(`
      const deadline = Date.now() + ${READY_TIMEOUT_MS};
      while (Date.now() < deadline) {
        if (window.weaponTrailDebug && document.querySelector('[data-testid="trail-controls"]') && document.querySelector('canvas')) {
          return true;
        }
        await new Promise(r => setTimeout(r, 300));
      }
      return false;
    `)
    check('page loaded with controls, canvas and debug handle', ready === true)
    if (ready !== true) {
      console.log('chrome log tail:\n', chromeLog.slice(-3000))
      throw new Error('page did not become ready')
    }

    await cdp.eval(`(() => {
      window.__trailTest = {
        sleep: ms => new Promise(r => setTimeout(r, ms)),
        state: () => {
          const h = window.weaponTrailDebug;
          if (!h) return null;
          return {
            mode: h.getMode(),
            seg: h.getSegmentCount(),
            verts: h.getVertexCount(),
            meshVerts: h.getMeshVertexCount(),
            index: h.getIndexCount(),
            present: h.getMeshPresent(),
            visible: h.getMeshVisible(),
            opacity: h.getOpacity(),
            disposed: h.getDisposedGeometryCount(),
            positions: h.getPositions(),
            stick: h.getStickRotation(),
          };
        },
        click: selector => {
          const el = document.querySelector(selector);
          if (!el) return false;
          el.click();
          return true;
        },
        setRange: (selector, value) => {
          const input = document.querySelector(selector);
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(input, String(value));
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          return input.value;
        },
        tipRadii: (positions, seg) => {
          const radii = [];
          for (let row = 0; row < seg; row++) {
            const i = (row * 2 + 1) * 3;
            radii.push(Math.hypot(positions[i], positions[i + 1], positions[i + 2]));
          }
          return { min: Math.min(...radii), max: Math.max(...radii) };
        },
        pressed: testid => document.querySelector('[data-testid="' + testid + '"]')?.getAttribute('aria-pressed'),
      };
      return true;
    })()`)

    // --- A1: default follow state and live trail ---------------------------
    await cdp.evalAsync(`await window.__trailTest.sleep(1200); return window.__trailTest.state();`)
    const initial = await cdp.eval(`window.__trailTest.state()`)
    check('default mode is follow', initial.mode === 'follow', `mode=${initial.mode}`)
    check('default segment count is 20', initial.seg === 20, `seg=${initial.seg}`)
    check('vertex count = segments × points (20×2=40)', initial.verts === 40, `verts=${initial.verts}`)
    check('actual mesh geometry has 40 vertices', initial.meshVerts === 40, `meshVerts=${initial.meshVerts}`)
    check('index count = (20-1)×(2-1)×6 = 114', initial.index === 114, `index=${initial.index}`)
    check('trail mesh is present and visible', initial.present && initial.visible)

    const motionA = await cdp.eval(`window.__trailTest.state().positions`)
    await cdp.evalAsync(`await window.__trailTest.sleep(500)`)
    const motionB = await cdp.eval(`window.__trailTest.state().positions`)
    check('follow samples new positions over time', !arraysEqual(motionA, motionB))
    await cdp.screenshot('01-follow')

    // --- A2: pause freezes trail; stick keeps animating; resume continues -
    const pauseClicked = await cdp.eval(`window.__trailTest.click('[data-testid="trail-mode-pause"]')`)
    check('pause button exists and is clickable', pauseClicked === true)
    await cdp.evalAsync(`await window.__trailTest.sleep(400)`)
    const pausedState = await cdp.eval(`window.__trailTest.state()`)
    check('mode switches to pause', pausedState.mode === 'pause', `mode=${pausedState.mode}`)
    check('pause button is aria-pressed', (await cdp.eval(`window.__trailTest.pressed('trail-mode-pause')`)) === 'true')
    check(
      'follow button is not pressed while paused',
      (await cdp.eval(`window.__trailTest.pressed('trail-mode-follow')`)) === 'false',
    )
    check('trail remains present/visible while paused', pausedState.present && pausedState.visible)

    const frozenPositions = pausedState.positions
    const stickRotA = pausedState.stick
    await cdp.screenshot('02-paused-1')
    await cdp.evalAsync(`await window.__trailTest.sleep(1500)`)
    const frozenAfter = await cdp.eval(`window.__trailTest.state()`)
    check('paused trail vertices do not grow/change', arraysEqual(frozenPositions, frozenAfter.positions))
    check(
      'joystick (Stick) keeps animating while trail is paused',
      frozenAfter.stick && stickRotA && (frozenAfter.stick.y !== stickRotA.y || frozenAfter.stick.z !== stickRotA.z),
      `rotA=${JSON.stringify(stickRotA)} rotB=${JSON.stringify(frozenAfter.stick)}`,
    )
    await cdp.screenshot('02-paused-2')

    const resumeClicked = await cdp.eval(`window.__trailTest.click('[data-testid="trail-mode-follow"]')`)
    check('follow button resumes from pause', resumeClicked === true)
    await cdp.evalAsync(`await window.__trailTest.sleep(300)`)
    const resumed = await cdp.eval(`window.__trailTest.state()`)
    check('mode returns to follow after resume', resumed.mode === 'follow')
    const radiiAfterResume = await cdp.eval(
      `window.__trailTest.tipRadii(${JSON.stringify(resumed.positions)}, ${resumed.seg})`,
    )
    check(
      'resumed trail has no origin strip (all tip rows at radius ~1.5)',
      radiiAfterResume.min > 1.4 && radiiAfterResume.max < 1.6,
      JSON.stringify(radiiAfterResume),
    )
    const resumePositions = resumed.positions
    await cdp.evalAsync(`await window.__trailTest.sleep(800)`)
    const regrew = await cdp.eval(`window.__trailTest.state()`)
    check('trail resumes sampling after follow', !arraysEqual(resumePositions, regrew.positions))
    await cdp.screenshot('03-resumed')

    // --- A4: segment count adjustment rebuilds geometry --------------------
    for (let i = 0; i < 20; i++) {
      await cdp.eval(`window.__trailTest.click('[data-testid="trail-segment-increase"]')`)
    }
    await cdp.evalAsync(`await window.__trailTest.sleep(400)`)
    const maxSeg = await cdp.eval(`window.__trailTest.state()`)
    check('+ button reaches 40 segments', maxSeg.seg === 40, `seg=${maxSeg.seg}`)
    check('at 40: vertex count = 40×2 = 80', maxSeg.verts === 80, `verts=${maxSeg.verts}`)
    check('at 40: mesh geometry vertex count = 80', maxSeg.meshVerts === 80, `meshVerts=${maxSeg.meshVerts}`)
    check('at 40: index count = 39×6 = 234', maxSeg.index === 234, `index=${maxSeg.index}`)
    check('old geometries were disposed during rebuilds', maxSeg.disposed >= 20, `disposed=${maxSeg.disposed}`)
    await cdp.screenshot('04-segments-40')

    const rangeValue8 = await cdp.eval(`window.__trailTest.setRange('[data-testid="trail-segment-range"]', 8)`)
    check('range input accepts 8', rangeValue8 === '8', `value=${rangeValue8}`)
    await cdp.evalAsync(`await window.__trailTest.sleep(400)`)
    const minSeg = await cdp.eval(`window.__trailTest.state()`)
    check('at 8: vertex count = 8×2 = 16', minSeg.verts === 16, `verts=${minSeg.verts}`)
    check(
      'at 8: mesh geometry vertex count = 16 (no stale 80-vertex buffer)',
      minSeg.meshVerts === 16,
      `meshVerts=${minSeg.meshVerts}`,
    )
    check('at 8: index count = 7×6 = 42', minSeg.index === 42, `index=${minSeg.index}`)
    const decreaseDisabled = await cdp.eval(`document.querySelector('[data-testid="trail-segment-decrease"]').disabled`)
    check('decrease is disabled at minimum 8', decreaseDisabled === true)
    await cdp.screenshot('04-segments-8')

    await cdp.eval(`window.__trailTest.click('[data-testid="trail-segment-increase"]')`)
    await cdp.evalAsync(`await window.__trailTest.sleep(300)`)
    const seg9 = await cdp.eval(`window.__trailTest.state()`)
    check(
      'increase from 8 yields 9 segments / 18 vertices',
      seg9.seg === 9 && seg9.verts === 18,
      `seg=${seg9.seg} verts=${seg9.verts}`,
    )

    // --- A5: pause -> resize -> close -> reopen cross sequence -------------
    await cdp.eval(`window.__trailTest.click('[data-testid="trail-mode-pause"]')`)
    await cdp.evalAsync(`await window.__trailTest.sleep(300)`)
    await cdp.eval(`window.__trailTest.setRange('[data-testid="trail-segment-range"]', 24)`)
    await cdp.evalAsync(`await window.__trailTest.sleep(500)`)
    const pausedResized = await cdp.eval(`window.__trailTest.state()`)
    check(
      'resize while paused to 24: 48 vertices on controller and mesh',
      pausedResized.seg === 24 && pausedResized.verts === 48 && pausedResized.meshVerts === 48,
      `seg=${pausedResized.seg} verts=${pausedResized.verts} meshVerts=${pausedResized.meshVerts}`,
    )
    check('resize while paused: index count = 23×6 = 138', pausedResized.index === 138, `index=${pausedResized.index}`)
    const pausedResizePositions = pausedResized.positions
    await cdp.evalAsync(`await window.__trailTest.sleep(1000)`)
    const pausedResizeAgain = await cdp.eval(`window.__trailTest.state()`)
    check('resized trail stays frozen while paused', arraysEqual(pausedResizePositions, pausedResizeAgain.positions))
    await cdp.screenshot('05-paused-seg24')

    // --- A3: close fades and unmounts -------------------------------------
    await cdp.eval(`window.__trailTest.click('[data-testid="trail-mode-closed"]')`)
    let closedState = null
    for (let i = 0; i < 40; i++) {
      await sleep(100)
      closedState = await cdp.eval(`window.__trailTest.state()`)
      if (closedState.mode === 'closed' && closedState.present === false) break
    }
    check('close: mode is closed', closedState?.mode === 'closed', `mode=${closedState?.mode}`)
    check(
      'close: mesh unmounted after fade (getMeshPresent=false)',
      closedState?.present === false,
      `present=${closedState?.present} opacity=${closedState?.opacity}`,
    )
    await cdp.screenshot('06-closed')

    // Resize while closed/hidden still rebuilds cleanly.
    await cdp.eval(`window.__trailTest.setRange('[data-testid="trail-segment-range"]', 16)`)
    await cdp.evalAsync(`await window.__trailTest.sleep(400)`)
    const closedResized = await cdp.eval(`window.__trailTest.state()`)
    check(
      'segment change while closed rebuilds to 16×2=32 vertices',
      closedResized.seg === 16 && closedResized.verts === 32,
      `seg=${closedResized.seg} verts=${closedResized.verts}`,
    )

    // Re-open via follow: fresh history + fade-in.
    await cdp.eval(`window.__trailTest.click('[data-testid="trail-mode-follow"]')`)
    let reopened = null
    for (let i = 0; i < 40; i++) {
      await sleep(100)
      reopened = await cdp.eval(`window.__trailTest.state()`)
      if (reopened.mode === 'follow' && reopened.present && reopened.meshVerts === 32) break
    }
    check(
      're-open: mesh remounted in follow mode at 16 segments',
      reopened?.mode === 'follow' && reopened?.present && reopened?.meshVerts === 32,
      JSON.stringify({
        mode: reopened?.mode,
        present: reopened?.present,
        meshVerts: reopened?.meshVerts,
        seg: reopened?.seg,
      }),
    )
    const reopenRadii = await cdp.eval(
      `window.__trailTest.tipRadii(${JSON.stringify(reopened.positions)}, ${reopened.seg})`,
    )
    check(
      're-opened trail starts from the weapon pose (no origin strip)',
      reopenRadii.min > 1.4 && reopenRadii.max < 1.6,
      JSON.stringify(reopenRadii),
    )
    await cdp.evalAsync(`await window.__trailTest.sleep(900)`)
    const reopenedGrown = await cdp.eval(`window.__trailTest.state()`)
    check('re-opened trail grows with new samples', !arraysEqual(reopened.positions, reopenedGrown.positions))
    check(
      're-opened trail fades back to full opacity',
      reopenedGrown.opacity >= 0.99,
      `opacity=${reopenedGrown.opacity}`,
    )
    await cdp.screenshot('07-reopened-seg16')

    // --- Console / page errors --------------------------------------------
    await sleep(500)
    check(
      'no uncaught page exceptions during the scenario',
      cdp.pageErrors.length === 0,
      cdp.pageErrors.join(' | ').slice(0, 500),
    )
    // The static export ships no favicon; Chrome's automatic /favicon.ico
    // request 404s on every page and is unrelated to the trail feature.
    const unexpectedHttpErrors = cdp.httpErrors.filter(error => !/\/favicon\.ico(\?|$)/i.test(error))
    check(
      'no failed resource loads except the optional favicon',
      unexpectedHttpErrors.length === 0,
      unexpectedHttpErrors.join(' | ').slice(0, 500),
    )
    const relevantConsoleErrors = cdp.consoleErrors.filter(
      line => !/WebGPU|GPU|Dawn|SwiftShader|ANGLE|fallback|Failed to load resource/i.test(line),
    )
    check(
      'no unexpected console errors',
      relevantConsoleErrors.length === 0,
      relevantConsoleErrors.slice(0, 3).join(' | ').slice(0, 500),
    )
    if (cdp.httpErrors.length) {
      console.log('  HTTP error responses (informational):')
      cdp.httpErrors.forEach(line => console.log(`    · ${line.slice(0, 300)}`))
    }
    if (cdp.consoleErrors.length) {
      console.log('  console error lines (informational):')
      cdp.consoleErrors.slice(0, 10).forEach(line => console.log(`    · ${line.slice(0, 300)}`))
    }
  } catch (error) {
    check(`browser verification crashed: ${error.message}`, false)
    console.log('chrome log tail:\n', chromeLog.slice(-3000))
  } finally {
    cdp?.close()
    killTree(chrome?.pid)
    killTree(server?.pid)
    try {
      chrome?.kill()
    } catch {
      /* ignore */
    }
    try {
      server?.kill()
    } catch {
      /* ignore */
    }
  }

  const failed = results.filter(result => !result.ok)
  console.log(`\n${results.length - failed.length}/${results.length} browser checks passed`)
  if (failed.length) {
    console.log('FAILED CHECKS:')
    failed.forEach(result => console.log(`  - ${result.name}${result.detail ? `: ${result.detail}` : ''}`))
    process.exitCode = 1
  }
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
