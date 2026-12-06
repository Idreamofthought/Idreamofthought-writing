# I Dream of Thought Writing

**The creative archive and publishing website for I Dream of Thought.**

[![CI](https://github.com/Idreamofthought/Idreamofthought-writing/actions/workflows/ci.yml/badge.svg)](https://github.com/Idreamofthought/Idreamofthought-writing/actions/workflows/ci.yml)
[![Live site](https://img.shields.io/badge/live-idreamofthought.org-38556b)](https://www.idreamofthought.org/)

![Breluce and I Dream of Thought](public/images/idream-of-thought-social-card.png)

I Dream of Thought is a creative home for poetry, fiction, philosophy, dream
writing, nature, memory, and the ecology of imagination.

Breluce is now developed separately in the [Breluce-game repository](https://github.com/Idreamofthought/Breluce-game), with its own [project website](https://breluce.idreamofthought.org/). The technical notes below describe the historical combined platform and retained compatibility systems; they should not be treated as the current standalone game's release documentation.

> Source is available here for viewing and development. No open-source
> licence is published; all rights are reserved on the code, writing, art,
> audio, and Breluce lore unless a file states otherwise. See
> [License and reuse](#license-and-reuse) below.

## Breluce and the historical combined platform

> **Build a city. Discover its memory.**

Breluce is a surreal, atmospheric city-building game where a shipwreck survivor
shapes a fragile settlement beside the sea. Gather resources, build carefully,
interpret warnings, survive disasters, and uncover the lore of a world that
seems to remember what happens in it.

Breluce is not designed as a race for expansion. It is a slower, stranger form
of strategy: a place to explore, endure, and learn what a landscape asks of the
people who inhabit it.

### Explore the project

- [I Dream of Thought](https://www.idreamofthought.org/) - the writing and creative archive
- [Play Breluce](https://www.idreamofthought.org/game) - the browser edition is a one-time US$4.99 purchase
- [About Breluce](https://breluce.idreamofthought.org/) - read the premise and world overview
- [Writing archive](https://www.idreamofthought.org/writing/index.html) - poetry, fiction, philosophy, dreams, and ideas
- [Breluce lore](lore/README.md) - worldbuilding, Codex, myths, events, and narrative sources
- [Breluce documentation](docs/README.md) - systems, worldbuilding, artifacts, and developer guides

## What this repository contains

The repository contains the full Breluce server and public creative site:

- Express routes for authentication, access, saves, payments, and webhooks
- The browser game client and protected game mode
- The I Dream of Thought homepage and writing tree
- Modular resource, research, favour, disaster, warning, and Codex systems
- Canonical Breluce lore, quests, items, events, and NPC dialogue

For API contracts, see [API.md](API.md). For launch and deployment checks, see
[LAUNCH.md](LAUNCH.md) and [the Railway checklist](docs/RAILWAY-DEPLOYMENT-CHECKLIST.md).

## Features

### Dreamlike UI

- Translucent panels and blurred glass effects
- Soft glowing borders and atmospheric resource ledger
- Serif typography and floating glyph-style buttons
- Breluce wordmark and inharmonic ambient soundscape

### Pixel-Art World (24x24 Tiles)

- 24x24 terrain tiles on a 50x33 map
- Grass, forest, mountain, river, sea, sand, and resource deposits
- Camera movement by dragging and zoom controls
- Building placement with terrain validation and distinct placement sounds
- Dynamic rendering and resource update loop

### Game Systems

The game client and server currently expose these systems:

- **Resources** - wood, stone, food, and gold
- **Research** - research progress and unlocks
- **Favour** - mystical influence and twilight state
- **Disasters** - random events that challenge the settlement
- **Warnings** - prophetic messages and resource alerts
- **Codex** - lore and world knowledge

### Authentication and Payments

- Email signup and verification
- Login, logout, password reset, and account controls
- CSRF protection and rate limiting
- Stripe and PayPal checkout
- PayPal capture webhook with signature verification and duplicate protection
- Time-based access system and protected `/game` route

## Project Structure

`public/` is the live static client location mounted by Express. There is no root
`js/` client tree in the current repository.

```text
.
├── server.js, auth.js, middleware.js, email.js, resend.js
├── payments.js, products.js, database2.js
├── public/                         served frontend and game client
│   ├── *.html                      auth, payment, legal, and entry pages
│   ├── *.js                        page-specific client modules
│   ├── shared.css                  shared auth and account styles
│   ├── images/                     optimized site images
│   └── sounds/                     canonical sound assets
├── protected/                      server-routed game pages
│   ├── game.html
│   ├── codex.html
│   ├── lore.html
│   └── prologue.html
├── homepage/                       public site and writing tree
├── css/                            shared homepage and protected-page styles
├── lore/                           index for Breluce worldbuilding sources
├── routes/                         authenticated player-state APIs
├── models/                         persistence helpers
├── migrations/                     explicit SQLite migrations
├── jest.config.js                  Jest integration-test configuration
├── test/                            unit, sandbox, and integration tests
│   └── integration/                 authenticated API and webhook coverage
├── API.md, MODULES.md, UI-GUIDE.md
├── MIGRATION-PLAN.md, WORLD-DESIGN.md
└── validate-structure.js           non-destructive layout checks
```

See [lore/README.md](lore/README.md) for the Breluce content map and
[ROADMAP.md](ROADMAP.md) for planned work.

### Lore Structure

The lore index provides a stable home for the main worldbuilding strands:

```text
lore/
├── codex/
├── prologue/
├── world/
├── myths/
├── disasters/
└── fragments/
```

The current Breluce source remains in `portus/` while these categories are
expanded and connected to the public site and in-game Codex.


## Running Locally

Install dependencies:

```bash
npm install
```

Copy `.env.example` to `.env` and supply real values. Never commit `.env`.

Start the server:

```bash
npm start
```

The server runs at `http://localhost:8080`. The game is available at `http://localhost:8080/game`. Legacy `/portus/...` bookmarks redirect to the standalone Breluce site.

For local development, set `NODE_ENV=development` and use an HTTP `SITE_URL`, such as `http://localhost:8080`.

### Account Signup

Signup creates an unverified account and sends a verification email through
Resend. Production deployments must set `RESEND_API_KEY` and `EMAIL_FROM`,
using a sender address from a verified Resend domain. If delivery fails, the
new account is removed so the user can retry after email delivery is restored.

## Testing

Run the default Node test suite:

```bash
npm test
```

Run the authenticated API and webhook integration suite with Jest:

```bash
npm run test:integration
```

The launch sandbox test is opt-in because it exercises the deployed-style
launch flow:

```bash
npm run test:launch-sandbox
```

Run the non-destructive repository structure check:

```bash
npm run validate:structure
```

## Deployment

The writing archive and account service are deployed on Railway. The standalone Breluce game has its own site at `https://breluce.idreamofthought.org/`. The server exposes:

```text
/                    I Dream of Thought homepage
/game                paid browser game
/writing/            writing catalogue
/health-and-screen-use wellbeing notice
```

Railway checks the `/health` endpoint and runs one replica in the configured
`us-east4-eqdc4a` region. Deployment settings are stored in `railway.json`.

Before testing signup on Railway, confirm `RESEND_API_KEY` and `EMAIL_FROM`
are present in the service variables and that the `EMAIL_FROM` domain is
verified in Resend. See the [Railway deployment checklist](docs/RAILWAY-DEPLOYMENT-CHECKLIST.md)
for the complete release checks.

The public browser game is served at `/game`; legacy bookmarks are redirected to the branded route.

## PayPal Webhook

Create a webhook in the PayPal Developer Dashboard for the same app credentials used by the server. Set the URL to:

```text
https://www.idreamofthought.org/api/webhooks/paypal
```

Subscribe to `PAYMENT.CAPTURE.COMPLETED`, then copy the webhook ID into `PAYPAL_WEBHOOK_ID` in the deployment environment. The endpoint verifies PayPal's transmission signature, credits only matching pending orders, and safely ignores duplicate delivery events. For local testing, expose the server through an HTTPS tunnel and use that tunnel URL instead of `localhost`.

## Gameplay Overview

### Start

Enter a drifting dream-realm and begin shaping a settlement tile by tile.

### Build

Each building has placement rules, resource costs, and effects on the world. Invalid placements are rejected with gentle feedback. Successful construction plays a building-specific sound.

### Grow

Resources update continuously and appear in the floating ledger: wood, stone, food, and gold.

### Discover

The Codex reveals lore, research unlocks new abilities, warnings whisper prophetic hints, disasters challenge the settlement, and Favour influences mystical outcomes.

## Dreamlike UI Philosophy

The UI is soft, surreal, floating, translucent, quiet, and contemplative. It draws on mist, moonlight, blurred glass, drifting memories, and lucid dreams while the canvas remains pixel art.

## Before Production

1. Configure `JWT_SECRET`, Resend, Stripe, and PayPal credentials.
2. Register both payment webhooks.
3. Confirm final pricing, currency, and legal wording.
4. Replace draft legal and contact text.
5. Test signup, verification, login, purchase, game access, save/load, and expiry.
6. Confirm the PayPal webhook remains subscribed to `PAYMENT.CAPTURE.COMPLETED` and that `PAYPAL_WEBHOOK_ID` matches the current dashboard webhook.

## Daydream Housekeeping Robot

This repository includes **Daydream**, a small GitHub-native housekeeping robot
built from configuration and workflows in `.github/`:

- `housekeeping.yml` syncs housekeeping labels, runs stale issue and pull-request
  handling each day, and runs a weekly repository structure audit with the
  existing `npm run validate:structure` script.
- `issue-triage.yml` keeps a `needs-triage` label on issues that do not yet have
  one of the main classification labels.
- `ISSUE_TEMPLATE/*.yml` auto-apply the default GitHub labels for bug reports,
  feature requests, and questions.
- `stale.yml` and `housekeeping.json` hold the main knobs for adjusting timing,
  synced labels, and triage behavior.

The defaults are intentionally conservative: blank issues remain allowed, stale
conversations get a warning before closing, draft pull requests are exempt, and
milestoned work is never auto-closed.

## Structure Validation

Run the non-destructive consistency check with:

```bash
npm run validate:structure
```

It checks required directories and reports any legacy paths that need review.

## Security

Please do not report security vulnerabilities in public issues. See
[SECURITY.md](SECURITY.md) for the responsible disclosure process.

## License and reuse

This repository does not currently publish an open-source license. Unless a
file says otherwise, code, writing, artwork, audio, and Breluce worldbuilding
remain copyright of their respective creators. Contact the project owner before
reusing or redistributing any material.
