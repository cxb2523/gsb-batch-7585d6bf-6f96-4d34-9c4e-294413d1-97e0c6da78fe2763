class Board {

    static defaultBoard = '_____________g2___c3_______t2___t0_______s0__s1j1j2j2s3j2g3__'
        + '___t0c1xj0s4t0____g1t1j0j2c0__t0_______t0___________g0__________________';

    rows;
    cols;
    cellSize;
    pieces;

    constructor(rows, cols, cellSize) {
        this.rows = rows;
        this.cols = cols;
        this.cellSize = cellSize;
        this.pieces = [];
        this.initPieces();
    }

    initPieces() {
        for (let row = 0; row < this.rows; row++) {
            for (let col = 0; col < this.cols; col++) {
                this.addPieceRowCol(new EmptyPiece(), row, col);
            }
        }
    }

    width() {
        return this.cols * this.cellSize;
    }

    height() {
        return this.rows * this.cellSize;
    }

    addPiece(piece, x, y) {
        let row = int(y / this.cellSize);
        let col = int(x / this.cellSize);
        if (row < this.rows && col < this.cols) {
            this.addPieceRowCol(piece, row, col);
        }
    }

    addPieceRowCol(piece, row, col) {
        this.pieces[row * this.cols + col] = piece;
        piece.pos.x = col * this.cellSize;
        piece.pos.y = row * this.cellSize;
    }

    pieceAt(x, y) {
        let row = int(y / this.cellSize);
        let col = int(x / this.cellSize);
        return this.pieces[row * this.cols + col];
    }

    representation() {
        let repr = '';
        for (let row = 0; row < this.rows; row++) {
            for (let col = 0; col < this.cols; col++) {
                let piece = this.pieces[row * this.cols + col];
                repr += piece.constructor.code + (piece.instrument ?? piece.orientation ?? '');
            }
        }
        return repr;
    }

    initFromRepresentation(repr) {
        let pieces = Board.parse(repr, this.rows, this.cols);
        if (pieces === null) {
            return false;
        }
        this.pieces = [];
        for (let row = 0; row < this.rows; row++) {
            for (let col = 0; col < this.cols; col++) {
                this.addPieceRowCol(pieces[row * this.cols + col], row, col);
            }
        }
        return true;
    }

    // Parses a board code into an array of rows * cols pieces.
    // Returns null (without touching anything) unless the code is a
    // well-formed string that fills the whole board exactly.
    static parse(representation, rows, cols) {
        if (typeof representation !== 'string') {
            return null;
        }
        let repr = representation.trim();
        if (repr === '') {
            return null;
        }

        let pieces = [];
        let i = 0;
        for (let row = 0; row < rows; row++) {
            for (let col = 0; col < cols; col++) {
                let char = repr[i];
                let piece = null;
                switch (char) {
                    case EmptyPiece.code:
                        piece = new EmptyPiece();
                        i += 1;
                        break;
                    case CrossJunctionPiece.code:
                        piece = new CrossJunctionPiece();
                        i += 1;
                        break;
                    case CurvePiece.code:
                    case EndPiece.code:
                    case GeneratorPiece.code:
                    case JunctionPiece.code:
                    case StraightPiece.code: {
                        let orientation = Board.parseParam(repr[i + 1], 4);
                        if (orientation === null) {
                            return null;
                        }
                        switch (char) {
                            case CurvePiece.code:
                                piece = new CurvePiece(orientation);
                                break;
                            case EndPiece.code:
                                piece = new EndPiece(orientation);
                                break;
                            case GeneratorPiece.code:
                                piece = new GeneratorPiece(orientation);
                                break;
                            case JunctionPiece.code:
                                piece = new JunctionPiece(orientation);
                                break;
                            case StraightPiece.code:
                                piece = new StraightPiece(orientation);
                                break;
                        }
                        i += 2;
                        break;
                    }
                    case SoundPiece.code: {
                        let instrument = Board.parseParam(repr[i + 1], 5);
                        if (instrument === null) {
                            return null;
                        }
                        piece = new SoundPiece(instrument);
                        i += 2;
                        break;
                    }
                    default:
                        return null;
                }
                pieces.push(piece);
            }
        }
        if (i !== repr.length) {
            return null;
        }
        return pieces;
    }

    // Parses a single-digit parameter (orientation or instrument)
    // that must be in the range [0, max). Returns null if invalid.
    static parseParam(char, max) {
        if (!char || char < '0' || char >= String(max)) {
            return null;
        }
        return char.charCodeAt(0) - '0'.charCodeAt(0);
    }

}
