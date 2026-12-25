"""Screenshots for PROPOSAL.md and SETUP_GUIDE.md: the real web app (web/dist, run
`npm run build` in web/ first) with the sample data of marketing/customer-promo/demo_api.py.

    python sales/screenshots.py      # rewrites sales/screenshots/*.png
"""
import pathlib
import re
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "marketing" / "customer-promo"))
from serve import STATE, serve  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

OUT = HERE / "screenshots"


def main():
    OUT.mkdir(exist_ok=True)
    base = serve()
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        p = b.new_page(viewport={"width": 1280, "height": 800}, device_scale_factor=2)

        def go(url, wait=1800):
            p.goto(base + url)
            p.wait_for_timeout(wait)

        def shot(name, el=None):
            (el or p).screenshot(path=str(OUT / f"{name}.png"))
            print(name)

        def card(title):  # the card whose own title is exactly this (others may mention the word)
            return p.locator('[data-slot="card"]').filter(has=p.locator('[data-slot="card-title"]', has_text=re.compile(rf"^\s*{re.escape(title)}\s*$"))).first

        def scroll_to(el, gap=120):  # clear of the sticky top bar
            p.evaluate("([e, g]) => window.scrollBy(0, e.getBoundingClientRect().top - g)", [el.element_handle(), gap])
            p.wait_for_timeout(600)

        # public pages (signed out)
        STATE["out"] = True
        go("/", 2500)
        shot("landing")
        # the three plan cards whole: a tall window, the floating nav hidden
        p.set_viewport_size({"width": 1280, "height": 1700})
        p.add_style_tag(content="header, nav { visibility: hidden !important; }")
        grid = p.locator("#pricing .grid").filter(has_text="Starter").first
        grid.scroll_into_view_if_needed()
        p.wait_for_timeout(1500)
        bb = grid.bounding_box()  # with a margin: the middle card sits a little proud of the others
        p.screenshot(path=str(OUT / "pricing.png"), clip={"x": bb["x"] - 24, "y": bb["y"] - 32, "width": bb["width"] + 48, "height": bb["height"] + 64})
        print("pricing")
        p.set_viewport_size({"width": 1280, "height": 800})
        go("/login")
        shot("login")
        STATE["out"] = False

        go("/app")
        shot("dashboard")
        scroll_to(card("Applications"), 70)
        shot("applications")
        scroll_to(card("Skills employers keep asking for"))
        shot("skills")
        go("/app")
        p.get_by_text("Senior Data Analyst").first.click()
        p.wait_for_timeout(1200)
        shot("application-detail")

        STATE["cv"] = False
        go("/app/profile")
        shot("profile-upload")
        STATE["cv"] = True
        go("/app/profile")
        shot("profile-read")
        scroll_to(card("Right to work"))
        shot("right-to-work")
        go("/app/preferences")
        shot("preferences")
        scroll_to(card("Job titles & companies"))
        shot("preferences-titles")
        go("/app/answers")
        shot("questions")
        go("/app/keys")
        shot("ai-key")
        go("/app/email")
        shot("gmail")
        go("/app/billing")
        shot("billing")
        b.close()


if __name__ == "__main__":
    main()
