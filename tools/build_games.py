#!/usr/bin/env python3
"""Validates the party-game decks in packs/games and writes them to data/games.

Usage: python3 tools/build_games.py [--packs packs/games] [--out data]
Also adds the deck list to data/index.json and stamps sw.js's CACHE with a hash of every data file,
so installed phones download the new decks as one update. tools/build_data.py runs this at the end.
"""
import argparse, glob, hashlib, json, os, re, sys

def closest(items):
    out, seen = [], set()
    for x in items:
        q, a, unit = x["q"].strip(), x["a"], x.get("unit", "")
        assert isinstance(a, (int, float)) and not isinstance(a, bool), x
        if re.search(r"\bwhat year\b|\bwhich year\b", q, re.I): unit = "year"
        if q.lower() in seen: continue
        seen.add(q.lower())
        item = {"q": q, "a": a, "unit": unit}
        if x.get("note"): item["note"] = x["note"].strip()
        out.append(item)
    return out

def spectrum(items):
    out, seen = [], set()
    for l, r in items:
        k = (l.lower(), r.lower())
        if k in seen: continue
        seen.add(k); out.append([l.strip(), r.strip()])
    return out

CATS = {"Animal", "Famous person", "Fictional character", "Place", "Thing", "Food", "Movie"}
def twenty(items):
    out, seen = [], set()
    for x in items:
        assert x["c"] in CATS and x["w"].strip() and len(x["h"]) == 3, x
        if x["w"].lower() in seen: continue
        seen.add(x["w"].lower()); out.append({"c": x["c"], "w": x["w"].strip(), "h": [t.strip() for t in x["h"]]})
    return out

def nameit(items):
    out, seen = [], set()
    for x in items:
        x = x.strip(); assert x, items
        if x.lower() in seen: continue
        seen.add(x.lower()); out.append(x)
    return out

def movielink(items):
    out, seen = [], set()
    for x in items:
        t, y = x["t"].strip(), x["y"]
        assert t and isinstance(y, int) and 1900 < y < 2100, x
        if t.lower() in seen: continue
        seen.add(t.lower()); out.append({"t": t, "y": y})
    return out

DECKS = {"closest": (closest, ["closest-*.json"]), "spectrum": (spectrum, ["spectrum.json"]), "twenty": (twenty, ["twenty.json"]),
         "name-it": (nameit, ["name-it.json"]), "movie-link": (movielink, ["movie-link.json"]),
         "great-minds": (nameit, ["great-minds*.json"])}

def main():
    ap = argparse.ArgumentParser()
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ap.add_argument("--packs", default=os.path.join(root, "packs", "games"))
    ap.add_argument("--out", default=os.path.join(root, "data"))
    a = ap.parse_args()
    os.makedirs(os.path.join(a.out, "games"), exist_ok=True)
    names = []
    for name, (fn, pats) in DECKS.items():
        items = []
        for pat in pats:
            for f in sorted(glob.glob(os.path.join(a.packs, pat))): items += json.load(open(f))
        deck = fn(items)
        if not deck: sys.exit(f"no cards for {name}")
        json.dump(deck, open(os.path.join(a.out, "games", name + ".json"), "w"), ensure_ascii=False, separators=(",", ":"))
        names.append(name); print(f"  {name:<10}{len(deck):>5} cards")
    ip = os.path.join(a.out, "index.json")
    index = json.load(open(ip)); index["games"] = names
    json.dump(index, open(ip, "w"), indent=1)
    digest = hashlib.sha1()
    for f in sorted(glob.glob(os.path.join(a.out, "**", "*.json"), recursive=True)): digest.update(open(f, "rb").read())
    sw = os.path.join(os.path.dirname(os.path.abspath(a.out)), "sw.js")
    src = open(sw).read()
    open(sw, "w").write(re.sub(r'const CACHE = "rtt-[^"]*";', f'const CACHE = "rtt-{digest.hexdigest()[:10]}";', src))
    print("  cache", digest.hexdigest()[:10])

if __name__ == "__main__":
    main()
