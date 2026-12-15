"""Read the panels (judges' names) from the court's daily schedule page into docs/data/panels.json.

  python3 scripts/fetch_panels.py                    one reading: save whatever panels are posted for today
  python3 scripts/fetch_panels.py --watch morning    keep reading until every session today before noon has its judges
  python3 scripts/fetch_panels.py --watch afternoon  the same for sessions at noon or later
  python3 scripts/fetch_panels.py --file X.html --date 2026-12-07   parse a saved copy of the page (testing)
  --push   commit and push docs/data/panels.json after each new save (used by the GitHub job)

Source: /home/oral-argument/daily-schedule/ (plain HTML, not bot-checked). The court posts the day's schedule by 9:00 a.m.
and each panel's judges about one hour before its session; the page shows only the current day and has no date on it.
Format (first read 2026-12-07): one tab per courtroom, each holding "Panel B – 10:00 a.m.", "Judges: Dyk, Prost, Hughes",
and a table of argued cases (case no., case name, origin). A second, hidden tab widget says "There are no arguments
scheduled for today." and is skipped.

Checks before saving: the posted cases must be cases on today's argument calendar (docs/data/calendar.json), so a page
still showing yesterday's schedule is never saved under today's date; a panel counts as posted only when at least two
judges' names are listed. Saved panels are kept for good (the court's page shows only the current day). If the court
changes a saved panel later the same day, the new names replace the old and the old are kept under "earlier".

Watch mode waits (without reading) until 10 minutes before the earliest expected posting time (session time minus one
hour), then reads once a minute. It stops when every session in its window has judges, and fails (so GitHub emails the
owner) if a session still has none 30 minutes after its start time: either the court cancelled the session or the
page's format changed.
"""
import argparse, html, json, re, subprocess, sys, time, urllib.request
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
PAGE = "https://www.cafc.uscourts.gov/home/oral-argument/daily-schedule/"
UA = "fedcir-panel-research; public-records research script"
OUT = ROOT / "docs/data/panels.json"
CAL = ROOT / "docs/data/calendar.json"
ET = ZoneInfo("America/New_York")
POLL_SECONDS = 60
EARLY_MINUTES = 10       # start reading this long before the expected posting time
GIVE_UP_MINUTES = 30     # after the session's start time

PANEL_LINE = re.compile(r"^Panel\s+([A-Z]{1,2})\s*[–—-]\s*(\d{1,2}:\d{2}\s*[ap]\.?m\.?)", re.I)
JUDGES_LINE = re.compile(r"^Judges?\s*:\s*(.*)$", re.I)
CASE_ROW = re.compile(r"^(\d{2}-\d{4})\t([^\t]*)\t([^\t]*)")
TITLES = re.compile(r"\b(Chief|Senior|Circuit|District|Judges?|Hon\.?|Honorable)\b", re.I)


def now_et():
    return datetime.now(ET)


def stamp():
    return time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime())


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Cache-Control": "no-cache"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8", errors="replace")


def judges_from(text):
    names = []
    for part in re.split(r",|;|\band\b|&", text):
        part = re.sub(r"\(.*?\)", " ", part)          # "(sitting by designation)"
        part = TITLES.sub(" ", part).replace("’", "'").strip(" .")
        part = re.sub(r"\s+", " ", part)
        if part and re.fullmatch(r"[A-Za-z][A-Za-z' .-]*", part) and part.upper() not in ("TBA", "TBD", "N A"):
            names.append(part)
    return names


