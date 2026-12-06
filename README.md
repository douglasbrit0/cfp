# 2026-27 Playoff Predictor

A small fan game for the 12-team College Football Playoff. Players predict a final score for all 11 games, and the higher score in each game decides who advances in their bracket. They earn points for each correct winner, and later rounds are worth more.

| Round | Games | Points per correct winner |
|---|---|---|
| First Round | 4 | 10 |
| Quarterfinals | 4 | 20 |
| Semifinals | 2 | 40 |
| National Championship | 1 | 80 |

A perfect bracket scores **280**. **Tiebreaker:** for each finished game, add the distance between the predicted and actual winning scores and between the predicted and actual losing scores. The lowest total wins.

## Running it

Requires Node.js 22.13 or later. It uses the built-in `node:sqlite`, so there is no `npm install` and no dependencies.

```bash
ADMIN_PASSWORD=choose-something npm start
# open http://localhost:3000
```

| Env var | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `ADMIN_PASSWORD` | *(unset: admin disabled)* | Password for `/#/admin` |
| `DB_PATH` | `./data/cfp.db` | SQLite file location |

## Running the pool

1. Open `/#/admin` and enter the 12 teams by seed. Picks open once all 12 seeds are filled in. You can also add bowl names or dates as game labels.
2. Check the pick deadline. It defaults to the first kickoff, Fri Dec 18, 2026 at 8:00 PM ET.
3. Share the link. Players save their bracket with a name and PIN and can edit it until the deadline.
4. After the deadline, every bracket becomes public. Enter final scores in **Results** as games finish, and the leaderboard updates right away.

## Deploying

This is a single Node process that stores data in one SQLite file, so it needs a host with a **persistent disk**:

- **Render**: Web Service, start command `npm start`, add a Disk mounted at e.g. `/var/data`, and set `DB_PATH=/var/data/cfp.db`.
- **Railway / Fly.io**: attach a volume and point `DB_PATH` at it.

Static-only hosts like GitHub Pages and Netlify won't work, because the app needs a server to store picks.

## Project layout

```
server.js           HTTP server, JSON API, SQLite storage
public/bracket.js   Bracket structure + scoring (shared by server and browser)
public/app.js       Front end (vanilla JS, hash routes: picks, leaderboard, rules, entry/:id, admin)
public/styles.css   Styles
test/               Scoring tests (npm test)
```

To change point values or the bracket shape, edit `ROUNDS` / `GAMES` in `public/bracket.js`.

*Unofficial and not affiliated with the College Football Playoff.*
