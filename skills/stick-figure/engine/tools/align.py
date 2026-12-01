# Align one continuous VO take (audio/vo.wav) to the script, word by word.
# Writes audio/words_new.json and audio/warp.json (old-time -> new-time anchors),
# plus web/words.js (word times on the NEW timeline) and web/warp.js.
#
# If the take doesn't match script.json, or script.json no longer has the same
# words as audio/words_ref.json (the take the shots were timed to), this exits
# with a readable message and writes NOTHING: the previous warp stays usable.
import json, re, difflib, os, shutil, sys, glob
import numpy as np
import soundfile as sf
import sherpa_onnx

ROOT = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
KIT = os.path.realpath(os.path.join(ROOT, "..", "..", "..", "kit"))  # the voice models live in kit/models
SR = 16000
EPS = 1e-3            # anchors must be strictly increasing by more than this
MIN_COVERAGE = 0.6    # below this the take clearly isn't reading script.json


def die(msg):
    print("align.py: " + msg, file=sys.stderr)
    sys.exit(2)


def norm(w):
    return re.sub(r"[^a-z0-9]", "", w.lower())


def load_script():
    try:
        lines = json.load(open("script.json"))
    except FileNotFoundError:
        die("script.json is missing (run align.py from the reel folder)")
    except json.JSONDecodeError as e:
        die(f"script.json is not valid JSON: {e}")
    if not isinstance(lines, list) or not all(isinstance(x, str) for x in lines):
        die("script.json must be a list of sentences")
    repl = {}
    if os.path.exists("captions.json"):
        try:
            repl = json.load(open("captions.json"))
        except json.JSONDecodeError as e:
            die(f"captions.json is not valid JSON: {e}")
        if not isinstance(repl, dict):
            die("captions.json must be an object of text -> replacement")
    script = []
    for li, line in enumerate(lines):
        for k, v in repl.items():
            line = line.replace(k, v)
        for w in line.split():
            script.append((w, li))
    if not script:
        die("script.json has no words")
    return script


def read_audio(path):
    if not os.path.exists(path):
        die(f"the voiceover {path} is missing")
    try:
        a, sr = sf.read(path, dtype="float32")
    except Exception as e:
        die(f"could not read {path}: {e}")
    if a.ndim > 1:
        a = a.mean(1)
    if len(a) == 0:
        die(f"{path} is empty")
    if sr != SR:
        n = int(len(a) * SR / sr)
        a = np.interp(np.linspace(0, len(a) - 1, n), np.arange(len(a)), a).astype(np.float32)
        sr = SR
    return a, sr


def transcribe(a, sr):
    d = glob.glob(os.path.join(KIT, "models", "sherpa-onnx-nemo-parakeet*"))
    if not d:
        die(f"the word-timing model is missing: run  bash {KIT}/setup.sh --voice")
    d = d[0]
    rec = sherpa_onnx.OfflineRecognizer.from_transducer(
        encoder=f"{d}/encoder.int8.onnx", decoder=f"{d}/decoder.int8.onnx",
        joiner=f"{d}/joiner.int8.onnx", tokens=f"{d}/tokens.txt", model_type="nemo_transducer")
    s = rec.create_stream()
    s.accept_waveform(sr, a)
    rec.decode_stream(s)
    r = s.result
    heard = []
    for tok, ts in zip(r.tokens, r.timestamps):
        if tok.startswith(" ") or tok.startswith("▁") or not heard:
            heard.append([tok.strip(" ▁"), float(ts)])
        else:
            heard[-1][0] += tok
    return [h for h in heard if h[0]]


def match_starts(heard, script):
    """Start time of every script word in the new take, in new-take seconds."""
    heard_n = [norm(w[0]) for w in heard]
    script_n = [norm(w) for w, _ in script]
    sm = difflib.SequenceMatcher(a=script_n, b=heard_n, autojunk=False)
    start = [None] * len(script)
    matched = 0
    for blk in sm.get_matching_blocks():
        for k in range(blk.size):
            start[blk.a + k] = heard[blk.b + k][1]
        matched += blk.size
    # words the recogniser missed: spread them between the nearest matched neighbours
    for i in range(len(script)):
        if start[i] is not None:
            continue
        lo = next((j for j in range(i - 1, -1, -1) if start[j] is not None), None)
        hi = next((j for j in range(i + 1, len(script)) if start[j] is not None), None)
        if lo is not None and hi is not None:
            start[i] = start[lo] + (start[hi] - start[lo]) * (i - lo) / (hi - lo)
        elif lo is not None:
            start[i] = start[lo] + .3 * (i - lo)
        elif hi is not None:
            start[i] = max(0.0, start[hi] - .3 * (hi - i))
        else:
            start[i] = 0.0
    return start, matched, sm


def word_stats(heard, script, sm):
    """(matched, extra words heard that aren't in the script, script words the recogniser missed)"""
    matched = sum(blk.size for blk in sm.get_matching_blocks())
    sn = [norm(w) for w, _ in script]
    hn = [norm(w[0]) for w in heard]
    extra = missing = 0
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag in ("insert", "replace"):
            extra += len(hn[j1:j2])
        if tag in ("delete", "replace"):
            missing += len(sn[i1:i2])
    return matched, extra, missing


