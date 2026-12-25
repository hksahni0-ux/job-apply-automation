"""Build the customer PDFs from PROPOSAL.md and SETUP_GUIDE.md, in the same look as the
CompanyLens UK sales PDFs (A4, a cover page, navy headings over a green rule, green
captions above screenshots, REQUIRED / OPTIONAL badges), printed by Chromium.

    python sales/build_pdf.py                         # JobBot-Proposal.pdf + JobBot-Setup-Guide.pdf
    python sales/build_pdf.py --for "Jane Doe"        # JobBot-Proposal-Jane-Doe.pdf, "Prepared for: Jane Doe"

Needs: markdown, playwright (with Chromium). Screenshots: python sales/screenshots.py.
"""
import argparse
import datetime
import html
import pathlib
import re

import markdown
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
CONTACT = "hksahni0@gmail.com"

CSS = """
@page { size: A4; margin: 20mm 19mm 20mm 19mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; font-family: Inter, -apple-system, 'Segoe UI', sans-serif; font-size: 10pt; line-height: 1.62; color: #2d3748; }
strong { color: #1a1f29; font-weight: 700; }
a { color: #1d6a3f; text-decoration: underline; text-decoration-color: rgba(29, 106, 63, .35); text-underline-offset: 2pt; }

/* cover */
.cover { height: 257mm; position: relative; break-after: page; }
.cover-in { position: absolute; left: 0; right: 0; top: 52%; }
.cover .label { font-size: 9pt; font-weight: 700; letter-spacing: .38em; color: #1d6a3f; text-transform: uppercase; }
.cover h1 { margin: 14pt 0 0; line-height: 0; }
.cover h1 img { height: 118pt; display: block; }
.cover-in { top: 44%; }
.cover .tag { font-size: 12.8pt; color: #5b6472; margin-top: 10pt; }
.cover hr { border: 0; border-top: 1px solid #e2e5ea; margin: 22pt 0 18pt; width: 76%; }
.cover .meta { font-size: 9.8pt; color: #3a414f; line-height: 2.05; }
.cover .meta b { color: #1a1f29; }

/* body */
h2 { font-size: 15pt; color: #0d2444; margin: 24pt 0 12pt; padding-bottom: 7pt; border-bottom: 1.6pt solid #1d6a3f; break-after: avoid; line-height: 1.3; }
h2:first-child { margin-top: 0; }
h3 { font-size: 10.8pt; color: #1d6a3f; margin: 16pt 0 6pt; break-after: avoid; }
p { margin: 0 0 8pt; }
ul, ol { margin: 0 0 9pt; padding-left: 17pt; }
li { margin: 0 0 4pt; padding-left: 2pt; }
.feat { display: block; font-size: 10.7pt; font-weight: 700; color: #1d6a3f; margin-top: 4pt; }
code { font-family: Menlo, Consolas, monospace; font-size: 8.8pt; color: #1a1f29; background: #eef0f3; border-radius: 3pt; padding: 1pt 4pt; }
em { color: #5b6472; }
blockquote { margin: 12pt 0; padding: 10pt 14pt; background: #ecf5ef; border-left: 3pt solid #1d6a3f; border-radius: 3pt; }
blockquote p { margin: 0; }
hr { display: none; }
.cover hr { display: block; }

.badge { display: inline-block; font-size: 7.7pt; font-weight: 700; letter-spacing: .08em; line-height: 1; padding: 4pt 7pt; border-radius: 99pt; vertical-align: 2pt; margin-left: 4pt; }
.badge.req { background: #17602f; color: #ecf5ef; }
.badge.opt { background: #f1f1f6; color: #5b6472; }
p .badge, li .badge { vertical-align: 1pt; margin: 0 2pt; }

figure { margin: 12pt 0 16pt; break-inside: avoid; }
figcaption { font-size: 9.8pt; font-weight: 700; color: #1d6a3f; margin-bottom: 8pt; }
figure img { display: block; width: 100%; border: 1px solid #d8dde3; border-radius: 8pt; box-shadow: 0 6pt 18pt rgba(13, 36, 68, .10); }
figure.shot-small img { width: 78%; margin: 0 auto; }
figure img[src$='pricing.png'] { width: 84%; margin: 0 auto; }

table { width: 100%; border-collapse: collapse; margin: 6pt 0 14pt; font-size: 9.4pt; break-inside: avoid; }
th { text-align: left; font-size: 9pt; color: #0d2444; background: #f5f7fa; padding: 7pt 8pt; border-bottom: 1.4pt solid #1d6a3f; }
td { padding: 7pt 8pt; border-bottom: 1px solid #e2e5ea; vertical-align: top; }
td:first-child { color: #1a1f29; font-weight: 600; }
.muted { color: #5b6472; }

.page-break { break-before: page; }
.footer { margin-top: 16pt; padding-top: 8pt; border-top: 1px solid #e2e5ea; font-size: 8.6pt; color: #99a1ac; display: flex; align-items: center; gap: 10pt; break-inside: avoid; }
.footer img { height: 22pt; }
.footer a { color: #99a1ac; }
"""


