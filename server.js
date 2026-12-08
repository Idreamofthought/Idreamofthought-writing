import { createArticleDraft } from "./publishing-studio.js";
import "dotenv/config";
import { loadShootItems, renderShoots } from "./new-shoots.js";
import express from "express";
import path from "path";
import fs from "fs";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
import { fileURLToPath } from "url";
import crypto from "crypto";

import { db, cleanupExpired } from "./database2.js";
import {
  ACTIVITY_DISCOVERY_CHANCES,
  ARCHAEOLOGICAL_FINDS,
  ARTIFACTS,
  FOUNDATION_CODEX_ENTRIES,
  RARITY_WEIGHTS
} from "./data/discovery_catalog.js";

import {
  normalizeEmail,
  validCredentials,
  validPassword,
  PASSWORD_REQUIREMENTS,
  getJwtSecret,
  hashToken,
  issueAuthCookie,
  authenticateRequest,
  revokeSession,
  revokeAllSessions,
  hashPassword,
  verifyPassword
} from "./auth.js";

import {
  issueCsrfCookie,
  requireCsrf,
  requireVerified,
  requirePaid,
  hasFreeAccess,
  playAccess,
  authLimiter,
  loginLimiter,
  passwordResetLimiter,
  checkoutLimiter,
  webhookLimiter,
  generalApiLimiter
} from "./middleware.js";

import {
  recordAuditEvent,
  recordFailedLogin,
  clearFailedLogins,
  isLoginLocked,
  requireAdmin
} from "./security.js";

import { PRODUCTS, hasGamePurchase } from "./products.js";
import {
  sendVerificationEmail,
  sendPasswordResetEmail
} from "./email.js";

import {
  createPayPalOrder,
  capturePayPalOrder,
  createStripeCheckout,
  confirmStripeCheckout,
  cancelCheckout,
  handleStripeWebhook,
  verifyPayPalWebhookSignature,
  handlePayPalWebhookEvent
} from "./payments.js";
import { validateSave, migrateSave } from "./save-validation.js";
import { ROUTES } from "./routes-config.js";
import { renderWritingArchive } from "./writing-archive.js";
import { TREE_LEAVES, TREE_BRANCHES, TREE_CROSS_BRANCHES } from "./tree-leaf-catalog.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const app = express();
const PORT = Number(process.env.PORT || 8080);
const SITE_URL = process.env.SITE_URL || "https://www.idreamofthought.org";
const MAX_SAVE_BYTES = 512 * 1024;

export function startServer(port = PORT) {
  if (app.locals.server) return app.locals.server;
  getJwtSecret();
  app.locals.server = app.listen(port, () => {
    console.log("Server running on port", port);
  });
  // periodic cleanup (5 minutes)
  cleanupExpired();
  app.locals.cleanupExpiredTimer = setInterval(cleanupExpired, 5 * 60 * 1000);
  app.locals.cleanupExpiredTimer.unref();
  return app.locals.server;
}

export function closeServer() {
  if (!app.locals.server) return;
  const server = app.locals.server;
  app.locals.server = undefined;
  if (app.locals.cleanupExpiredTimer) {
    clearInterval(app.locals.cleanupExpiredTimer);
    app.locals.cleanupExpiredTimer = undefined;
  }
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}; shutting down gracefully`);

  const timeout = setTimeout(() => process.exit(1), 10_000);
  try {
    await (closeServer() || Promise.resolve());
    if (typeof db.close === "function") {
      await db.close();
    }
    clearTimeout(timeout);
    process.exit(0);
  } catch (error) {
    console.error("Graceful shutdown failed", error);
    clearTimeout(timeout);
    process.exit(1);
  }
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

function randomItem(items) {
  return items[Math.floor(Math.random() * items.length)];
}

function rollRarity() {
  let roll = Math.random() * 100;
  for (const rarity of RARITY_WEIGHTS) {
    roll -= rarity.weight;
    if (roll < 0) return rarity.id;
  }
  return RARITY_WEIGHTS[0].id;
}

const CODEX_ENTRY_IDS = new Set([
  ...ARTIFACTS.map((item) => item.codexEntry),
  ...ARCHAEOLOGICAL_FINDS.map((item) => item.codexEntry),
  ...FOUNDATION_CODEX_ENTRIES
]);

function readCodexEntry(entryId) {
  if (!CODEX_ENTRY_IDS.has(entryId) || !/^[a-z0-9_\/-]+$/.test(entryId)) return null;
  const filePath = path.join(__dirname, "portus", "codex", `${entryId}.md`);
  try {
    const content = fs.readFileSync(filePath, "utf8");
    const heading = content.match(/^#\s+(.+)$/m);
    return { entryId, title: heading?.[1]?.trim() || entryId, content };
  } catch (error) {
    if (error.code !== "ENOENT") console.error("codex entry read failed", error);
    return { entryId, title: entryId, content: null };
  }
}

// ============================================================
// SECURITY
// ============================================================

app.set("trust proxy", 1);

const CANONICAL_HOST = new URL(SITE_URL).hostname.toLowerCase();
app.use((req, res, next) => {
  if (process.env.NODE_ENV !== "production") return next();
  const host = req.hostname.toLowerCase();
  if (host === CANONICAL_HOST || host === "localhost" || host === "127.0.0.1" || host.endsWith(".railway.internal")) return next();
  return res.redirect(308, new URL(req.originalUrl, SITE_URL).toString());
});

app.use(helmet({ contentSecurityPolicy: false }));

const cspHeaderName = process.env.CSP_REPORT_ONLY === "1"
  ? "Content-Security-Policy-Report-Only"
  : "Content-Security-Policy";

app.use((req, res, next) => {
  res.setHeader(
    cspHeaderName,
    [
      "default-src 'self'",
      `connect-src 'self' ${SITE_URL} https://plausible.io`,
      "img-src 'self' data: https://idreamofthought.wordpress.com",
      "script-src 'self' https://plausible.io",
      "style-src 'self' 'unsafe-inline'",
      "form-action 'self' https://buttondown.com",
      "object-src 'none'",
      "frame-ancestors 'none'"
    ].join("; ")
  );
  next();
});

