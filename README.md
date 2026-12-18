# Road Trip Trivia

Offline pass-and-play trivia for long drives. Tens of thousands of questions, no account, no ads, no signal needed.

## Install on your phone

1. Open the game's link once while you have a connection.
2. **iPhone:** in Safari tap Share → **Add to Home Screen**. **Android:** in Chrome tap ⋮ → **Install app**.
3. Open it from the home screen. When Settings says "Saved for offline play", it works in airplane mode.

Play from the home-screen icon. On iPhone that also keeps your question history and stats from being cleared.

## How it plays

- **Head to head:** take turns. Miss one, and the next player can steal it for half points.
- **Category draft:** your opponent picks your category from three.
- **Mile marker marathon:** an endless game you can pause and pick up later.
- **Reading:** the phone reads questions aloud (so the driver never has to look), or a player reads them.
- **Answers:** tap from multiple choice, or play open answer: say it, reveal, and mark who got it.
- **Memory:** the game remembers every question you've seen and serves unplayed ones first. A category starts over once you've seen all of it. You can reset this in Settings.
- Timer, difficulty filter, true or false toggle, steals toggle, light and dark themes, and keep-screen-awake.

Points: easy 100, medium 200, hard 300. A steal is worth half.

## Project layout

```
index.html, style.css, app.js   the game (plain JS, no build step)
sw.js                           service worker that stores everything for offline use
data/                           question packs, one JSON file per category
packs/                          original themed packs written for this project
tools/build_data.py             builds data/ from the sources
```

Each question in `data/<category>.json` is `[id, question, answer, [wrong answers], difficulty]`.

To rebuild the data:

```bash
python3 tools/build_data.py --otqa path/to/OpenTriviaQA/categories --opentdb opentdb.json --packs packs --out data
```

The build also stamps `CACHE` in `sw.js` with a hash of the data, so installed phones download new packs on their next launch with a connection.

## Add your own questions

Drop a JSON file in `packs/` whose name matches a category id in `tools/build_data.py` (or add a new category there), using
`[{"q": "...", "a": "right answer", "w": ["wrong", "wrong", "wrong"], "d": 1}]`, then rebuild.

## Credits and license

Questions come from:

- [Open Trivia DB](https://opentdb.com), CC BY-SA 4.0
- [OpenTriviaQA](https://github.com/uberspot/OpenTriviaQA), CC BY-SA 4.0
- Original themed packs in `packs/` (Star Wars, Marvel, Harry Potter, Disney and Pixar, other fandoms, pop culture, USA road trip, Mountain West), written for this project

Questions were cleaned up and filtered, with duplicates removed. The question data is shared under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The code is MIT licensed (see `LICENSE`).

This is a fan-made quiz. It isn't affiliated with or endorsed by Lucasfilm, Disney, Marvel, Warner Bros., or any other
rights holder. Franchise names identify the topic of a question set.
