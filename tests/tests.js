// Automated tests for the board state-switch behavior (reset / load).
// Open tests/index.html in a browser to run them; results are shown on the
// page and stored in window.__testResults.

(function () {

    let results = [];

    function test(name, fn) {
        try {
            fn();
            results.push({ name: name, ok: true });
        } catch (error) {
            results.push({ name: name, ok: false, error: error.message });
        }
    }

    function assert(condition, message) {
        if (!condition) {
            throw new Error(message || 'assertion failed');
        }
    }

    function assertEqual(actual, expected, message) {
        if (actual !== expected) {
            throw new Error((message ? message + ' — ' : '')
                + 'expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
        }
    }

    function fakeSound() {
        return { stopCount: 0, play() {}, stop() { this.stopCount++; } };
    }

    function installFakeSounds() {
        let all = [fakeSound(), fakeSound(), fakeSound()];
        sounds = { 0: [all[0]], 1: [all[1], all[2]] };
        return all;
    }

    function totalStopCount(fakeSounds) {
        return fakeSounds.reduce((sum, s) => sum + s.stopCount, 0);
    }

    // A valid code filling the whole 9x12 board with empty cells,
    // except the pieces passed as {index, code}.
    function fullBoardCode(pieces) {
        let cells = new Array(108).fill('_');
        for (let p of pieces || []) {
            cells[p.index] = p.code;
        }
        return cells.join('');
    }

    // ---------------------------------------------------------------- reset

    test('reset clears balls, particles and sounds and rebuilds an empty board', function () {
        frameCount = 500;
        board = new Board(9, 12, 16);
        tryLoadBoard(Board.defaultBoard);
        balls = [new Ball(0, 0, 1, 0), new Ball(1, 1, 0, 1)];
        particles = [new Particle(0, 0, 0, -1, null)];
        let fakeSounds = installFakeSounds();

        resetBoard();

        assertEqual(balls.length, 0, 'balls not cleared');
        assertEqual(particles.length, 0, 'particles not cleared to empty');
        assertEqual(totalStopCount(fakeSounds), 3, 'not all sounds stopped');
        assertEqual(boardFrameZero, 500, 'spawn rhythm not restarted at current frame');
        assertEqual(board.pieces.length, 108, 'board does not have 9x12 pieces');
        for (let piece of board.pieces) {
            assert(piece instanceof EmptyPiece, 'reset board is not fully empty');
        }
    });

    // ------------------------------------------------------- successful load

    test('successful load replaces the board and clears balls, particles and sounds', function () {
        frameCount = 1000;
        board = new Board(9, 12, 16);
        balls = [new Ball(0, 0, 1, 0)];
        particles = [new Particle(0, 0, 0, -1, null)];
        let fakeSounds = installFakeSounds();

        let accepted = tryLoadBoard(Board.defaultBoard);

        assert(accepted, 'valid default board code was rejected');
        assertEqual(board.representation(), Board.defaultBoard, 'loaded layout does not match the code');
        assertEqual(balls.length, 0, 'balls not cleared on load');
        assertEqual(particles.length, 0, 'particles not cleared on load');
        assertEqual(totalStopCount(fakeSounds), 3, 'not all sounds stopped on load');
        assertEqual(boardFrameZero, 1000, 'spawn rhythm not restarted on load');
    });

    test('saved code round-trips: save -> load restores the same layout', function () {
        board = new Board(9, 12, 16);
        assert(tryLoadBoard(Board.defaultBoard), 'default board code rejected');

        let saved = board.representation();
        assert(tryLoadBoard(saved), 'saved code rejected on reload');
        assertEqual(board.representation(), saved, 'layout changed after save/load round-trip');
    });

    test('code with every piece type round-trips exactly', function () {
        let pieces = [{ index: 0, code: 'x' }];
        let index = 1;
        for (let prefix of ['c', 'e', 'g', 'j']) {
            for (let o = 0; o < 4; o++) {
                pieces.push({ index: index++, code: prefix + o });
            }
        }
        for (let s = 0; s < 5; s++) {
            pieces.push({ index: index++, code: 's' + s });
        }
        pieces.push({ index: index++, code: 't0' });
        pieces.push({ index: index++, code: 't1' });
        let code = fullBoardCode(pieces);

        board = new Board(9, 12, 16);
        assert(tryLoadBoard(code), 'all-pieces code rejected');
        assertEqual(board.representation(), code, 'all-pieces layout did not round-trip');
    });

    // ----------------------------------------------------------- failed load

    test('failed load keeps board, balls, particles and sounds untouched', function () {
        frameCount = 700;
        board = new Board(9, 12, 16);
        assert(tryLoadBoard(Board.defaultBoard), 'setup: default board rejected');
        let layoutBefore = board.representation();
        let piecesBefore = board.pieces;
        let ball = new Ball(0, 0, 1, 0);
        let particle = new Particle(0, 0, 0, -1, null);
        balls = [ball];
        particles = [particle];
        let fakeSounds = installFakeSounds();
        let frameZeroBefore = boardFrameZero;

        let invalidCodes = {
            'empty string': '',
            'whitespace only': '   \n ',
            'not a string': null,
            'too short (missing cells)': '_'.repeat(107),
            'too long (extra cells)': '_'.repeat(109),
            'unknown symbol': '?' + '_'.repeat(107),
            'unknown symbol at the end': '_'.repeat(107) + 'z',
            'invalid orientation digit': 'g9' + '_'.repeat(107),
            'non-digit orientation': 'c_' + '_'.repeat(107),
            'invalid instrument digit': 's5' + '_'.repeat(107),
            'truncated orientation at the end': '_'.repeat(107) + 'g',
            'truncated instrument at the end': '_'.repeat(107) + 's'
        };

        for (let label of Object.keys(invalidCodes)) {
            let accepted = tryLoadBoard(invalidCodes[label]);
            assert(!accepted, label + ': invalid code was accepted');
            assert(board.pieces === piecesBefore, label + ': board pieces were replaced');
            assertEqual(board.representation(), layoutBefore, label + ': board layout changed');
            assertEqual(balls.length, 1, label + ': balls were cleared');
            assert(balls[0] === ball, label + ': balls array was replaced');
            assertEqual(particles.length, 1, label + ': particles were cleared');
            assert(particles[0] === particle, label + ': particles array was replaced');
            assertEqual(totalStopCount(fakeSounds), 0, label + ': sounds were stopped');
            assertEqual(boardFrameZero, frameZeroBefore, label + ': spawn rhythm was reset');
        }
    });

    test('loadBoard shows a visible failure message and keeps the old board', function () {
        board = new Board(9, 12, 16);
        assert(tryLoadBoard(Board.defaultBoard), 'setup: default board rejected');
        let layoutBefore = board.representation();

        let alerts = [];
        let originalPrompt = window.prompt;
        let originalAlert = window.alert;
        window.prompt = function () { return 'not a valid code'; };
        window.alert = function (message) { alerts.push(message); };
        try {
            loadBoard();
        } finally {
            window.prompt = originalPrompt;
            window.alert = originalAlert;
        }

        assertEqual(alerts.length, 1, 'no failure message was shown');
        assert(alerts[0].length > 0, 'failure message is empty');
        assertEqual(board.representation(), layoutBefore, 'board changed after failed load');
    });

    test('loadBoard does nothing when the prompt is cancelled', function () {
        board = new Board(9, 12, 16);
        assert(tryLoadBoard(Board.defaultBoard), 'setup: default board rejected');
        let layoutBefore = board.representation();

        let alerts = [];
        let originalPrompt = window.prompt;
        let originalAlert = window.alert;
        window.prompt = function () { return null; };
        window.alert = function (message) { alerts.push(message); };
        try {
            loadBoard();
        } finally {
            window.prompt = originalPrompt;
            window.alert = originalAlert;
        }

        assertEqual(alerts.length, 0, 'cancel showed a failure message');
        assertEqual(board.representation(), layoutBefore, 'board changed after cancel');
    });

    // ------------------------------------------------------- generator rhythm

    test('generator spawn rhythm restarts after reset (no owed balls)', function () {
        frameCount = 1000;
        resetBoard();
        let generator = new GeneratorPiece(Orientation.DOWN);
        board.addPieceRowCol(generator, 0, 0);

        generator.update(); // same frame as the reset
        assertEqual(balls.length, 0, 'ball spawned on the reset frame itself');

        for (let f = 1001; f <= 1031; f++) { // almost one full 32-frame period
            frameCount = f;
            generator.update();
            assertEqual(balls.length, 0, 'ball spawned early at frame ' + f);
        }
        frameCount = 1032; // exactly one period after the reset
        generator.update();
        assertEqual(balls.length, 1, 'no ball spawned one period after reset');
    });

    test('generator spawn rhythm restarts after a successful load', function () {
        frameCount = 31; // old board would spawn on the very next frame (32 % 32 === 0)
        board = new Board(9, 12, 16);
        assert(tryLoadBoard(fullBoardCode([{ index: 0, code: 'g2' }])), 'setup: generator code rejected');
        let generator = board.pieces[0];
        assert(generator instanceof GeneratorPiece, 'setup: no generator at index 0');

        for (let f = 32; f < 63; f++) {
            frameCount = f;
            generator.update();
            assertEqual(balls.length, 0, 'ball spawned early at frame ' + f + ' (leftover rhythm)');
        }
        frameCount = 63; // 31 + 32: one full period after the load
        generator.update();
        assertEqual(balls.length, 1, 'no ball spawned one period after load');
    });

    // ---------------------------------------------------------------- report

    let passed = results.filter(r => r.ok).length;
    let failed = results.length - passed;
    window.__testResults = results;
    document.title = failed === 0
        ? 'PASS ' + passed + '/' + results.length
        : 'FAIL ' + failed + '/' + results.length;

    let container = document.getElementById('results');
    let summary = document.createElement('p');
    summary.id = 'summary';
    summary.textContent = document.title;
    container.appendChild(summary);
    for (let result of results) {
        let div = document.createElement('div');
        div.className = result.ok ? 'pass' : 'fail';
        div.textContent = (result.ok ? 'PASS ' : 'FAIL ') + result.name
            + (result.ok ? '' : ' — ' + result.error);
        container.appendChild(div);
    }

})();
