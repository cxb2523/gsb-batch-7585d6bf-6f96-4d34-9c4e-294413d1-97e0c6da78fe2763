/*
 * This test suite is built for the CanvasSequence class.
 */

/* global jest, describe, test, expect */

'use strict';

const CanvasSequence = require('../src/CanvasSequence.js');
const CanvasAtom = require('../src/CanvasAtom.js');

describe('CanvasSequence', () => {
  describe('constructor()', () => {
    test('creates a CanvasSequence', () => {
      // When
      const cs = new CanvasSequence();

      // Then
      expect(cs).toBeInstanceOf(CanvasSequence);
    });
  });

  describe('Instruction types', () => {
    describe(CanvasAtom.METHOD, () => {
      test('records a method call', () => {
        // Given
        const cs = new CanvasSequence();
        const seq = Symbol.for('sequence');

        // When
        cs.arc(0, 1, 2, 3, Math.PI);

        // Then
        expect(cs[seq][0].type).toBe(CanvasAtom.METHOD);
        expect(cs[seq][0].inst).toBe('arc');
        expect(cs[seq][0].args).toEqual([0, 1, 2, 3, Math.PI]);
      });

      test('appends a method after existing instructions', () => {
        // Given
        const cs = new CanvasSequence();
        const seq = Symbol.for('sequence');
        cs.arc(0, 1, 2, 3, Math.PI);

        // When
        cs.save();

        // Then
        expect(cs[seq][1].type).toBe(CanvasAtom.METHOD);
        expect(cs[seq][1].inst).toBe('save');
        expect(cs[seq][1].args).toEqual([]);
      });
    });

    describe(CanvasAtom.PROPERTY, () => {
      test('records a property assignment', () => {
        // Given
        const cs = new CanvasSequence();
        const seq = Symbol.for('sequence');

        // When
        cs.lineJoin = 'bevel';

        // Then
        expect(cs[seq][0].type).toBe(CanvasAtom.PROPERTY);
        expect(cs[seq][0].inst).toBe('lineJoin');
        expect(cs[seq][0].args).toEqual(['bevel']);
      });

      test('appends a property after existing instructions', () => {
        // Given
        const cs = new CanvasSequence();
        const seq = Symbol.for('sequence');
        cs.lineJoin = 'bevel';

        // When
        cs.strokeStyle = 'blue';

        // Then
        expect(cs[seq][1].type).toBe(CanvasAtom.PROPERTY);
        expect(cs[seq][1].inst).toBe('strokeStyle');
        expect(cs[seq][1].args).toEqual(['blue']);
      });

      test('throws when reading a property', () => {
        // Given
        const cs = new CanvasSequence();

        // Then
        expect(() => cs.strokeStyle).toThrow();
      });
    });
  });

  describe('execute(context)', () => {
    function createContext(overrides = {}) {
      return {
        'save': jest.fn(),
        'restore': jest.fn(),
        'reset': jest.fn(),
        'arc': jest.fn(),
        'fillRect': jest.fn(),
        'fillStyle': 'black',
        'lineWidth': 1,
        ...overrides,
      };
    }

    test('executes instructions in order', () => {
      // Given
      const cs = new CanvasSequence();
      const ctx = {
        'arc': jest.fn(),
        'lineJoin': 'round',
        'strokeStyle': 'red',
        'save': jest.fn(),
        'restore': jest.fn(),
      };
      cs.arc(0, 1, 2, 3, Math.PI);
      cs.lineJoin = 'bevel';
      cs.strokeStyle = 'blue';
      cs.strokeStyle = 'green';

      // When
      cs.execute(ctx);

      // Then
      expect(ctx.arc).toHaveBeenCalledTimes(1);
      expect(ctx.arc).toHaveBeenCalledWith(0, 1, 2, 3, Math.PI);
      expect(ctx.lineJoin).toBe('bevel');
      expect(ctx.strokeStyle).toBe('green');
    });

    test('throws when the context cannot save the canvas state', () => {
      // Given
      const sequence = new CanvasSequence();

      // Then
      expect(() => sequence.execute({})).toThrow(TypeError);
    });

    test('always balances the isolating save with a restore', () => {
      // Given
      const cs = new CanvasSequence();
      const ctx = createContext();
      cs.fillRect(1, 2, 3, 4);

      // When
      cs.execute(ctx);

      // Then
      expect(ctx.save).toHaveBeenCalledTimes(1);
      expect(ctx.restore).toHaveBeenCalledTimes(1);
      expect(ctx.fillRect).toHaveBeenCalledTimes(1);
    });

    test('forwards nested save/restore while keeping the outer frame balanced', () => {
      // Given
      const cs = new CanvasSequence();
      const ctx = createContext();
      cs.save();
      cs.fillRect(1, 2, 3, 4);
      cs.restore();

      // When
      cs.execute(ctx);

      // Then: one outer pair plus the internal pair.
      expect(ctx.save).toHaveBeenCalledTimes(2);
      expect(ctx.restore).toHaveBeenCalledTimes(2);
      expect(ctx.fillRect).toHaveBeenCalledTimes(1);
    });

    test('supports several levels of nested save/restore', () => {
      // Given
      const cs = new CanvasSequence();
      const ctx = createContext();
      cs.save();
      cs.save();
      cs.restore();
      cs.save();
      cs.restore();
      cs.restore();

      // When
      cs.execute(ctx);

      // Then: three internal pairs on top of the isolating outer pair.
      expect(ctx.save).toHaveBeenCalledTimes(4);
      expect(ctx.restore).toHaveBeenCalledTimes(4);
    });

    test('ignores restore calls that have no matching save', () => {
      // Given
      const cs = new CanvasSequence();
      const ctx = createContext();
      cs.restore();
      cs.fillRect(0, 0, 1, 1);
      cs.restore();

      // When
      cs.execute(ctx);

      // Then: the two excess restores never reach the context.
      expect(ctx.save).toHaveBeenCalledTimes(1);
      expect(ctx.restore).toHaveBeenCalledTimes(1);
      expect(ctx.fillRect).toHaveBeenCalledTimes(1);
    });

    test('ignores restore calls beyond the matching saves', () => {
      // Given
      const cs = new CanvasSequence();
      const ctx = createContext();
      cs.save();
      cs.restore();
      cs.restore(); // unmatched

      // When
      cs.execute(ctx);

      // Then: only the single matched internal pair plus the outer pair.
      expect(ctx.save).toHaveBeenCalledTimes(2);
      expect(ctx.restore).toHaveBeenCalledTimes(2);
    });

    test('never pops state frames that existed before execution', () => {
      // Given: frames pushed by an outer scope before this sequence runs.
      const cs = new CanvasSequence();
      const ctx = createContext();
      ctx.save();
      ctx.save();
      cs.restore(); // excess restores must not touch the pre-existing frames
      cs.restore();
      cs.restore();

      // When
      cs.execute(ctx);

      // Then: the three excess restores were all ignored.
      expect(ctx.save).toHaveBeenCalledTimes(3);
      expect(ctx.restore).toHaveBeenCalledTimes(1);
    });

    test('realigns the internal save/restore count after reset', () => {
      // Given
      const cs = new CanvasSequence();
      const ctx = createContext();
      cs.save();
      cs.save();
      cs.reset();
      cs.save();
      cs.restore();
      cs.restore(); // unmatched relative to the single post-reset save

      // When
      cs.execute(ctx);

      // Then
      expect(ctx.reset).toHaveBeenCalledTimes(1);
      // outer + two pre-reset saves + one post-reset save
      expect(ctx.save).toHaveBeenCalledTimes(4);
      // the matched post-reset restore + the isolating outer restore
      expect(ctx.restore).toHaveBeenCalledTimes(2);
    });

    test('ignores restores after reset when there is no matching save', () => {
      // Given
      const cs = new CanvasSequence();
      const ctx = createContext();
      cs.save();
      cs.reset();
      cs.restore();
      cs.restore();

      // When
      cs.execute(ctx);

      // Then
      expect(ctx.reset).toHaveBeenCalledTimes(1);
      expect(ctx.save).toHaveBeenCalledTimes(2); // outer + the pre-reset save
      expect(ctx.restore).toHaveBeenCalledTimes(1); // only the outer restore
    });

    test('restores the context and rethrows when an instruction throws', () => {
      // Given
      const cs = new CanvasSequence();
      const error = new Error('boom');
      const throwingArc = jest.fn(() => {
        throw error;
      });
      const ctx = createContext({ 'arc': throwingArc });
      cs.fillStyle = 'red';
      cs.arc(1, 2, 3, 4, 5); // throws
      cs.fillRect(0, 0, 1, 1); // must never run

      // Then
      expect(() => cs.execute(ctx)).toThrow(error);
      expect(ctx.save).toHaveBeenCalledTimes(1);
      expect(ctx.restore).toHaveBeenCalledTimes(1);
      // Effects of instructions executed before the throw remain in place.
      expect(ctx.fillStyle).toBe('red');
      expect(ctx.arc).toHaveBeenCalledTimes(1);
      expect(ctx.fillRect).not.toHaveBeenCalled();
    });

    test('restores the isolating frame even after an exception following saves', () => {
      // Given
      const cs = new CanvasSequence();
      const ctx = createContext({
        'fillRect': jest.fn(() => { throw new Error('boom'); }),
      });
      cs.save();
      cs.save();
      cs.fillRect(1, 2, 3, 4); // throws

      // Then
      expect(() => cs.execute(ctx)).toThrow('boom');
      expect(ctx.save).toHaveBeenCalledTimes(3); // outer + two internal saves
      expect(ctx.restore).toHaveBeenCalledTimes(1); // the isolating outer restore
    });

    test('can be nested inside another executing sequence', () => {
      // Given
      const ctx = createContext();
      const inner = new CanvasSequence();
      inner.restore(); // unmatched restore inside the nested sequence
      inner.fillRect(1, 1, 1, 1);
      // Drive the nested sequence through a context method of the outer one.
      ctx.beginPath = jest.fn(() => inner.execute(ctx));

      const outer = new CanvasSequence();
      outer.save();
      outer.beginPath();
      outer.restore();

      // When
      outer.execute(ctx);

      // Then: neither boundary leaked a frame; the inner excess restore was
      // swallowed and each sequence contributed its own isolating save/restore
      // pair (outer pair + outer internal pair + inner isolating pair).
      expect(ctx.fillRect).toHaveBeenCalledTimes(1);
      expect(ctx.save).toHaveBeenCalledTimes(3);
      expect(ctx.restore).toHaveBeenCalledTimes(3);
    });

    test('keeps state isolation after revival through the constructor', () => {
      // Given
      const original = new CanvasSequence();
      original.save();
      original.restore();
      original.restore(); // excess
      const revived = new CanvasSequence(
        JSON.parse(JSON.stringify(original.toJSON())),
      );
      const ctx = createContext();

      // When
      revived.execute(ctx);

      // Then: behaves exactly like the original sequence would.
      expect(ctx.save).toHaveBeenCalledTimes(2);
      expect(ctx.restore).toHaveBeenCalledTimes(2);
    });
  });

  describe('toJSON()', () => {
    test('produces JSON-serializable data', () => {
      // Given
      const cs = new CanvasSequence();
      cs.fillStyle = 'blue';
      cs.fillRect(5, 6, 7, 8);

      // When
      const data = cs.toJSON();

      // Then
      expect(typeof data).toBe('object');
      const tojson = JSON.stringify(data);
      const fromjson = JSON.parse(tojson);
      expect(typeof fromjson).toBe('object');
      expect(fromjson.sequence).toBeInstanceOf(Array);
    });
  });

  describe('[@@fromJSON](data)', () => {
    const fromJSON = Symbol.for('fromJSON');
    const sequence = Symbol.for('sequence');

    test('reproduces the original sequence', () => {
      // Given
      const cs = new CanvasSequence();
      cs.fillStyle = 'blue';
      cs.fillRect(5, 6, 7, 8);
      const data = cs.toJSON();
      const seq = new CanvasSequence();

      // When
      seq[fromJSON](data);

      // Then
      expect(seq).toEqual(cs);
    });

    test('leaves the sequence empty when no data is provided', () => {
      // Given
      const seq = new CanvasSequence();

      // When
      seq[fromJSON]();

      // Then
      expect(seq[sequence]).toHaveLength(0);
    });

    test('rejects malformed data without a sequence array', () => {
      // Given
      const seq = new CanvasSequence();

      // Then
      expect(() => seq[fromJSON]({})).toThrow(TypeError);
      expect(() => seq[fromJSON]({ 'sequence': null })).toThrow(TypeError);
    });
  });
});
