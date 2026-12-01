/*
 * Modern Tic Tac Toe — game logic with move history, undo and replay.
 *
 * State consistency model:
 *  - `history` is the authoritative record of every legal move in the current
 *    line of play. Each entry stores the cell index, the player who moved and
 *    the terminal outcome (winning line cells / draw) for that step.
 *  - `board`, `currentPlayer` and `gameActive` are the live canonical state
 *    derived from / maintained alongside `history`.
 *  - Replay never mutates the canonical state: it paints the history entries
 *    onto the board one by one. A replay run is identified by `replayRunId`;
 *    every scheduled callback checks the id before touching the board, and
 *    all tracked timers are cleared whenever a replay is cancelled.
 */

let board = [
    ["", "", ""],
    ["", "", ""],
    ["", "", ""]
];
let currentPlayer = "X";
let gameActive = true;

/**
 * Authoritative move history for the current line of play.
 * @type {Array<{index: number, player: "X"|"O", winCells: number[]|null, draw: boolean}>}
 */
let history = [];

// Replay coordination
const REPLAY_STEP_DELAY = 450; // ms between two replayed moves
let replayActive = false;
let replayRunId = 0;
/** @type {Set<number>} All live setTimeout ids owned by effects/replay. */
const trackedTimers = new Set();
let winLineEpoch = 0; // Invalidates pending win-line rAF callbacks.

const statusDisplay = document.getElementById("status");
const cells = Array.from(document.querySelectorAll(".cell"));
const resetButton = document.getElementById("reset");
const themeToggle = document.getElementById("theme-toggle");
const themeLabel = themeToggle ? themeToggle.querySelector(".theme-label") : null;
const themeIcon = themeToggle ? themeToggle.querySelector(".theme-icon") : null;
const undoButton = document.getElementById("undo");
const replayButton = document.getElementById("replay");
const xColorPicker = document.getElementById("x-color");
const oColorPicker = document.getElementById("o-color");
const winLine = document.getElementById("win-line");
const boardEl = document.getElementById("board");
const containerEl = document.querySelector(".container");
const moveSound = document.getElementById("move-sound");
const winSound = document.getElementById("win-sound");
const drawSound = document.getElementById("draw-sound");
const startSound = document.getElementById("start-sound");
const allSounds = [moveSound, winSound, drawSound, startSound];

// Preload audio
allSounds.forEach(audio => {
    if (audio) audio.load();
});

// ---------------------------------------------------------------------------
// Audio helpers
// ---------------------------------------------------------------------------

function playSound(audio) {
    if (!audio) return;
    try {
        audio.currentTime = 0;
    } catch (_) { /* media not ready yet */ }
    const promise = audio.play();
    if (promise && typeof promise.catch === "function") {
        promise.catch(() => {}); // Autoplay restrictions / missing file: stay silent.
    }
}

function stopSound(audio) {
    if (!audio) return;
    try {
        audio.pause();
        audio.currentTime = 0;
    } catch (_) { /* ignore */ }
}

function stopAllSounds() {
    allSounds.forEach(stopSound);
}

// Unlock audio on first user interaction
document.addEventListener("click", () => {
    allSounds.forEach(audio => {
        if (audio) audio.muted = false;
    });
}, { once: true });

// ---------------------------------------------------------------------------
// Custom player colors (existing feature, preserved)
// ---------------------------------------------------------------------------

function updateColors() {
    document.documentElement.style.setProperty("--x-color", xColorPicker.value);
    document.documentElement.style.setProperty("--o-color", oColorPicker.value);
}
xColorPicker.addEventListener("input", updateColors);
oColorPicker.addEventListener("input", updateColors);
updateColors();

// ---------------------------------------------------------------------------
// Theme toggle with localStorage persistence (existing feature, preserved)
// ---------------------------------------------------------------------------

function applyTheme(isDark) {
    document.body.classList.toggle("dark", isDark);
    if (themeLabel) themeLabel.textContent = isDark ? "Light Mode" : "Dark Mode";
    if (themeIcon) {
        themeIcon.classList.remove("fa-moon", "fa-sun");
        themeIcon.classList.add(isDark ? "fa-sun" : "fa-moon");
    }
    try {
        localStorage.setItem("theme", isDark ? "dark" : "light");
    } catch (_) { /* storage unavailable */ }
}

const savedTheme = (() => {
    try { return localStorage.getItem("theme"); } catch (_) { return null; }
})();
if (savedTheme === "dark") {
    applyTheme(true);
}

themeToggle.addEventListener("click", () => {
    applyTheme(!document.body.classList.contains("dark"));
});

// ---------------------------------------------------------------------------
// Pure game rules
// ---------------------------------------------------------------------------