const allowedOrigin = SITE_URL || "http://localhost:8080";
app.use(cookieParser());
app.use(cors({ origin: allowedOrigin, credentials: true }));

// ============================================================
// STRIPE WEBHOOK (raw body)
// ============================================================

app.post(
  "/api/webhooks/stripe",
  webhookLimiter,
  express.raw({ type: "application/json" }),
  async (req, res) => {
    try {
      const result = await handleStripeWebhook(
        req.body,
        req.get("stripe-signature")
      );
      res.json({ ok: true, ...result });
    } catch (err) {
      console.error("stripe webhook error", err);
      res.status(400).json({ error: "invalid webhook" });
    }
  }
);

// JSON body (for normal APIs & PayPal)
app.use(express.json({ limit: "1mb", verify: (req, _res, buffer) => {
  if (req.path === "/api/webhooks/paypal") req.rawPayPalBody = buffer.toString("utf8");
} }));

app.get("/api/publishing-studio", generalApiLimiter, authenticateRequest, requireAdmin, (_req,res)=>{issueCsrfCookie(res);res.set("Cache-Control","no-store");res.json({branches:[...new Set(TREE_LEAVES.map(x=>x.branch))],articles:TREE_LEAVES.map(x=>({title:x.title,slug:x.slug,url:treeLeafUrl(x)}))});});
app.post("/api/publishing-studio", generalApiLimiter, authenticateRequest, requireAdmin, requireCsrf, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    res.status(201).json(await createArticleDraft(req.body, [...new Set(TREE_LEAVES.map(x => x.branch))]));
  } catch (error) {
    res.status(400).json({ error: error.message, draftBranchUrl: error.draftBranchUrl });
  }
});
app.get("/health", (_req, res) => res.json({ ok: true }));
app.get("/health-and-screen-use", (_req, res) =>
  res.sendFile(path.join(__dirname, "public/health-and-screen-use.html"))
);

// Historical posts and bookmarks used this game address.
app.get("/game.html", (_req, res) => res.redirect(301, ROUTES.game));

// ============================================================
// STATIC FILES
// ============================================================

const BRELUCE_ORIGIN = "https://breluce.idreamofthought.org";
app.get(/^\/portus(?:\/(.*))?$/, (req, res) => {
  const legacyPath = req.params[0] || "";
  const redirects = {
    "": "/",
    "gameplay": "/gameplay/",
    "gameplay/": "/gameplay/",
    "gameplay/index.html": "/gameplay/",
    "roadmap.html": "/roadmap",
    "trailer.html": "/trailer"
  };
  const destination = redirects[legacyPath] || `/${legacyPath}`;
  const target = new URL(destination, BRELUCE_ORIGIN);
  target.search = new URL(req.originalUrl, "http://localhost").search;
  return res.redirect(301, target.toString());
});

app.get(["/tree", "/tree/", "/tree/index.html"], (_req, res) =>
  res.sendFile(path.join(__dirname, "homepage/tree/index.html"))
);

const treeLeafBySourceUrl = new Map(
  TREE_LEAVES.map((leaf) => [`/${leaf.source}`, leaf])
);
const treeLeafByAddress = new Map(
  TREE_LEAVES.map((leaf) => [`${leaf.branch}/${leaf.slug}`, leaf])
);

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function treeLeafUrl(leaf) {
  return `/tree/leaves/${leaf.branch}/${encodeURIComponent(leaf.slug)}.html`;
}

function leafBranches(leaf) {
  return [leaf.branch, ...(TREE_CROSS_BRANCHES[`${leaf.branch}/${leaf.slug}`] || [])];
}

function leavesForBranch(branch) {
  return TREE_LEAVES
    .filter((leaf) => leafBranches(leaf).includes(branch))
    .sort((a, b) => a.title.localeCompare(b.title));
}

// The old writing URLs remain useful as catalogue references, but the work now
// lives at a leaf address inside the Great Tree.
app.get("/writing/:archive/:slug.html", generalApiLimiter, (req, res, next) => {
  const leaf = treeLeafBySourceUrl.get(req.path);
  if (!leaf) return next();
  res.redirect(301, treeLeafUrl(leaf));
});