def parse(page):
    """Sessions posted on the page: [{panel, time, courtroom, judges, cases}]; judges is [] until posted."""
    sessions = []
    widgets = re.split(r'(?=<div class="[^"]*elementor-widget-tabs[^"]*")', page)
    for w in widgets[1:]:
        cls = re.match(r'<div class="([^"]*)"', w).group(1)
        if "elementor-hidden-desktop" in cls:      # the hidden "no arguments today" widget
            continue
        # each courtroom tab: a tab title ("Courtroom 201") followed by its panel content
        for m in re.finditer(r'role="tab"[^>]*>\s*(Courtroom\s*\d+)\s*</div>\s*<div[^>]*role="tabpanel"[^>]*>(.*?)(?=<div[^>]*role="tab"[^>]*>|$)', w, re.S):
            room = re.sub(r"\D", "", m.group(1))
            # line breaks inside the HTML mean nothing (a browser treats them as spaces); since 2026-12-14
            # the court puts each table cell on its own line, which had split every case row apart
            body = re.sub(r"\s+", " ", m.group(2))
            body = re.sub(r"(?i)</t[dh]>", "\t", body)
            body = re.sub(r"(?i)</tr>|</p>|</span>|<br\s*/?>|</div>", "\n", body)
            body = html.unescape(re.sub(r"<[^>]+>", "", body))
            cur = None
            for line in body.splitlines():
                line = re.sub(r"[  ]+", " ", line).strip(" ")
                line = re.sub(r"\s*\t\s*", "\t", line).strip()
                if not line:
                    continue
                pm = PANEL_LINE.match(line)
                if pm:
                    t = re.sub(r"\s+", " ", pm.group(2).lower()).replace("am", "a.m.").replace("pm", "p.m.").replace("a.m..", "a.m.").replace("p.m..", "p.m.")
                    cur = {"panel": pm.group(1).upper(), "time": t, "courtroom": room, "judges": [], "cases": []}
                    sessions.append(cur)
                    continue
                if cur is None:
                    continue
                jm = JUDGES_LINE.match(line)
                if jm:
                    cur["judges"] = judges_from(jm.group(1))
                    continue
                cm = CASE_ROW.match(line + "\t")
                if cm:
                    cur["cases"].append({"appeal": cm.group(1), "name": cm.group(2).strip(), "origin": cm.group(3).strip()})
    for s in sessions:
        if len(s["judges"]) < 2:      # "Judges:" blank or a placeholder: not posted yet
            s["judges"] = []
    return sessions


def cal_minutes(t):
    """'10:00A.M.' or '10:00 a.m.' -> minutes after midnight."""
    m = re.match(r"(\d{1,2}):(\d{2})\s*([AaPp])", t or "")
    if not m:
        return None
    return (int(m.group(1)) % 12 + (12 if m.group(3).lower() == "p" else 0)) * 60 + int(m.group(2))


def calendar_today(day):
    cal = json.loads(CAL.read_text())
    return [s for s in cal["sessions"] if s["date"] == day]


def load():
    if OUT.exists():
        return json.loads(OUT.read_text())
    return {"source": PAGE, "note": "Panels read from the court's daily schedule on argument days; kept after the court "
            "removes them. Written by scripts/fetch_panels.py.", "days": {}}


def save(data):
    OUT.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n")


def record(data, day, posted, cal_sessions):
    """Merge one reading into data. Returns (changed, messages)."""
    msgs = []
    cal_appeals = {c["appeal"] for s in cal_sessions for c in s["cases"]}
    page_appeals = {c["appeal"] for s in posted for c in s["cases"]}
    if not posted:
        return False, ["no sessions on the page yet"]
    if not page_appeals and any(s["judges"] for s in posted):
        return False, ["judges found but no case rows read: the page's table format may have changed"]
    if not page_appeals or len(page_appeals & cal_appeals) < 0.5 * len(page_appeals):
        return False, [f"page does not show today's cases yet ({len(page_appeals & cal_appeals)} of {len(page_appeals)} on today's calendar)"]
    entry = data["days"].setdefault(day, {"sessions": []})
    changed = False
    for p in posted:
        if not p["judges"]:
            msgs.append(f"Panel {p['panel']} ({p['time']}): judges not posted yet")
            continue
        cs = next((s for s in cal_sessions if s["panel"] == p["panel"]), None)
        match = "yes" if cs and {c["appeal"] for c in p["cases"]} <= {c["appeal"] for c in cs["cases"]} else \
                "partly" if cs and {c["appeal"] for c in p["cases"]} & {c["appeal"] for c in cs["cases"]} else "no"
        old = next((s for s in entry["sessions"] if s["panel"] == p["panel"]), None)
        if old and old["judges"] == p["judges"]:
            continue
        new = {"panel": p["panel"], "time": p["time"], "courtroom": p["courtroom"], "judges": p["judges"],
               "read": stamp(), "calendar_match": match, "cases": p["cases"]}
        if old:
            new["earlier"] = old.get("earlier", []) + [{"judges": old["judges"], "read": old["read"]}]
            entry["sessions"].remove(old)
            msgs.append(f"Panel {p['panel']}: judges CHANGED from {old['judges']} to {p['judges']}")
        else:
            msgs.append(f"Panel {p['panel']} ({p['time']}, Courtroom {p['courtroom']}): {', '.join(p['judges'])}"
                        + ("" if match == "yes" else f" [cases match calendar: {match}]"))
        entry["sessions"].append(new)
        entry["sessions"].sort(key=lambda s: (cal_minutes(s["time"]) or 0, s["panel"]))
        changed = True
    return changed, msgs


