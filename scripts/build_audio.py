#!/usr/bin/env python3
"""Build local pronunciation audio sprites for all words.

Generates UK (Daniel) and US (Samantha) audio with macOS `say` in batches,
splits each batch by silence, trims edges, packs 25 words into one AAC
(.m4a) chunk per accent, and writes data/audio.js with the per-word
[chunk, start, duration] index.
"""

import audioop
import json
import shutil
import subprocess
import sys
import wave
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORDS_PATH = ROOT / "data" / "words.json"
OUT_INDEX = ROOT / "data" / "audio.js"
AUDIO_DIR = ROOT / "audio"
CHUNK_SIZE = 25
ACCENTS = [
    ("uk", "Daniel", AUDIO_DIR / "uk"),
    ("us", "Samantha", AUDIO_DIR / "us"),
]
RATE = 150
SAMPLE_RATE = 22050
LEAD_SILENCE = 0.05
TAIL_SILENCE = 0.05
GAP_SILENCE = 0.10
BATCH_GAP_MS = 650
TMP_DIR = Path("/private/var/folders/ld/7znlqmhs1kx45mppcl6l_nm00000gn/T/opencode/audio_chunks")


def read_aiff_pcm(path):
    """Read macOS AIFF/AIFC (twos/NONE 16-bit mono) -> little-endian PCM bytes."""
    data = Path(path).read_bytes()
    if len(data) < 12 or data[:4] != b"FORM" or data[8:12] not in (b"AIFF", b"AIFC"):
        raise RuntimeError("not an AIFF file")
    pos = 12
    comm = None
    ssnd = None
    while pos + 8 <= len(data):
        cid = data[pos:pos + 4]
        size = int.from_bytes(data[pos + 4:pos + 8], "big")
        body = data[pos + 8:pos + 8 + size]
        if cid == b"COMM":
            comm = body
        elif cid == b"SSND":
            ssnd = body
        pos += 8 + size + (size & 1)
    if not comm or not ssnd or len(comm) < 8:
        raise RuntimeError("missing AIFF chunks")
    nch = int.from_bytes(comm[0:2], "big")
    nframes = int.from_bytes(comm[2:6], "big")
    bits = int.from_bytes(comm[6:8], "big")
    if nch != 1 or bits != 16:
        raise RuntimeError("unexpected audio format")
    comp = b"NONE"
    if data[8:12] == b"AIFC" and len(comm) >= 22:
        comp = comm[18:22]
    offset = int.from_bytes(ssnd[0:4], "big")
    frames = ssnd[8 + offset:8 + offset + nframes * 2]
    if comp != b"sowt":
        frames = audioop.byteswap(frames, 2)
    return frames


def trim_frames(frames):
    if not frames:
        return frames
    win = 882  # 20ms of 16-bit mono
    chunks = [frames[i:i + win] for i in range(0, len(frames), win)]
    threshold = 220
    first = 0
    last = len(chunks) - 1
    while first < len(chunks) and audioop.rms(chunks[first], 2) < threshold:
        first += 1
    while last >= first and audioop.rms(chunks[last], 2) < threshold:
        last -= 1
    if first > last:
        return frames
    return b"".join(chunks[first:last + 1])


def segment_frames(frames, min_quiet_ms=360):
    """Split batch PCM by silence gaps; returns list of (start_byte, end_byte)."""
    win = 882  # 20ms
    quiet_needed = max(1, int(round(min_quiet_ms / 20)))
    threshold = 200
    segs = []
    on = False
    start = 0
    quiet = 0
    for i in range(0, len(frames), win):
        frag = frames[i:i + win]
        r = audioop.rms(frag, 2) if len(frag) == win else 0
        if r >= threshold:
            if not on:
                on = True
                start = i
            quiet = 0
        elif on:
            quiet += 1
            if quiet >= quiet_needed:
                end = i - quiet * win
                if end > start:
                    segs.append((start, end))
                on = False
                quiet = 0
    if on:
        end = len(frames) - quiet * win
        if end > start:
            segs.append((start, end))
    return segs