function createEmptyBoard() {
    return [
        ["", "", ""],
        ["", "", ""],
        ["", "", ""]
    ];
}

function findWinCells(b, player) {
    for (let i = 0; i < 3; i++) {
        if (b[i][0] === player && b[i][1] === player && b[i][2] === player) {
            return [i * 3, i * 3 + 1, i * 3 + 2];
        }
        if (b[0][i] === player && b[1][i] === player && b[2][i] === player) {
            return [i, i + 3, i + 6];
        }
    }

    if (b[0][0] === player && b[1][1] === player && b[2][2] === player) {
        return [0, 4, 8];
    }
    if (b[0][2] === player && b[1][1] === player && b[2][0] === player) {
        return [2, 4, 6];
    }

    return null;
}

function isBoardFull(b) {
    for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
            if (b[r][c] === "") return false;
        }
    }
    return true;
}

// ---------------------------------------------------------------------------
// Timer coordination
// ---------------------------------------------------------------------------

function trackTimeout(fn, delayMs) {
    const id = window.setTimeout(() => {
        trackedTimers.delete(id);
        fn();
    }, delayMs);
    trackedTimers.add(id);
    return id;
}

function clearTrackedTimers() {
    trackedTimers.forEach(id => window.clearTimeout(id));
    trackedTimers.clear();
}

/**
 * Cancel any running replay: advance the run id so in-flight callbacks are
 * no-ops, and clear every scheduled timer (step delays + particle removal).
 * Does not touch the board DOM; callers perform the visual cleanup they need.
 */
function cancelReplay() {
    replayRunId += 1;
    clearTrackedTimers();
    replayActive = false;
}

// ---------------------------------------------------------------------------
// DOM rendering
// ---------------------------------------------------------------------------

function paintCell(index, player) {
    const cell = cells[index];
    cell.textContent = player;
    cell.classList.remove("x", "o");
    cell.classList.add(player.toLowerCase());
    cell.setAttribute("aria-label", `Cell ${index + 1}, Player ${player}`);
}

function clearCell(index) {
    const cell = cells[index];
    cell.textContent = "";
    cell.classList.remove("x", "o");
    cell.setAttribute("aria-label", `Cell ${index + 1}, Empty`);
}

/**
 * Make every cell match the canonical `board`. Only classes that actually
 * change are touched, so untouched symbols keep their pop animation state.
 */
function syncCellsFromBoard() {
    cells.forEach((cell, index) => {
        const row = Math.floor(index / 3);
        const col = index % 3;
        const value = board[row][col];

        if (cell.textContent !== value) {
            cell.textContent = value;
        }

        const wantsX = value === "X";
        const wantsO = value === "O";
        const hasX = cell.classList.contains("x");
        const hasO = cell.classList.contains("o");

        if (wantsX) {
            if (!hasX) cell.classList.add("x");
            if (hasO) cell.classList.remove("o");
        } else if (wantsO) {
            if (!hasO) cell.classList.add("o");
            if (hasX) cell.classList.remove("x");
        } else {
            if (hasX) cell.classList.remove("x");
            if (hasO) cell.classList.remove("o");
        }

        const label = value
            ? `Cell ${index + 1}, Player ${value}`
            : `Cell ${index + 1}, Empty`;
        if (cell.getAttribute("aria-label") !== label) {
            cell.setAttribute("aria-label", label);
        }
    });
}

function setStatus(text, isWin = false) {
    statusDisplay.textContent = text;
    statusDisplay.classList.toggle("win", isWin);
}

/**
 * Draw the winning line for `winCells` with the color of `player`.
 * The geometry is unchanged from the original implementation; an epoch token
 * guards the width-growing rAF so a cancelled/reset line can never reappear.
 */