def badges(s):
    s = s.replace("<strong>(required)</strong>", '<span class="badge req">REQUIRED</span>')
    s = re.sub(r"everything else is optional", 'everything else is <span class="badge opt">OPTIONAL</span>', s)
    # "## 6. (Optional) Connect Gmail" -> "6. Connect Gmail OPTIONAL"
    s = re.sub(r"<h2>([^<]*?)\(Optional\) ([^<]*)</h2>", r'<h2>\1\2 <span class="badge opt">OPTIONAL</span></h2>', s)
    return s


def figures(s):
    # a bold line ending in ":" right before an image is that image's caption
    s = re.sub(r'<p><strong>([^<]+?):</strong><br />\s*<img alt="([^"]*)" src="([^"]+)" /></p>',
               lambda m: f'<figure><figcaption>{m.group(1)}.</figcaption><img alt="{m.group(2)}" src="{m.group(3)}"></figure>', s)
    s = re.sub(r'<p><img alt="([^"]*)" src="([^"]+)" /></p>', r'<figure><img alt="\1" src="\2"></figure>', s)
    return s


def body_html(md_text):
    s = markdown.markdown(md_text, extensions=["tables", "nl2br", "sane_lists"])
    s = badges(figures(s))
    s = re.sub(r"<p><strong>([^<]+)</strong><br />", r'<p><span class="feat">\1</span>', s)  # feature titles
    s = re.sub(r"\((save \d+%)\)", r'<span class="muted">(\1)</span>', s)
    return s


def page(title, cover, body, footer):
    mail = f"<a href='mailto:{CONTACT}'>{CONTACT}</a>"
    foot = html.escape(footer).replace(CONTACT, mail)
    return (f"<!doctype html><html><head><meta charset='utf-8'><title>{html.escape(title)}</title>"
            "<link rel='preconnect' href='https://fonts.googleapis.com'><link rel='preconnect' href='https://fonts.gstatic.com' crossorigin>"
            "<link href='https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap' rel='stylesheet'>"
            f"<style>{CSS}</style></head><body>{cover}{body}<div class='footer'><img src='brand/logo-full.png' alt=''>"
            f"<span>{foot}</span></div></body></html>")


def cover_html(label, name, tagline, meta):
    val = lambda v: f"<a href='mailto:{v}'>{v}</a>" if v == CONTACT else html.escape(v)
    rows = "".join(f"<div><b>{html.escape(k)}:</b> {val(v)}</div>" for k, v in meta)
    return (f"<section class='cover'><div class='cover-in'><div class='label'>{label}</div><h1><img src='brand/logo-full.png' alt='{html.escape(name)}'></h1>"
            f"<div class='tag'>{html.escape(tagline)}</div><hr><div class='meta'>{rows}</div></div></section>")


def proposal(customer, date):
    text = (HERE / "PROPOSAL.md").read_text()
    head, rest = text.split("\n---\n", 1)
    name = re.search(r"^# (.+)$", head, re.M).group(1)
    tagline = re.search(r"^### (.+)$", head, re.M).group(1)
    meta = ([("Prepared for", customer)] if customer else []) + [("Prepared by", "JobBot"), ("Contact", CONTACT), ("Date", date)]
    body = body_html(rest)
    # each big part starts a page, as in the CompanyLens proposal
    for h in ("What it does", "See it in action", "How it fits into your job search", "Full feature list", "Pricing"):
        body = body.replace(f"<h2>{h}</h2>", f"<h2 class='page-break'>{h}</h2>")
    footer = f"{name} — Proposal" + (f" prepared for {customer}" if customer else "") + f" — {CONTACT}"
    return f"{name} Proposal", cover_html("Proposal", name, tagline, meta), body, footer


def setup_guide(date):
    text = (HERE / "SETUP_GUIDE.md").read_text()
    head, rest = text.split("\n---\n", 1)
    title = re.search(r"^# (.+)$", head, re.M).group(1)
    name = title.split(" — ")[0]
    intro = re.sub(r"^# .+$", "", head, flags=re.M)
    meta = [("Contact", CONTACT), ("Date", date)]
    cover = cover_html("Setup guide", name, "Sign-in, your CV, your AI key and the jobs you want — start to finish", meta)
    return f"{name} Setup Guide", cover, body_html(intro + "\n\n" + rest), f"{name} — Setup Guide — {CONTACT}"


def render(doc, out):
    title, cover, body, footer = doc
    tmp = HERE / f".{out.stem}.html"  # beside the screenshots, so their relative paths resolve
    tmp.write_text(page(title, cover, body, footer))
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        p = b.new_page()
        p.goto(tmp.as_uri())
        p.wait_for_load_state("networkidle")
        p.evaluate("document.fonts.ready")
        p.pdf(path=str(out), format="A4", print_background=True, prefer_css_page_size=True)
        b.close()
    tmp.unlink()
    print(f"wrote {out.relative_to(HERE.parent)}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--for", dest="customer", help="the customer's name for the proposal")
    a = ap.parse_args()
    d = datetime.date.today()
    date = f"{d.day} {d:%B %Y}"
    slug = re.sub(r"[^A-Za-z0-9]+", "-", a.customer).strip("-") if a.customer else ""
    render(proposal(a.customer, date), HERE / (f"JobBot-Proposal-{slug}.pdf" if slug else "JobBot-Proposal.pdf"))
    render(setup_guide(date), HERE / "JobBot-Setup-Guide.pdf")


if __name__ == "__main__":
    main()