def build_anchors(old, words, old_end, new_end):
    """Strictly increasing old-time -> new-time anchors that still cover both ends."""
    pairs = [[round(o["s"], 3), round(w["s"], 3)] for o, w in zip(old, words)]
    clean = []
    for o, n in pairs:                      # drop points that would go backwards
        if not clean or (o > clean[-1][0] + EPS and n > clean[-1][1] + EPS):
            clean.append([o, n])
    # the tail must land exactly on the end of the old take and the new take
    while clean and (clean[-1][0] >= old_end - EPS or clean[-1][1] >= new_end - EPS):
        clean.pop()
    clean.append([old_end, new_end])
    # and the head must cover time zero
    if clean[0][0] > EPS:
        if clean[0][1] > EPS:
            clean.insert(0, [0.0, 0.0])     # the old take has a beat before its first word
        else:
            clean[0][0] = 0.0               # both takes start on the first word
    else:
        clean[0][0] = 0.0
    # inserting the head point can break monotonicity: drop anything that now isn't
    fixed = [clean[0]]
    for p in clean[1:]:
        if p[0] > fixed[-1][0] + EPS and p[1] > fixed[-1][1] + EPS:
            fixed.append(p)
    return fixed


def check_anchors(anchors, old_end, new_end):
    if len(anchors) < 2:
        die("could not build a warp: the take lines up with too little of script.json")
    for k in range(1, len(anchors)):
        if not (anchors[k][0] > anchors[k - 1][0] + EPS and anchors[k][1] > anchors[k - 1][1] + EPS):
            die(f"internal error: anchors are not strictly increasing at {anchors[k]}")
    if anchors[0][0] != 0.0 or anchors[-1][0] != old_end or anchors[-1][1] != new_end:
        die("internal error: anchors do not cover the start and end of the take")
    if new_end <= 0:
        die("the new take is empty")


def write_atomic(path, text):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(tmp, path)


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else "audio/vo.wav"
    script = load_script()
    a, sr = read_audio(src)
    dur = round(len(a) / sr, 3)

    heard = transcribe(a, sr)
    if not heard:
        die(f"could not hear any words in {src}; nothing was written")
    start, matched, sm = match_starts(heard, script)
    coverage = matched / len(script)
    if coverage < MIN_COVERAGE:
        die(f"only {matched} of {len(script)} words in script.json were heard in {src} "
            f"(heard {len(heard)} words, {dur:.2f} s). The take probably doesn't read script.json. "
            f"Nothing was written: the previous audio/warp.json, web/words.js and web/warp.js are unchanged.")
    _, extra, missing = word_stats(heard, script, sm)
    # a few ums, extra words or skipped words are fine (they're spread between neighbours),
    # but most of the script missing means this is the wrong take, not the wrong pacing
    if missing > .4 * len(script):
        die(f"{missing} of {len(script)} words in script.json were not heard in {src} "
            f"(heard {len(heard)} words, {dur:.2f} s). Check that the recording reads script.json. "
            f"Nothing was written.")

    # clamp to the take and keep the word starts monotone
    for i in range(len(script)):
        start[i] = max(0.0, min(start[i], dur))
        if i and start[i] < start[i - 1]:
            start[i] = start[i - 1]
    words = []
    for i, (w, li) in enumerate(script):
        s = start[i]
        e = start[i + 1] if i + 1 < len(script) else dur
        e = max(s, min(e, s + 1.2, dur))
        words.append({"w": w, "s": round(s, 3), "e": round(e, 3), "line": li})

    # the old timing reference: the take web/shots.js was written against
    ref = "audio/words_ref.json"
    if os.path.exists(ref):
        try:
            old = json.load(open(ref))
        except json.JSONDecodeError as e:
            die(f"audio/words_ref.json is not valid JSON: {e}; nothing was written")
        if not isinstance(old, list) or not old:
            die("audio/words_ref.json is empty; nothing was written")
        if len(old) != len(words):
            die(f"script.json now has {len(words)} words but audio/words_ref.json (the take web/shots.js "
                f"was timed to) has {len(old)}. The script changed, so those timings can't be the warp reference. "
                f"Restore the old script, or delete audio/words_ref.json and re-time web/shots.js for this take. "
                f"Nothing was written.")
        old_end = round(max(float(o["e"]) for o in old), 3)
    else:
        old = words                      # first take: it becomes the reference, warp is the identity
        old_end = dur

    if old_end <= 0:
        die("audio/words_ref.json has no usable word ends; nothing was written")
    anchors = build_anchors(old, words, old_end, dur)
    check_anchors(anchors, old_end, dur)

    warp = {"anchors": anchors, "old_end": old_end, "new_end": dur}
    os.makedirs("audio", exist_ok=True)
    os.makedirs("web", exist_ok=True)
    write_atomic("audio/words_new.json", json.dumps(words, indent=0))
    write_atomic("audio/warp.json", json.dumps(warp, indent=0))
    write_atomic("web/words.js", "const WORDS=" + json.dumps(words) + ";")
    write_atomic("web/warp.js", "window.WARP=" + json.dumps(warp) + ";")
    if not os.path.exists(ref):
        shutil.copy("audio/words_new.json", ref)   # new reel: this voice becomes the timing reference

    print(f"matched {matched} of {len(script)} words, take {dur:.2f}s, "
          f"warp {old_end:.2f}s -> {dur:.2f}s with {len(anchors)} anchors")
    print(" ".join(f"{w['w']}@{w['s']:.2f}" for w in words[:20]))


if __name__ == "__main__":
    main()