app.get("/tree/leaves/:branch/:slug.html", generalApiLimiter, (req, res, next) => {
  const leaf = treeLeafByAddress.get(`${req.params.branch}/${req.params.slug}`);
  if (!leaf) return next();

  const sourcePath = path.join(__dirname, "public", leaf.source);
  let html;
  try {
    html = renderWritingArchive(fs.readFileSync(sourcePath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return next();
    return next(error);
  }

  const canonical = `<link rel="canonical" href="${SITE_URL}${treeLeafUrl(leaf)}">`;
  if (/<link rel="canonical"[^>]*>/i.test(html)) {
    html = html.replace(/<link rel="canonical"[^>]*>/i, canonical);
  } else {
    html = html.replace("</head>", `  ${canonical}\n</head>`);
  }
  html = html.replaceAll('href="/#branches"', 'href="/tree/"');
  html = html.replace(/href="\/writing\/[^"]+\/index\.html"/i, `href="/tree/leaves/${leaf.branch}/"`);

  const branches = leafBranches(leaf);
  const siblings = leavesForBranch(leaf.branch);
  const position = siblings.findIndex((item) => item.slug === leaf.slug);
  const previous = position > 0 ? siblings[position - 1] : null;
  const nextLeaf = position >= 0 && position < siblings.length - 1 ? siblings[position + 1] : null;
  const alsoGrows = branches.slice(1).map((branch) =>
    `<a href="/tree/leaves/${encodeURIComponent(branch)}/">${escapeHtml(TREE_BRANCHES[branch] || branch)}</a>`
  ).join("");

  const context = `<aside class="leaf-context" aria-label="Continue exploring">
    <p><a href="/tree/leaves/${encodeURIComponent(leaf.branch)}/">← ${escapeHtml(TREE_BRANCHES[leaf.branch])} leaves</a></p>
    ${alsoGrows ? `<p class="also-grows"><span>Also grows on</span> ${alsoGrows}</p>` : ""}
    <nav class="leaf-pagination" aria-label="Adjacent leaves">
      ${previous ? `<a rel="prev" href="${treeLeafUrl(previous)}">← ${escapeHtml(previous.title)}</a>` : "<span></span>"}
      ${nextLeaf ? `<a rel="next" href="${treeLeafUrl(nextLeaf)}">${escapeHtml(nextLeaf.title)} →</a>` : "<span></span>"}
    </nav>
  </aside>`;

  const articleData = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "Article",
    headline: leaf.title,
    url: `${SITE_URL}${treeLeafUrl(leaf)}`,
    author: { "@type": "Person", name: "Richard Jenkins" },
    isPartOf: { "@type": "CollectionPage", name: TREE_BRANCHES[leaf.branch], url: `${SITE_URL}/tree/leaves/${leaf.branch}/` }
  }).replaceAll("<", "\\u003c");
  html = html.replace("</head>", `<script type="application/ld+json">${articleData}</script>\n</head>`);
  html = html.replace("</body>", `${context}</body>`);
  res.type("html").send(html);
});

app.get("/tree/leaves/:branch/", generalApiLimiter, (req, res, next) => {
  const branchTitle = TREE_BRANCHES[req.params.branch];
  if (!branchTitle) return next();

  const leaves = leavesForBranch(req.params.branch);
  const displayCount = leaves.length + (req.params.branch === "health" ? 1 : 0);
  let cards = leaves.map((leaf) => `
    <article class="leaf-card" data-title="${escapeHtml(leaf.title.toLocaleLowerCase())}">
      <p class="leaf-number">${escapeHtml(leaf.category)}${leaf.branch !== req.params.branch ? " · Cross-pollinated" : ""}</p>
      <h2><a href="${treeLeafUrl(leaf)}">${escapeHtml(leaf.title)}</a></h2>
    </article>`).join("");
  if (req.params.branch === "health") {
    cards = `<article class="leaf-card" data-title="the borrowed kidney"><p class="leaf-number">Health · Transplant and recovery</p><h2><a href="/tree/leaves/health/the-borrowed-kidney.html">The Borrowed Kidney</a></h2></article>${cards}`;
  }

  res.type("html").send(`<!doctype html>
<html lang="en"><head>
<link rel="stylesheet" href="/nav.css"><link rel="icon" type="image/svg+xml" href="/favicon.svg">
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(branchTitle)} Leaves | The Great Tree</title>
<meta name="description" content="${displayCount} leaves growing on the ${escapeHtml(branchTitle)} branch of I Dream of Thought.">
<link rel="canonical" href="${SITE_URL}/tree/leaves/${encodeURIComponent(req.params.branch)}/">
<link rel="stylesheet" href="/tree/css/tree.css"></head><body>
<nav class="idot-topnav" aria-label="Site navigation"><a class="idot-brand" href="/">I Dream of Thought</a><a href="/tree/">Tree</a><a href="/writing/index.html">Catalogue</a><a href="/what-is">About</a><a href="/contact">Contact</a><a class="idot-play" href="/game">Play Breluce</a></nav>
<main class="tree-page"><a class="site-link" href="/tree/branches/${encodeURIComponent(req.params.branch)}.html">← ${escapeHtml(branchTitle)} branch</a>
<header class="tree-header"><p class="eyebrow">${displayCount} leaves</p><h1>${escapeHtml(branchTitle)}</h1><p class="intro">Individual works growing on this branch of the Great Tree.</p></header>
<section class="leaf-tools" aria-label="Find a leaf"><label for="leaf-search">Search this branch</label><input id="leaf-search" type="search" placeholder="Type a title or word"><label for="leaf-sort">Sort</label><select id="leaf-sort"><option value="az">A–Z</option><option value="za">Z–A</option></select><output id="leaf-count">${displayCount} leaves</output></section>
<section id="leaf-list" class="idea-leaves" aria-label="${escapeHtml(branchTitle)} writing">${cards}</section><p id="leaf-empty" class="leaf-empty" hidden>No leaves match that search.</p>
${req.params.branch === "poems" ? "<section class=\"tree-container\" aria-labelledby=\"poetry-connections\"><h2 id=\"poetry-connections\">Connections</h2><p><a href=\"https://maisondelapoesie-nantes.com/\" target=\"_blank\" rel=\"noopener noreferrer\">Maison de la Poésie de Nantes</a> — contemporary poetry, readings and workshops in Nantes.</p></section>" : req.params.branch === "art" ? '<p><a href="/writing/discworld-mud/cooking/">Discworld MUD Cooking Corner →</a></p>' : ""}
<footer><a href="/tree/">The Great Tree</a><a href="/writing/">Catalogue</a></footer></main><script src="/tree/js/leaves.js" defer></script></body></html>`);
});