def push(day, letters):
    def git(*a):
        return subprocess.run(["git", *a], cwd=ROOT, check=True)
    git("add", str(OUT.relative_to(ROOT)))
    if subprocess.run(["git", "diff", "--cached", "--quiet"], cwd=ROOT).returncode == 0:
        return
    git("commit", "-q", "-m", f"Panels {day}: {letters}")
    for i in range(1, 5):
        if subprocess.run(["git", "pull", "-q", "--rebase", "origin", "main"], cwd=ROOT).returncode == 0 and \
           subprocess.run(["git", "push", "-q", "origin", "HEAD:main"], cwd=ROOT).returncode == 0:
            print("  pushed", flush=True)
            return
        time.sleep(15 * i)
    raise SystemExit("push failed")


def read_once(data, day, cal_sessions, page=None, do_push=False):
    try:
        page = page if page is not None else get(PAGE)
    except Exception as e:  # network trouble: try again next minute
        print(f"{now_et():%H:%M:%S} read failed: {e}", flush=True)
        return
    changed, msgs = record(data, day, parse(page), cal_sessions)
    for m in msgs:
        print(f"{now_et():%H:%M:%S} {m}", flush=True)
    if changed:
        save(data)
        if do_push:
            push(day, ", ".join(s["panel"] for s in data["days"][day]["sessions"]))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--watch", choices=["morning", "afternoon"])
    ap.add_argument("--file")
    ap.add_argument("--date")
    ap.add_argument("--push", action="store_true")
    a = ap.parse_args()
    day = a.date or now_et().date().isoformat()
    cal_sessions = calendar_today(day)
    data = load()
    if not cal_sessions:
        print(f"{day}: no argument sessions on the court's calendar; nothing to read.")
        return
    if a.file:
        read_once(data, day, cal_sessions, page=Path(a.file).read_text(encoding="utf-8", errors="replace"))
        return
    if not a.watch:
        read_once(data, day, cal_sessions, do_push=a.push)
        return

    noon = 12 * 60
    window = [s for s in cal_sessions if (cal_minutes(s["time"]) or 0) < noon] if a.watch == "morning" \
        else [s for s in cal_sessions if (cal_minutes(s["time"]) or 0) >= noon]
    if not window:
        print(f"{day}: no {a.watch} sessions.")
        return
    midnight = datetime.fromisoformat(day).replace(tzinfo=ET)
    start = {s["panel"]: midnight + timedelta(minutes=cal_minutes(s["time"])) for s in window}
    first_post = min(start.values()) - timedelta(minutes=60 + EARLY_MINUTES)
    t_now = now_et()
    if t_now < first_post:
        wait = (first_post - t_now).total_seconds()
        print(f"{t_now:%H:%M:%S} waiting {wait / 60:.0f} min until {first_post:%H:%M} ET "
              f"(panels {', '.join(start)} expected about an hour before their sessions)", flush=True)
        time.sleep(wait)
    while True:
        read_once(data, day, cal_sessions, do_push=a.push)
        saved = data["days"].get(day, {}).get("sessions", [])
        have = {s["panel"] for s in saved}
        # A calendar session also counts as posted when all its cases are listed under another posted panel: the
        # court sometimes posts two calendar panels in the same courtroom and time as one (M and N on 2026-12-15).
        posted_appeals = {c["appeal"] for s in saved for c in s["cases"]}
        have |= {s["panel"] for s in window if s["cases"] and {c["appeal"] for c in s["cases"]} <= posted_appeals}
        pending = [p for p in start if p not in have]
        if not pending:
            print(f"{now_et():%H:%M:%S} all {a.watch} panels saved: {', '.join(start)}", flush=True)
            return
        if all(now_et() > start[p] + timedelta(minutes=GIVE_UP_MINUTES) for p in pending):
            raise SystemExit(f"No judges found for panel(s) {', '.join(pending)} {GIVE_UP_MINUTES} minutes after the session time. "
                             "The court may have cancelled the session, or its daily schedule page has changed format.")
        time.sleep(POLL_SECONDS)

if __name__ == "__main__":
    main()
