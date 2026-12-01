# Check that a reel's timing is consistent after a re-recorded voiceover.
#   python3 tools/check_warp.py            (from the reel folder)
# Reads audio/warp.json, web/warp.js, web/words.js, audio/words_new.json and audio/mix.wav,
# and fails (exit 1) with a readable line for anything that would make picture and sound disagree:
#   - anchors that are not strictly increasing, or don't cover 0 and both ends
#   - web/words.js or web/warp.js out of sync with the json files
#   - word/caption times outside the picture
#   - a mix that isn't the same length as the picture
# This is a read-only check: it never rewrites the warp.
import json, os, sys


def fail(msgs):
    for m in msgs:
        print("FAIL  " + m)
    sys.exit(1)


def main():
    errs = []
    try:
        warp = json.load(open("audio/warp.json"))
    except Exception as e:
        fail([f"audio/warp.json is missing or unreadable: {e}"])
    if not isinstance(warp, dict) or "anchors" not in warp:
        fail(["audio/warp.json has no anchors"])
    A = warp["anchors"]
    old_end, new_end = float(warp.get("old_end", 0)), float(warp.get("new_end", 0))
    if len(A) < 2:
        errs.append(f"only {len(A)} anchor(s); the warp needs at least 2")
    else:
        for i in range(1, len(A)):
            if not (A[i][0] > A[i - 1][0] and A[i][1] > A[i - 1][1]):
                errs.append(f"anchor {i} {A[i]} is not after anchor {i - 1} {A[i - 1]}")
                break
        if A[0][0] != 0.0:
            errs.append(f"first anchor starts at old {A[0][0]}s, so old time 0 has no map (the first frame would be wrong)")
        if A[-1][0] != old_end:
            errs.append(f"last anchor old {A[-1][0]}s != old_end {old_end}s")
        if A[-1][1] != new_end:
            errs.append(f"last anchor new {A[-1][1]}s != new_end {new_end}s")
    if new_end <= 0:
        errs.append(f"new_end is {new_end}")

    # the compositor's copies must be the same warp and the same word times
    try:
        wjs = open("web/warp.js", encoding="utf-8").read().strip()
        wjs = wjs[len("window.WARP="):].rstrip(";")
        if json.loads(wjs) != warp:
            errs.append("web/warp.js does not match audio/warp.json (run align.py)")
    except Exception as e:
        errs.append(f"web/warp.js is unreadable: {e}")
    try:
        js = open("web/words.js", encoding="utf-8").read().strip()
        jw = json.loads(js[len("const WORDS="):].rstrip(";"))
        words = json.load(open("audio/words_new.json"))
        if jw != words:
            errs.append("web/words.js does not match audio/words_new.json (run align.py)")
    except Exception as e:
        errs.append(f"web/words.js is unreadable: {e}")
        words = []
    if words:
        if words[0]["s"] < 0 or words[-1]["e"] > new_end + 1e-3:
            errs.append(f"word times run {words[0]['s']:.2f}..{words[-1]['e']:.2f}s but the picture is {new_end:.2f}s")
        for w in words:
            if w["e"] < w["s"]:
                errs.append(f"word {w['w']!r} ends before it starts")
                break

    # sound length must equal picture length; the mix is written at the new_end
    mix = "audio/mix.wav"
    if os.path.exists(mix):
        try:
            import soundfile as sf
            info = sf.info(mix)
            d = info.frames / info.samplerate
            if abs(d - new_end) > .01:
                errs.append(f"audio/mix.wav is {d:.3f}s but the picture is {new_end:.3f}s (re-run audio.py)")
        except Exception as e:
            errs.append(f"could not read {mix}: {e}")
    else:
        print("note  audio/mix.wav not built yet; checked the timing files only")

    if errs:
        fail(errs)
    print(f"OK    {len(A)} anchors, old {old_end:.2f}s -> new {new_end:.2f}s, "
          f"{len(words)} words, word span inside the picture")


if __name__ == "__main__":
    main()