// Leaves exist from publication; New Shoots is a one-calendar-month feature.
const shootItems = loadShootItems(TREE_LEAVES, __dirname);
const writingTemplate = fs.readFileSync(path.join(__dirname, "homepage/writing/index.html"), "utf8");
app.get(["/writing", "/writing/", "/writing/index.html"], (req, res) => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  res.set("Cache-Control", "no-cache").type("html").send(writingTemplate.replace(/<!-- NEW_SHOOTS_START -->[\s\S]*?<!-- NEW_SHOOTS_END -->/, renderShoots(shootItems, today)));
});

app.use(express.static(path.join(__dirname, "homepage")));
app.use(express.static(path.join(__dirname, "public")));

// ============================================================
// BRELUCE GAME ROUTING
// ============================================================

app.use(
  "/game-assets",
  authenticateRequest,
  requireVerified,
  requirePaid,
  express.static(path.join(__dirname, "protected/js"))
);
app.use(
  "/game-assets",
  authenticateRequest,
  requireVerified,
  requirePaid,
  express.static(path.join(__dirname, "protected/css"))
);

// ============================================================
// HOMEPAGE ROUTES
// ============================================================

app.get("/home", (_req, res) => res.redirect(301, "/"));
app.get("/about", (_req, res) =>
  res.sendFile(path.join(__dirname, "homepage/about.html"))
);
app.get("/what-is", (_req, res) =>
  res.sendFile(path.join(__dirname, "homepage/identity.html"))
);
app.get("/contact", (_req, res) =>
  res.sendFile(path.join(__dirname, "homepage/contact.html"))
);
app.get("/press-kit", (_req, res) =>
  res.sendFile(path.join(__dirname, "homepage/press-kit.html"))
);
app.get("/start-here", (_req, res) =>
  res.sendFile(path.join(__dirname, "homepage/start-here.html"))
);
app.get("/fragments", (_req, res) =>
  res.sendFile(path.join(__dirname, "homepage/fragments.html"))
);
app.get(["/writing", "/writing/"], (_req, res) =>
  res.sendFile(path.join(__dirname, "homepage/writing/index.html"))
);
app.get("/portus-info", (_req, res) => res.redirect(301, `${BRELUCE_ORIGIN}/`));
app.get("/legal", generalApiLimiter, (_req, res) =>
  res.sendFile(path.join(__dirname, "public/legal.html"))
);
app.get("/mentions-legales", generalApiLimiter, (_req, res) =>
  res.sendFile(path.join(__dirname, "public/mentions-legales.html"))
);
app.get("/cgu", generalApiLimiter, (_req, res) =>
  res.sendFile(path.join(__dirname, "public/cgu.html"))
);
app.get("/terms", generalApiLimiter, (_req, res) =>
  res.sendFile(path.join(__dirname, "public/cgu.html"))
);
app.get("/terms-and-conditions", generalApiLimiter, (_req, res) =>
  res.sendFile(path.join(__dirname, "public/cgu.html"))
);
app.get("/cgv", generalApiLimiter, (_req, res) =>
  res.sendFile(path.join(__dirname, "public/cgv.html"))
);
app.get("/privacy", generalApiLimiter, (_req, res) =>
  res.sendFile(path.join(__dirname, "public/privacy.html"))
);
app.get("/ai-use", (_req, res) =>
  res.sendFile(path.join(__dirname, "homepage/ai-use.html"))
);
app.get("/cookies", generalApiLimiter, (_req, res) =>
  res.sendFile(path.join(__dirname, "public/cookies.html"))
);

// ============================================================
// PROTECTED GAME ROUTE
// ============================================================

app.get("/game", authenticateRequest, requireVerified, requirePaid, (_req, res) =>
  res.sendFile(path.join(__dirname, "protected/game.html"))
);

// ============================================================
// API ROUTES
// ============================================================

// CSRF token
app.get("/api/csrf-token", (_req, res) =>
  res.json({ csrfToken: issueCsrfCookie(res) })
);

// Signup
app.post("/api/signup", authLimiter, requireCsrf, async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const password = req.body.password;

  if (!validCredentials(email, password))
    return res
      .status(400)
      .json({ error: `Invalid email or password. ${PASSWORD_REQUIREMENTS}` });

  const passwordHash = await hashPassword(password);

  let userId;
  try {
    userId = db
      .prepare(
        `INSERT INTO users (email,password_hash,email_verified,created_at) VALUES (?,?,0,?)`
      )
      .run(email, passwordHash, Date.now()).lastInsertRowid;
  } catch (error) {
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
      return res.status(409).json({ error: "an account already exists for this email" });
    }
    console.error("account creation failed", error);
    return res.status(500).json({ error: "unable to create account" });
  }

  try {
    const raw = crypto.randomBytes(32).toString("hex");
    db.prepare(
      `INSERT INTO email_verification_tokens (token_hash,user_id,expires_at) VALUES (?,?,?)`
    ).run(hashToken(raw), userId, Date.now() + 86400000);

    await sendVerificationEmail({ email, token: raw });
  } catch (err) {
    console.error("verification email failed", err);
    db.prepare(`DELETE FROM users WHERE id=?`).run(userId);
    return res.status(502).json({
      error: "unable to send verification email; please try again later"
    });
  }

  issueAuthCookie(res, userId);
  res.json({ ok: true });
});