def say_batch(text, voice, out_path, timeout=90):
    cmd = ["say", "-v", voice, "-r", str(RATE), "-o", str(out_path), text]
    for _ in range(2):
        try:
            subprocess.run(cmd, check=True, timeout=timeout, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if out_path.exists() and out_path.stat().st_size > 100:
                return True
        except Exception:
            pass
    return False


def silence(seconds):
    return b"\x00\x00" * int(round(seconds * SAMPLE_RATE))


def build_chunk(accent, voice, out_dir, chunk_idx, chunk_words):
    tmp_dir = TMP_DIR / accent
    tmp_dir.mkdir(parents=True, exist_ok=True)
    batch_path = tmp_dir / f"batch_{chunk_idx}.aiff"
    text = f" [[slnc {BATCH_GAP_MS}]] ".join(w["word"] for w in chunk_words)
    if not say_batch(text, voice, batch_path):
        raise RuntimeError(f"say failed for chunk {accent}/{chunk_idx}")
    frames = read_aiff_pcm(batch_path)
    segs = segment_frames(frames)
    if len(segs) != len(chunk_words):
        # retry with a longer gap and stricter quiet window
        text2 = f" [[slnc 1000]] ".join(w["word"] for w in chunk_words)
        say_batch(text2, voice, batch_path)
        frames = read_aiff_pcm(batch_path)
        segs = segment_frames(frames, min_quiet_ms=500)
    if len(segs) != len(chunk_words):
        raise RuntimeError(
            f"segment mismatch {accent}/{chunk_idx}: got {len(segs)} expected {len(chunk_words)}"
        )
    parts = []
    index = {}
    offset = 0
    lead = silence(LEAD_SILENCE)
    tail = silence(TAIL_SILENCE)
    gap = silence(GAP_SILENCE)
    for i, (w, (s, e)) in enumerate(zip(chunk_words, segs)):
        speech = trim_frames(frames[s:e])
        seg = lead + speech + tail
        start = offset / 2 / SAMPLE_RATE
        dur = len(seg) / 2 / SAMPLE_RATE
        index[w["id"]] = [chunk_idx, round(start, 3), round(dur, 3)]
        parts.append(seg)
        offset += len(seg)
        if i != len(chunk_words) - 1:
            parts.append(gap)
            offset += len(gap)
    out_dir.mkdir(parents=True, exist_ok=True)
    wav_path = tmp_dir / f"chunk_{chunk_idx}.wav"
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(b"".join(parts))
    m4a_path = out_dir / f"{chunk_idx}.m4a"
    subprocess.run(
        ["afconvert", "-f", "m4af", "-d", "aac", "-b", "32000", "-c", "1", str(wav_path), str(m4a_path)],
        check=True,
        timeout=60,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    wav_path.unlink(missing_ok=True)
    batch_path.unlink(missing_ok=True)
    return index


def main():
    words = json.loads(WORDS_PATH.read_text(encoding="utf-8"))
    if TMP_DIR.exists():
        shutil.rmtree(TMP_DIR, ignore_errors=True)
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    for _, _, out_dir in ACCENTS:
        if out_dir.exists():
            shutil.rmtree(out_dir, ignore_errors=True)
        out_dir.mkdir(parents=True, exist_ok=True)

    index = {"chunkSize": CHUNK_SIZE}
    jobs = []
    for accent, voice, out_dir in ACCENTS:
        chunks = [words[i:i + CHUNK_SIZE] for i in range(0, len(words), CHUNK_SIZE)]
        for ci, chunk_words in enumerate(chunks):
            jobs.append((accent, voice, out_dir, ci, chunk_words))
    results = {a: {} for a, _, _ in ACCENTS}
    errors = []
    with ThreadPoolExecutor(max_workers=12) as ex:
        futs = {ex.submit(build_chunk, *job): job for job in jobs}
        for fut in as_completed(futs):
            job = futs[fut]
            try:
                results[job[0]].update(fut.result())
            except Exception as e:
                errors.append((job, str(e)))
                print("ERROR", job[0], job[3], e, file=sys.stderr)
    for accent, _, _ in ACCENTS:
        index[accent] = results[accent]
    size = 0
    count = 0
    for _, _, out_dir in ACCENTS:
        for p in sorted(out_dir.glob("*.m4a")):
            count += 1
            size += p.stat().st_size
    OUT_INDEX.write_text(
        "window.AUDIO_INDEX = " + json.dumps(index, ensure_ascii=False, separators=(",", ":")) + ";\n",
        encoding="utf-8",
    )
    print(f"errors={len(errors)} chunks={count} bytes={size} index={OUT_INDEX.stat().st_size}")
    for accent in ("uk", "us"):
        print(f"{accent}: indexed {len(index[accent])} words")
    shutil.rmtree(TMP_DIR, ignore_errors=True)
    if errors:
        sys.exit(1)


if __name__ == "__main__":
    main()