function showWinLine(winCells, player) {
    const epoch = ++winLineEpoch;

    const first = winCells[0];
    const last = winCells[winCells.length - 1];
    const boardComputed = getComputedStyle(boardEl);
    const boardSize = parseFloat(boardComputed.width);
    const gap = parseFloat(boardComputed.rowGap) || 8;
    const padding = parseFloat(boardComputed.paddingLeft) || 8;
    const cellSize = (boardSize - 2 * padding - 2 * gap) / 3;

    const firstRow = Math.floor(first / 3);
    const firstCol = first % 3;
    const lastRow = Math.floor(last / 3);
    const lastCol = last % 3;

    const x1 = padding + firstCol * (cellSize + gap) + cellSize / 2;
    const y1 = padding + firstRow * (cellSize + gap) + cellSize / 2;
    const x2 = padding + lastCol * (cellSize + gap) + cellSize / 2;
    const y2 = padding + lastRow * (cellSize + gap) + cellSize / 2;

    let width, height, rotate, startX, startY;

    if (first % 3 === last % 3) {
        // Vertical column win
        width = boardSize - 2 * padding;
        height = 8;
        startX = x1;
        startY = padding;
        rotate = 90;
    } else if (Math.floor(first / 3) === Math.floor(last / 3)) {
        // Horizontal row win
        width = boardSize - 2 * padding;
        height = 8;
        startX = padding;
        startY = y1;
        rotate = 0;
    } else {
        // Diagonal win
        width = Math.sqrt((x2 - x1) ** 2 + (y2 - y1) ** 2);
        height = 8;
        startX = x1;
        startY = y1;
        rotate = Math.atan2(y2 - y1, x2 - x1) * (180 / Math.PI);
    }

    // Commit the collapsed state instantly (no shrinking transition).
    winLine.style.transition = "none";
    winLine.style.width = "0";
    winLine.style.height = `${height}px`;
    winLine.style.left = `${startX}px`;
    winLine.style.top = `${startY}px`;
    winLine.style.transform = `rotate(${rotate}deg)`;
    winLine.classList.remove("x", "o");
    winLine.classList.add(player.toLowerCase());
    // Force a reflow so the zero-width frame is committed before the transition.
    void winLine.offsetWidth;
    winLine.style.transition = "";

    requestAnimationFrame(() => {
        if (epoch !== winLineEpoch) return; // Superseded by undo/reset/replay cancel.
        winLine.style.width = `${width}px`;
    });
}

/** Remove the win line immediately, without a leftover shrinking animation. */
function clearWinLineInstant() {
    winLineEpoch += 1;
    winLine.style.transition = "none";
    winLine.style.width = "0";
    winLine.classList.remove("x", "o");
    void winLine.offsetWidth;
    winLine.style.transition = "";
}

function createParticles(player) {
    const particleContainer = document.createElement("div");
    particleContainer.className = "particles";
    containerEl.appendChild(particleContainer);

    const particleCount = 24;
    const color = player === "X" ? xColorPicker.value : oColorPicker.value;

    for (let i = 0; i < particleCount; i++) {
        const particle = document.createElement("div");
        particle.className = "particle";
        particle.style.background = color;
        const angle = Math.random() * 360;
        const distance = Math.random() * 90 + 40;
        particle.style.setProperty("--x", `${Math.cos(angle * Math.PI / 180) * distance}px`);
        particle.style.setProperty("--y", `${Math.sin(angle * Math.PI / 180) * distance}px`);
        particle.style.animationDelay = `${Math.random() * 0.3}s`;
        particleContainer.appendChild(particle);
    }

    // Own timer: removes the burst container after its animation finishes.
    trackTimeout(() => {
        particleContainer.remove();
    }, 1200);

    return particleContainer;
}

function removeAllParticles() {
    const containers = containerEl.querySelectorAll(".particles");
    containers.forEach(container => container.remove());
}

/**
 * Paint one history entry exactly as it happened: mark, click sound and the
 * terminal presentation (status / win line / particles / win-or-draw sound).
 * Shared by live moves and replay so both paths look and sound identical.
 */
function presentMove(move) {
    paintCell(move.index, move.player);
    playSound(moveSound);

    if (move.winCells) {
        setStatus(`Player ${move.player} Wins!`, true);
        showWinLine(move.winCells, move.player);
        createParticles(move.player);
        playSound(winSound);
        return;
    }

    if (move.draw) {
        setStatus("It's a Draw!");
        stopSound(winSound);
        playSound(drawSound);
        return;
    }

    const nextPlayer = move.player === "X" ? "O" : "X";
    setStatus(`Player ${nextPlayer}'s Turn`);
}

// ---------------------------------------------------------------------------
// Controls / lock state
// ---------------------------------------------------------------------------

function updateControls() {
    const hasHistory = history.length > 0;
    if (undoButton) undoButton.disabled = !hasHistory;
    if (replayButton) replayButton.disabled = !hasHistory;

    // The board exposes its replay mode to assistive tech; cell-level input
    // locking is enforced in handleCellClick (and keeps the baseline
    // role="button" cells freely clickable for automation and keyboard users).
    boardEl.classList.toggle("is-replaying", replayActive);
    boardEl.setAttribute("aria-busy", replayActive ? "true" : "false");
}

// ---------------------------------------------------------------------------
// Live move handling (click + keyboard)
// ---------------------------------------------------------------------------

cells.forEach(cell => {
    cell.addEventListener("click", handleCellClick);
    cell.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            handleCellClick(event);
        }
    });
});