// Login
app.post("/api/login", loginLimiter, authLimiter, requireCsrf, async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const password = req.body.password;

  if (!validCredentials(email, password))
    return res.status(400).json({ error: `Invalid credentials. ${PASSWORD_REQUIREMENTS}` });

  if (isLoginLocked(email)) {
    recordAuditEvent({ eventType: "login_locked_out", ip: req.ip });
    return res.status(429).json({
      error: "Too many failed attempts — please wait before trying again."
    });
  }

  const user = db
    .prepare(`SELECT id,password_hash,email_verified FROM users WHERE email=?`)
    .get(email);

  const dummy =
    "$2a$12$C6UzMDM.H6dfI/f/IKco.aH0uP.tX3XLE5X8y5X8y5X8y5X8y5X8y";
  const ok = await verifyPassword(password, user?.password_hash || dummy);

  if (!user || !ok) {
    recordFailedLogin(email, req.ip);
    recordAuditEvent({
      userId: user ? user.id : null,
      eventType: "login_failed",
      ip: req.ip
    });
    return res.status(400).json({ error: "invalid credentials" });
  }

  if (!user.email_verified)
    return res
      .status(403)
      .json({ error: "please verify your email before logging in" });

  clearFailedLogins(email);
  issueAuthCookie(res, user.id);
  recordAuditEvent({ userId: user.id, eventType: "login_succeeded", ip: req.ip });
  res.json({ ok: true });
});

// Logout
app.post(
  "/api/logout",
  authenticateRequest,
  requireCsrf,
  (req, res) => {
    revokeSession(req.sessionId);

    recordAuditEvent({
      userId: req.user.uid,
      eventType: "logout",
      ip: req.ip
    });

    res.clearCookie("auth", { path: "/" });
    res.json({ ok: true });
  }
);

// Me
app.get("/api/me", authenticateRequest, (req, res) => {
  const user = db
    .prepare(
      `SELECT email,email_verified,captain_name FROM users WHERE id=?`
    )
    .get(req.user.uid);

  if (!user) return res.status(401).json({ error: "not logged in" });

  res.json({
    email: user.email,
    emailVerified: !!user.email_verified,
    captainName: user.captain_name || ""
  });
});

// Email verification
app.get("/verify-email", passwordResetLimiter, (req, res) => {
  const token = req.query.token;

  if (typeof token !== "string")
    return res.redirect(`${SITE_URL}${ROUTES.portus}?verify=missing`);

  const row = db
    .prepare(`SELECT * FROM email_verification_tokens WHERE token_hash=?`)
    .get(hashToken(token));

  if (!row || row.used || row.expires_at < Date.now())
    return res.redirect(`${SITE_URL}${ROUTES.portus}?verify=invalid`);

  const tx = db.transaction(() => {
    db.prepare(`UPDATE users SET email_verified=1 WHERE id=?`).run(
      row.user_id
    );
    db.prepare(`UPDATE email_verification_tokens SET used=1 WHERE token_hash=?`)
      .run(row.token_hash);
  });

  tx();
  res.redirect(`${SITE_URL}${ROUTES.portus}?verify=success`);
});

// Resend verification
app.post(
  "/api/resend-verification",
  requireCsrf,
  authenticateRequest,
  passwordResetLimiter,
  async (req, res) => {
    const user = db
      .prepare(`SELECT email,email_verified FROM users WHERE id=?`)
      .get(req.user.uid);

    if (!user) return res.status(401).json({ error: "not logged in" });

    if (user.email_verified)
      return res.json({ ok: true, alreadyVerified: true });

    const raw = crypto.randomBytes(32).toString("hex");

    db.prepare(
      `INSERT INTO email_verification_tokens (token_hash,user_id,expires_at) VALUES (?,?,?)`
    ).run(hashToken(raw), req.user.uid, Date.now() + 86400000);

    try {
      await sendVerificationEmail({ email: user.email, token: raw });
    } catch (err) {
      console.error("resend verification failed", err);
      return res
        .status(500)
        .json({ error: "could not send email — try again shortly" });
    }

    res.json({ ok: true, alreadyVerified: false });
  }
);

// Password reset request
app.post("/api/request-password-reset", passwordResetLimiter, async (req, res) => {
  const email = normalizeEmail(req.body.email);

  if (typeof email !== "string") return res.json({ ok: true });

  const user = db
    .prepare(`SELECT id FROM users WHERE email=?`)
    .get(email);

  if (!user) return res.json({ ok: true });

  const raw = crypto.randomBytes(32).toString("hex");

  db.prepare(
    `INSERT INTO password_reset_tokens (token_hash,user_id,expires_at) VALUES (?,?,?)`
  ).run(hashToken(raw), user.id, Date.now() + 3600000);

  try {
    await sendPasswordResetEmail({ email, token: raw });
  } catch (err) {
    console.error("reset email failed", err);
  }

  res.json({ ok: true });
});

