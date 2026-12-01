import { SeekRestoreController } from '../seekRestore';

describe('SeekRestoreController', () => {
  test('keeps target across repeated load events until progress confirms (A1)', () => {
    const r = new SeekRestoreController();
    r.arm(120);
    expect(r.isArmed).toBe(true);

    // First load (master) re-asserts.
    expect(r.handleLoad()).toBe(120);
    // Fresh source reports ~0 before the seek lands — must not confirm.
    expect(r.handleProgress(0.2)).toBe(false);
    expect(r.isArmed).toBe(true);

    // Seek lands.
    expect(r.handleProgress(120.3)).toBe(true);
    expect(r.isArmed).toBe(false);
    expect(r.targetTime).toBeNull();
  });

  test('survives a second cascade reload with a fresh arm generation (A1/A4)', () => {
    const r = new SeekRestoreController();
    r.arm(300);
    r.handleLoad();
    expect(r.handleProgress(300.1)).toBe(true); // master restore confirmed

    // Parse-driven quality swap → new arm + child onLoad.
    r.arm(300);
    expect(r.handleLoad()).toBe(300);
    expect(r.handleProgress(1.0)).toBe(false); // child clock reset
    expect(r.handleProgress(299.7)).toBe(true);
  });

  test('does not confirm progress before a load/ready signal for the generation', () => {
    const r = new SeekRestoreController();
    r.arm(120);
    // Old video's final progress at the switch point, before the new load.
    expect(r.handleProgress(120)).toBe(false);
    r.markReady();
    expect(r.handleProgress(120)).toBe(true);
  });

  test('cancel drops the restore (manual seek / end / restart)', () => {
    const r = new SeekRestoreController();
    r.arm(60);
    r.handleLoad();
    r.cancel();
    expect(r.isArmed).toBe(false);
    expect(r.handleLoad()).toBeNull();
    expect(r.handleProgress(60)).toBe(false);
  });

  test('clamps non-finite / negative arm times to 0', () => {
    const r = new SeekRestoreController();
    r.arm(-5);
    expect(r.targetTime).toBe(0);
    r.arm(Number.NaN);
    expect(r.targetTime).toBe(0);
  });

  test('tolerance accepts near-target progress', () => {
    const r = new SeekRestoreController();
    r.arm(100);
    r.markReady();
    expect(r.handleProgress(101.9)).toBe(true); // within default 2s
  });
});
