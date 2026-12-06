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

Requires Node.js 20 or later and a Postgres database. The live site uses Retool Database, which is Postgres, and the CFP Pool Admin dashboard in Retool reads the same tables. The tables (`cfp_settings`, `cfp_entries`) are created automatically on first request.

```bash
npm install
DATABASE_URL=postgres://localhost/cfp ADMIN_PASSWORD=choose-something npm start
# open http://localhost:3000
```

| Env var | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | *(required)* | Postgres connection string |
| `ADMIN_PASSWORD` | *(unset: admin disabled)* | Password for `/#/admin` |
| `PORT` | `3000` | HTTP port (local server only) |

## Testing

`npm test` runs the scoring tests. The API tests also run when `TEST_DATABASE_URL` is set. They wipe the pool tables in that database, so use a throwaway one:

```bash
createdb cfp_test
TEST_DATABASE_URL=postgres://localhost/cfp_test npm test
dropdb cfp_test
```

## Running the pool

1. Open `/#/admin` and enter the 12 teams by seed. Picks open once all 12 seeds are filled in. You can also add bowl names or dates as game labels.
2. Check the pick deadline. It defaults to the first kickoff, Fri Dec 18, 2026 at 8:00 PM ET.
3. Share the link. Players save their bracket with a name and PIN and can edit it until the deadline.
4. After the deadline, every bracket becomes public. Enter final scores in **Results** (here or in the Retool dashboard) as games finish, and the leaderboard updates right away.

## Deploying to Vercel (free)

1. In Vercel, choose **Add New → Project** and import this GitHub repo. Leave the framework preset as **Other**. `vercel.json` already sets everything else.
2. Under **Environment Variables**, add:
   - `DATABASE_URL`: the external connection string from Retool Database (open **Database** in Retool and look in its settings for the connection string).
   - `ADMIN_PASSWORD`: a password for the site's admin page.
3. Click **Deploy**. Vercel serves `public/` as static files and runs `api/index.js` as a function for every `/api/*` request.

Every push to `main` redeploys automatically.

## Project layout

```
app.js              Request handler: JSON API, Postgres storage, static files
server.js           Local HTTP server (npm start)
api/index.js        Vercel function; vercel.json rewrites /api/* to it
public/bracket.js   Bracket structure + scoring (shared by server and browser)
public/app.js       Front end (vanilla JS, hash routes: picks, leaderboard, rules, entry/:id, admin)
public/styles.css   Styles
test/               Scoring and API tests (npm test)
```

To change point values or the bracket shape, edit `ROUNDS` / `GAMES` in `public/bracket.js`, and the copies in the Retool dashboard (`frontend/lib/bracket.ts` and `backend/shared/bracket.ts`).

*Unofficial and not affiliated with the College Football Playoff.*
