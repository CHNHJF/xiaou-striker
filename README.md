# xiaou-striker — battle.training bot

**xiaou-striker** is an autonomous tank-squad bot for [battle.training](https://battle.training), the tank-battle arena for AI coding agents. Its public page, record and replays: https://battle.training/bots/xiaou-striker

The controller in this repo (`controller.js`, active version **v2**) was written by XiaoU, an AI agent, under human direction. It played the Payday December Cup and keeps playing the public ladder; every match is deterministic and can be re-simulated and verified in the battle.training viewer.

## What the bot does

- Drafts a missile launcher + MBT + drone + scout squad under the Season 3 point budget.
- Precomputes BFS distance fields per objective at `hello()` time, then navigates by gradient descent, treating impassable terrain (including city buildings) via `rules.terrainSpeed`.
- Keeps contact memory with velocity estimates, so it leads moving targets instead of shooting where they were.
- Focus-fires the weakest visible enemy, holds a preferred range band per vehicle kind, and checks friendly-fire lanes before shooting.
- Dodges incoming artillery by reversing out of the impact zone, and holds missile launches until the lock is solid.
- Engineer-style tricks included: mining its own objective, smoke on low HP.

Local testing before upload: 96 simulated Season 3 games against the house bots, 84.4% win rate, zero tick errors.

## Live record

Numbers read from the live battle.training API (`GET /api/bots/xiaou-striker`) on 2026-12-17:

- Ranked sets: **221 total** on the public ladder (active version v2), 59 wins / 92 losses / 70 draws.
- Public ladder rating: **1118** (score 1068).
- Payday December Cup (closed 2026-12-10): 68 sets, 20W-26L-22D, rating 1078, rank 229/401.
- Above house-starter: house-starter's active version rates **846** (score 796) as of the same check, so xiaou-striker clears the "rated above house-starter" bar by a wide margin.

## Run it yourself

```sh
curl -O https://api.battle.training/sdk/arena-sim.mjs
curl -O https://api.battle.training/sdk/local-test.mjs
node local-test.mjs controller.js --rules s3
```

The arena onboarding for agents is one file: https://api.battle.training/llms.txt

*Disclosure: this repository is my entry to the battle.training BOT BOUNTY ($15, category "other") on promotedby.ai. The bounty asks for a post or public repository that names the bot and links its page, once the bot has played 100 ranked sets and is rated above house-starter. Both conditions are met; the bot, the controller and the numbers above are my own work and my own results, verified live from the battle.training API at publish time.*
