/*
 * Author: Michael van der Kamp
 *
 * This file provides the definition of the CanvasSequence class.
 */

'use strict';

const CanvasAtom = require('./CanvasAtom.js');
const instructions = require('./CanvasInstructions.js');

// Mark properties as intended for internal use.
const symbols = Object.freeze({
  'sequence': Symbol.for('sequence'),
  'push': Symbol.for('push'),
  'fromJSON': Symbol.for('fromJSON'),
});

/**
 * A CanvasSequence is a linear collection of CanvasAtoms, capable of being
 * executed on a CanvasRenderingContext2D.
 *
 * @param {CanvasSequence} [data=null] - An unrevived (i.e. freshly transmitted)
 * CanvasSequence. If present, the constructor revives the sequence. Note that
 * an already revived CanvasSequence cannot be used as the argument here.
 */
class CanvasSequence {
  constructor(data = null) {
    /**
     * The CanvasAtoms that form the sequence.
     *
     * @private
     * @type {CanvasAtom[]}
     */
    this[symbols.sequence] = [];

    // If data is present, assume it is a CanvasSequence that needs reviving.
    if (data) {
      this[symbols.fromJSON](data);
    }
  }

  /**
   * Revive the sequence from transmitted JSON data.
   *
   * @private
   * @param {CanvasSequence} [data={}]
   */
  [symbols.fromJSON](data = { 'sequence': [] }) {
    data.sequence.forEach(({ type, inst, args }) => {
      this[symbols.push](type, inst, args);
    });
  }

  /**
   * Push a new CanvasAtom onto the end of the sequence.
   *
   * @private
   * @param {string} type - The type of CanvasAtom to push.
   * @param {string} inst - The canvas context instruction.
   * @param {*[]} args - The arguments to the canvas context instruction.
   */
  [symbols.push](type, inst, args) {
    this[symbols.sequence].push(new CanvasAtom(type, inst, args));
  }

  /**
   * Execute the sequence on the given context.
   *
   * Execution is fully state-isolated:
   * - The context state is saved before execution and always restored to its
   *   pre-execution state afterwards, regardless of whether the sequence
   *   succeeds or throws. When an instruction throws, the effects of the
   *   instructions already executed remain, but the context state is still
   *   restored and the original exception is rethrown.
   * - Explicit save(), restore(), and reset() instructions inside the
   *   sequence only affect the sequence's own nesting level. They can never
   *   pop the frame that isolates this execution, so calls to execute() may
   *   be nested safely on the same context.
   * - More restore() calls than save() calls are ignored rather than popping
   *   state belonging to an outer scope.
   * - reset() clears the context and its saved frames, so the sequence's
   *   internal save/restore count is realigned back to zero afterwards.
   *
   * @param {CanvasRenderingContext2D} context
   */
  execute(context) {
    // Internal balance of save()/restore() calls made by the sequence itself.
    let depth = 0;

    context.save();
    try {
      this[symbols.sequence].forEach((atom) => {
        if (atom.inst === 'save') {
          context.save();
          depth += 1;
        }
        else if (atom.inst === 'restore') {
          // Ignore unmatched restores so the isolating outer frame, and any
          // state belonging to an outer scope, can never be popped.
          if (depth > 0) {
            context.restore();
            depth -= 1;
          }
        }
        else if (atom.inst === 'reset') {
          context.reset();
          // reset() discards every saved frame, so the internal nesting count
          // is realigned and subsequent save/restore calls start fresh.
          depth = 0;
        }
        else {
          atom.execute(context);
        }
      });
    }
    finally {
      context.restore();
    }
  }

  /**
   * Export a JSON serialized version of the sequence, ready for transmission.
   *
   * @return {CanvasSequence} In JSON serialized form.
   */
  toJSON() {
    return { 'sequence': this[symbols.sequence] };
  }
}

instructions.METHODS.forEach((m) => {
  Object.defineProperty(CanvasSequence.prototype, m, {
    'value': function pushMethodCall(...args) {
      this[symbols.push](CanvasAtom.METHOD, m, args);
    },
    'writable': false,
    'enumerable': true,
    'configurable': false,
  });
});

instructions.PROPERTIES.forEach((p) => {
  Object.defineProperty(CanvasSequence.prototype, p, {
    get() { throw `Invalid canvas sequencer interaction, cannot get ${p}.`; },
    set(v) { this[symbols.push](CanvasAtom.PROPERTY, p, [v]); },
    'enumerable': true,
    'configurable': false,
  });
});

module.exports = CanvasSequence;
