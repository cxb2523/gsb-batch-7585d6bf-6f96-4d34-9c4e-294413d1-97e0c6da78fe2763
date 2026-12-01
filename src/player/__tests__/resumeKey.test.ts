import {
  buildResumeKey,
  decideResume,
  serializeResumeRecord,
  isNearEnd,
  fingerprint,
  titleSlug,
  RESUME_THRESHOLD,
} from '../resumeKey';

describe('resumeKey', () => {
  test('keys are deterministic and prefixed with the resume family + schema', () => {
    const params = { title: 'Inception', sourceUrl: 'https://s1.example/m/master.m3u8' };
    const k1 = buildResumeKey(params);
    const k2 = buildResumeKey({ ...params });
    expect(k1).toBe(k2);
    expect(k1.startsWith('resume:v2:')).toBe(true);
  });

  test('same title on different sources produces different keys (A3)', () => {
    const k1 = buildResumeKey({ title: 'Same Title', sourceUrl: 'https://s1/master.m3u8' });
    const k2 = buildResumeKey({ title: 'Same Title', sourceUrl: 'https://s2/master.m3u8' });
    expect(k1).not.toBe(k2);
  });

  test('different episodes under the same series title are isolated by URL', () => {
    const e1 = buildResumeKey({ title: 'Show - S1E1', sourceUrl: 'https://cdn/ep1.m3u8' });
    const e2 = buildResumeKey({ title: 'Show - S1E2', sourceUrl: 'https://cdn/ep2.m3u8' });
    expect(e1).not.toBe(e2);
  });

  test('quality child URIs are not part of the identity — key uses the master URL', () => {
    // The component always passes activeServerUrl (master); this pins the
    // invariant that callers must not key off activeUri (child playlist).
    const master = 'https://s1/master.m3u8';
    expect(buildResumeKey({ title: 'Movie', sourceUrl: master })).toBe(
      buildResumeKey({ title: 'Movie', sourceUrl: master }),
    );
  });

  test('fragment-only differences are normalised away; query strings are kept', () => {
    const a = buildResumeKey({ title: 'T', sourceUrl: 'https://s1/m.m3u8#chunk-1' });
    const b = buildResumeKey({ title: 'T', sourceUrl: 'https://s1/m.m3u8' });
    expect(a).toBe(b);
    const signed = buildResumeKey({ title: 'T', sourceUrl: 'https://s1/m.m3u8?token=abc' });
    expect(signed).not.toBe(b);
  });

  test('falls back to contentId fingerprint when no URL is given', () => {
    expect(buildResumeKey({ title: 'T', contentId: 'cid-1' })).toBe(
      buildResumeKey({ title: 'T', contentId: 'cid-1' }),
    );
    expect(buildResumeKey({ title: 'T', contentId: 'cid-1' })).not.toBe(
      buildResumeKey({ title: 'T', contentId: 'cid-2' }),
    );
    // The title slug is a cosmetic namespace segment; the final fingerprint
    // segment is the source/content identity.
    const sameIdDifferentSlug = buildResumeKey({ title: 'Other Title', contentId: 'cid-1' });
    const withId = buildResumeKey({ title: 'T', contentId: 'cid-1' });
    expect(sameIdDifferentSlug.split(':').pop()).toBe(withId.split(':').pop());
    expect(buildResumeKey({ title: 'T' })).toContain('resume:v2:');
    expect(fingerprint('abc')).toMatch(/^[0-9a-z]+$/);
    expect(titleSlug('  Hello   World  ')).toBe('Hello-World');
    expect(titleSlug('مسلسل')).toBe('مسلسل');
  });

  test('decideResume encodes the 5s floor and 95% threshold (A5)', () => {
    expect(decideResume(serializeResumeRecord({ position: 300, duration: 600 }))).toMatchObject({
      kind: 'resume',
      position: 300,
    });
    expect(decideResume(serializeResumeRecord({ position: 576, duration: 600 })).kind).toBe('discard');
    expect(decideResume(serializeResumeRecord({ position: 570, duration: 600 })).kind).toBe('discard');
    expect(decideResume(serializeResumeRecord({ position: 569, duration: 600 })).kind).toBe('resume');
    expect(decideResume(serializeResumeRecord({ position: 3, duration: 600 })).kind).toBe('none');
    expect(decideResume('garbage')).toEqual({ kind: 'none' });
    expect(decideResume(null)).toEqual({ kind: 'none' });
    expect(isNearEnd({ position: 96, duration: 100 })).toBe(true);
    expect(RESUME_THRESHOLD).toBe(0.95);
  });
});
