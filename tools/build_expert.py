#!/usr/bin/env python3
"""Checks the expert questions in packs/expert and writes data/expert.json for the Money Ladder's top rungs.

Usage: python3 tools/build_expert.py [--packs packs/expert] [--out data]
Each packs/expert/<category>.json is [{"q": "...", "a": "right", "w": ["wrong", "wrong", "wrong"]}], written for this
project. Each output item is [id, question, answer, [wrong answers], 4, category]. A question that repeats one already
in the game is dropped. Also adds the expert count to data/index.json and stamps sw.js's CACHE with a hash of every
data file. tools/build_data.py runs this at the end.
"""
import argparse, glob, hashlib, json, os, re, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_data import CATS, accept, clean, norm, qid

def main():
    ap = argparse.ArgumentParser()
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ap.add_argument("--packs", default=os.path.join(root, "packs", "expert"))
    ap.add_argument("--out", default=os.path.join(root, "data"))
    a = ap.parse_args()

    known = set()
    for f in glob.glob(os.path.join(a.out, "*.json")):
        if os.path.basename(f) in ("index.json", "expert.json"): continue
        for q in json.load(open(f)): known.add(norm(q[1]))

    out, seen, dropped = [], set(), []
    for f in sorted(glob.glob(os.path.join(a.packs, "*.json"))):
        cat = os.path.splitext(os.path.basename(f))[0]
        if cat not in CATS: sys.exit(f"{f}: no category called {cat} in tools/build_data.py")
        for it in json.load(open(f)):
            q, ans, wrong = clean(it["q"]), clean(it["a"]), [clean(w) for w in it["w"]]
            if len(wrong) != 3 or not accept(q, ans, wrong):
                dropped.append(f"{cat}: rejected: {q}"); continue
            k = norm(q)
            if k in known or k in seen:
                dropped.append(f"{cat}: already in the game: {q}"); continue
            seen.add(k)
            out.append([qid(q + ans), q, ans, wrong, 4, cat])

    json.dump(out, open(os.path.join(a.out, "expert.json"), "w"), ensure_ascii=False, separators=(",", ":"))
    ip = os.path.join(a.out, "index.json")
    index = json.load(open(ip)); index["expert"] = len(out)
    json.dump(index, open(ip, "w"), indent=1)
    digest = hashlib.sha1()
    for f in sorted(glob.glob(os.path.join(a.out, "**", "*.json"), recursive=True)): digest.update(open(f, "rb").read())
    sw = os.path.join(os.path.dirname(os.path.abspath(a.out)), "sw.js")
    src = open(sw).read()
    open(sw, "w").write(re.sub(r'const CACHE = "rtt-[^"]*";', f'const CACHE = "rtt-{digest.hexdigest()[:10]}";', src))
    for d in dropped: print("  dropped", d)
    print(f"  expert    {len(out):>5} questions")
    print("  cache", digest.hexdigest()[:10])

if __name__ == "__main__":
    main()
