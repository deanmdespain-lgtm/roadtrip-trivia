#!/usr/bin/env python3
"""Build the game's question files from open sources and the themed packs.

Usage: python3 tools/build_data.py                  (uses sources/open.json and packs/)
       python3 tools/build_data.py --otqa DIR --opentdb FILE   (rebuild from fresh downloads; also rewrites sources/open.json)

Sources
  OpenTriviaQA  https://github.com/uberspot/OpenTriviaQA   CC BY-SA 4.0
  Open Trivia DB https://opentdb.com                        CC BY-SA 4.0
  sources/open.json  the questions this build kept from those two, cleaned and deduplicated, so the game
                     can be rebuilt without downloading them again
  packs/*.json  written for this project                    CC BY-SA 4.0

Each output file data/<cat>.json is a list of [id, question, answer, [wrong...], difficulty].
"""
import sys, argparse, glob, hashlib, html, json, os, random, re

# app category id -> (display name, group, icon)
CATS = {
    "star-wars":     ("Star Wars", "Fandoms", "🌌"),
    "marvel":        ("Marvel", "Fandoms", "🛡️"),
    "harry-potter":  ("Harry Potter", "Fandoms", "🪄"),
    "disney-pixar":  ("Disney and Pixar", "Fandoms", "🏰"),
    "fandoms":       ("More fandoms", "Fandoms", "🗡️"),
    "pop-culture":   ("Pop culture", "Entertainment", "✨"),
    "movies":        ("Movies", "Entertainment", "🎬"),
    "tv":            ("TV", "Entertainment", "📺"),
    "music":         ("Music", "Entertainment", "🎵"),
    "celebrities":   ("Famous people", "Entertainment", "⭐"),
    "games":         ("Games and comics", "Entertainment", "🎮"),
    "usa-road-trip": ("USA road trip", "Places", "🛣️"),
    "mountain-west": ("Mountain West", "Places", "🏔️"),
    "geography":     ("Geography", "Places", "🌎"),
    "world":         ("World", "Places", "🗺️"),
    "history":       ("History", "Knowledge", "🏛️"),
    "science":       ("Science and tech", "Knowledge", "🔬"),
    "animals":       ("Animals and nature", "Knowledge", "🐾"),
    "books":         ("Books", "Knowledge", "📚"),
    "humanities":    ("Art, faith and myth", "Knowledge", "🎨"),
    "general":       ("General knowledge", "Knowledge", "💡"),
    "sports":        ("Sports", "Fun", "🏈"),
    "hobbies":       ("Hobbies and cars", "Fun", "🚗"),
    "brain-teasers": ("Brain teasers and kids", "Fun", "🧩"),
    "mixed":         ("Mixed bag", "Fun", "🔀"),
}

OTQA_MAP = {
    "animals": "animals", "brain-teasers": "brain-teasers", "celebrities": "celebrities",
    "entertainment": "brain-teasers", "for-kids": "brain-teasers", "general": "general",
    "geography": "geography", "history": "history", "hobbies": "hobbies",
    "humanities": "humanities", "literature": "books", "movies": "movies", "music": "music",
    "newest": "mixed", "people": "celebrities", "rated": "mixed",
    "religion-faith": "humanities", "science-technology": "science", "sports": "sports",
    "television": "tv", "video-games": "games", "world": "world",
}

OPENTDB_MAP = {
    "General Knowledge": "general", "Entertainment: Books": "books", "Entertainment: Film": "movies",
    "Entertainment: Music": "music", "Entertainment: Musicals & Theatres": "music",
    "Entertainment: Television": "tv", "Entertainment: Video Games": "games",
    "Entertainment: Board Games": "games", "Science & Nature": "science",
    "Science: Computers": "science", "Science: Mathematics": "science", "Mythology": "humanities",
    "Sports": "sports", "Geography": "geography", "History": "history", "Politics": "history",
    "Art": "humanities", "Celebrities": "celebrities", "Animals": "animals", "Vehicles": "hobbies",
    "Entertainment: Comics": "games", "Science: Gadgets": "science",
    "Entertainment: Japanese Anime & Manga": "games", "Entertainment: Cartoon & Animations": "tv",
}

