class GeneratorPiece extends Piece {

    static code = 'g';
    static sprite;
    static animatedSprite;

    orientation;
    smokeTimeOffset;

    constructor(orientation) {
        super();
        this.orientation = orientation;
        this.smokeTimeOffset = int(random(-32, 32));
    }

    update() {
        // Count frames since the current board was created so a reset or load
        // restarts the spawn rhythm instead of emitting balls "owed" by the
        // previous board.
        let elapsed = frameCount - boardFrameZero;
        if (elapsed > 0 && elapsed % 32 === 0 && balls.length < 100) {
            let newBall;
            switch (this.orientation) {
                case Orientation.UP:
                    newBall = new Ball(this.pos.x + 8, this.pos.y, 0, -1);
                    break;
                case Orientation.RIGHT:
                    newBall = new Ball(this.pos.x + 16, this.pos.y + 8, 1, 0);
                    break;
                case Orientation.DOWN:
                    newBall = new Ball(this.pos.x + 8, this.pos.y + 16, 0, 1);
                    break;
                case Orientation.LEFT:
                    newBall = new Ball(this.pos.x, this.pos.y + 8, -1, 0);
                    break;
            }
            balls.push(newBall);
        }
        if (elapsed > 0 && elapsed % (128 + this.smokeTimeOffset) === 0) {
            let sprite = new SyncedAnimatedSprite(mainSpritesheet, 656, 0, 16, 16, 4);
            particles.push(new Particle(this.pos.x + 6, this.pos.y, 0, -0.6, sprite));
            this.smokeTimeOffset = int(random(-32, 32));
        }
    }

    onBallEnter(ball) {
        ball.rebound();
    }

    draw() {
        Piece.backgroundSprite.draw(this.pos.x, this.pos.y);
        GeneratorPiece.animatedSprite.draw(this.pos.x, this.pos.y, this.orientation);
    }

}