// Password reset
app.post("/api/reset-password", passwordResetLimiter, async (req, res) => {
  const token = req.body.token;
  const password = req.body.newPassword;

  if (
    typeof token !== "string" ||
    !validPassword(password)
  )
    return res.status(400).json({ error: `Invalid request. ${PASSWORD_REQUIREMENTS}` });

  const row = db
    .prepare(`SELECT * FROM password_reset_tokens WHERE token_hash=?`)
    .get(hashToken(token));

  if (!row || row.used || row.expires_at < Date.now())
    return res.status(400).json({ error: "invalid or expired token" });

  const hash = await hashPassword(password);

  const tx = db.transaction(() => {
    // Hashing yields to other requests. Claim inside this transaction so only
    // one request can use the token, even after parallel password hashes.
    const claim = db.prepare(`UPDATE password_reset_tokens SET used=1 WHERE token_hash=? AND used=0 AND expires_at>?`)
      .run(row.token_hash, Date.now());
    if (claim.changes !== 1) return false;
    db.prepare(`UPDATE users SET password_hash=? WHERE id=?`).run(
      hash,
      row.user_id
    );
    db.prepare(`UPDATE password_reset_tokens SET used=1 WHERE user_id=?`).run(row.user_id);
    revokeAllSessions(row.user_id);
    return true;
  });

  if (!tx()) return res.status(400).json({ error: "invalid or expired token" });
  recordAuditEvent({
    userId: row.user_id,
    eventType: "password_reset_completed",
    ip: req.ip,
    metadata: { sessionsRevoked: true }
  });
  res.json({ ok: true });
});

// Change password
app.post(
  "/api/change-password",
  authLimiter,
  requireCsrf,
  authenticateRequest,
  async (req, res) => {
    const oldPassword = req.body.oldPassword;
    const newPassword = req.body.newPassword;

    if (
      typeof oldPassword !== "string" ||
      !validPassword(newPassword)
    )
      return res.status(400).json({ error: PASSWORD_REQUIREMENTS });

    const user = db
      .prepare(`SELECT password_hash FROM users WHERE id=?`)
      .get(req.user.uid);

    if (!user || !(await verifyPassword(oldPassword, user.password_hash)))
      return res.status(400).json({ error: "current password is incorrect" });

    const replacementHash = await hashPassword(newPassword);
    const changed = db.transaction(() => {
      // A password reset or session revocation during hashing wins over this
      // older request; it must not overwrite the newly secured password.
      const update = db.prepare(`UPDATE users SET password_hash=? WHERE id=? AND password_hash=?
        AND EXISTS (SELECT 1 FROM sessions WHERE id=? AND user_id=? AND expires_at>?)`)
        .run(replacementHash, req.user.uid, user.password_hash, req.sessionId, req.user.uid, Date.now());
      if (update.changes !== 1) return false;
      revokeAllSessions(req.user.uid);
      db.prepare(`UPDATE password_reset_tokens SET used=1 WHERE user_id=?`).run(req.user.uid);
      return true;
    })();
    if (!changed) return res.status(409).json({ error: "Account credentials changed; sign in again before retrying." });
    recordAuditEvent({
      userId: req.user.uid,
      eventType: "password_changed",
      ip: req.ip,
      metadata: { sessionsRevoked: true }
    });
    res.clearCookie("auth", { path: "/" });

    res.json({ ok: true });
  }
);

