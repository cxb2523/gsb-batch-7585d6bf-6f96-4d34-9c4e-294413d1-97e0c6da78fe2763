// Minimal stubs for the p5.js globals the game logic uses, so the game
// scripts can run in this test page without a canvas or audio context.

let frameCount = 0;

function createVector(x = 0, y = 0) {
    return {
        x: x,
        y: y,
        add(v) {
            this.x += v.x;
            this.y += v.y;
        },
        mult(n) {
            this.x *= n;
            this.y *= n;
        }
    };
}

function int(n) {
    return Math.floor(Number(n));
}

function random(a, b) {
    if (Array.isArray(a)) {
        return a[0];
    }
    if (b === undefined) {
        b = a;
        a = 0;
    }
    // deterministic midpoint so tests are reproducible
    return a + (b - a) / 2;
}

function min(a, b) {
    return Math.min(a, b);
}

function max(a, b) {
    return Math.max(a, b);
}

function abs(n) {
    return Math.abs(n);
}