function handleCellClick(event) {
    const cell = event.currentTarget;
    const index = parseInt(cell.getAttribute("data-index"), 10);
    const row = Math.floor(index / 3);
    const col = index % 3;

    // Placement is forbidden while a replay is running and after the game ends.
    if (replayActive) return;
    if (!gameActive) return;
    if (board[row][col] !== "") return;

    const player = currentPlayer;
    board[row][col] = player;

    const winCells = findWinCells(board, player);
    const draw = !winCells && isBoardFull(board);
    const move = { index, player, winCells, draw };
    history.push(move);

    presentMove(move);

    if (winCells || draw) {
        gameActive = false;
    } else {
        currentPlayer = player === "X" ? "O" : "X";
    }

    updateControls();
}

// ---------------------------------------------------------------------------
// Undo
// ---------------------------------------------------------------------------

function undoMove() {
    // Undo doubles as the interruption gesture for a running replay: stop the
    // async sequence first. Replay never mutated `history`/`board`, so the
    // canonical undo below then operates on the real line of play.
    const focusUndoneCell = document.activeElement === undoButton;
    if (replayActive) {
        cancelReplay();
        removeAllParticles();
        clearWinLineInstant();
    }

    if (history.length === 0) {
        updateControls();
        return;
    }

    const lastMove = history.pop();
    const row = Math.floor(lastMove.index / 3);
    const col = lastMove.index % 3;
    board[row][col] = "";

    // The player who made the undone move gets the turn back (including when
    // the undone move was the terminal win/draw step).
    currentPlayer = lastMove.player;
    gameActive = true;

    // Full diff sync also repairs the board if a replay had painted a partial
    // prefix before being interrupted.
    syncCellsFromBoard();

    // Clear every terminal artifact so the position is exactly pre-move.
    clearWinLineInstant();
    removeAllParticles();
    setStatus(`Player ${currentPlayer}'s Turn`);
    stopSound(winSound);
    stopSound(drawSound);

    updateControls();

    // Convenience for keyboard/mouse correction: hand focus to the restored
    // cell when the Undo button itself was the activation target.
    if (focusUndoneCell && cells[lastMove.index]) {
        cells[lastMove.index].focus();
    }
}

if (undoButton) undoButton.addEventListener("click", undoMove);

// Keyboard shortcut: Ctrl/Cmd+Z undoes the last move.
document.addEventListener("keydown", event => {
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey) return;
    if (event.key.toLowerCase() !== "z") return;
    const target = event.target;
    if (target && (
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable
    )) {
        return; // Let native editing shortcuts work inside form controls.
    }
    event.preventDefault();
    undoMove();
});

// ---------------------------------------------------------------------------
// Replay (async, timer-driven, cancellation-safe)
// ---------------------------------------------------------------------------

function replayGame() {
    if (history.length === 0) return;

    // Restart cleanly if a replay is already in flight.
    cancelReplay();
    removeAllParticles();
    clearWinLineInstant();
    cells.forEach((_, index) => clearCell(index));
    setStatus(`Player X's Turn`);

    const runId = ++replayRunId;
    replayActive = true;
    updateControls();

    let step = 0;

    const runStep = () => {
        // Stale callback from a cancelled/reset/superseded run: never touch DOM.
        if (runId !== replayRunId) return;

        if (step >= history.length) {
            replayActive = false;
            updateControls();
            return;
        }

        const move = history[step];
        presentMove(move);
        step += 1;

        if (step < history.length) {
            trackTimeout(runStep, REPLAY_STEP_DELAY);
        } else {
            // The final move (and its win line / particles) has just been
            // painted; the sequence is complete and the canonical state is on
            // screen. Lift the placement lock now — the canonical
            // `gameActive` decides whether live moves are allowed afterwards.
            replayActive = false;
            updateControls();
        }
    };

    // First move appears immediately; every later move waits the step delay.
    runStep();
}

if (replayButton) replayButton.addEventListener("click", replayGame);

// ---------------------------------------------------------------------------
// Reset — clears history and terminates any running replay
// ---------------------------------------------------------------------------

function resetGame() {
    // Terminate replay and invalidate all scheduled callbacks/timers.
    replayRunId += 1;
    clearTrackedTimers();
    replayActive = false;

    stopAllSounds();
    removeAllParticles();
    clearWinLineInstant();

    history = [];
    board = createEmptyBoard();
    currentPlayer = "X";
    gameActive = true;

    setStatus(`Player ${currentPlayer}'s Turn`);
    syncCellsFromBoard();
    updateControls();

    if (startSound) playSound(startSound);
}

resetButton.addEventListener("click", resetGame);

// Initial control state
updateControls();