// Delete account
app.post("/api/delete-account", requireCsrf, authenticateRequest, generalApiLimiter, async (req, res) => {
  const userId = req.user.uid;
  const now = Date.now();
  const anonymizedEmail = `deleted-user-${userId}-${now}@deleted.idreamofthought.org`;
  const unusablePasswordHash = crypto.randomBytes(32).toString("hex");

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE users
         SET email=?, password_hash=?, captain_name='', stripe_customer_id=NULL, deleted_at=?
       WHERE id=?`
    ).run(anonymizedEmail, unusablePasswordHash, now, userId);

    db.prepare(`DELETE FROM sessions WHERE user_id=?`).run(userId);
    db.prepare(`DELETE FROM email_verification_tokens WHERE user_id=?`).run(userId);
    db.prepare(`DELETE FROM password_reset_tokens WHERE user_id=?`).run(userId);
    db.prepare(`DELETE FROM saves WHERE user_id=?`).run(userId);
    db.prepare(`DELETE FROM time_tracking WHERE user_id=?`).run(userId);
    db.prepare(`DELETE FROM player_discoveries WHERE user_id=?`).run(userId);
    db.prepare(`DELETE FROM player_codex_unlocks WHERE user_id=?`).run(userId);
    db.prepare(`DELETE FROM player_discovery_rolls WHERE user_id=?`).run(userId);
  });
  tx();

  res.clearCookie("auth", { path: "/" });
  res.json({ ok: true });
});

// Access time
app.get("/api/access", authenticateRequest, (req, res) => {
  const freeAccess = hasFreeAccess(req.user.uid);
  const ownsGame = hasGamePurchase(db, req.user.uid);
  if (freeAccess || ownsGame) {
    return res.json({ remainingSeconds: null, canPlay: true, freeAccess, ownsGame, accessExpiresAt: null });
  }

  res.json(playAccess.read(req.user.uid));
});

// Heartbeat
app.post("/api/access/heartbeat", requireCsrf, authenticateRequest, generalApiLimiter, (req, res) => {
  const freeAccess = hasFreeAccess(req.user.uid);
  const ownsGame = hasGamePurchase(db, req.user.uid);
  if (freeAccess || ownsGame) {
    return res.json({ remainingSeconds: null, canPlay: true, freeAccess, ownsGame, accessExpiresAt: null });
  }

  res.json(playAccess.grant(req.user.uid, { renew: true }));
});

// Stop access
app.post("/api/access/stop", requireCsrf, authenticateRequest, generalApiLimiter, (req, res) => {
  if (!hasGamePurchase(db, req.user.uid)) playAccess.stop(req.user.uid);
  res.json({ ok: true });
});

// Discoveries
app.get("/api/discoveries", authenticateRequest, requireVerified, requirePaid, (req, res) => {
  const discoveries = db.prepare(
    `SELECT discovery_id, discovery_type, category, rarity, activity,
            fragment_index, fragment_count, discovered_at
     FROM player_discoveries WHERE user_id=? ORDER BY discovered_at DESC`
  ).all(req.user.uid);
  const codexUnlocks = db.prepare(
    `SELECT entry_id, unlocked_at, source FROM player_codex_unlocks
     WHERE user_id=? ORDER BY unlocked_at DESC`
  ).all(req.user.uid);

  const foundationEntries = FOUNDATION_CODEX_ENTRIES
    .map((entryId) => readCodexEntry(entryId))
    .filter(Boolean)
    .map((entry) => ({ ...entry, source: "foundation" }));
  const codexEntries = [...foundationEntries, ...codexUnlocks
    .map((unlock) => {
      const entry = readCodexEntry(unlock.entry_id);
      return entry ? { ...entry, unlockedAt: unlock.unlocked_at, source: unlock.source } : null;
    })
    .filter(Boolean)];

  res.json({ discoveries, codexUnlocks, codexEntries });
});

app.post("/api/discoveries/roll", requireCsrf, authenticateRequest, requireVerified, requirePaid, generalApiLimiter, (req, res) => {
  const activity = req.body?.activity;
  const turnNumber = req.body?.turnNumber;
  const chance = ACTIVITY_DISCOVERY_CHANCES[activity];

  if (chance === undefined || !Number.isSafeInteger(turnNumber) || turnNumber < 0) {
    return res.status(400).json({ error: "invalid discovery activity or turn number" });
  }

  const result = db.transaction(() => {
    const priorRoll = db.prepare(
      `SELECT result_json FROM player_discovery_rolls
       WHERE user_id=? AND activity=? AND turn_number=?`
    ).get(req.user.uid, activity, turnNumber);

    if (priorRoll) return { alreadyRolled: true, ...JSON.parse(priorRoll.result_json) };

    let discovery = null;
    if (Math.random() < chance) {
      if (Math.random() < 0.7) {
        const ownedIds = new Set(db.prepare(
          `SELECT discovery_id FROM player_discoveries
           WHERE user_id=? AND discovery_type='artifact'`
        ).all(req.user.uid).map((row) => row.discovery_id));
        const candidates = ARTIFACTS.filter((artifact) => !ownedIds.has(artifact.id));

        if (candidates.length > 0) {
          const artifact = randomItem(candidates);
          const rarity = rollRarity();
          db.prepare(
            `INSERT INTO player_discoveries
             (user_id,discovery_id,discovery_type,category,rarity,activity,fragment_index,fragment_count,discovered_at)
             VALUES (?,?,?,?,?,?,?,?,?)`
          ).run(req.user.uid, artifact.id, "artifact", artifact.category, rarity, activity, 0, 1, Date.now());
          db.prepare(
            `INSERT OR IGNORE INTO player_codex_unlocks (user_id,entry_id,unlocked_at,source)
             VALUES (?,?,?,?)`
          ).run(req.user.uid, artifact.codexEntry, Date.now(), artifact.id);
          discovery = { type: "artifact", id: artifact.id, title: artifact.title, category: artifact.category, rarity };
        }
      } else {
        const candidates = ARCHAEOLOGICAL_FINDS.filter((find) => {
          const row = db.prepare(
            `SELECT COUNT(*) AS count FROM player_discoveries
             WHERE user_id=? AND discovery_id=? AND discovery_type='archaeological_find'`
          ).get(req.user.uid, find.id);
          return row.count < find.fragments;
        });

        if (candidates.length > 0) {
          const find = randomItem(candidates);
          const row = db.prepare(
            `SELECT COUNT(*) AS count FROM player_discoveries
             WHERE user_id=? AND discovery_id=? AND discovery_type='archaeological_find'`
          ).get(req.user.uid, find.id);
          const fragmentIndex = row.count + 1;
          db.prepare(
            `INSERT INTO player_discoveries
             (user_id,discovery_id,discovery_type,category,rarity,activity,fragment_index,fragment_count,discovered_at)
             VALUES (?,?,?,?,?,?,?,?,?)`
          ).run(req.user.uid, find.id, "archaeological_find", "archaeological_finds", null, activity, fragmentIndex, find.fragments, Date.now());
          const assembled = fragmentIndex === find.fragments;
          if (assembled) {
            db.prepare(
              `INSERT OR IGNORE INTO player_codex_unlocks (user_id,entry_id,unlocked_at,source)
               VALUES (?,?,?,?)`
            ).run(req.user.uid, find.codexEntry, Date.now(), find.id);
          }
          discovery = { type: "archaeological_find", id: find.id, title: find.title, fragmentIndex, fragmentCount: find.fragments, assembled };
        }
      }
    }

    const response = { discovery };
    db.prepare(
      `INSERT INTO player_discovery_rolls (user_id,activity,turn_number,result_json,rolled_at)
       VALUES (?,?,?,?,?)`
    ).run(req.user.uid, activity, turnNumber, JSON.stringify(response), Date.now());
    return response;
  })();

  res.json({ ok: true, activity, turnNumber, ...result });
});

// Products
app.get("/api/products", (_req, res) =>
  res.json({ products: Object.values(PRODUCTS) })
);

// PayPal checkout
app.post(
  "/api/checkout/paypal",
  checkoutLimiter,
  requireCsrf,
  authenticateRequest,
  requireVerified,
  async (req, res) => {
    if (req.body?.withdrawalConsent !== true) return res.status(400).json({ error: "withdrawal consent is required before checkout" });
    try {
      res.json(
        await createPayPalOrder({
          userId: req.user.uid,
          productId: req.body.productId,
          withdrawalConsent: true,
          siteUrl: SITE_URL
        })
      );
    } catch (err) {
      console.error("paypal create order failed", err);
      res.status(400).json({
        error: /^(invalid product|this account already owns|A checkout is already active|PayPal payment is being confirmed|The previous checkout)/.test(err.message) ? err.message : "paypal error"
      });
    }
  }
);

app.post("/api/checkout/cancel", checkoutLimiter, requireCsrf, authenticateRequest, requireVerified, async (req, res) => {
  try {
    await cancelCheckout({ userId: req.user.uid, checkoutKey: req.body?.checkoutKey });
    res.json({ ok: true });
  } catch (error) {
    console.error("checkout cancellation failed", error);
    res.status(409).json({ error: "The previous payment is still being reconciled." });
  }
});

// PayPal capture
app.post(
  "/api/checkout/paypal/capture",
  checkoutLimiter,
  requireCsrf,
  authenticateRequest,
  async (req, res) => {
    try {
      res.json(
        await capturePayPalOrder({
          userId: req.user.uid,
          orderId: req.body.orderId
        })
      );
    } catch (err) {
      console.error("paypal capture failed", err);
      res.status(400).json({ error: err.message });
    }
  }
);

// Stripe checkout
app.post(
  "/api/checkout/stripe",
  checkoutLimiter,
  requireCsrf,
  authenticateRequest,
  requireVerified,
  async (req, res) => {
    if (req.body?.withdrawalConsent !== true) return res.status(400).json({ error: "withdrawal consent is required before checkout" });
    try {
      res.json(
        await createStripeCheckout({
          userId: req.user.uid,
          productId: req.body.productId,
          withdrawalConsent: true,
          siteUrl: SITE_URL
        })
      );
    } catch (err) {
      console.error("stripe checkout failed", err);
      res.status(400).json({ error: err.message });
    }
  }
);

app.post(
  "/api/checkout/stripe/confirm",
  checkoutLimiter,
  requireCsrf,
  authenticateRequest,
  requireVerified,
  async (req, res) => {
    try {
      res.json(
        await confirmStripeCheckout({
          userId: req.user.uid,
          sessionId: req.body.sessionId
        })
      );
    } catch (err) {
      console.error("stripe checkout confirmation failed", err);
      res.status(400).json({ error: err.message });
    }
  }
);

// PayPal webhook (JSON body)
app.post(
  "/api/webhooks/paypal",
  webhookLimiter,
  async (req, res) => {
    try {
      const isValid = await verifyPayPalWebhookSignature(req.headers, req.rawPayPalBody);
      if (!isValid) {
        console.warn("PayPal webhook signature invalid");
        return res.status(400).json({ error: "Invalid webhook signature" });
      }

      // Complete durable credit inside this try/catch before acknowledging.
      // A 500 lets PayPal retry; no exception escapes into an unguarded timer.
      const result = await handlePayPalWebhookEvent(req.body);
      res.status(200).json({ received: true, ...result });
    } catch (err) {
      console.error("PayPal webhook error:", err.message);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// Save game state
app.post("/api/save", requireCsrf, authenticateRequest, generalApiLimiter, (req, res) => {
  const json = req.body?.state;
  if (typeof json !== "string") {
    return res.status(400).json({ error: "invalid_save" });
  }
  if (Buffer.byteLength(json, "utf8") > MAX_SAVE_BYTES) {
    return res.status(413).json({ error: "save too large" });
  }

  let migrated;
  try {
    migrated = migrateSave(JSON.parse(json));
  } catch {
    return res.status(400).json({ error: "invalid_save" });
  }

  const validation = validateSave(migrated);
  if (!validation.ok) {
    return res.status(400).json({ error: validation.error || "invalid_save" });
  }

  db.prepare(
    `INSERT INTO saves (user_id,state,updated_at)
     VALUES (?,?,?)
     ON CONFLICT(user_id)
     DO UPDATE SET state=excluded.state,updated_at=excluded.updated_at`
  ).run(req.user.uid, json, Date.now());

  if (typeof req.body?.captain === "string") {
    db.prepare(`UPDATE users SET captain_name=? WHERE id=?`).run(
      req.body.captain.slice(0, 24),
      req.user.uid
    );
  }

  res.json({ ok: true });
});

// Load game state
app.get("/api/save", authenticateRequest, (req, res) => {
  const row = db
    .prepare(`SELECT state FROM saves WHERE user_id=?`)
    .get(req.user.uid);

  let state = null;
  try {
    state = row ? migrateSave(JSON.parse(row.state)) : null;
  } catch {
    state = null;
  }

  res.json({ state });
});

// Global error handler
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: "internal server error" });
});

// Start server when launched directly.
if (
  process.argv[1] &&
  path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])
) {
  startServer(PORT);
}
