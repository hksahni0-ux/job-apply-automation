"""Render the 1920x1080 JobBot customer promo (MP4: voice + music) and thumbnail.

    python tts.py                                                   # 1. voice + word timings -> build/
    OUT=build/music.wav node music.mjs <dur> <setup start> <trial start>   # 2. music bed
    python render.py --stills 5 25 40                               # 3. preview frames -> build/still_*.png
    python render.py                                                # 4. full render -> jobbot-promo.mp4 + thumbnail

serve.py serves the real web app (web/dist; run `npm run build` in web/ first) with its
API answered from demo_api.py, so the app scenes are the actual product with sample data.
"""
import json
import pathlib
import subprocess
import sys

import imageio_ffmpeg
from playwright.sync_api import sync_playwright

from serve import serve

HERE = pathlib.Path(__file__).resolve().parent
BUILD = HERE / "build"
FPS = 30
SIZE = {"width": 1920, "height": 1080}
MUSIC_VOL = 0.22
OUT = HERE / "jobbot-promo.mp4"
PART = BUILD / "jobbot-promo.part.mp4"


def open_page(pw, base):
    browser = pw.chromium.launch()
    page = browser.new_page(viewport=SIZE)
    script = {s["id"]: s["text"] for s in json.loads((HERE / "script.json").read_text())["scenes"]}
    page.add_init_script(f"if (window === window.top) {{ window.TIMING = {(BUILD / 'timing.json').read_text()};"
                         f" window.SCRIPT = {json.dumps(script)}; }}")
    page.goto(base + "/video/video.html")
    page.evaluate("document.fonts.ready")
    page.evaluate("render(0)")  # the hook scene visible while the app iframes load
    # the hook's dashboard must be drawn before frame 0 (it is also the thumbnail)
    page.wait_for_function("""() => { const d = document.getElementById('hookFrame').contentDocument;
        return d && [...d.querySelectorAll('[data-slot="card"]')].some(e => e.textContent.includes('This month')); }""", timeout=30000)
    page.wait_for_timeout(3000)  # the other iframes load and fetch their sample data
    return browser, page


def frame(page, t):
    # twice: the first pass lets the app iframes react (an upload, an opened panel) before the shot
    page.evaluate(f"render({t})")
    page.evaluate(f"render({t})")


def stills(times):
    base = serve()
    with sync_playwright() as pw:
        browser, page = open_page(pw, base)
        for t in sorted(times):
            frame(page, t)
            page.wait_for_timeout(700)
            frame(page, t)
            page.screenshot(path=str(BUILD / f"still_{t}.png"))
        browser.close()


def full():
    base = serve()
    with sync_playwright() as pw:
        browser, page = open_page(pw, base)
        frame(page, 0)
        page.screenshot(path=str(HERE / "jobbot-promo-thumbnail.png"))  # the thumbnail is the first frame
        duration = json.loads((BUILD / "timing.json").read_text())["duration"]
        frames = int(duration * FPS)
        ff = subprocess.Popen(
            [imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error",
             "-f", "image2pipe", "-framerate", str(FPS), "-i", "-",
             "-i", str(BUILD / "voice.m4a"), "-i", str(BUILD / "music.wav"),
             "-filter_complex", f"[2:a]volume={MUSIC_VOL}[m];[1:a][m]amix=inputs=2:normalize=0:duration=first[a]",
             "-map", "0:v", "-map", "[a]", "-vf", "scale=in_range=pc:out_range=tv,format=yuv420p", "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p",
             "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-shortest", "-movflags", "+faststart", str(PART)],
            stdin=subprocess.PIPE)
        for i in range(frames):
            frame(page, i / FPS)
            ff.stdin.write(page.screenshot(type="jpeg", quality=94))
            if i % 300 == 0:
                print(f"frame {i}/{frames}", flush=True)
        ff.stdin.close()
        if ff.wait() != 0:
            sys.exit("ffmpeg failed; the previous video is left as it was")
        PART.replace(OUT)  # the old video stays playable until the new one is complete
        browser.close()
    print(f"wrote {OUT}")


if __name__ == "__main__":
    if len(sys.argv) > 2 and sys.argv[1] == "--stills":
        stills([float(x) for x in sys.argv[2:]])
    else:
        full()
