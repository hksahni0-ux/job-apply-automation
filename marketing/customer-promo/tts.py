"""Voiceover for the video: Microsoft Azure neural voice via Edge TTS.

    python tts.py     # writes build/voice.m4a and build/timing.json

Each scene's line is synthesised separately so the scenes can be timed to the
voice; word boundaries become the captions and animation cues. Scenes are
joined with a short gap (script.json "gap") into one audio track.
"""
import asyncio
import json
import pathlib
import subprocess

import edge_tts
import imageio_ffmpeg

HERE = pathlib.Path(__file__).resolve().parent
BUILD = HERE / "build"
FF = imageio_ffmpeg.get_ffmpeg_exe()


async def synth(text, voice, rate, path):
    words = []
    comm = edge_tts.Communicate(text, voice, rate=rate, boundary="WordBoundary")
    with open(path, "wb") as f:
        async for chunk in comm.stream():
            if chunk["type"] == "audio":
                f.write(chunk["data"])
            elif chunk["type"] == "WordBoundary":
                words.append({"t": chunk["offset"] / 1e7, "d": chunk["duration"] / 1e7, "text": chunk["text"]})
    return words


def duration(path):
    out = subprocess.run([FF, "-i", str(path)], capture_output=True, text=True).stderr
    h, m, s = out.split("Duration: ")[1].split(",")[0].split(":")
    return int(h) * 3600 + int(m) * 60 + float(s)


async def main():
    cfg = json.loads((HERE / "script.json").read_text())
    BUILD.mkdir(exist_ok=True)
    t, scenes, words, parts = 0.35, [], [], []   # a short breath before the first word
    for i, sc in enumerate(cfg["scenes"]):
        mp3 = BUILD / f"{i:02d}_{sc['id']}.mp3"
        ws = await synth(sc["text"], cfg["voice"], cfg["rate"], mp3)
        dur = duration(mp3)
        length = dur + cfg["gap"] + (cfg.get("tail", 0.9) if i == len(cfg["scenes"]) - 1 else 0)
        scenes.append({"id": sc["id"], "start": round(t, 3), "end": round(t + length, 3), "voice": round(t, 3)})
        words += [{"t": round(t + w["t"], 3), "d": round(w["d"], 3), "text": w["text"], "scene": sc["id"]} for w in ws]
        parts.append((mp3, t))
        t += length
        print(f"{sc['id']:6} {dur:5.2f}s  {len(ws)} words")
    total = round(t, 3)
    # One track: each scene's audio delayed to its start, mixed, padded to the full length.
    inputs, filters = [], []
    for k, (mp3, start) in enumerate(parts):
        inputs += ["-i", str(mp3)]
        ms = int(start * 1000)
        filters.append(f"[{k}:a]adelay={ms}|{ms}[a{k}]")
    mix = "".join(f"[a{k}]" for k in range(len(parts)))
    filters.append(f"{mix}amix=inputs={len(parts)}:normalize=0,apad=whole_dur={total}[out]")
    subprocess.run([FF, "-y", "-loglevel", "error", *inputs, "-filter_complex", ";".join(filters),
                    "-map", "[out]", "-c:a", "aac", "-b:a", "192k", str(BUILD / "voice.m4a")], check=True)
    (BUILD / "timing.json").write_text(json.dumps({"duration": total, "scenes": scenes, "words": words}, indent=1))
    print(f"total {total:.2f}s -> build/voice.m4a, build/timing.json")


if __name__ == "__main__":
    asyncio.run(main())
