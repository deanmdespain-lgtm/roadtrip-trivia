# Road Trip Trivia

Offline pass-and-play trivia and party games for long drives. Tens of thousands of questions, no account, no ads, no signal needed.

## Install on your phone

1. Open the game's link once while you have a connection.
2. **iPhone:** in Safari tap Share → **Add to Home Screen**. **Android:** in Chrome tap ⋮ → **Install app**.
3. Open it from the home screen. When Settings says "Saved for offline play", it works in airplane mode.

Play from the home-screen icon. On iPhone that also keeps your question history and stats from being cleared.

## How it plays

- **Head to head:** take turns. Miss one, and the next player can steal it for half points.
- **Category draft:** your opponent picks your category from three.
- **3 strikes:** a team game. Take turns answering; three misses between you ends the run. Your best team streak is saved.
- **Mile marker marathon:** an endless game you can pause and pick up later.
- **Reading:** the phone reads questions aloud (so the driver never has to look), or a player reads them.
- **Answers:** tap from multiple choice, or play open answer: say it, reveal, and mark who got it.
- **Memory:** the game remembers every question you've seen and serves unplayed ones first. A category starts over once you've seen all of it. You can reset this in Settings.
- Timer, difficulty filter, true or false toggle, steals toggle, light and dark themes, and keep-screen-awake.

Points: easy 100, medium 200, hard 300. A steal is worth half.

## More games

- **Money Ladder:** 15 multiple-choice questions, getting harder, from $100 to $1,000,000, with safe levels at $1,000 and $32,000. The top three rungs ($250K, $500K and $1M) come from a set of expert questions written for this game. Lifelines: 50:50, Ask the car, Swap. Walk away any time. Each player gets a climb.
- **The Banker:** 26 cases from 1¢ to $1,000,000. Keep one, open the rest a few at a time, and take the banker's offer or keep going. Each player plays a game; biggest take-home wins.
- **Closest Wins:** a question with a number for an answer. Closest guess scores, and within 5% is a 2-point bullseye.
- **Spectrum:** a team game. The clue giver secretly sees a spot on a scale like Underrated ↔ Overrated and names something that sits there; the guesser places the needle.
- **20 Questions:** one player gets a secret (animal, person, character, place, thing, food or movie) and the others get 20 yes-or-no questions, with hints if stuck.
- **Great Minds:** a table game with paper and pens. The phone asks a question with no right answer, like "Name a breakfast food". Everyone writes an answer secretly, then flips their paper together, and everyone who wrote the most common answer scores. Play first to 5, 10 or 15. A tie for most common scores nothing. With three or more players, the one person nobody matched takes the black sheep 🐑, and whoever holds it at the end can't win.
- **Name It:** the phone gives a category, like pizza toppings or rock bands. Go around the car naming one thing each, on a beat. Stall or repeat and you're out; last one left wins.
- **Movie Link:** the phone names a starting movie. Players alternate an actor in it, then another movie with that actor, and so on, with no repeats. Freeze or break the chain and you're out.

Name It and Movie Link only give the opening prompt; you play the round out loud.

These are original games in familiar formats and aren't affiliated with any TV show.

## Project layout

```
index.html, style.css, app.js   the game (plain JS, no build step)
sw.js                           service worker that stores everything for offline use
data/                           question packs, one JSON file per category
data/games/                     decks for Closest Wins, Great Minds, Spectrum, 20 Questions, Name It and Movie Link
packs/                          original themed packs written for this project
packs/games/                    source decks for the party games
packs/expert/                   expert questions for the Money Ladder's top three rungs, one file per category
sources/open.json               the questions kept from Open Trivia DB and OpenTriviaQA, already cleaned, so no downloads are needed
tools/build_data.py             builds data/ from sources/open.json and packs/
tools/build_games.py            checks the party-game decks and writes data/games/ (build_data.py runs it too)
tools/build_expert.py           checks the expert questions and writes data/expert.json (build_data.py runs it too)
```

Each question in `data/<category>.json` is `[id, question, answer, [wrong answers], difficulty]`.

To rebuild the data after changing anything in `packs/`:

```bash
python3 tools/build_data.py
```

It needs no downloads: it uses `sources/open.json`, and it stops rather than build without it. To start over from fresh copies of
the two open sources instead (this also rewrites `sources/open.json`):

```bash
python3 tools/build_data.py --otqa path/to/OpenTriviaQA/categories --opentdb opentdb.json
```

After changing only `packs/expert/`, `python3 tools/build_expert.py` is enough: it drops any question the game already has and leaves the other data alone.

The build also stamps `CACHE` in `sw.js` with a hash of the data, so installed phones download new packs on their next launch with a connection.

## Add your own questions

Drop a JSON file in `packs/` whose name matches a category id in `tools/build_data.py` (or add a new category there), using
`[{"q": "...", "a": "right answer", "w": ["wrong", "wrong", "wrong"], "d": 1}]`, then rebuild.

## Credits and license

Questions come from:

- [Open Trivia DB](https://opentdb.com), CC BY-SA 4.0
- [OpenTriviaQA](https://github.com/uberspot/OpenTriviaQA), CC BY-SA 4.0
- Original party-game decks in `packs/games/`, original expert questions in `packs/expert/`, and original themed packs in `packs/` (Star Wars, Marvel, Harry Potter, Disney and Pixar, other fandoms, pop culture, USA road trip, Mountain West), written for this project

Questions were cleaned up and filtered, with duplicates removed. The question data is shared under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The code is MIT licensed (see `LICENSE`).

This is a fan-made quiz. It isn't affiliated with or endorsed by Lucasfilm, Disney, Marvel, Warner Bros., or any other
rights holder. Franchise names identify the topic of a question set.