CONTRACTIONS = ["cant", "dont", "wont", "isnt", "wasnt", "didnt", "doesnt", "couldnt", "wouldnt",
                "shouldnt", "arent", "werent", "hasnt", "havent", "hadnt", "youre", "youve", "youll",
                "theyre", "theyve", "ive", "shes", "thats", "whats", "whos", "wheres", "theres", "aint"]
CONTRACTION_RE = re.compile(r"\b(" + "|".join(CONTRACTIONS) + r")\b", re.I)

def fix_contraction(m):
    w = m.group(0)
    low = w.lower()
    fixed = low[:-1] + "'" + low[-1] if low.endswith("t") else (
        low[:-2] + "'" + low[-2:] if low.endswith(("re", "ve", "ll")) else low[:-1] + "'" + low[-1])
    if low == "ive": fixed = "I've"
    if low == "aint": fixed = "ain't"
    return fixed[0].upper() + fixed[1:] if w[0].isupper() else fixed

# questions that need a picture, sound, or are tied to a moment in time
BAD = re.compile(r"audio clip|sound clip|this clip|pictured|picture (above|below|shown)|this picture|"
                 r"this image|the image|shown (above|below|here)|this photo|\bvideo above\b|"
                 r"highest-grossing films|as of (this|now|today)|currently|this year|last year|"
                 r"this season|this quiz|previous question|next question|in this quiz", re.I)

def clean(s):
    s = html.unescape(s or "").replace("\n", " ").replace("\r", " ")
    s = re.sub(r"\s+", " ", s).strip()
    s = CONTRACTION_RE.sub(fix_contraction, s)
    return s

def norm(s):
    return re.sub(r"[^a-z0-9]", "", s.lower())

def qid(q):
    return hashlib.sha1(norm(q).encode()).hexdigest()[:8]

def accept(q, a, wrong):
    if not q or not a or len(q) > 320 or len(q) < 12: return False
    if BAD.search(q): return False
    if any(len(x) > 120 for x in [a] + wrong): return False
    opts = [norm(a)] + [norm(w) for w in wrong]
    if "" in opts or len(set(opts)) != len(opts): return False
    if "all of these" in a.lower() or "none of these" in a.lower(): pass
    return True

def parse_otqa(path):
    text = open(path, encoding="utf-8", errors="replace").read()
    for block in re.split(r"\n(?=#Q )", "\n" + text):
        block = block.strip()
        if not block.startswith("#Q"): continue
        lines = block.split("\n")
        q_lines, ans, opts = [], None, []
        for ln in lines:
            if ln.startswith("#Q"): q_lines.append(ln[2:].strip())
            elif ln.startswith("^"): ans = ln[1:].strip()
            elif re.match(r"^[A-Z] ", ln): opts.append(ln[2:].strip())
            elif ans is None: q_lines.append(ln.strip())
        if ans is None or len(opts) not in (2, 4): continue
        yield " ".join(q_lines), ans, opts

def main():
    ap = argparse.ArgumentParser()
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ap.add_argument("--otqa"); ap.add_argument("--opentdb")
    ap.add_argument("--packs", default=os.path.join(root, "packs")); ap.add_argument("--out", default=os.path.join(root, "data"))
    ap.add_argument("--open", default=os.path.join(root, "sources", "open.json"), help="saved open-source questions")
    a = ap.parse_args()
    fresh = bool(a.otqa or a.opentdb)
    if fresh and not (a.otqa and a.opentdb and os.path.isdir(a.otqa) and os.path.exists(a.opentdb)):
        sys.exit("Give both --otqa (a folder) and --opentdb (a file), or neither to use " + a.open)
    if not fresh and not os.path.exists(a.open):
        sys.exit(f"No {a.open}. Without it this build would leave out every open-source question, so it stops here.")
    buckets = {c: [] for c in CATS}
    seen = set()
    stats = {"otqa": 0, "opentdb": 0, "saved": 0, "packs": 0, "rejected": 0, "dupes": 0}
    opened = {c: [] for c in CATS}   # the open-source questions kept, in build order, for sources/open.json

    def add(cat, q, ans, wrong, d, src):
        q, ans = clean(q), clean(ans)
        wrong = [clean(w) for w in wrong]
        if not accept(q, ans, wrong):
            stats["rejected"] += 1; return
        k = norm(q) + "|" + norm(ans)
        if k in seen:
            stats["dupes"] += 1; return
        seen.add(k)
        if len(wrong) == 1 and {ans.lower(), wrong[0].lower()} == {"true", "false"}:
            ans, wrong = ans.capitalize(), [wrong[0].capitalize()]
        item = [qid(q + ans), q, ans, wrong, d]
        buckets[cat].append(item)
        if src != "packs": opened[cat].append(item)
        stats[src] += 1

    # themed packs first, so they win any duplicate
    if a.packs:
        for f in sorted(glob.glob(os.path.join(a.packs, "*.json"))):
            cat = os.path.splitext(os.path.basename(f))[0]
            if cat not in CATS: continue
            for it in json.load(open(f)):
                add(cat, it["q"], it["a"], it["w"], int(it.get("d", 2)), "packs")
    if not fresh:
        # already cleaned when they were saved: only drop any that a pack now repeats
        for cat, items in json.load(open(a.open)).items():
            for item in items:
                k = norm(item[1]) + "|" + norm(item[2])
                if k in seen: stats["dupes"] += 1; continue
                seen.add(k); buckets[cat].append(item); stats["saved"] += 1
    if fresh:
        dmap = {"easy": 1, "medium": 2, "hard": 3}
        for it in json.load(open(a.opentdb)):
            cat = OPENTDB_MAP.get(it["category"])
            if not cat: continue
            add(cat, it["question"], it["correct_answer"], it["incorrect_answers"], dmap.get(it["difficulty"], 2), "opentdb")
    if fresh:
        for f in sorted(glob.glob(os.path.join(a.otqa, "*.txt"))):
            src = os.path.splitext(os.path.basename(f))[0]
            cat = OTQA_MAP.get(src)
            if not cat: continue
            for q, ans, opts in parse_otqa(f):
                wrong = [o for o in opts if o != ans]
                if len(wrong) != len(opts) - 1: continue
                add(cat, q, ans, wrong, 2, "otqa")

    if fresh:
        os.makedirs(os.path.dirname(a.open), exist_ok=True)
        json.dump({c: v for c, v in opened.items() if v}, open(a.open, "w"), ensure_ascii=False, separators=(",", ":"))
    os.makedirs(a.out, exist_ok=True)
    for f in glob.glob(os.path.join(a.out, "*.json")): os.remove(f)
    index = []
    rnd = random.Random(7)
    for cat, items in buckets.items():
        if not items: continue
        rnd.shuffle(items)
        json.dump(items, open(os.path.join(a.out, cat + ".json"), "w"), ensure_ascii=False, separators=(",", ":"))
        name, group, icon = CATS[cat]
        index.append({"id": cat, "name": name, "group": group, "icon": icon, "count": len(items)})
    total = sum(c["count"] for c in index)
    json.dump({"total": total, "categories": index}, open(os.path.join(a.out, "index.json"), "w"), indent=1)
    # stamp the service worker cache name with a hash of the data so installed phones pick up new questions
    digest = hashlib.sha1()
    for f in sorted(glob.glob(os.path.join(a.out, "*.json"))): digest.update(open(f, "rb").read())
    sw = os.path.join(os.path.dirname(os.path.abspath(a.out)), "sw.js")
    if os.path.exists(sw):
        src = open(sw).read()
        src = re.sub(r'const CACHE = "rtt-[^"]*";', f'const CACHE = "rtt-{digest.hexdigest()[:10]}";', src)
        open(sw, "w").write(src)
    print(json.dumps(stats), "total", total)
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import build_games; sys.argv = [sys.argv[0], "--out", a.out]; build_games.main()
    import build_expert; sys.argv = [sys.argv[0], "--out", a.out]; build_expert.main()
    for c in index: print(f'  {c["name"]:<26}{c["count"]:>6}')

if __name__ == "__main__":
    main()
