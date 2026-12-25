import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express from "express";
import session from "express-session";
import pgSession from "connect-pg-simple";
import pg from "pg";

/** Load server/.env into process.env when present (no dotenv dependency). */
(function loadLocalEnv() {
  try {
    const envPath = path.join(path.dirname(fileURLToPath(import.meta.url)), ".env");
    if (!fs.existsSync(envPath)) return;
    for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = val;
    }
  } catch {
    /* ignore */
  }
})();

import { pgClientConfigFromDatabaseUrlAsync } from "./pgConnFromUrl.js";
import { runMigrations } from "./migrate.js";
import { checkinSchema, dailyLogSchema, feedEntrySchema, loginSchema, vetLogSchema } from "./utils/validation.js";
import * as systemConfig from "./systemConfig.js";
import {
  defaultPaygoInputs,
  mergePaygoInputs,
  replacePaygoInputs,
  runProjection,
  summarizeProjection,
  profitMilestones,
  leverScenarioRows,
} from "./business-model/paygoCore.js";
import { defaultPaygoCtl, ctlToInputs, mergePaygoCtl, BUILD_KEYS } from "./business-model/paygoBuilder.js";
import { buildPaygoHeatmaps } from "./business-model/paygoHeatmaps.js";
import { capitalStackForReport, capitalSplitFromCtl } from "./business-model/paygoMemorandum.js";
import { buildVarianceFrame, extractModelKpis } from "./business-model/budgetingCore.js";
import {
  defaultBroilerInputs,
  mergeBroilerInputs,
  broilerSummary,
  dailyTrajectory,
  insightMessagesBroiler,
  weeklyMortalityRates,
} from "./business-model/broilerCore.js";
import * as budgetDb from "./business-model/budgetDb.js";
import * as broilerOpsDb from "./business-model/broilerOpsDb.js";
import { parseActualsCsv } from "./business-model/csvParse.js";
import { loadSuggestedActuals } from "./business-model/productionSuggestedActuals.js";
import { buildInvestorPdfBuffer } from "./business-model/pdfInvestor.js";
import { buildBroilerPdfBuffer } from "./business-model/pdfBroiler.js";
import { buildFlockDeepDiveReport } from "./src/services/reports/flockDeepDiveReport.js";
import { buildFlockComparisonReport } from "./src/services/reports/flockComparisonReport.js";
import { buildFarmOperationsReport } from "./src/services/reports/farmOperationsReport.js";
import { buildFlockDeepDivePdfBuffer } from "./src/services/reports/pdfFlockDeepDive.js";
import { buildFlockComparisonPdfBuffer } from "./src/services/reports/pdfFlockComparison.js";
import { buildFarmInsights } from "./src/services/insights.js";
import { buildFarmOperationsPdfBuffer } from "./src/services/reports/pdfFarmOperations.js";
import { extractLiveDbActuals } from "./business-model/liveDbActuals.js";
import { projectionToCsv, varianceToCsv, compareToCsv, heatmapsToCsv } from "./business-model/exportCsv.js";
import ias41Router, { initIas41Service } from "./src/routes/ias41Routes.js";
import farmSalesRouter, { initFarmSalesRouter } from "./src/routes/farmSales.routes.js";
import pipelineRouter, { initPipelineRouter } from "./src/routes/pipeline.routes.js";
import { createCrmInternalRouter, createCrmStaffRouter } from "./src/routes/crmBridge.routes.js";
import { enqueueUserDeactivated, initCrmBridge, processCrmOutbox } from "./src/services/pipeline/crmBridge.js";
import farmPayrollClosuresRouter, { initFarmPayrollClosuresRouter } from "./src/routes/farmPayrollClosures.routes.js";
import erpnextRouter from "./src/routes/erpnext.routes.js";
import { createInsightsRouter } from "./src/routes/insights.routes.js";
import { createRecruitmentAnalyticsRouter } from "./src/routes/recruitmentAnalytics.routes.js";
import { createSessionStore } from "./src/services/sessionStore.js";
import { createUserLookup } from "./src/services/userLookup.js";
import erpnextWebhookRouter, { initErpnextWebhookRouter } from "./src/routes/erpnext-webhooks.routes.js";
import clevafarmEntitiesRouter, { initClevaFarmEntitiesRouter } from "./src/routes/clevafarmEntities.routes.js";
import { initErpnextDb } from "./src/services/erpnext/erpnext.syncLog.js";
import { initClevaFarmSyncWorker, processClevaFarmOutbox } from "./src/services/clevafarm/syncOutbox.js";
import { emitEntitySync, initClevaFarmEmit } from "./src/services/clevafarm/emitEntitySync.js";
import { vetVisitStatusPayload as buildVetVisitStatusPayload } from "./src/services/vetVisitStatus.js";
import {
  normalizeFieldReportingMode,
  isJuniorVetUser,
  canUseLaborerTranslate,
  shouldShowLaborerRoundCheckin,
} from "./src/services/fieldReportingMode.js";
import { enqueueFlockTombstoneSync, initFlockLifecycleSync } from "./src/services/clevafarm/flockLifecycleSync.js";
import { buildFlockCode, formatPlacementYymmdd } from "./src/services/flockCode.js";
import { registerInboundEntityRefresh } from "./src/services/clevafarm/inboundEntityRefresh.js";
import {
  assertFeedStockAvailable,
  filterAvailableFeedStock,
  stockSummaryFromSqlAggregates,
} from "./src/services/feedStockService.js";
import {
  VET_LOG_LIST_EXTRA_SELECT,
  VET_LOG_LIST_EXTRA_SELECT_MINIMAL,
  VET_LOG_LIST_EXTRA_JOINS,
  VET_LOG_VISIT_SELECT,
  shouldSyncVetLogOnCreate,
  shouldSyncVetLogOnReview,
  syncApprovedVetLogEntities,
  attachWeightSampleToVetLog,
  attachMedicineToVetLog,
  canCreateVetLog,
  needsVetLogApproval,
} from "./src/services/vetLogService.js";
import {
  buildMortalityReviewContext,
  applyMortalityReview,
  syncMortalityReviewToErp,
} from "./src/services/vetLogMortalityReview.js";
import { initErpnextConfigDb } from "./src/services/erpnext/erpnext.config.js";
import { initErpSiteKeysDb } from "./src/services/erpnext/siteKeys.js";
import erpSiteKeysRouter from "./src/routes/erp-site-keys.routes.js";
import {
  isPlatformSuperuser,
  assertSameCompany,
  appendSqlFlockCompanyFilter,
  appendSqlInventoryCompanyFilter,
  filterFlocksForUser,
  filterInventoryForUser,
  memoryFlockIdVisible,
} from "./src/services/tenant/companyIsolation.js";
import {
  isCompanyAdmin,
  isUserManagementAdmin,
  actorCanAssignRole,
  actorCanManageUser,
  resolveAssignCompanyId,
} from "./src/services/tenant/companyAdmin.js";
import { createSaasRouter } from "./src/routes/saasRoutes.js";
import { createCompanyGate, createTenantStatusRouter } from "./src/services/tenant/billingLock.js";
import { createWithDbTransaction } from "./src/services/db/transaction.js";
import { createSignupsRouter } from "./src/routes/signupsRoutes.js";
import { createClevaAuthRouter } from "./src/routes/clevaAuth.routes.js";
import { createPublicMarketRouter } from "./src/routes/publicMarket.routes.js";
import {
  createSellerContractAdminRouter,
  createSellerContractPublicRouter,
} from "./src/routes/sellerContract.routes.js";
import { createShopButcherRouter, createShopDeskRouter } from "./src/routes/shop.routes.js";
import { createShopPublicRouter } from "./src/routes/shopPublic.routes.js";
import { autoDraftReadyLots, syncManagedLotFromFlock } from "./src/services/pipeline/autoDraftLots.js";
import { fetchClevaUserExists } from "./src/services/clevaSso.js";
import { createPasswordResetService } from "./src/services/passwordReset.js";
import { sendMail, smtpConfigFromEnv } from "./src/services/smtpSend.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === "production";

function clevaSync(entityType, entityId) {
  void emitEntitySync(entityType, entityId).catch((e) => {
    console.error(
      "[clevafarm-sync] emit failed:",
      entityType,
      entityId,
      e instanceof Error ? e.message : e
    );
  });
}
const ENABLE_DEMO_USERS = String(process.env.ENABLE_DEMO_USERS ?? "").toLowerCase() === "true";
const DEMO_USERS_ENABLED = !IS_PRODUCTION && ENABLE_DEMO_USERS;
// FIX: move hardcoded values to environment variables
const PEPPER = process.env.AUTH_PEPPER ?? "";
const PgStore = pgSession(session);
const { Pool } = pg;
const dbPool = process.env.DATABASE_URL
  ? new Pool(await pgClientConfigFromDatabaseUrlAsync(process.env.DATABASE_URL))
  : null;

const allowedOrigins = [
  process.env.FRONTEND_URL,
  "https://farm.cleva.rw",
  "https://market.cleva.rw",
  "https://shop.cleva.rw",
  "https://bigchix.cleva.rw",
  "https://farm.clevacredit.com",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "http://127.0.0.1:4173",
].filter(Boolean);

/** @param {string} origin */
function isDevBrowserHttpOrigin(origin) {
  try {
    const u = new URL(origin);
    if (u.protocol !== "http:") return false;
    if (u.hostname === "localhost" || u.hostname === "127.0.0.1") return true;
    const parts = u.hostname.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  } catch {
    return false;
  }
}

// FIX: setup CORS for frontend connection (non-prod: local + typical LAN http origins for Vite / device testing)
app.use(cors({
  origin(origin, callback) {
    if (!origin) {
      callback(null, true);
      return;
    }
    if (allowedOrigins.includes(origin)) {
      callback(null, true);
      return;
    }
    if (
      IS_PRODUCTION &&
      (/^https:\/\/([a-z0-9-]+\.)*clevacredit\.com$/i.test(origin) ||
        /^https:\/\/(([a-z0-9-]+)\.)?farm\.cleva\.rw$/i.test(origin) ||
        /^https:\/\/market\.cleva\.rw$/i.test(origin))
    ) {
      callback(null, true);
      return;
    }
    if (!IS_PRODUCTION && isDevBrowserHttpOrigin(origin)) {
      callback(null, true);
      return;
    }
    callback(null, false);
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-ERPNext-Session"],
}));
app.use(express.json({
  limit: "20mb",
  verify: (req, _res, buf) => {
    if (String(req.originalUrl || "").startsWith("/api/internal/crm")) {
      req.rawBody = buf.toString("utf8");
    } else if (String(req.originalUrl || "").startsWith("/api/billing/webhook")) {
      req.rawBody = buf; // Stripe signs the exact bytes.
    }
  },
}));
app.set("trust proxy", 1); // required for Render
app.use(session({
  // PROD-FIX: persistent session store for multi-instance deployment (reuse dbPool so IPv4 + ssl match migrate/main queries)
  store: dbPool ? new PgStore({ pool: dbPool }) : new PgStore({ conString: process.env.DATABASE_URL }),
  // ENV: moved to environment variable
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
    maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
  },
}));

app.use(
  "/api/auth/signup",
  systemConfig.ipWindowRateLimitMiddleware(
    () => systemConfig.getAppSettingNumber("rate_limit_login_max", 10),
    () => systemConfig.getAppSettingNumber("rate_limit_login_window_ms", 15 * 60 * 1000),
    { error: "Too many signup attempts. Try again in 15 minutes." },
  ),
);

app.use(
  "/api/auth/login",
  systemConfig.ipWindowRateLimitMiddleware(
    () => systemConfig.getAppSettingNumber("rate_limit_login_max", 10),
    () => systemConfig.getAppSettingNumber("rate_limit_login_window_ms", 15 * 60 * 1000),
    { error: "Too many login attempts. Try again in 15 minutes." },
  ),
);

app.use(
  "/api/auth/forgot-password",
  systemConfig.ipWindowRateLimitMiddleware(
    () => systemConfig.getAppSettingNumber("rate_limit_forgot_max", 5),
    () => systemConfig.getAppSettingNumber("rate_limit_forgot_window_ms", 15 * 60 * 1000),
    { error: "Too many reset requests. Try again in 15 minutes." },
  ),
);

app.use(
  "/api/laborer/translate",
  systemConfig.ipWindowRateLimitMiddleware(
    () => systemConfig.getAppSettingNumber("rate_limit_translate_max", 30),
    () => systemConfig.getAppSettingNumber("rate_limit_translate_window_ms", 60 * 1000),
    { error: "Translation limit reached. Wait a moment." },
  ),
);

app.use(
  "/api/",
  systemConfig.ipWindowRateLimitMiddleware(
    () => systemConfig.getAppSettingNumber("rate_limit_api_max", 200),
    () => systemConfig.getAppSettingNumber("rate_limit_api_window_ms", 60 * 1000),
    { error: "Too many requests. Wait a moment." },
  ),
);

function hashPassword(pw) {
  return crypto.createHash("sha256").update(`${PEPPER}:${pw}`).digest("hex");
}

const FRONTEND_BASE_URL = String(
  process.env.FRONTEND_URL || process.env.PUBLIC_WEB_URL || "https://farm.cleva.rw",
).replace(/\/$/, "");
const ERP_BASE_URL = String(process.env.ERPNEXT_BASE_URL || "https://erp.clevacredit.com").replace(
  /\/$/,
  "",
);

const passwordReset = createPasswordResetService({
  hasDb,
  dbQuery,
  findUserByEmail: (email) => findUserByEmail(email),
  hashPassword,
  upsertUser: async (user) => {
    upsertUser(user);
    await persistUserToDb(user);
  },
  signOutEverywhere: (userId) => sessions.deleteForUsers([userId]),
  fetchClevaUserExists,
  frontendUrl: FRONTEND_BASE_URL,
  erpUrl: ERP_BASE_URL,
});

if (!smtpConfigFromEnv()) {
  console.warn("[password-reset] SMTP_* not set — forgot-password emails will not send");
}

function imageDataUrlMeta(value) {
  const raw = String(value ?? "");
  const m = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!m) return null;
  const mime = m[1]?.toLowerCase() ?? "";
  const base64 = m[2] ?? "";
  const byteLength = Buffer.byteLength(base64, "base64");
  return { mime, byteLength };
}

function validateImageDataUrls(photos, maxBytes) {
  const cap =
    maxBytes ?? systemConfig.getAppSettingNumber("max_image_upload_bytes", 5 * 1024 * 1024);
  for (const p of photos) {
    const meta = imageDataUrlMeta(p);
    if (!meta) return "Invalid image format. Use image data URLs.";
    // PROD-FIX: prevents malicious uploads
    if (!meta.mime.startsWith("image/")) return "Only image uploads are allowed.";
    // PROD-FIX: prevents malicious uploads
    if (meta.byteLength > cap) return `Image too large (max ${Math.round(cap / (1024 * 1024))}MB).`;
  }
  return null;
}

function sanitizeUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    role: row.role,
    businessUnitAccess: row.businessUnitAccess,
    canViewSensitiveFinancial: row.canViewSensitiveFinancial,
    departmentKeys: row.departmentKeys ?? [],
    pageAccess: row.pageAccess ?? [],
    companyId: row.companyId ?? null,
    companySlug: row.companySlug ?? null,
    companyName: row.companyName ?? null,
    authSource: row.authSource === "cleva" ? "cleva" : "local",
    mustChangePassword: Boolean(row.mustChangePassword),
  };
}

const PAGE_ACCESS_KEYS = [
  "dashboard_laborer",
  "dashboard_vet",
  "dashboard_management",
  "laborer_earnings",
  "farm_checkin",
  "farm_feed",
  "farm_mortality_log",
  "farm_daily_log",
  "farm_mortality",
  "farm_inventory",
  "farm_flocks",
  "farm_batch_schedule",
  "farm_schedule_settings",
  "farm_payroll",
  "farm_checkin_review",
  "farm_vet_logs",
  "farm_treatments",
  "farm_slaughter",
  "farm_pipeline",
  "farm_market",
  "farm_reports",
  "cleva_portfolio",
  "cleva_business_model",
  "cleva_investor_memos",
  "cleva_credit_scoring",
  "admin_system_config",
  "admin_users",
  "admin_signups",
];
const PAGE_ACCESS_KEY_SET = new Set(PAGE_ACCESS_KEYS);

function normalizePageAccess(input, fallback) {
  if (Array.isArray(input)) {
    const out = input.map(String).filter((k) => PAGE_ACCESS_KEY_SET.has(k));
    return [...new Set(out)];
  }
  const raw = Array.isArray(fallback) ? fallback : PAGE_ACCESS_KEYS;
  if (!Array.isArray(raw) || raw.length === 0) return [...PAGE_ACCESS_KEYS];
  const out = raw.map(String).filter((k) => PAGE_ACCESS_KEY_SET.has(k));
  return out.length > 0 ? [...new Set(out)] : [...PAGE_ACCESS_KEYS];
}

function hasUserPageAccess(user, key) {
  if (!user) return false;
  if (user.role === "superuser") return true;
  // Company admin is the tenant sovereign for company-scoped pages (incl. Reports).
  if (user.role === "company_admin") return true;
  if (user.role === "sales_officer") return String(key) === "farm_pipeline";
  if (user.role === "butcher") return String(key) === "farm_market";
  if (!PAGE_ACCESS_KEY_SET.has(String(key))) return true;
  const access = Array.isArray(user.pageAccess) ? user.pageAccess.map(String) : [];
  if (access.length === 0) {
    return true;
  }
  if (access.includes(String(key))) return true;
  // Legacy snapshots omit farm_market; sales / pipeline desk still need /market/*.
  if (String(key) === "farm_market") {
    if (user.role === "sales_coordinator") return true;
    if (access.includes("farm_pipeline")) return true;
  }
  return false;
}

function requirePageAccess(pageKey) {
  return (req, res, next) => {
    if (!hasUserPageAccess(req.authUser, pageKey)) {
      res.status(403).json({ error: "Page access denied", pageKey: String(pageKey) });
      return;
    }
    next();
  };
}

function requireAnyPageAccess(pageKeys) {
  const list = Array.isArray(pageKeys) ? pageKeys.map(String) : [];
  return (req, res, next) => {
    if (req.authUser?.role === "superuser") {
      next();
      return;
    }
    const ok = list.some((k) => hasUserPageAccess(req.authUser, k));
    if (!ok) {
      res.status(403).json({ error: "Page access denied", pageKeys: list });
      return;
    }
    next();
  };
}

const sessions = createSessionStore({ hasDb, dbQuery });

/** @type {Map<string, object>} */
const usersById = new Map();

/** @type {Map<string, string>} */
const usersByEmail = new Map();

let auditSeq = 0;
/** @type {Array<{ id: string, at: string, actor_id: string, role: string, action: string, resource: string, resource_id: string | null, metadata?: object }>} */
const auditEvents = [];

async function persistAuditToDb(row) {
  if (!hasDb()) return;
  await dbQuery(
    `INSERT INTO audit_events (
      id, at, actor_id, role, action, resource, resource_id, metadata
    )
    VALUES (
      $1, $2::timestamptz, $3::text, $4::text, $5::text, $6::text, $7::text, $8::jsonb
    )
    ON CONFLICT (id) DO NOTHING`,
    [
      String(row.id),
      String(row.at),
      row.actor_id != null ? String(row.actor_id) : null,
      String(row.role ?? "unknown"),
      String(row.action ?? ""),
      String(row.resource ?? ""),
      row.resource_id != null ? String(row.resource_id) : null,
      JSON.stringify(row.metadata ?? {}),
    ]
  );
}

async function backfillAuditEventsToDb() {
  if (!hasDb() || auditEvents.length === 0) return 0;
  let inserted = 0;
  for (const event of auditEvents) {
    try {
      await persistAuditToDb(event);
      inserted += 1;
    } catch (e) {
      console.error("[ERROR]", "[startup] audit backfill row:", e instanceof Error ? e.message : e);
    }
  }
  return inserted;
}

/**
 * FIX: audit payload shape { actor_id, role, action, resource, resource_id, timestamp } compatible
 */
function appendAudit(actorUserId, role, action, resource, resourceId, metadata) {
  auditSeq += 1;
  const id = `aud_${auditSeq}`;
  const at = new Date().toISOString();
  const row = {
    id,
    at,
    actor_id: actorUserId,
    role: role ?? "unknown",
    action,
    resource: resource ?? "",
    resource_id: resourceId ?? null,
    metadata: metadata ?? {},
  };
  auditEvents.unshift(row);
  if (hasDb()) {
    persistAuditToDb(row).catch((e) => {
      console.error("[ERROR]", "[db] audit insert:", e instanceof Error ? e.message : e);
    });
  }
  return row;
}

/** @type {Map<string, number>} FIX: mortality duplicate window (5 min) */
const mortalityRecentByKey = new Map();
const MORTALITY_DEBOUNCE_MS = 5 * 60 * 1000;

function upsertUser(u) {
  if (!Array.isArray(u.pageAccess) || u.pageAccess.length === 0) {
    u.pageAccess = [...PAGE_ACCESS_KEYS];
  } else {
    u.pageAccess = normalizePageAccess(u.pageAccess, PAGE_ACCESS_KEYS);
  }
  // Backfill market key for sales ops whose pageAccess was saved before farm_market existed.
  if (
    u.role !== "sales_officer" &&
    (u.role === "sales_coordinator" || u.pageAccess.includes("farm_pipeline")) &&
    !u.pageAccess.includes("farm_market") &&
    PAGE_ACCESS_KEY_SET.has("farm_market")
  ) {
    u.pageAccess = [...u.pageAccess, "farm_market"];
  }
  usersById.set(u.id, u);
  usersByEmail.set(u.email.toLowerCase(), u.id);
}

function parseStringArray(value, fallback = []) {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      return fallback;
    }
  }
  return fallback;
}

const DEFAULT_COMPANY_ID = "00000000-0000-4000-8000-000000000001";

async function companyIdForUser(userId) {
  if (!hasDb()) return DEFAULT_COMPANY_ID;
  const r = await dbQuery(`SELECT company_id::text AS id FROM users WHERE id = $1::uuid`, [userId]);
  return r.rows[0]?.id ?? DEFAULT_COMPANY_ID;
}

async function userCompanyId(req) {
  if (req.authUser?.companyId) return req.authUser.companyId;
  const id = await companyIdForUser(req.authUser?.id);
  if (req.authUser) req.authUser.companyId = id;
  return id;
}

function authIsSuperuser(req) {
  return isPlatformSuperuser(req.authUser);
}

/** Verify a DB row exists in a flock-scoped table and belongs to the caller's company. */
async function verifyResourceByFlockTable(table, recordId, req, res, opts = {}) {
  if (authIsSuperuser(req)) return true;
  const companyId = await userCompanyId(req);
  const idColumn = opts.idColumn ?? "id";
  const flockColumn = opts.flockColumn ?? "flock_id";
  const flockJoin =
    opts.flockJoin ??
    (opts.textFlockId ? `f.id::text = t.${flockColumn}` : `f.id = t.${flockColumn}`);
  const r = await dbQuery(
    `SELECT t.${idColumn}::text AS id FROM ${table} t
     JOIN poultry_flocks f ON ${flockJoin}
     WHERE t.${idColumn} = $1::uuid AND f.company_id = $2::uuid
     LIMIT 1`,
    [recordId, companyId]
  );
  if (!r.rows[0]) {
    res.status(404).json({ error: "Not found" });
    return false;
  }
  return true;
}

async function verifyPayrollImpactCompany(recordId, req, res) {
  if (authIsSuperuser(req)) return true;
  const companyId = await userCompanyId(req);
  const r = await dbQuery(
    `SELECT p.id::text AS id FROM payroll_impact p
     LEFT JOIN users u ON u.id = p.user_id
     LEFT JOIN poultry_flocks f ON f.id = p.flock_id
     WHERE p.id = $1::uuid
       AND (u.company_id = $2::uuid OR (p.flock_id IS NOT NULL AND f.company_id = $2::uuid))
     LIMIT 1`,
    [recordId, companyId]
  );
  if (!r.rows[0]) {
    res.status(404).json({ error: "Not found" });
    return false;
  }
  return true;
}

async function requireFlockForReport(req, res, flockId) {
  const id = String(flockId ?? "").trim();
  if (!id) {
    res.status(400).json({ error: "flockId is required." });
    return null;
  }
  const f = flocksById.get(id) ?? (await loadFlockByIdFromDbToMemory(id));
  if (!f || !assertSameCompany(f, req.authUser)) {
    res.status(404).json({ error: "Flock not found." });
    return null;
  }
  return f;
}

async function hydrateUserCompanyFromDb(userRow) {
  if (!hasDb() || !userRow) return userRow;
  if (Array.isArray(userRow.departmentKeys) && userRow.departmentKeys.includes("scout_pending")) {
    try {
      const keysR = await dbQuery(
        `SELECT COALESCE(department_keys, '[]'::jsonb) AS keys FROM users WHERE id = $1::uuid`,
        [userRow.id]
      );
      const next = keysR.rows[0]?.keys;
      const list = Array.isArray(next) ? next : [];
      if (!list.includes("scout_pending")) {
        userRow = updateUserRecord(userRow, { departmentKeys: list });
      }
    } catch {
      /* keep the pending flag until the database answers */
    }
  }
  if (userRow.companyId && userRow.companySlug && userRow.fieldReportingMode) return userRow;
  const r = await dbQuery(
    `SELECT u.company_id::text AS "companyId", c.slug AS "companySlug", c.name AS "companyName",
            COALESCE(c.field_reporting_mode, 'vet_only') AS "fieldReportingMode"
     FROM users u
     LEFT JOIN companies c ON c.id = u.company_id
     WHERE u.id = $1::uuid`,
    [userRow.id]
  );
  const db = r.rows[0];
  if (!db) return userRow;
  return updateUserRecord(userRow, {
    companyId: db.companyId ?? DEFAULT_COMPANY_ID,
    companySlug: db.companySlug ?? "default-farm",
    companyName: db.companyName ?? "Default farm",
    fieldReportingMode: normalizeFieldReportingMode(db.fieldReportingMode),
  });
}

async function companyFieldReportingMode(companyId) {
  const cid = String(companyId ?? DEFAULT_COMPANY_ID);
  if (!hasDb()) return "vet_only";
  try {
    const r = await dbQuery(
      `SELECT COALESCE(field_reporting_mode, 'vet_only') AS mode FROM companies WHERE id = $1::uuid`,
      [cid]
    );
    return normalizeFieldReportingMode(r.rows[0]?.mode);
  } catch {
    return "vet_only";
  }
}

async function persistUserToDb(row) {
  if (!hasDb()) return;
  const companyId = row.companyId ?? DEFAULT_COMPANY_ID;
  const authSource = row.authSource === "cleva" ? "cleva" : "local";
  await dbQuery(
    `INSERT INTO users (
      id, email, full_name, role, password_hash, business_unit_access,
      can_view_sensitive_financial, department_keys, page_access, company_id, auth_source,
      must_change_password
    )
    VALUES (
      $1::uuid, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::uuid, $11, $12
    )
    ON CONFLICT (id) DO UPDATE SET
      email = EXCLUDED.email,
      full_name = EXCLUDED.full_name,
      role = EXCLUDED.role,
      password_hash = EXCLUDED.password_hash,
      business_unit_access = EXCLUDED.business_unit_access,
      can_view_sensitive_financial = EXCLUDED.can_view_sensitive_financial,
      department_keys = EXCLUDED.department_keys,
      page_access = EXCLUDED.page_access,
      company_id = COALESCE(EXCLUDED.company_id, users.company_id),
      auth_source = EXCLUDED.auth_source,
      must_change_password = EXCLUDED.must_change_password`,
    [
      row.id,
      row.email,
      row.displayName,
      row.role,
      row.passwordHash,
      row.businessUnitAccess,
      Boolean(row.canViewSensitiveFinancial),
      JSON.stringify(Array.isArray(row.departmentKeys) ? row.departmentKeys : []),
      JSON.stringify(normalizePageAccess(row.pageAccess, PAGE_ACCESS_KEYS)),
      companyId,
      authSource,
      Boolean(row.mustChangePassword),
    ]
  );
}

/** Active users as kept in memory: all of them, or only those with this email. */
async function loadUsersFromDb(email = null) {
  const result = await dbQuery(
    `SELECT
      u.id::text AS id,
      COALESCE(u.email, '') AS email,
      COALESCE(u.full_name, u.email, 'User') AS "displayName",
      COALESCE(u.role, 'laborer') AS role,
      COALESCE(u.password_hash, '') AS "passwordHash",
      COALESCE(u.business_unit_access, 'farm') AS "businessUnitAccess",
      COALESCE(u.can_view_sensitive_financial, false) AS "canViewSensitiveFinancial",
      COALESCE(u.department_keys, '[]'::jsonb) AS "departmentKeys",
      COALESCE(u.page_access, '[]'::jsonb) AS "pageAccess",
      u.company_id::text AS "companyId",
      c.slug AS "companySlug",
      c.name AS "companyName",
      COALESCE(u.auth_source, 'local') AS "authSource",
      COALESCE(u.must_change_password, false) AS "mustChangePassword"
    FROM users u
    LEFT JOIN companies c ON c.id = u.company_id
    WHERE u.is_active IS NOT FALSE AND ($1::text IS NULL OR lower(u.email) = $1::text)
    ORDER BY u.created_at ASC NULLS LAST`,
    [email]
  );
  return result.rows.map((row) => ({
    id: String(row.id),
    email: String(row.email).toLowerCase(),
    displayName: String(row.displayName),
    passwordHash: String(row.passwordHash ?? ""),
    role: String(row.role ?? "laborer"),
    businessUnitAccess: String(row.businessUnitAccess ?? "farm"),
    canViewSensitiveFinancial: Boolean(row.canViewSensitiveFinancial),
    departmentKeys: parseStringArray(row.departmentKeys, []),
    pageAccess: normalizePageAccess(parseStringArray(row.pageAccess, []), PAGE_ACCESS_KEYS),
    companyId: row.companyId ? String(row.companyId) : DEFAULT_COMPANY_ID,
    companySlug: row.companySlug ? String(row.companySlug) : "default-farm",
    companyName: row.companyName ? String(row.companyName) : "Default farm",
    authSource: row.authSource === "cleva" ? "cleva" : "local",
    mustChangePassword: Boolean(row.mustChangePassword),
  }));
}

async function syncUsersFromDbToMemory() {
  if (!hasDb()) return 0;
  const users = await loadUsersFromDb();
  usersById.clear();
  usersByEmail.clear();
  for (const user of users) upsertUser(user);
  return users.length;
}

const findUserByEmail = createUserLookup({ hasDb, usersByEmail, usersById, loadUsersFromDb, upsertUser });

function updateUserRecord(existing, patch) {
  const next = {
    ...existing,
    ...patch,
  };
  usersById.set(next.id, next);
  if (String(existing.email).toLowerCase() !== String(next.email).toLowerCase()) {
    usersByEmail.delete(String(existing.email).toLowerCase());
    usersByEmail.set(String(next.email).toLowerCase(), next.id);
  }
  return next;
}

function seedUsers() {
  const demoCompany = {
    companyId: DEFAULT_COMPANY_ID,
    companySlug: "default-farm",
    companyName: "Default farm",
  };
  const seed = [
    {
      id: "usr_super",
      email: "superuser@demo.com",
      displayName: "Superuser",
      passwordHash: hashPassword("demo"),
      role: "superuser",
      businessUnitAccess: "both",
      canViewSensitiveFinancial: true,
      departmentKeys: [],
      ...demoCompany,
    },
    {
      id: "usr_mgr",
      email: "manager@demo.com",
      displayName: "Operations Manager",
      passwordHash: hashPassword("demo"),
      role: "manager",
      businessUnitAccess: "both",
      canViewSensitiveFinancial: false,
      departmentKeys: [],
      ...demoCompany,
    },
    {
      id: "usr_lab",
      email: "laborer@demo.com",
      displayName: "Coop Laborer",
      passwordHash: hashPassword("demo"),
      role: "laborer",
      businessUnitAccess: "farm",
      canViewSensitiveFinancial: false,
      departmentKeys: ["dispatch"],
      ...demoCompany,
    },
    {
      id: "usr_vet",
      email: "vet@demo.com",
      displayName: "Lead Vet",
      passwordHash: hashPassword("demo"),
      role: "vet_manager",
      businessUnitAccess: "farm",
      canViewSensitiveFinancial: false,
      departmentKeys: [],
      ...demoCompany,
    },
    {
      id: "usr_scout",
      email: "scout@demo.com",
      displayName: "Field Scout",
      passwordHash: hashPassword("demo"),
      role: "vet",
      businessUnitAccess: "farm",
      canViewSensitiveFinancial: false,
      departmentKeys: [],
      ...demoCompany,
    },
    {
      id: "usr_sales",
      email: "sales@demo.com",
      displayName: "Sales Coordinator",
      passwordHash: hashPassword("demo"),
      role: "sales_coordinator",
      businessUnitAccess: "farm",
      canViewSensitiveFinancial: false,
      departmentKeys: [],
      pageAccess: [...PAGE_ACCESS_KEYS],
      ...demoCompany,
    },
    {
      id: "usr_inv",
      email: "investor@demo.com",
      displayName: "LP Investor",
      passwordHash: hashPassword("demo"),
      role: "investor",
      businessUnitAccess: "clevacredit",
      canViewSensitiveFinancial: true,
      departmentKeys: ["investor_memo"],
      ...demoCompany,
    },
  ];
  seed.forEach(upsertUser);
}

function ensureDemoUsersForNonProd() {
  if (!DEMO_USERS_ENABLED) return;
  seedUsers();
}

const REQUIRED_PRODUCTION_SUPERUSERS = [
  {
    email: "george@clevagroup.africa",
    displayName: "George",
    password: "User1@123",
  },
  {
    email: "georgeniyonshuti@gmail.com",
    displayName: "George Niyonshuti",
    password: "User1@123",
  },
];

/** Former seed emails that must not remain platform superuser. */
const LEGACY_PRODUCTION_SUPERUSER_EMAILS = ["george@clevacredit.com"];

async function ensureRequiredProductionSuperusers() {
  if (!IS_PRODUCTION || !hasDb()) return 0;
  let upserted = 0;

  for (const requiredUser of REQUIRED_PRODUCTION_SUPERUSERS) {
    const email = String(requiredUser.email).trim().toLowerCase();
    const existingId = usersByEmail.get(email);
    const existing = existingId ? usersById.get(existingId) : null;
    if (!existing) {
      const prior = await dbQuery(
        `SELECT id::text AS id, is_active FROM users WHERE lower(email) = $1`,
        [email]
      );
      if (prior.rows.length > 0 && prior.rows.every((r) => r.is_active === false)) continue;
    }
    const row = {
      id: existing?.id ?? crypto.randomUUID(),
      email,
      displayName: requiredUser.displayName,
      passwordHash: hashPassword(requiredUser.password),
      role: "superuser",
      businessUnitAccess: "both",
      canViewSensitiveFinancial: true,
      departmentKeys: [],
      pageAccess: [...PAGE_ACCESS_KEYS],
      companyId: existing?.companyId || DEFAULT_COMPANY_ID,
      companySlug: existing?.companySlug || "default-farm",
      companyName: existing?.companyName || "Default farm",
    };
    try {
      await persistUserToDb(row);
      upsertUser(row);
      upserted += 1;
    } catch (e) {
      console.error("[ERROR]", "[startup] required superuser ensure:", e instanceof Error ? e.message : e);
    }
  }

  for (const legacyEmail of LEGACY_PRODUCTION_SUPERUSER_EMAILS) {
    const email = legacyEmail.trim().toLowerCase();
    const existingId = usersByEmail.get(email);
    const existing = existingId ? usersById.get(existingId) : null;
    if (!existing || existing.role !== "superuser") continue;
    const demoted = {
      ...existing,
      role: "company_admin",
      authSource: existing.authSource || "local",
    };
    try {
      await persistUserToDb(demoted);
      upsertUser(demoted);
      console.warn("[startup] demoted legacy platform superuser:", email);
    } catch (e) {
      console.error("[ERROR]", "[startup] demote legacy superuser:", e instanceof Error ? e.message : e);
    }
  }
  return upserted;
}

if (DEMO_USERS_ENABLED) {
  ensureDemoUsersForNonProd();
}

function newSessionId() {
  return crypto.randomBytes(32).toString("hex");
}

function getTokenFromRequest(req) {
  const h = req.headers.authorization;
  return h?.startsWith("Bearer ") ? h.slice("Bearer ".length).trim() : null;
}

function getSessionFromRequest(req) {
  const token = getTokenFromRequest(req);
  if (!token) return null;
  const s = sessions.get(token);
  if (!s || s.exp < Date.now()) return null;
  return s;
}

function getUserFromRequest(req) {
  const s = getSessionFromRequest(req);
  if (!s) return null;
  return usersById.get(s.userId) ?? null;
}

const companyRefusalFor = createCompanyGate((sql, params) => dbQuery(sql, params));

function requireAuth(req, res, next) {
  const u = getUserFromRequest(req);
  if (!u) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  req.authUser = u;
  void (async () => {
    // Signing out always works, also while the company is locked.
    if (authIsSuperuser({ role: u.role }) || req.originalUrl === "/api/auth/logout") {
      next();
      return;
    }
    const companyId = u.companyId ?? null;
    if (!companyId || !hasDb()) {
      next();
      return;
    }
    const refusal = await companyRefusalFor(companyId, u.role);
    if (refusal) {
      res.status(refusal.status).json(refusal.body);
      return;
    }
    next();
  })();
}

function requireSameCompany(req, res, next) {
  const userCompanyId = req.authUser?.companyId ?? null;
  const requested =
    req.body?.company_id ??
    req.body?.companyId ??
    req.params?.company_id ??
    req.params?.companyId ??
    req.query?.company_id ??
    req.query?.companyId ??
    null;
  if (requested && userCompanyId && String(requested) !== String(userCompanyId)) {
    res.status(403).json({ error: "Forbidden: you cannot access another company's data" });
    return;
  }
  next();
}

function requireSuperuser(req, res, next) {
  if (req.authUser?.role !== "superuser") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  next();
}

function requireUserManagementAccess(req, res, next) {
  if (!isUserManagementAdmin(req.authUser)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  next();
}

function requireCompanyAdminUp(req, res, next) {
  if (isPlatformSuperuser(req.authUser) || isCompanyAdmin(req.authUser)) {
    next();
    return;
  }
  res.status(403).json({ error: "Forbidden" });
}

function isManagerTierRole(role) {
  return role === "superuser" || role === "manager" || role === "company_admin";
}

function requireManagerOrSuperuser(req, res, next) {
  if (isManagerTierRole(req.authUser?.role)) {
    next();
    return;
  }
  res.status(403).json({ error: "Forbidden" });
}

function requireLeadVetUp(req, res, next) {
  const r = req.authUser?.role;
  if (r === "vet_manager" || isManagerTierRole(r)) {
    next();
    return;
  }
  res.status(403).json({ error: "Forbidden" });
}

function requireVetUp(req, res, next) {
  const r = req.authUser?.role;
  if (r === "vet" || r === "vet_manager" || isManagerTierRole(r)) {
    next();
    return;
  }
  res.status(403).json({ error: "Forbidden" });
}

function requireLaborer(req, res, next) {
  if (!canUseLaborerTranslate(req.authUser)) {
    res.status(403).json({ error: "Only field operations accounts may use this translation endpoint" });
    return;
  }
  next();
}

/** Gemini (Google AI) — set GEMINI_API_KEY in the environment for Kinyarwanda UI translation */
const translateCache = new Map();
const TRANSLATE_CACHE_MAX = 2000;

async function geminiTranslateToKinyarwanda(text) {
  const key = process.env.GEMINI_API_KEY;
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return { translation: "", usedGemini: false, cached: false };

  if (!key) {
    // PROD-SAFE: sanitized logging
    console.error("[ERROR]", "[translate] GEMINI_API_KEY is not set; returning original text");
    return { translation: trimmed, usedGemini: false, cached: false };
  }

  const cacheKey = `rw:${crypto.createHash("sha256").update(trimmed).digest("hex")}`;
  if (translateCache.has(cacheKey)) {
    return { translation: translateCache.get(cacheKey), usedGemini: true, cached: true };
  }

  const prompt =
    "Translate the following user interface line for a junior poultry veterinarian field app in Rwanda.\n" +
    "Target language: Kinyarwanda (Ikinyarwanda).\n" +
    "Audience: junior vet working in poultry barns — short, field-friendly phrasing.\n" +
    "Style glossary (match tone; do not copy unless the source matches):\n" +
    "- itsinda = flock, ibiryo = feed, raporo = report, umuveterineri = vet, imiti = medicine\n" +
    "- izapfuye = mortality/dead birds, gusura = visit, ikiraro = house/barn\n" +
    "Preserve placeholders like {min}, {max}, numbers, units (kg, L, h, °C, %, ml) and ISO dates exactly.\n" +
    "Do not explain; output only the Kinyarwanda translation.\n\n" +
    `Text:\n${trimmed}`;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(key)}`;

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.15, maxOutputTokens: 1024 },
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      // PROD-SAFE: sanitized logging
      console.error("[ERROR]", "[translate] Gemini HTTP", res.status);
      return { translation: trimmed, usedGemini: false, cached: false };
    }

    const data = await res.json();
    let out = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? trimmed;
    out = out.replace(/^["“”']+|["“”']+$/g, "");

    if (translateCache.size > TRANSLATE_CACHE_MAX) translateCache.clear();
    translateCache.set(cacheKey, out);

    return { translation: out || trimmed, usedGemini: true, cached: false };
  } catch (e) {
    // PROD-SAFE: sanitized logging
    console.error("[ERROR]", "[translate] Gemini fetch error");
    return { translation: trimmed, usedGemini: false, cached: false };
  }
}

function hasFarmAccess(user) {
  if (!user) return false;
  const a = user.businessUnitAccess;
  return a === "farm" || a === "both";
}

function requireFarmAccess(req, res, next) {
  if (!hasFarmAccess(req.authUser)) {
    res.status(403).json({ error: "Farm access required" });
    return;
  }
  next();
}

function hasClevaWorkspace(user) {
  if (!user) return false;
  if (user.role === "superuser") return true;
  const a = user.businessUnitAccess;
  return a === "clevacredit" || a === "both";
}

function requireClevaWorkspace(req, res, next) {
  if (!hasClevaWorkspace(req.authUser)) {
    res.status(403).json({ error: "Clevafarm Finance workspace access required" });
    return;
  }
  next();
}

const FLOCK_ACTION_MIN_ROLE = {
  "flock.view": "laborer",
  "flock.create": "vet_manager",
  "treatment.execute": "vet",
  "weighin.record": "vet",
  "mortality.record": "laborer",
  "slaughter.schedule": "vet_manager",
  "slaughter.record": "vet_manager",
  "flock.close": "vet_manager",
  "alert.acknowledge": "vet_manager",
};

const ROLE_RANK = {
  laborer: 1,
  dispatcher: 1,
  procurement_officer: 1,
  sales_coordinator: 1,
  vet: 2,
  vet_manager: 3,
  manager: 3,
  company_admin: 4,
  investor: 0,
  superuser: 99,
};

function actionAllowed(user, action) {
  if (!user) return false;
  if (user.role === "superuser") return true;
  const minRole = FLOCK_ACTION_MIN_ROLE[action];
  if (!minRole) return false;
  const userRank = ROLE_RANK[user.role] ?? -1;
  const minRank = ROLE_RANK[minRole] ?? 999;
  return userRank >= minRank;
}

function denyAction(res, action, blockedBy = null) {
  const requiredRole = FLOCK_ACTION_MIN_ROLE[action] ?? "manager";
  res.status(403).json({
    error: `Forbidden for action ${action}`,
    requiredRole,
    blockedBy,
    suggestedAction: `Request a ${requiredRole} or higher user to perform this action.`,
  });
}

function requireAction(action, blockedByResolver = null) {
  return (req, res, next) => {
    if (!actionAllowed(req.authUser, action)) {
      const blockedBy = typeof blockedByResolver === "function" ? blockedByResolver(req) : blockedByResolver;
      denyAction(res, action, blockedBy ?? null);
      return;
    }
    next();
  };
}

function needsApproval(user) {
  if (!user) return true;
  const r = ROLE_RANK[user.role] ?? -1;
  return r < ROLE_RANK["vet_manager"];
}

function isVetOrAbove(user) {
  if (!user) return false;
  return (ROLE_RANK[user.role] ?? -1) >= ROLE_RANK["vet"];
}

/** Laborer / dispatcher / junior vet (vet + department) need manager review on round check-ins. */
function needsFieldCheckinApproval(user) {
  if (!user) return true;
  if (user.role === "laborer" || user.role === "dispatcher") return true;
  if (user.role === "vet" && Array.isArray(user.departmentKeys) && user.departmentKeys.includes("junior_vet")) {
    return true;
  }
  return false;
}

function canEditCheckinSchedule(user) {
  if (!user) return false;
  return ["superuser", "manager", "company_admin", "vet_manager", "vet"].includes(user.role);
}

function requireCheckinScheduleEditor(req, res, next) {
  if (!canEditCheckinSchedule(req.authUser)) {
    res.status(403).json({ error: "Only management, vet, or superuser can edit schedule" });
    return;
  }
  next();
}

function canManageLogScheduleAndPayroll(user) {
  if (!user) return false;
  return ["superuser", "manager", "company_admin", "vet_manager"].includes(user.role);
}

function requireLogScheduleEditor(req, res, next) {
  if (!canManageLogScheduleAndPayroll(req.authUser)) {
    res.status(403).json({ error: "Only manager, vet manager, or superuser" });
    return;
  }
  next();
}

function requirePayrollApprover(req, res, next) {
  if (!canManageLogScheduleAndPayroll(req.authUser)) {
    res.status(403).json({ error: "Only manager, vet manager, or superuser can approve payroll" });
    return;
  }
  next();
}

function requirePayrollPaymentDecisionAccess(req, res, next) {
  if (!canManageLogScheduleAndPayroll(req.authUser)) {
    res.status(403).json({ error: "Only manager, vet manager, or superuser can make payroll payment decisions." });
    return;
  }
  next();
}

/** Africa/Kigali calendar date YYYY-MM-DD */
function kigaliYmd(d) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Kigali", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

function minutesSinceMidnightKigali(d) {
  const s = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Kigali",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
  const [hh, mm] = String(s).split(/[.:]/).map(Number);
  return (hh || 0) * 60 + (mm || 0);
}

function parseTimeToMinutes(t) {
  const s = String(t ?? "00:00");
  const [h, m] = s.split(":").map((x) => Number(x));
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

/** Submission instant is on-time if its Kigali time-of-day falls in [open, close] (supports overnight). */
function isSubmissionWithinPayrollWindow(submittedAtIso, windowOpen, windowClose) {
  const d = new Date(submittedAtIso);
  const sub = minutesSinceMidnightKigali(d);
  const o = parseTimeToMinutes(windowOpen);
  const c = parseTimeToMinutes(windowClose);
  if (c >= o) return sub >= o && sub <= c;
  return sub >= o || sub <= c;
}

function windowHasEndedForKigaliDay(sched, now = new Date()) {
  const sub = minutesSinceMidnightKigali(now);
  const o = parseTimeToMinutes(sched.windowOpen);
  const c = parseTimeToMinutes(sched.windowClose);
  if (c >= o) return sub > c;
  return sub > c && sub < o;
}

/** @type {Array<{ id: string, flockId: string, role: string, intervalHours: number, windowOpen: string, windowClose: string, createdAt: string }>} */
const logSchedules = [];

/** @type {Array<{ id: string, userId: string, logId: string, logType: string, rwfDelta: number, reason: string, periodStart: string, periodEnd: string, approvedBy: string | null, approvedAt: string | null, createdAt: string, submittedAt: string, onTime: boolean | null }>} */
const payrollImpacts = [];

/** @type {Array<{ id: string, flockId: string, at: string, diseaseOrReason: string, medicineName: string, dose: number, doseUnit: string, route: string, durationDays: number, withdrawalDays: number, notes: string, administeredByUserId: string }>} */
const flockTreatments = [];

/** @type {Array<{ id: string, flockId: string, at: string, birdsSlaughtered: number, avgLiveWeightKg: number, avgCarcassWeightKg: number | null, notes: string, enteredByUserId: string }>} */
const slaughterEvents = [];

/** @type {Array<{ id: string, type: "procurement_receipt"|"feed_consumption"|"adjustment", flockId: string, at: string, quantityKg: number, deltaKg: number, unitCostRwfPerKg: number | null, reason: string, reference: string, actorUserId: string, approvedByUserId: string | null, approvedAt: string | null }>} */
const inventoryTransactions = [];

const payrollMissedKeys = new Set();

function seedLogScheduleDemo() {
  logSchedules.push({
    id: "ls_demo_001",
    flockId: "flock_demo_001",
    role: "laborer",
    logType: "check_in",
    intervalHours: 8,
    windowOpen: "06:00",
    windowClose: "20:00",
    createdAt: new Date().toISOString(),
  });
}
if (!IS_PRODUCTION) {
  seedLogScheduleDemo();
}

function isFieldPayrollViewer(user) {
  if (!user) return false;
  if (user.role === "laborer" || user.role === "dispatcher" || user.role === "vet") return true;
  if (Array.isArray(user.departmentKeys) && user.departmentKeys.includes("junior_vet")) return true;
  return false;
}

/** @param {"check_in"|"feed_entry"} bucket */
function findFieldDayPayrollRow(userId, flockId, ymd, bucket) {
  return payrollImpacts.find(
    (p) =>
      p.userId === userId &&
      sameFlockId(p.flockId, flockId) &&
      p.periodStart === ymd &&
      p.logType === bucket &&
      typeof p.reason === "string" &&
      !p.reason.startsWith("Missed")
  );
}

function findPayrollByLog(userId, logId, logType) {
  return payrollImpacts.find(
    (p) => p.userId === userId && p.logId === logId && p.logType === logType
  );
}

/** Remove auto payroll lines tied to a specific log (e.g. reject a pending check-in that wrongly accrued credit). */
async function removePayrollImpactByLog(logId, logType) {
  if (hasDb()) {
    try {
      await dbQuery(`DELETE FROM payroll_impact WHERE log_id = $1 AND log_type = $2`, [String(logId), String(logType)]);
    } catch (e) {
      console.error("[ERROR]", "[db] payroll_impact DELETE by log:", e instanceof Error ? e.message : e);
    }
  }
  for (let i = payrollImpacts.length - 1; i >= 0; i--) {
    if (String(payrollImpacts[i].logId) === String(logId) && payrollImpacts[i].logType === logType) {
      payrollImpacts.splice(i, 1);
    }
  }
}

/** @param {"check_in"|"feed_entry"} bucket */
function hasPayrollFieldCreditForBucket(userId, flockId, ymd, bucket) {
  return Boolean(findFieldDayPayrollRow(userId, flockId, ymd, bucket));
}

/**
 * @param {"check_in"|"feed_entry"} bucket
 */
function hasMissedFieldPayroll(userId, flockId, ymd, bucket) {
  return payrollImpacts.some((p) => {
    if (p.userId !== userId || !sameFlockId(p.flockId, flockId) || p.periodStart !== ymd) return false;
    if (typeof p.reason !== "string" || !p.reason.startsWith("Missed")) return false;
    const lid = String(p.logId ?? "");
    if (bucket === "check_in") {
      if (p.logType !== "check_in") return false;
      if (lid.startsWith("missed_checkin_")) return true;
      if (lid.startsWith("missed_feed_")) return false;
      return lid.startsWith("missed_");
    }
    if (bucket === "feed_entry") {
      if (p.logType !== "feed_entry") return false;
      return lid.startsWith("missed_feed_");
    }
    return false;
  });
}

function hasCheckinInWindowForUserOnDay(userId, flockId, ymd, sched) {
  for (const c of roundCheckins) {
    if (!sameFlockId(c.flockId, flockId) || c.laborerId !== userId) continue;
    if (kigaliYmd(new Date(c.at)) !== ymd) continue;
    if (isSubmissionWithinPayrollWindow(c.at, sched.windowOpen, sched.windowClose)) return true;
  }
  return false;
}

function hasFeedInWindowForUserOnDay(userId, flockId, ymd, sched) {
  for (const e of flockFeedEntries) {
    if (!sameFlockId(e.flockId, flockId) || e.enteredByUserId !== userId) continue;
    if (kigaliYmd(new Date(e.recordedAt)) !== ymd) continue;
    if (isSubmissionWithinPayrollWindow(e.recordedAt, sched.windowOpen, sched.windowClose)) return true;
  }
  return false;
}

function vetLogTimestamp(v) {
  return v.visitedAt ?? v.createdAt ?? (v.logDate ? `${v.logDate}T12:00:00Z` : null);
}

function hasVetLogInWindowForUserOnDay(userId, flockId, ymd, sched, { includePending = false } = {}) {
  for (const v of vetLogs) {
    if (!sameFlockId(v.flockId, flockId) || v.authorUserId !== userId) continue;
    const status = String(v.submissionStatus ?? "approved");
    if (status === "rejected") continue;
    if (!includePending && status === "pending_review") continue;
    const at = vetLogTimestamp(v);
    if (!at || kigaliYmd(new Date(at)) !== ymd) continue;
    if (isSubmissionWithinPayrollWindow(at, sched.windowOpen, sched.windowClose)) return true;
  }
  return false;
}

async function updatePayrollImpactAutoFieldsDb(row) {
  if (!hasDb() || !isPersistableUuid(row.id)) return;
  try {
    const fUuid = row.flockId && isPersistableUuid(row.flockId) ? row.flockId : null;
    await dbQuery(
      `UPDATE payroll_impact
          SET log_id = $2,
              log_type = $3,
              rwf_delta = $4::numeric,
              reason = $5,
              submitted_at = $6::timestamptz,
              on_time = $7,
              flock_id = COALESCE($8::uuid, flock_id)
        WHERE id = $1::uuid`,
      [row.id, row.logId, row.logType, row.rwfDelta, row.reason, row.submittedAt, row.onTime, fUuid]
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn("[WARN] PAYROLL PERSISTENCE FAILED — payroll_impact UPDATE (auto)", {
      payrollImpactId: row.id,
      message: msg,
    });
    console.error("[ERROR]", "[db] payroll_impact UPDATE (auto):", msg);
    throw e;
  }
}

async function updatePayrollImpactApprovalDb(row) {
  if (!hasDb() || !isPersistableUuid(row.id)) return;
  try {
    await dbQuery(
      `UPDATE payroll_impact SET approved_by = $2::uuid, approved_at = $3::timestamptz WHERE id = $1::uuid`,
      [row.id, row.approvedBy, row.approvedAt]
    );
  } catch (e) {
    console.error("[ERROR]", "[db] payroll_impact UPDATE (approve):", e instanceof Error ? e.message : e);
  }
}

async function createPayrollEntry({
  userId,
  logId,
  logType,
  submittedAtIso,
  flockId,
  onTime,
  rwfDelta,
  reason,
}) {
  const ymd = kigaliYmd(new Date(submittedAtIso));
  let id = `pi_${crypto.randomBytes(6).toString("hex")}`;
  const createdAtIso = new Date().toISOString();
  const row = {
    id,
    userId,
    logId,
    logType,
    rwfDelta,
    reason,
    periodStart: ymd,
    periodEnd: ymd,
    approvedBy: null,
    approvedAt: null,
    createdAt: createdAtIso,
    submittedAt: submittedAtIso,
    onTime,
    flockId: flockId ?? null,
  };
  if (hasDb() && isPersistableUuid(userId)) {
    try {
      const fUuid = flockId && isPersistableUuid(flockId) ? flockId : null;
      const ins = await dbQuery(
        `INSERT INTO payroll_impact (user_id, log_id, log_type, rwf_delta, reason, period_start, period_end, submitted_at, on_time, flock_id)
         VALUES ($1::uuid, $2, $3, $4::numeric, $5, $6::date, $7::date, $8::timestamptz, $9, $10::uuid)
         RETURNING id::text AS id, created_at AS "createdAt"`,
        [userId, logId, logType, rwfDelta, reason, ymd, ymd, submittedAtIso, onTime, fUuid]
      );
      const r0 = ins.rows[0];
      if (!r0?.id) {
        throw new Error("payroll_impact INSERT returned no row id");
      }
      row.id = String(r0.id);
      const ca = r0.createdAt;
      if (ca) row.createdAt = ca instanceof Date ? ca.toISOString() : String(ca);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("[ERROR]", "[db] payroll_impact INSERT:", msg);
      throw new Error(msg);
    }
  }
  payrollImpacts.unshift(row);
  appendAudit(userId, usersById.get(userId)?.role ?? "unknown", "payroll.impact.auto", "payroll_impact", row.id, {
    logType,
    logId,
    flockId,
    rwfDelta,
    onTime,
  });
  return row;
}

/**
 * @returns {{ payrollImpact: object | null, payrollSaved: boolean }}
 */
async function maybeAutoPayrollForSubmit(reqUser, flockId, logType, logId, submittedAtIso) {
  if (logType !== "check_in" && logType !== "feed_entry" && logType !== "vet_log") {
    return { payrollImpact: null, payrollSaved: true };
  }
  const schedLogType = logType === "vet_log" ? "vet_visit" : logType === "check_in" ? "check_in" : "check_in";
  const scheds = logSchedules.filter(
    (s) =>
      sameFlockId(s.flockId, flockId)
      && s.role === reqUser.role
      && (s.logType || "check_in") === schedLogType
  );
  const rates = systemConfig.getFieldPayrollRates();
  const ymd = kigaliYmd(new Date(submittedAtIso));
  const bucket = logType;

  if (logType === "vet_log") {
    const baseOnTime = rates.vetVisitRwf ?? rates.checkInRwf;
    const lateDed = rates.lateVetVisitDeductionRwf ?? rates.lateDeductionRwf;
    let onTime = true;
    let creditRwf = baseOnTime;
    let reason = "Vet visit credit (no payroll window configured for your role on this flock)";
    if (scheds.length > 0) {
      const s = scheds[0];
      onTime = isSubmissionWithinPayrollWindow(submittedAtIso, s.windowOpen, s.windowClose);
      creditRwf = onTime ? baseOnTime : Math.max(0, baseOnTime - lateDed);
      reason = onTime
        ? "On-time: vet visit within payroll window"
        : "Late vet visit: credit reduced per policy";
    }
    if (creditRwf <= 0) return { payrollImpact: null, payrollSaved: true };

    const byLog = findPayrollByLog(reqUser.id, logId, logType);
    if (byLog) {
      return { payrollImpact: byLog, payrollSaved: true };
    }

    try {
      const row = await createPayrollEntry({
        userId: reqUser.id,
        logId,
        logType,
        submittedAtIso,
        flockId,
        onTime,
        rwfDelta: creditRwf,
        reason,
      });
      return { payrollImpact: row, payrollSaved: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn(`PAYROLL PERSISTENCE FAILED for user ${reqUser.id}: ${msg}`);
      return { payrollImpact: null, payrollSaved: false };
    }
  }

  if (logType === "check_in") {
    // Use checkInRwf as the single source of truth (set by manager on the Payroll page).
    // lateDeductionRwf is stored alongside it in field_payroll_late_deduction_rwf.
    const baseOnTime = rates.checkInRwf;
    const lateDed = rates.lateDeductionRwf;
    let onTime = true;
    let creditRwf = baseOnTime;
    let reason = "Round check-in credit (no payroll window configured for your role on this flock)";
    if (scheds.length > 0) {
      const s = scheds[0];
      onTime = isSubmissionWithinPayrollWindow(submittedAtIso, s.windowOpen, s.windowClose);
      creditRwf = onTime ? baseOnTime : Math.max(0, baseOnTime - lateDed);
      reason = onTime
        ? "On-time: round check-in within payroll window"
        : "Late round check-in: credit reduced per policy";
    }
    if (creditRwf <= 0) return { payrollImpact: null, payrollSaved: true };

    const byLog = findPayrollByLog(reqUser.id, logId, logType);
    if (byLog) {
      return { payrollImpact: byLog, payrollSaved: true };
    }

    try {
      const row = await createPayrollEntry({
        userId: reqUser.id,
        logId,
        logType,
        submittedAtIso,
        flockId,
        onTime,
        rwfDelta: creditRwf,
        reason,
      });
      return { payrollImpact: row, payrollSaved: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn(`PAYROLL PERSISTENCE FAILED for user ${reqUser.id}: ${msg}`);
      return { payrollImpact: null, payrollSaved: false };
    }
  }

  /* feed_entry */
  const creditRwf = rates.feedRwf;
  if (creditRwf <= 0) return { payrollImpact: null, payrollSaved: true };
  let onTime = true;
  let reason = "Feed log credit (no payroll window configured for your role on this flock)";
  if (scheds.length > 0) {
    const s = scheds[0];
    onTime = isSubmissionWithinPayrollWindow(submittedAtIso, s.windowOpen, s.windowClose);
    if (!onTime) return { payrollImpact: null, payrollSaved: true };
    reason = "On-time: feed entry within payroll window";
  }

  const existing = findFieldDayPayrollRow(reqUser.id, flockId, ymd, bucket);
  if (existing) {
    if (existing.onTime && existing.rwfDelta > 0) return { payrollImpact: existing, payrollSaved: true };
    if (creditRwf > 0) {
      existing.logId = logId;
      existing.logType = logType;
      existing.submittedAt = submittedAtIso;
      existing.onTime = true;
      existing.rwfDelta = creditRwf;
      existing.reason = reason;
      if (!(existing.flockId != null)) existing.flockId = flockId;
      appendAudit(reqUser.id, reqUser.role, "payroll.impact.auto_upgrade", "payroll_impact", existing.id, {
        logType,
        logId,
        flockId,
        rwfDelta: creditRwf,
      });
      try {
        await updatePayrollImpactAutoFieldsDb(existing);
        return { payrollImpact: existing, payrollSaved: true };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.warn(`PAYROLL PERSISTENCE FAILED for user ${reqUser.id}: ${msg}`);
        return { payrollImpact: existing, payrollSaved: false };
      }
    }
    return { payrollImpact: existing, payrollSaved: true };
  }

  try {
    const row = await createPayrollEntry({
      userId: reqUser.id,
      logId,
      logType,
      submittedAtIso,
      flockId,
      onTime,
      rwfDelta: creditRwf,
      reason,
    });
    return { payrollImpact: row, payrollSaved: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn(`PAYROLL PERSISTENCE FAILED for user ${reqUser.id}: ${msg}`);
    return { payrollImpact: null, payrollSaved: false };
  }
}

function logOpsPipeline(action, step, meta = {}) {
  console.info("[OPS_PIPELINE]", action, step, meta);
}

async function handleRoundCheck({ reqUser, flockId, checkinId, submittedAtIso, submissionStatus = "approved" }) {
  logOpsPipeline("round_check", "start", { flockId, checkinId, userId: reqUser?.id ?? null, submissionStatus });
  let payrollImpact = null;
  let payrollSaved = true;
  if (submissionStatus === "approved") {
    const payroll = await maybeAutoPayrollForSubmit(reqUser, flockId, "check_in", checkinId, submittedAtIso);
    payrollImpact = payroll.payrollImpact;
    payrollSaved = payroll.payrollSaved;
    logOpsPipeline("round_check", "payroll_done", { flockId, checkinId, payrollSaved });
  } else {
    logOpsPipeline("round_check", "payroll_deferred", { flockId, checkinId, submissionStatus });
  }
  const flock = flocksById.get(flockId);
  const status = flock
    ? ((await checkinStatusPayloadWithFcrHint(flockId, reqUser?.role ?? null, reqUser)) ?? checkinStatusPayload(flock, reqUser?.role ?? null))
    : null;
  logOpsPipeline("round_check", "schedule_recomputed", { flockId, hasStatus: Boolean(status) });
  return { payrollImpact, payrollSaved, status };
}

async function handleMortalityLog({ flockId, mortalityId, submissionStatus, role = null, auditUser = null }) {
  logOpsPipeline("mortality_log", "start", { flockId, mortalityId, submissionStatus });
  const flock = flocksById.get(flockId);
  const status = flock ? checkinStatusPayload(flock, role) : null;
  const performance = await buildFlockPerformanceSummary(flockId);
  logOpsPipeline("mortality_log", "derived_recomputed", {
    flockId,
    mortalityId,
    mortalityToDate: performance?.mortalityToDate ?? null,
    birdsLiveEstimate: performance?.birdsLiveEstimate ?? null,
  });
  if (submissionStatus === "approved" && String(flockId ?? "").trim()) {
    await maybeAutoArchiveFlock(String(flockId), auditUser ? { userId: auditUser.id, role: auditUser.role } : null);
  }
  return { status, performance };
}

async function estimateBirdValueRwfForFlock(flockId) {
  if (!hasDb() || !isPersistableUuid(flockId)) return null;
  try {
    const r = await dbQuery(
      `SELECT initial_count AS "initialCount",
              purchase_cost_rwf AS "purchaseCostRwf",
              cost_per_chick_rwf AS "costPerChickRwf"
         FROM poultry_flocks
        WHERE id::text = $1
        LIMIT 1`,
      [flockId]
    );
    const row = r.rows?.[0];
    if (!row) return null;
    const explicitPerBird = Number(row.costPerChickRwf ?? 0);
    if (Number.isFinite(explicitPerBird) && explicitPerBird > 0) return explicitPerBird;
    const total = Number(row.purchaseCostRwf ?? 0);
    const count = Number(row.initialCount ?? 0);
    if (Number.isFinite(total) && total > 0 && Number.isFinite(count) && count > 0) {
      return total / count;
    }
  } catch {}
  return null;
}

function canLogTreatments(user) {
  return actionAllowed(user, "treatment.execute");
}

function canCreateProcurement(user) {
  if (!user) return false;
  return ["superuser", "manager", "company_admin", "vet_manager", "procurement_officer"].includes(user.role);
}

function canCreateFeedConsumption(user) {
  if (!user) return false;
  return ["superuser", "manager", "company_admin", "vet_manager", "laborer", "dispatcher"].includes(user.role);
}

function canCreateInventoryAdjustment(user) {
  if (!user) return false;
  return ["superuser", "manager", "company_admin"].includes(user.role);
}

function canEditInventoryRow(user, row) {
  if (!user || !row) return false;
  if (isManagerTierRole(user.role)) return true;
  if (user.role === "procurement_officer" && row.type === "procurement_receipt" && row.actorUserId === user.id) {
    const sameKigaliDay = kigaliYmd(new Date(row.at)) === kigaliYmd(new Date());
    return sameKigaliDay;
  }
  if ((user.role === "laborer" || user.role === "dispatcher") && row.type === "feed_consumption" && row.actorUserId === user.id) {
    const sameKigaliDay = kigaliYmd(new Date(row.at)) === kigaliYmd(new Date());
    return sameKigaliDay;
  }
  return false;
}

function requireTreatmentLogger(req, res, next) {
  if (!actionAllowed(req.authUser, "treatment.execute")) {
    denyAction(res, "treatment.execute");
    return;
  }
  next();
}

function requireSlaughterEventLogger(req, res, next) {
  if (!actionAllowed(req.authUser, "slaughter.record")) {
    denyAction(res, "slaughter.record");
    return;
  }
  next();
}

function csvEscape(v) {
  const s = String(v ?? "");
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function csvFromRows(headers, rows) {
  const lines = [
    headers.join(","),
    ...rows.map((r) => headers.map((h) => csvEscape(r[h])).join(",")),
  ];
  return lines.join("\n");
}

const INVENTORY_REASON_CODES = {
  procurement: ["supplier_delivery", "internal_transfer_in", "returned_stock", "other"],
  consumption: ["round_feed", "catchup_feed", "spillage_adjusted", "other"],
  adjustment: ["stock_count_correction", "damage_loss", "expired_feed", "other"],
};

const TREATMENT_REASON_CODES = [
  "routine_prevention",
  "suspected_infection",
  "confirmed_infection",
  "vet_directive",
  "other",
];

const SLAUGHTER_REASON_CODES = [
  "planned_market",
  "target_weight_reached",
  "emergency_cull",
  "partial_harvest",
  "other",
];

function hasDb() {
  return Boolean(dbPool);
}

async function dbQuery(sql, params = []) {
  if (!dbPool) throw new Error("Database pool not configured");
  return dbPool.query(sql, params);
}

/** One client for the whole callback: BEGIN, fn(q), COMMIT or ROLLBACK. Use this, never dbQuery("BEGIN"). */
const withDbTransaction = createWithDbTransaction(() => dbPool);

if (dbPool) {
  initErpnextDb(dbQuery);
  initClevaFarmSyncWorker(dbQuery, hasDb);
  initClevaFarmEmit(dbQuery, hasDb);
  initFlockLifecycleSync(dbQuery, hasDb);
  registerInboundEntityRefresh("feed_log", syncFlockFeedEntriesFromDb);
  registerInboundEntityRefresh("feed_inventory_transaction", syncInventoryTransactionsFromDb);
  initClevaFarmEntitiesRouter(dbQuery);
  initErpnextWebhookRouter(dbQuery);
  initErpnextConfigDb(dbQuery);
  initErpSiteKeysDb(dbQuery);
}

function parseOptionalIsoDate(value) {
  if (value == null || value === "") return null;
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

async function runMissedPayrollScan() {
  const now = new Date();
  const ymd = kigaliYmd(now);
  const rates = systemConfig.getFieldPayrollRates();
  const missCheck = -rates.missedCheckInRwf;
  const missFeed = -rates.missedFeedRwf;
  const missVetVisit = -rates.missedVetVisitRwf;
  const companyModeCache = new Map();
  for (const sched of logSchedules) {
    if (!flocksById.has(String(sched.flockId ?? ""))) continue;
    if (!windowHasEndedForKigaliDay(sched, now)) continue;
    const schedLogType = sched.logType || "check_in";
    const flock = flocksById.get(String(sched.flockId ?? ""));
    const flockCompanyId = flock?.companyId ?? DEFAULT_COMPANY_ID;
    let reportingMode = companyModeCache.get(flockCompanyId);
    if (reportingMode == null) {
      reportingMode = await companyFieldReportingMode(flockCompanyId);
      companyModeCache.set(flockCompanyId, reportingMode);
    }
    if (schedLogType === "check_in" && reportingMode === "vet_only") continue;
    for (const u of usersById.values()) {
      if (u.role !== sched.role) continue;
      if (!hasFarmAccess(u)) continue;

      if (schedLogType === "vet_visit") {
        const missVetKey = `missed_vet_visit|${sched.id}|${u.id}|${ymd}`;
        if (!payrollMissedKeys.has(missVetKey)) {
          const hasLog =
            hasVetLogInWindowForUserOnDay(u.id, sched.flockId, ymd, sched, { includePending: true });
          if (!hasLog) {
            if (!hasPayrollFieldCreditForBucket(u.id, sched.flockId, ymd, "vet_log")) {
              if (!hasMissedFieldPayroll(u.id, sched.flockId, ymd, "vet_log")) {
                if (missVetVisit !== 0) {
                  try {
                    await createPayrollEntry({
                      userId: u.id,
                      logId: `missed_vet_visit_${sched.id}_${ymd}`,
                      logType: "vet_log",
                      submittedAtIso: now.toISOString(),
                      flockId: sched.flockId,
                      onTime: false,
                      rwfDelta: missVetVisit,
                      reason: "Missed: no vet visit in payroll window",
                    });
                    payrollMissedKeys.add(missVetKey);
                  } catch (e) {
                    const msg = e instanceof Error ? e.message : String(e);
                    console.warn(`PAYROLL PERSISTENCE FAILED for user ${u.id}: ${msg}`);
                  }
                }
              }
            }
          }
        }
        continue;
      }

      const missCheckinKey = `missed_checkin|${sched.id}|${u.id}|${ymd}`;
      if (!payrollMissedKeys.has(missCheckinKey)) {
        if (!hasCheckinInWindowForUserOnDay(u.id, sched.flockId, ymd, sched)) {
          if (!hasPayrollFieldCreditForBucket(u.id, sched.flockId, ymd, "check_in")) {
            if (!hasMissedFieldPayroll(u.id, sched.flockId, ymd, "check_in")) {
              if (missCheck !== 0) {
                try {
                  await createPayrollEntry({
                    userId: u.id,
                    logId: `missed_checkin_${sched.id}_${ymd}`,
                    logType: "check_in",
                    submittedAtIso: now.toISOString(),
                    flockId: sched.flockId,
                    onTime: false,
                    rwfDelta: missCheck,
                    reason: "Missed: no round check-in in payroll window",
                  });
                  payrollMissedKeys.add(missCheckinKey);
                } catch (e) {
                  const msg = e instanceof Error ? e.message : String(e);
                  console.warn(`PAYROLL PERSISTENCE FAILED for user ${u.id}: ${msg}`);
                }
              }
            }
          }
        }
      }

      const missFeedKey = `missed_feed|${sched.id}|${u.id}|${ymd}`;
      if (!payrollMissedKeys.has(missFeedKey)) {
        if (!hasFeedInWindowForUserOnDay(u.id, sched.flockId, ymd, sched)) {
          if (!hasPayrollFieldCreditForBucket(u.id, sched.flockId, ymd, "feed_entry")) {
            if (!hasMissedFieldPayroll(u.id, sched.flockId, ymd, "feed_entry")) {
              if (missFeed !== 0) {
                try {
                  await createPayrollEntry({
                    userId: u.id,
                    logId: `missed_feed_${sched.id}_${ymd}`,
                    logType: "feed_entry",
                    submittedAtIso: now.toISOString(),
                    flockId: sched.flockId,
                    onTime: false,
                    rwfDelta: missFeed,
                    reason: "Missed: no feed entry in payroll window",
                  });
                  payrollMissedKeys.add(missFeedKey);
                } catch (e) {
                  const msg = e instanceof Error ? e.message : String(e);
                  console.warn(`PAYROLL PERSISTENCE FAILED for user ${u.id}: ${msg}`);
                }
              }
            }
          }
        }
      }
    }
  }
}

setInterval(() => {
  void runMissedPayrollScan().catch((e) =>
    console.error("[ERROR]", "[payroll] missed scan:", e instanceof Error ? e.message : e)
  );
}, 5 * 60 * 1000);

/** Until day (exclusive): for ageDays ∈ [prevUntil, untilDay) — first matching band wins */
const DEFAULT_CHECKIN_BANDS = [
  { untilDay: 7, intervalHours: 1 },
  { untilDay: 14, intervalHours: 2 },
  { untilDay: 21, intervalHours: 4 },
  { untilDay: 28, intervalHours: 6 },
  { untilDay: 40, intervalHours: 8 },
  { untilDay: 50, intervalHours: 12 },
  { untilDay: 9999, intervalHours: 24 },
];

/** @type {Map<string, object>} */
const flocksById = new Map();
/** @type {Map<string, { id: string, name: string, normalizedName: string }>} */
const suppliersByNormalized = new Map();
/** @type {Map<string, { id: string, name: string, normalizedName: string }>} */
const barnNamesByNormalized = new Map();

/** DB enum values used when syncing flocks from PostgreSQL to memory (see migrations on poultry_flock_status). */
const FLOCK_STATUS_SYNC = Object.freeze(["active", "planned", "archived", "failed"]);
const FLOCK_STATUS_RECOVERY_EXPECTED = Object.freeze([
  "planned",
  "active",
  "archived",
  "failed",
  "completed",
  "closed",
]);
let lastSuccessfulFlockSyncAt = null;
let lastFlockSyncError = null;
let hasEverSyncedFlocks = false;

/** @type {object | null} */
let breedStandardsFileCache = null;
function loadBreedStandardsFileOnly() {
  if (breedStandardsFileCache !== null) return breedStandardsFileCache;
  try {
    const p = path.join(__dirname, "..", "data", "breed_standards.json");
    breedStandardsFileCache = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    breedStandardsFileCache = { breeds: {} };
  }
  return breedStandardsFileCache;
}

function getMergedBreedStandards() {
  return systemConfig.mergeBreedStandardsFileWithDb(loadBreedStandardsFileOnly(), systemConfig.getBreedStandardsOverride());
}

function chickWeightKgDay0(breedCode) {
  const j = getMergedBreedStandards();
  const code = String(breedCode ?? "").trim() || "generic_broiler";
  const breeds = j.breeds ?? {};
  const b = breeds[code] ?? breeds.generic_broiler ?? {};
  const curve = b.curve_kg_avg_weight_by_day ?? {};
  const w = curve["0"] ?? curve[0];
  const n = Number(w);
  return Number.isFinite(n) && n > 0 ? n : 0.04;
}

function initialTotalWeightKgForFlock(flock) {
  const raw = Number(flock.initialWeightKg);
  if (Number.isFinite(raw) && raw > 0) return raw;
  const n = Math.max(1, Number(flock.initialCount) || 1);
  return n * chickWeightKgDay0(flock.breedCode);
}

/** @type {Array<object>} */
const roundCheckins = [];

/** @type {Array<object>} */
const flockFeedEntries = [];

/** @type {Array<object>} */
const mortalityEvents = [];

function totalFeedKgForFlock(flockId, cutoffMs = Number.POSITIVE_INFINITY) {
  const fid = String(flockId);
  let s = 0;
  for (const c of roundCheckins) {
    if (!sameFlockId(c.flockId, fid)) continue;
    if ((c.submissionStatus ?? "approved") === "rejected") continue;
    if (new Date(c.at).getTime() > cutoffMs) continue;
    s += Number(c.feedKg) || 0;
  }
  for (const e of flockFeedEntries) {
    if (!sameFlockId(e.flockId, fid)) continue;
    if ((e.submissionStatus ?? "approved") === "rejected") continue;
    if (new Date(e.recordedAt).getTime() > cutoffMs) continue;
    s += Number(e.feedKg) || 0;
  }
  return s;
}

function shouldCountMortalityForLiveEstimate(event) {
  if (!event) return false;
  if (event.affectsLiveCount === false) return false;
  const status = String(event.submissionStatus ?? "approved");
  return status === "approved";
}

/** Daily log mortality (legacy) — count toward live estimate when not draft/rejected. */
function shouldCountDailyLogMortality(log) {
  if (!log) return false;
  const vs = String(log.validationStatus ?? "draft");
  if (vs === "draft" || vs === "rejected") return false;
  const n = Number(log.mortality);
  return Number.isFinite(n) && n > 0;
}

function sameFlockId(a, b) {
  return String(a ?? "") === String(b ?? "");
}

/** Effective live birds for list depletion + auto-archive (matches performance summary rules). */
function effectiveBirdsLiveEstimate(flock) {
  const fid = String(flock.id);
  const mortalityFromEvents = mortalityEvents
    .filter((m) => sameFlockId(m.flockId, fid) && shouldCountMortalityForLiveEstimate(m))
    .reduce((sum, m) => sum + (Number(m.count) || 0), 0);
  const mortalityFromDaily = dailyLogs
    .filter((log) => sameFlockId(log.flockId, fid) && shouldCountDailyLogMortality(log))
    .reduce((sum, log) => sum + Math.max(0, Number(log.mortality) || 0), 0);
  const slaughterToDate = slaughterEvents
    .filter((s) => sameFlockId(s.flockId, fid))
    .reduce((sum, s) => sum + (Number(s.birdsSlaughtered) || 0), 0);
  const computed = Math.max(0, (Number(flock.initialCount) || 0) - mortalityFromEvents - mortalityFromDaily - slaughterToDate);
  if (flock.verifiedLiveCount != null && Number.isFinite(Number(flock.verifiedLiveCount))) {
    return Math.max(0, Math.floor(Number(flock.verifiedLiveCount)));
  }
  return computed;
}

function canViewArchivedFlocks(user) {
  if (!user) return false;
  const r = user.role;
  return r === "superuser" || r === "manager" || r === "company_admin" || r === "vet_manager";
}

async function getFlockByIdForUser(flockId, user, res) {
  const id = String(flockId ?? "").trim();
  if (!id) {
    res.status(404).json({ error: "Flock not found" });
    return null;
  }
  const hadCache = flocksById.has(id);
  let f = flocksById.get(id);
  if (!f && hasDb() && isPersistableUuid(id)) {
    try {
      f = await loadFlockByIdFromDbToMemory(id);
      if (f && !hadCache) {
        console.log("[INFO]", "[flock] getFlockByIdForUser hydrated from DB", id);
      }
    } catch (e) {
      console.error("[ERROR]", "[flock] getFlockByIdForUser DB hydrate:", e instanceof Error ? e.message : e);
    }
  }
  if (!f) {
    res.status(404).json({ error: "Flock not found" });
    return null;
  }
  if (String(f.status) === "archived" && !canViewArchivedFlocks(user)) {
    res.status(404).json({ error: "Flock not found" });
    return null;
  }
  if (!assertSameCompany(f, user)) {
    res.status(404).json({ error: "Flock not found" });
    return null;
  }
  return f;
}

async function getFlockForApi(req, res, paramName = "id") {
  return await getFlockByIdForUser(req.params[paramName], req.authUser, res);
}

function assertFlockNotArchivedForMutation(f, res) {
  if (String(f.status) === "archived") {
    res.status(400).json({ error: "This flock is archived and cannot be modified." });
    return false;
  }
  return true;
}

async function maybeAutoArchiveFlock(flockId, auditCtx = null) {
  const id = String(flockId);
  const f = flocksById.get(id);
  if (!f) return;
  if (String(f.status) === "archived") return;
  const live = effectiveBirdsLiveEstimate(f);
  if (live > 0) return;
  if (hasDb() && isPersistableUuid(id)) {
    try {
      await dbQuery(`UPDATE poultry_flocks SET status = 'archived', updated_at = now() WHERE id = $1::uuid AND status <> 'archived'`, [id]);
    } catch (e) {
      console.error("[ERROR]", "[flock] auto-archive db:", e instanceof Error ? e.message : e);
      return;
    }
  }
  flocksById.set(id, { ...f, status: "archived" });
  appendAudit(auditCtx?.userId ?? "system", auditCtx?.role ?? "system", "flock.auto_archive", "flock", id, {
    reason: "zero_live_birds",
  });
  clevaSync("flock", id);
}

async function syncFlockFeedEntriesFromDb() {
  if (!hasDb()) return;
  const preservedMemory = flockFeedEntries.filter((e) => !isPersistableUuid(String(e.id ?? "")));
  const r = await dbQuery(
    `SELECT id::text AS id,
            flock_id::text AS "flockId",
            recorded_at AS "recordedAt",
            feed_kg AS "feedKg",
            feed_type AS "feedType",
            COALESCE(notes, '') AS notes,
            entered_by_user_id::text AS "enteredByUserId",
            COALESCE(submission_status, 'approved') AS "submissionStatus",
            reviewed_by_user_id::text AS "reviewedByUserId",
            reviewed_at AS "reviewedAt",
            review_notes AS "reviewNotes"
       FROM flock_feed_entries
       ORDER BY recorded_at ASC`
  );
  flockFeedEntries.length = 0;
  for (const row of r.rows) {
    const ra = row.recordedAt;
    flockFeedEntries.push({
      id: String(row.id),
      flockId: String(row.flockId),
      recordedAt: ra instanceof Date ? ra.toISOString() : String(ra),
      feedKg: Number(row.feedKg) || 0,
      feedType: row.feedType != null ? String(row.feedType) : null,
      notes: String(row.notes ?? ""),
      enteredByUserId: String(row.enteredByUserId),
      submissionStatus: String(row.submissionStatus ?? "approved"),
      reviewedByUserId: row.reviewedByUserId != null ? String(row.reviewedByUserId) : null,
      reviewedAt: row.reviewedAt instanceof Date ? row.reviewedAt.toISOString() : row.reviewedAt != null ? String(row.reviewedAt) : null,
      reviewNotes: row.reviewNotes != null ? String(row.reviewNotes) : null,
    });
  }
  if (preservedMemory.length > 0) {
    flockFeedEntries.push(...preservedMemory);
  }
}

function upsertFeedEntryInMemory(row) {
  const id = String(row.id ?? "");
  if (!id) return;
  const normalized = {
    id,
    flockId: String(row.flockId),
    recordedAt: String(row.recordedAt),
    feedKg: Number(row.feedKg) || 0,
    feedType: row.feedType != null ? String(row.feedType) : null,
    notes: String(row.notes ?? ""),
    enteredByUserId: String(row.enteredByUserId),
    submissionStatus: String(row.submissionStatus ?? "approved"),
    reviewedByUserId: row.reviewedByUserId != null ? String(row.reviewedByUserId) : null,
    reviewedAt: row.reviewedAt != null ? String(row.reviewedAt) : null,
    reviewNotes: row.reviewNotes != null ? String(row.reviewNotes) : null,
  };
  const idx = flockFeedEntries.findIndex((e) => String(e.id) === id);
  if (idx >= 0) flockFeedEntries[idx] = normalized;
  else flockFeedEntries.push(normalized);
}

function isPersistableUuid(s) {
  if (s == null || typeof s !== "string") return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(s).trim());
}

function ymdFromPgDate(d) {
  if (d == null) return "";
  if (d instanceof Date) return d.toISOString().slice(0, 10);
  const t = String(d);
  return t.length >= 10 ? t.slice(0, 10) : t;
}

function normalizePgTimeToHhMm(t) {
  const s = String(t ?? "").trim();
  if (!s) return "00:00";
  const parts = s.split(":");
  const h = String(parts[0] ?? "0").padStart(2, "0");
  const m = String(parts[1] ?? "0").padStart(2, "0");
  return `${h}:${m}`;
}

async function syncLogSchedulesFromDb() {
  if (!hasDb()) return;
  const r = await dbQuery(
    `SELECT id::text AS id,
            flock_id::text AS "flockId",
            role,
            COALESCE(log_type, 'check_in') AS "logType",
            interval_hours AS "intervalHours",
            window_open::text AS "windowOpen",
            window_close::text AS "windowClose",
            created_at AS "createdAt"
       FROM log_schedule
      ORDER BY created_at ASC`
  );
  logSchedules.length = 0;
  for (const row of r.rows) {
    logSchedules.push({
      id: String(row.id),
      flockId: String(row.flockId),
      role: String(row.role),
      logType: String(row.logType || "check_in"),
      intervalHours: Number(row.intervalHours) || 24,
      windowOpen: normalizePgTimeToHhMm(row.windowOpen),
      windowClose: normalizePgTimeToHhMm(row.windowClose),
      createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt ?? new Date().toISOString()),
    });
  }
}

async function syncVetLogsFromDb() {
  if (!hasDb()) return;
  const r = await dbQuery(
    `SELECT id::text AS id,
            flock_id::text AS "flockId",
            author_user_id::text AS "authorUserId",
            log_date::text AS "logDate",
            COALESCE(submission_status, 'approved') AS "submissionStatus",
            visit_slot AS "visitSlot",
            visited_at AS "visitedAt",
            created_at AS "createdAt"
       FROM farm_vet_logs
      ORDER BY created_at ASC`
  );
  vetLogs.length = 0;
  for (const row of r.rows) {
    const visitedAt = row.visitedAt instanceof Date ? row.visitedAt.toISOString() : row.visitedAt;
    const createdAt = row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt ?? "");
    vetLogs.push({
      id: String(row.id),
      flockId: String(row.flockId),
      authorUserId: String(row.authorUserId),
      logDate: String(row.logDate ?? "").slice(0, 10),
      submissionStatus: String(row.submissionStatus ?? "approved"),
      visitSlot: row.visitSlot != null ? String(row.visitSlot) : null,
      visitedAt: visitedAt != null ? String(visitedAt) : null,
      createdAt,
    });
  }
}

async function syncCheckInsFromDb() {
  if (!hasDb()) return;
  const preservedMemory = roundCheckins.filter((c) => !isPersistableUuid(String(c.id ?? "")));
  const r = await dbQuery(
    `SELECT id::text AS id,
            flock_id::text AS "flockId",
            laborer_id::text AS "laborerId",
            at AS at,
            photo_url AS "photoUrl",
            photo_urls AS "photoUrls",
            coop_temperature_c AS "coopTemperatureC",
            feed_kg AS "feedKg",
            water_l AS "waterL",
            COALESCE(notes, '') AS notes,
            mortality_at_checkin AS "mortalityAtCheckin",
            COALESCE(feed_available, false) AS "feedAvailable",
            COALESCE(water_available, false) AS "waterAvailable",
            COALESCE(mortality_reported_in_mortality_log, false) AS "mortalityReportedInMortalityLog",
            COALESCE(submission_status, 'approved') AS "submissionStatus",
            reviewed_by_user_id::text AS "reviewedByUserId",
            reviewed_at AS "reviewedAt",
            review_notes AS "reviewNotes"
       FROM check_ins
       ORDER BY at ASC`
  );
  roundCheckins.length = 0;
  for (const row of r.rows) {
    const urls = row.photoUrls;
    const toStringArray = (v) => (Array.isArray(v) ? v.map(String).filter((x) => x.length > 20) : []);
    let photosFlockSign = [];
    let photosThermometer = [];
    let photosFeed = [];
    let photosWater = [];
    if (Array.isArray(urls)) {
      photosFlockSign = toStringArray(urls);
    } else if (urls && typeof urls === "object") {
      photosFlockSign = toStringArray(urls.flockSign ?? urls.photos);
      photosThermometer = toStringArray(urls.thermometer);
      photosFeed = toStringArray(urls.feed);
      photosWater = toStringArray(urls.water);
    }
    if (!photosFlockSign.length && row.photoUrl) photosFlockSign = [String(row.photoUrl)];
    const photos = [...photosFlockSign, ...photosThermometer, ...photosFeed, ...photosWater];
    const ra = row.at;
    roundCheckins.push({
      id: String(row.id),
      flockId: String(row.flockId),
      laborerId: String(row.laborerId),
      at: ra instanceof Date ? ra.toISOString() : String(ra),
      photos,
      photosFlockSign,
      photosThermometer,
      photosFeed,
      photosWater,
      photoUrl: row.photoUrl != null ? String(row.photoUrl) : photosFlockSign[0] ?? photos[0] ?? null,
      coopTemperatureC: row.coopTemperatureC == null ? null : Number(row.coopTemperatureC),
      feedKg: Number(row.feedKg) || 0,
      waterL: Number(row.waterL) || 0,
      notes: String(row.notes ?? ""),
      mortalityAtCheckin: Math.max(0, Number(row.mortalityAtCheckin) || 0),
      feedAvailable: Boolean(row.feedAvailable),
      waterAvailable: Boolean(row.waterAvailable),
      mortalityReportedInMortalityLog: Boolean(row.mortalityReportedInMortalityLog),
      submissionStatus: String(row.submissionStatus ?? "approved"),
      reviewedByUserId: row.reviewedByUserId != null ? String(row.reviewedByUserId) : null,
      reviewedAt: row.reviewedAt instanceof Date ? row.reviewedAt.toISOString() : row.reviewedAt != null ? String(row.reviewedAt) : null,
      reviewNotes: row.reviewNotes != null ? String(row.reviewNotes) : null,
    });
  }
  if (preservedMemory.length > 0) {
    roundCheckins.push(...preservedMemory);
  }
}

async function syncMortalityEventsFromDb() {
  if (!hasDb()) return;
  const preservedMemory = mortalityEvents.filter((m) => !isPersistableUuid(String(m.id ?? "")));
  const r = await dbQuery(
    `SELECT id::text AS id,
            flock_id::text AS "flockId",
            laborer_id::text AS "laborerId",
            at AS at,
            count,
            is_emergency AS "isEmergency",
            photos,
            COALESCE(notes, '') AS notes,
            linked_checkin_id::text AS "linkedCheckinId",
            source,
            COALESCE(submission_status, 'approved') AS "submissionStatus",
            COALESCE(affects_live_count, true) AS "affectsLiveCount",
            reviewed_by_user_id::text AS "reviewedByUserId",
            reviewed_at AS "reviewedAt",
            review_notes AS "reviewNotes",
            accounting_status AS "accountingStatus"
       FROM flock_mortality_events
       ORDER BY at ASC`
  );
  mortalityEvents.length = 0;
  for (const row of r.rows) {
    const ph = row.photos;
    let photos = [];
    if (Array.isArray(ph)) photos = ph.map((x) => String(x));
    else if (ph && typeof ph === "object") photos = Object.values(ph).map(String);
    const ra = row.at;
    mortalityEvents.push({
      id: String(row.id),
      flockId: String(row.flockId),
      laborerId: String(row.laborerId),
      at: ra instanceof Date ? ra.toISOString() : String(ra),
      count: Math.max(1, Number(row.count) || 0),
      isEmergency: Boolean(row.isEmergency),
      photos,
      notes: String(row.notes ?? ""),
      linkedCheckinId: row.linkedCheckinId != null ? String(row.linkedCheckinId) : null,
      source: String(row.source ?? "adhoc"),
      submissionStatus: String(row.submissionStatus ?? "approved"),
      affectsLiveCount: Boolean(row.affectsLiveCount),
      reviewedByUserId: row.reviewedByUserId != null ? String(row.reviewedByUserId) : null,
      reviewedAt: row.reviewedAt instanceof Date ? row.reviewedAt.toISOString() : row.reviewedAt != null ? String(row.reviewedAt) : null,
      reviewNotes: row.reviewNotes != null ? String(row.reviewNotes) : null,
      accountingStatus: row.accountingStatus != null ? String(row.accountingStatus) : null,
    });
  }
  if (preservedMemory.length > 0) {
    mortalityEvents.push(...preservedMemory);
  }
}

async function syncDailyLogsFromDb() {
  if (!hasDb()) return;
  const preservedMemory = dailyLogs.filter((log) => !isPersistableUuid(String(log.id ?? "")));
  const r = await dbQuery(
    `SELECT id::text AS id,
            flock_id::text AS "flockId",
            laborer_id::text AS "enteredByUserId",
            log_date::text AS "logDate",
            mortality,
            feed_intake_kg AS "feedIntakeKg",
            water_liters AS "waterLiters",
            temp_min_c AS "tempMinC",
            temp_max_c AS "tempMaxC",
            avg_weight_sample_kg AS "avgWeightSampleKg",
            COALESCE(notes, '') AS notes,
            mortality_pct_of_initial AS "mortalityPct",
            flagged_high_mortality AS "flaggedHighMortality",
            validation_status::text AS "validationStatus",
            submitted_at AS "submittedAt",
            created_at AS "createdAt"
       FROM poultry_daily_logs
       ORDER BY log_date ASC, created_at ASC`
  );
  dailyLogs.length = 0;
  for (const row of r.rows) {
    const pct = row.mortalityPct != null ? Number(row.mortalityPct) : 0;
    const warnings = [];
    if (pct >= 0.5) {
      warnings.push(`Mortality is ${pct.toFixed(2)}% of initial flock (≥ 0.5%).`);
    }
    if (pct >= 2) {
      warnings.push("Very high single-day mortality — would require vet manager approval in production.");
    }
    const validation = { warnings, mortalityPct: pct };
    const sa = row.submittedAt;
    const receivedAt =
      sa instanceof Date ? sa.toISOString() : sa != null ? String(sa) : new Date().toISOString();
    dailyLogs.push({
      id: String(row.id),
      flockId: String(row.flockId),
      logDate: String(row.logDate).slice(0, 10),
      mortality: Math.max(0, Number(row.mortality) || 0),
      feedIntakeKg: Number(row.feedIntakeKg) || 0,
      waterLiters: Number(row.waterLiters) || 0,
      tempMinC: row.tempMinC != null ? Number(row.tempMinC) : null,
      tempMaxC: row.tempMaxC != null ? Number(row.tempMaxC) : null,
      avgWeightSampleKg: row.avgWeightSampleKg != null ? Number(row.avgWeightSampleKg) : null,
      notes: String(row.notes ?? ""),
      receivedAt,
      validation,
      enteredByUserId: String(row.enteredByUserId),
      flaggedHighMortality: Boolean(row.flaggedHighMortality),
      validationStatus: row.validationStatus != null ? String(row.validationStatus) : "draft",
    });
  }
  if (preservedMemory.length > 0) {
    dailyLogs.push(...preservedMemory);
  }
}

async function syncPayrollImpactsFromDb() {
  if (!hasDb()) return;
  const r = await dbQuery(
    `SELECT id::text AS id,
            user_id::text AS "userId",
            log_id AS "logId",
            log_type AS "logType",
            rwf_delta::float AS "rwfDelta",
            COALESCE(reason, '') AS reason,
            period_start AS "periodStart",
            period_end AS "periodEnd",
            approved_by::text AS "approvedBy",
            approved_at AS "approvedAt",
            created_at AS "createdAt",
            submitted_at AS "submittedAt",
            on_time AS "onTime",
            flock_id::text AS "flockId"
       FROM payroll_impact
       ORDER BY created_at DESC`
  );
  payrollImpacts.length = 0;
  for (const row of r.rows) {
    const s = row.submittedAt;
    const c = row.createdAt;
    const a = row.approvedAt;
    payrollImpacts.push({
      id: String(row.id),
      userId: String(row.userId),
      logId: String(row.logId ?? ""),
      logType: String(row.logType ?? "daily_log"),
      rwfDelta: Number(row.rwfDelta) || 0,
      reason: String(row.reason ?? ""),
      periodStart: ymdFromPgDate(row.periodStart),
      periodEnd: ymdFromPgDate(row.periodEnd),
      approvedBy: row.approvedBy != null ? String(row.approvedBy) : null,
      approvedAt: a instanceof Date ? a.toISOString() : a != null ? String(a) : null,
      createdAt: c instanceof Date ? c.toISOString() : c != null ? String(c) : new Date().toISOString(),
      submittedAt: s instanceof Date ? s.toISOString() : s != null ? String(s) : new Date().toISOString(),
      onTime: row.onTime == null ? null : Boolean(row.onTime),
      flockId: row.flockId != null ? String(row.flockId) : null,
    });
  }
}

function mapInventoryRowFromDb(row) {
  const at = row.recordedAt;
  const approvedAt = row.approvedAt;
  return {
    id: String(row.id),
    type: String(row.type),
    flockId: row.flockId != null ? String(row.flockId) : null,
    at: at instanceof Date ? at.toISOString() : String(at),
    quantityKg: Number(row.quantityKg) || 0,
    deltaKg: Number(row.deltaKg) || 0,
    unitCostRwfPerKg:
      row.unitCostRwfPerKg == null ? null : Number(row.unitCostRwfPerKg),
    reason: String(row.reason ?? ""),
    reference: String(row.reference ?? ""),
    supplierName: row.supplierName != null ? String(row.supplierName) : null,
    actorUserId: String(row.actorUserId),
    approvedByUserId:
      row.approvedByUserId != null ? String(row.approvedByUserId) : null,
    approvedAt:
      approvedAt instanceof Date
        ? approvedAt.toISOString()
        : approvedAt != null
          ? String(approvedAt)
          : null,
    feedType: row.feedType != null ? String(row.feedType) : null,
    feedEntryId: row.feedEntryId != null ? String(row.feedEntryId) : null,
    accountingStatus: row.accountingStatus != null ? String(row.accountingStatus) : null,
    companyId: row.companyId != null ? String(row.companyId) : null,
  };
}

async function syncInventoryTransactionsFromDb() {
  if (!hasDb()) return;
  const preservedMemory = inventoryTransactions.filter((r) => !isPersistableUuid(String(r.id ?? "")));
  const r = await dbQuery(
    `SELECT id::text AS id,
            transaction_type AS type,
            flock_id::text AS "flockId",
            recorded_at AS "recordedAt",
            quantity_kg AS "quantityKg",
            delta_kg AS "deltaKg",
            unit_cost_rwf_per_kg AS "unitCostRwfPerKg",
            reason,
            reference,
            supplier_name AS "supplierName",
            actor_user_id::text AS "actorUserId",
            approved_by_user_id::text AS "approvedByUserId",
            approved_at AS "approvedAt",
            feed_type AS "feedType",
            feed_entry_id::text AS "feedEntryId",
            COALESCE(accounting_status, 'not_applicable') AS "accountingStatus",
            company_id::text AS "companyId"
       FROM farm_inventory_transactions
      ORDER BY recorded_at DESC, created_at DESC`
  );
  inventoryTransactions.length = 0;
  for (const row of r.rows) {
    inventoryTransactions.push(mapInventoryRowFromDb(row));
  }
  if (preservedMemory.length > 0) {
    inventoryTransactions.push(...preservedMemory);
  }
}

function rebuildPayrollMissedKeysFromLoadedPayroll() {
  payrollMissedKeys.clear();
  for (const p of payrollImpacts) {
    if (typeof p.reason !== "string" || !p.reason.startsWith("Missed")) continue;
    const lid = String(p.logId ?? "");
    const ymd = p.periodStart;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) continue;

    if (lid.startsWith("missed_checkin_")) {
      const rest = lid.slice("missed_checkin_".length);
      const ymd2 = rest.slice(-10);
      if (ymd2 !== ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd2)) continue;
      const schedId = rest.slice(0, -11);
      if (!schedId) continue;
      payrollMissedKeys.add(`missed_checkin|${schedId}|${p.userId}|${ymd}`);
      continue;
    }
    if (lid.startsWith("missed_feed_")) {
      const rest = lid.slice("missed_feed_".length);
      const ymd2 = rest.slice(-10);
      if (ymd2 !== ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd2)) continue;
      const schedId = rest.slice(0, -11);
      if (!schedId) continue;
      payrollMissedKeys.add(`missed_feed|${schedId}|${p.userId}|${ymd}`);
      continue;
    }
    if (lid.startsWith("missed_")) {
      const rest = lid.slice("missed_".length);
      const ymd2 = rest.slice(-10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd2) || ymd2 !== ymd) continue;
      const schedId = rest.slice(0, -11);
      if (!schedId) continue;
      payrollMissedKeys.add(`missed_checkin|${schedId}|${p.userId}|${ymd}`);
      payrollMissedKeys.add(`missed_feed|${schedId}|${p.userId}|${ymd}`);
    }
  }
}

function normalizeBands(bands) {
  if (!Array.isArray(bands) || bands.length === 0) return null;
  const out = bands
    .map((b) => ({
      untilDay: Math.max(1, Number(b.untilDay) || 0),
      intervalHours: Math.max(0.5, Math.min(168, Number(b.intervalHours) || 1)),
    }))
    .sort((a, b) => a.untilDay - b.untilDay);
  return out.length ? out : null;
}

function intervalHoursForAge(ageDays, flock) {
  const bands = flock.checkinBands?.length ? flock.checkinBands : DEFAULT_CHECKIN_BANDS;
  for (const b of bands) {
    if (ageDays < b.untilDay) return b.intervalHours;
  }
  return 24;
}

function flockAgeDays(flock, at = new Date()) {
  const p = new Date(`${flock?.placementDate ?? ""}T00:00:00`);
  const pMs = p.getTime();
  if (!Number.isFinite(pMs)) return 0;
  const ms = at.getTime() - pMs;
  return Math.max(0, Math.floor(ms / 86400000));
}

/** Avoid RangeError from `new Date(NaN).toISOString()` when upstream ms is invalid. */
function safeMsToIso(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return new Date().toISOString();
  const d = new Date(n);
  return Number.isFinite(d.getTime()) ? d.toISOString() : new Date().toISOString();
}

function normalizeSupplierName(name) {
  return String(name ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Upsert supplier in master source and return canonical record.
 * Falls back to in-memory list when DB is unavailable.
 * @param {string | null | undefined} rawName
 * @returns {Promise<{ id: string, name: string, normalizedName: string } | null>}
 */
async function upsertSupplierByName(rawName, companyId = DEFAULT_COMPANY_ID) {
  const cleaned = String(rawName ?? "").trim().replace(/\s+/g, " ");
  const normalized = normalizeSupplierName(cleaned);
  if (!cleaned || !normalized) return null;
  const scopedCompanyId = String(companyId ?? DEFAULT_COMPANY_ID);
  if (hasDb()) {
    try {
      const q = await dbQuery(
        `INSERT INTO farm_suppliers (name, normalized_name, company_id, updated_at)
         VALUES ($1, $2, $3::uuid, now())
         ON CONFLICT (company_id, normalized_name) DO UPDATE
           SET name = EXCLUDED.name,
               updated_at = now()
         RETURNING id::text AS id, name, normalized_name AS "normalizedName"`,
        [cleaned, normalized, scopedCompanyId]
      );
      const row = q.rows[0];
      if (row?.id) {
        const rec = { id: String(row.id), name: String(row.name), normalizedName: String(row.normalizedName) };
        suppliersByNormalized.set(rec.normalizedName, rec);
        clevaSync("farm_supplier", rec.id);
        return rec;
      }
    } catch {
      // During phased rollout, fallback to legacy in-memory behavior if table isn't ready yet.
    }
  }
  const existing = suppliersByNormalized.get(normalized);
  if (existing) return existing;
  const rec = { id: `sup_mem_${crypto.randomBytes(6).toString("hex")}`, name: cleaned, normalizedName: normalized };
  suppliersByNormalized.set(normalized, rec);
  return rec;
}

/**
 * Resolve supplier record from supplierId or supplierName.
 * @param {string | null} supplierId
 * @param {string | null} supplierName
 */
async function resolveSupplierForWrite(supplierId, supplierName, companyId = DEFAULT_COMPANY_ID) {
  const sid = String(supplierId ?? "").trim();
  if (sid && hasDb()) {
    try {
      const q = await dbQuery(
        `SELECT id::text AS id, name, normalized_name AS "normalizedName"
           FROM farm_suppliers
          WHERE id::text = $1
            AND company_id = $2::uuid
          LIMIT 1`,
        [sid, companyId]
      );
      const row = q.rows[0];
      if (row?.id) {
        const rec = { id: String(row.id), name: String(row.name), normalizedName: String(row.normalizedName) };
        suppliersByNormalized.set(rec.normalizedName, rec);
        return rec;
      }
    } catch {
      // Fallback to supplierName path below.
    }
  }
  return await upsertSupplierByName(supplierName, companyId);
}

/**
 * Upsert barn name in master list (same normalization rules as suppliers).
 * @param {string | null | undefined} rawName
 * @returns {Promise<{ id: string, name: string, normalizedName: string } | null>}
 */
async function upsertBarnByName(rawName) {
  const cleaned = String(rawName ?? "").trim().replace(/\s+/g, " ");
  const normalized = normalizeSupplierName(cleaned);
  if (!cleaned || !normalized) return null;
  if (hasDb()) {
    try {
      const q = await dbQuery(
        `INSERT INTO poultry_barn_names (name, normalized_name, updated_at)
         VALUES ($1, $2, now())
         ON CONFLICT (normalized_name) DO UPDATE
           SET name = EXCLUDED.name,
               updated_at = now()
         RETURNING id::text AS id, name, normalized_name AS "normalizedName"`,
        [cleaned, normalized]
      );
      const row = q.rows[0];
      if (row?.id) {
        const rec = { id: String(row.id), name: String(row.name), normalizedName: String(row.normalizedName) };
        barnNamesByNormalized.set(rec.normalizedName, rec);
        clevaSync("farm_barn", rec.id);
        return rec;
      }
    } catch {
      // Table may be missing during phased rollout.
    }
  }
  const existing = barnNamesByNormalized.get(normalized);
  if (existing) return existing;
  const rec = { id: `barn_mem_${crypto.randomBytes(6).toString("hex")}`, name: cleaned, normalizedName: normalized };
  barnNamesByNormalized.set(normalized, rec);
  return rec;
}

/**
 * Resolve barn from barnNameId or typed barn name.
 * @param {string | null} barnNameId
 * @param {string | null} barnName
 */
async function resolveBarnForWrite(barnNameId, barnName) {
  const bid = String(barnNameId ?? "").trim();
  if (bid && hasDb()) {
    try {
      const q = await dbQuery(
        `SELECT id::text AS id, name, normalized_name AS "normalizedName"
           FROM poultry_barn_names
          WHERE id::text = $1
          LIMIT 1`,
        [bid]
      );
      const row = q.rows[0];
      if (row?.id) {
        const rec = { id: String(row.id), name: String(row.name), normalizedName: String(row.normalizedName) };
        barnNamesByNormalized.set(rec.normalizedName, rec);
        return rec;
      }
    } catch {
      // Fallback to barnName path below.
    }
  }
  return await upsertBarnByName(barnName);
}

async function listBarnNames() {
  if (hasDb()) {
    try {
      const q = await dbQuery(
        `SELECT id::text AS id, name, normalized_name AS "normalizedName"
           FROM poultry_barn_names
          ORDER BY name ASC
          LIMIT 2000`
      );
      return q.rows.map((r) => ({
        id: String(r.id),
        name: String(r.name),
        normalizedName: String(r.normalizedName),
      }));
    } catch {
      // ignore
    }
  }
  return [...barnNamesByNormalized.values()].sort((a, b) => a.name.localeCompare(b.name));
}

async function listSuppliers(companyId = null) {
  if (hasDb()) {
    try {
      const params = [];
      let sql = `SELECT id::text AS id, name, normalized_name AS "normalizedName"
                   FROM farm_suppliers`;
      if (companyId) {
        params.push(companyId);
        sql += ` WHERE company_id = $${params.length}::uuid`;
      }
      sql += ` ORDER BY name ASC LIMIT 2000`;
      const q = await dbQuery(sql, params);
      return q.rows.map((r) => ({
        id: String(r.id),
        name: String(r.name),
        normalizedName: String(r.normalizedName),
      }));
    } catch {
      const legacy = await dbQuery(
        `SELECT DISTINCT btrim(name) AS name
         FROM (
           SELECT purchase_supplier AS name FROM poultry_flocks
           UNION ALL
           SELECT supplier_name AS name FROM farm_inventory_transactions
         ) src
         WHERE name IS NOT NULL AND btrim(name) <> ''
         ORDER BY btrim(name) ASC
         LIMIT 2000`
      ).catch(() => ({ rows: [] }));
      return (legacy.rows ?? []).map((r) => {
        const name = String(r.name);
        const normalizedName = normalizeSupplierName(name);
        return { id: `sup_legacy_${normalizedName}`, name, normalizedName };
      });
    }
  }
  return [...suppliersByNormalized.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function lastCheckinMs(flockId) {
  let best = -Infinity;
  let any = false;
  for (const c of roundCheckins) {
    if (!sameFlockId(c.flockId, flockId)) continue;
    const t = new Date(c.at).getTime();
    if (!Number.isFinite(t)) continue;
    any = true;
    if (t > best) best = t;
  }
  if (!any) return null;
  return best;
}

function scheduleIntervalHoursForFlockRole(flockId, role, logType = "check_in") {
  if (!role) return null;
  const entries = logSchedules.filter(
    (s) => sameFlockId(s.flockId, flockId) && s.role === role && (s.logType || "check_in") === logType
  );
  if (!entries.length) return null;
  const h = Number(entries[0].intervalHours);
  return Number.isFinite(h) && h > 0 ? h : null;
}

function vetVisitStatusPayload(flock, role = "vet") {
  return buildVetVisitStatusPayload(flock, role, {
    logSchedules,
    vetLogs,
    sameFlockId,
    flockAgeDays,
    intervalHoursForAge,
    DEFAULT_CHECKIN_BANDS,
    safeMsToIso,
  });
}

function computeNextDueMs(flock, now = Date.now(), role = null) {
  const ageDays = flockAgeDays(flock, new Date(now));
  const roleInterval = scheduleIntervalHoursForFlockRole(flock.id, role);
  const h = roleInterval ?? intervalHoursForAge(ageDays, flock);
  const intervalMs = h * 3600000;
  const last = lastCheckinMs(flock.id);
  if (last == null || !Number.isFinite(last)) {
    const p = new Date(`${flock?.placementDate ?? ""}T00:00:00`).getTime();
    if (!Number.isFinite(p)) return now + intervalMs;
    return p + intervalMs;
  }
  const out = last + intervalMs;
  return Number.isFinite(out) ? out : now + intervalMs;
}

function checkinStatusPayload(flock, role = null) {
  const now = Date.now();
  const ageDays = flockAgeDays(flock, new Date(now));
  const intervalHours = scheduleIntervalHoursForFlockRole(flock.id, role) ?? intervalHoursForAge(ageDays, flock);
  const nextDueMsRaw = computeNextDueMs(flock, now, role);
  const intervalMsFallback = (Number.isFinite(intervalHours) ? intervalHours : 24) * 3600000;
  const nextDueMs = Number.isFinite(nextDueMsRaw) ? nextDueMsRaw : now + intervalMsFallback;
  const lastMs = lastCheckinMs(flock.id);
  const lastCheckinAt =
    lastMs != null && Number.isFinite(lastMs) && Number.isFinite(new Date(lastMs).getTime())
      ? new Date(lastMs).toISOString()
      : null;
  const overdueMs = Math.max(0, now - nextDueMs);
  const isOverdue = now > nextDueMs;
  const msUntilDue = nextDueMs - now;
  // FIX: age-based interval — overdue vs within 1h of due (upcoming)
  let checkinBadge = "ok";
  if (isOverdue) checkinBadge = "overdue";
  else if (msUntilDue > 0 && msUntilDue <= 3600000) checkinBadge = "upcoming";
  const bands = (flock.checkinBands?.length ? flock.checkinBands : DEFAULT_CHECKIN_BANDS).map((b) => ({
    untilDay: b.untilDay,
    intervalHours: b.intervalHours,
  }));

  return {
    flockId: flock.id,
    label: flock.label,
    placementDate: flock.placementDate,
    ageDays,
    targetSlaughterDays: { min: flock.targetSlaughterDayMin, max: flock.targetSlaughterDayMax },
    intervalHours,
    intervalSource: scheduleIntervalHoursForFlockRole(flock.id, role) != null ? "role_schedule" : (flock.checkinBands?.length ? "batch_custom" : "default_age_curve"),
    lastCheckinAt,
    nextDueAt: safeMsToIso(nextDueMs),
    overdueMs,
    isOverdue,
    checkinBadge,
    photosRequiredPerRound: flock.photosRequiredPerRound ?? 1,
    bands,
  };
}

async function checkinStatusPayloadWithFcrHint(flockId, role = null, user = null) {
  const fid = String(flockId ?? "").trim();
  let f = flocksById.get(fid);
  if (!f && hasDb() && isPersistableUuid(fid)) {
    try {
      f = await loadFlockByIdFromDbToMemory(fid);
    } catch {
      /* optional */
    }
  }
  if (!f) return null;
  if (String(f.status) === "archived" && !canViewArchivedFlocks(user)) return null;
  const base = checkinStatusPayload(f, role);
  let fcrCheckinHint = null;
  let feedToDateKg = null;
  try {
    const summary = await buildFlockPerformanceSummary(flockId);
    if (summary?.feedToDateKg != null) feedToDateKg = summary.feedToDateKg;
    const b = summary?.fcrBroiler;
    if (
      b?.fcrCumulative != null &&
      Number.isFinite(b.fcrCumulative) &&
      Number.isFinite(b.fcrTargetMax) &&
      b.fcrCumulative > b.fcrTargetMax
    ) {
      fcrCheckinHint = {
        severity: b.fcrCumulative > b.fcrTargetMax * 1.08 ? "warning" : "watch",
        message: `Cycle FCR ${b.fcrCumulative.toFixed(2)} is above the day-${b.ageDays} target ceiling (${b.fcrTargetMax.toFixed(2)}). Check feed loss, water, and house temperature.`,
      };
    }
  } catch {
    /* optional */
  }
  if (feedToDateKg == null) {
    feedToDateKg = Number(totalFeedKgForFlock(flockId).toFixed(2));
  }
  return { ...base, fcrCheckinHint, feedToDateKg };
}

function seedFlock() {
  const placement = new Date();
  placement.setUTCDate(placement.getUTCDate() - 10);
  const placementDate = placement.toISOString().slice(0, 10);
  const id = "flock_demo_001";
  flocksById.set(id, {
    id,
    label: "Demo batch — Barn A",
    placementDate,
    targetSlaughterDayMin: 45,
    targetSlaughterDayMax: 50,
    initialCount: 1000,
    initialWeightKg: 0,
    breedCode: "generic_broiler",
    checkinBands: null,
    photosRequiredPerRound: 1,
  });
}
if (!IS_PRODUCTION) {
  seedFlock();
}

// FIX: add root and health endpoints
app.get("/", (_req, res) => {
  res.json({
    status: "ok",
    message: "Clevafarm API running",
    version: process.env.APP_VERSION ?? "1.0.0",
    timestamp: new Date().toISOString(),
  });
});

// FIX: add root and health endpoints
app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    version: process.env.APP_VERSION ?? "1.0.0",
  });
});

app.post("/api/auth/login", async (req, res) => {
  // PROD-FIX: prevents malformed data and injection
  const loginParsed = loginSchema.safeParse(req.body ?? {});
  if (!loginParsed.success) {
    res.status(400).json({ error: loginParsed.error.issues[0]?.message ?? "Invalid login payload" });
    return;
  }
  const payload = loginParsed.data;
  const email = payload.email.trim().toLowerCase();
  const password = payload.password;
  let u;
  try {
    u = await findUserByEmail(email);
  } catch (e) {
    console.error("[ERROR]", "[auth] login lookup:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Could not sign you in right now. Please retry shortly." });
    return;
  }

  if (u?.authSource === "cleva") {
    res.status(401).json({
      error: "This account uses Login with Cleva. Sign in with Cleva instead of a Farm password.",
      code: "cleva_login_required",
    });
    return;
  }
  if (!u) {
    try {
      if (await fetchClevaUserExists(email)) {
        res.status(401).json({
          error: "This email is registered in Cleva. Sign in with Login with Cleva.",
          code: "cleva_login_required",
        });
        return;
      }
    } catch (e) {
      console.error("[ERROR]", "[auth] cleva_user_exists:", e instanceof Error ? e.message : e);
    }
  }

  if (!u || u.passwordHash !== hashPassword(password)) {
    res.status(401).json({ error: "Invalid email or password" });
    return;
  }
  u = await hydrateUserCompanyFromDb(u);
  const token = newSessionId();
  sessions.set(token, { userId: u.id, exp: Date.now() + 1000 * 60 * 60 * 24 * 7 });
  appendAudit(u.id, u.role, "auth.login", "session", null, { email: u.email });
  res.json({ token, user: sanitizeUser(u) });
});

app.post("/api/auth/forgot-password", async (req, res) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  if (!email || !email.includes("@")) {
    res.status(400).json({ error: "Valid email is required" });
    return;
  }
  try {
    const result = await passwordReset.requestPasswordReset(email);
    if (result.hint === "cleva") {
      res.json({
        ok: true,
        message:
          "This account uses Login with Cleva. Reset your password on ERP, then sign in with Cleva.",
        erpForgotUrl: result.erpForgotUrl,
      });
      return;
    }
    res.json({
      ok: true,
      message: "We sent password reset instructions to your email.",
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Could not request password reset.";
    console.error("[ERROR]", "[auth] forgot-password:", message);
    res.status(400).json({ ok: false, error: message });
  }
});

app.post("/api/auth/reset-password", async (req, res) => {
  const token = String(req.body?.token ?? "");
  const password = String(req.body?.password ?? "");
  if (token.length < 20) {
    res.status(400).json({ error: "Invalid reset token" });
    return;
  }
  try {
    const result = await passwordReset.resetPasswordWithToken(token, password);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ ok: true, message: "Password updated. You can sign in now." });
  } catch (e) {
    console.error("[ERROR]", "[auth] reset-password:", e instanceof Error ? e.message : e);
    res.status(500).json({ error: "Could not reset password" });
  }
});

app.post("/api/auth/logout", requireAuth, (req, res) => {
  const token = getTokenFromRequest(req);
  if (token) sessions.delete(token);
  appendAudit(req.authUser.id, req.authUser.role, "auth.logout", "session", null, {});
  res.json({ ok: true });
});

app.post("/api/auth/change-password", requireAuth, async (req, res) => {
  const currentPassword = String(req.body?.currentPassword ?? "");
  const newPassword = String(req.body?.newPassword ?? "");
  const user = req.authUser;
  if (!currentPassword || user.passwordHash !== hashPassword(currentPassword)) {
    res.status(400).json({ error: "Current password is not correct" });
    return;
  }
  if (newPassword.length < 8) {
    res.status(400).json({ error: "Password must be at least 8 characters" });
    return;
  }
  if (newPassword === currentPassword) {
    res.status(400).json({ error: "Choose a password that is different from the temporary one" });
    return;
  }
  const updated = {
    ...user,
    passwordHash: hashPassword(newPassword),
    mustChangePassword: false,
  };
  try {
    await persistUserToDb(updated);
  } catch (e) {
    console.error("[ERROR]", "[auth] change-password:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Could not save the new password" });
    return;
  }
  updateUserRecord(user, updated);
  sessions.deleteForUsers([user.id], { keepToken: getTokenFromRequest(req) });
  appendAudit(user.id, user.role, "auth.change_password", "user", user.id, {});
  res.json({ user: sanitizeUser(updated) });
});

app.get("/api/auth/me", requireAuth, async (req, res) => {
  const u = await hydrateUserCompanyFromDb(req.authUser);
  res.json({ user: sanitizeUser(u) });
});

/** One-shot session + optional field hub (hub must never block login). */
app.get("/api/bootstrap", requireAuth, async (req, res) => {
  const u = await hydrateUserCompanyFromDb(req.authUser);
  const user = sanitizeUser(u);
  let fieldHub = null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const hubRes = await fetch(`http://127.0.0.1:${PORT}/api/me/aggregate-checkin-status`, {
      headers: {
        Authorization: req.headers.authorization || "",
        Cookie: req.headers.cookie || "",
        Accept: "application/json",
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (hubRes.ok) {
      fieldHub = await hubRes.json();
    }
  } catch (e) {
    console.warn("[bootstrap] field hub skipped:", e instanceof Error ? e.message : e);
  }
  const session = getSessionFromRequest(req);
  const farmBootstrap = session?.farmBootstrap ?? null;
  res.json({ user, fieldHub, farmBootstrap });
});

app.get("/api/users", requireAuth, requireUserManagementAccess, requirePageAccess("admin_users"), async (req, res) => {
  if (hasDb()) {
    try {
      await syncUsersFromDbToMemory();
      if (DEMO_USERS_ENABLED) ensureDemoUsersForNonProd();
    } catch (e) {
      console.error("[ERROR]", "[db] GET /api/users sync:", e instanceof Error ? e.message : e);
    }
  }
  const scopedCompanyId = await userCompanyId(req);
  const filterCompanyId = String(req.query.companyId ?? req.query.company_id ?? "").trim() || null;
  let users = [...usersById.values()];
  if (isCompanyAdmin(req.authUser)) {
    users = users.filter((u) => String(u.companyId ?? "") === String(scopedCompanyId));
  } else if (filterCompanyId) {
    users = users.filter((u) => String(u.companyId ?? "") === filterCompanyId);
  }
  res.json({ users: users.map(sanitizeUser) });
});

app.post("/api/users", requireAuth, requireUserManagementAccess, requirePageAccess("admin_users"), async (req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  const body = req.body ?? {};
  const email = String(body.email ?? "").trim().toLowerCase();
  const displayName = String(body.displayName ?? "").trim();
  const role = String(body.role ?? "laborer");
  const businessUnitAccess = String(body.businessUnitAccess ?? "farm");
  const canViewSensitiveFinancial = Boolean(body.canViewSensitiveFinancial);
  const departmentKeys = Array.isArray(body.departmentKeys) ? body.departmentKeys.map(String) : [];
  const pageAccess = role === "sales_officer"
    ? ["farm_pipeline"]
    : role === "butcher"
      ? ["farm_market"]
      : normalizePageAccess(body.pageAccess, PAGE_ACCESS_KEYS);
  for (const dk of departmentKeys) {
    if (!systemConfig.validateAgainstCategory("department_key", dk, systemConfig.getStaticFallbackCodes("department_key"))) {
      res.status(400).json({ error: `Invalid department key: ${dk}` });
      return;
    }
  }

  if (!email || !displayName) {
    res.status(400).json({ error: "email and displayName are required" });
    return;
  }
  if (!actorCanAssignRole(req.authUser, role)) {
    res.status(403).json({ error: "Cannot assign this role" });
    return;
  }
  try {
    if (await findUserByEmail(email)) {
      res.status(409).json({ error: "User already exists" });
      return;
    }
  } catch (e) {
    console.error("[ERROR]", "[db] POST /api/users lookup:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Database unavailable. Please retry shortly." });
    return;
  }

  const id = crypto.randomUUID();
  const scopedCompanyId = await userCompanyId(req);
  const assignCompanyId = resolveAssignCompanyId(
    req.authUser,
    String(body.companyId ?? body.company_id ?? "").trim() || null,
    scopedCompanyId
  );
  if (!assignCompanyId) {
    res.status(400).json({ error: "companyId required" });
    return;
  }
  const temporaryPassword = crypto.randomBytes(9).toString("base64url");
  const row = {
    id,
    email,
    displayName,
    passwordHash: hashPassword(temporaryPassword),
    role,
    businessUnitAccess,
    canViewSensitiveFinancial,
    departmentKeys,
    pageAccess,
    companyId: assignCompanyId,
    mustChangePassword: true,
  };
  try {
    await persistUserToDb(row);
  } catch (e) {
    console.error("[ERROR]", "[db] POST /api/users:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Database unavailable. Please retry shortly." });
    return;
  }
  upsertUser(row);
  appendAudit(req.authUser.id, req.authUser.role, "user.create", "user", id, {
    email,
    role,
    businessUnitAccess,
    canViewSensitiveFinancial,
  });
  let emailSent = false;
  const smtp = smtpConfigFromEnv();
  if (smtp) {
    try {
      const safeName = String(displayName).replace(/[<>&"]/g, "");
      const loginUrl = FRONTEND_BASE_URL;
      await sendMail(smtp, {
        to: email,
        subject: "Your Clevafarm account is ready",
        text: [
          `Hello ${safeName},`,
          "",
          "A Clevafarm account was created for you.",
          `Sign in at ${loginUrl}`,
          `Email: ${email}`,
          `One-time sign-in code: ${temporaryPassword}`,
          "",
          "After you sign in, choose your own password.",
          "",
          "— Clevafarm",
          loginUrl,
        ].join("\n"),
        html: `<p>Hello ${safeName},</p>
<p>A Clevafarm account was created for you.</p>
<p><a href="${loginUrl}">Sign in to Clevafarm</a></p>
<p>Email: ${email}<br/>One-time sign-in code: ${temporaryPassword}</p>
<p>After you sign in, choose your own password.</p>
<p>— Clevafarm</p>`,
      });
      emailSent = true;
    } catch (e) {
      console.error("[ERROR]", "[users] welcome email failed:", e instanceof Error ? e.message : e);
    }
  }
  res.json({
    user: sanitizeUser(row),
    emailSent,
    ...(emailSent ? {} : { temporaryPassword }),
  });
});

app.put("/api/users/:id", requireAuth, requireUserManagementAccess, requirePageAccess("admin_users"), async (req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  const id = String(req.params.id ?? "");
  const existing = usersById.get(id);
  if (!existing) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  const scopedCompanyId = await userCompanyId(req);
  if (!actorCanManageUser(req.authUser, existing, scopedCompanyId)) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  const body = req.body ?? {};
  if (body.companyId != null || body.company_id != null) {
    res.status(400).json({ error: "companyId cannot be changed" });
    return;
  }
  const email = String(body.email ?? existing.email).trim().toLowerCase();
  const displayName = String(body.displayName ?? existing.displayName).trim();
  const role = String(body.role ?? existing.role);
  const businessUnitAccess = String(body.businessUnitAccess ?? existing.businessUnitAccess);
  const canViewSensitiveFinancial = Boolean(body.canViewSensitiveFinancial ?? existing.canViewSensitiveFinancial);
  const departmentKeys = Array.isArray(body.departmentKeys) ? body.departmentKeys.map(String) : existing.departmentKeys;
  const pageAccess = role === "sales_officer"
    ? ["farm_pipeline"]
    : role === "butcher"
      ? ["farm_market"]
      : normalizePageAccess(body.pageAccess, existing.pageAccess ?? PAGE_ACCESS_KEYS);
  for (const dk of departmentKeys) {
    if (!systemConfig.validateAgainstCategory("department_key", dk, systemConfig.getStaticFallbackCodes("department_key"))) {
      res.status(400).json({ error: `Invalid department key: ${dk}` });
      return;
    }
  }
  if (!email || !displayName) {
    res.status(400).json({ error: "email and displayName are required" });
    return;
  }
  if (!actorCanAssignRole(req.authUser, role)) {
    res.status(403).json({ error: "Cannot assign this role" });
    return;
  }
  try {
    const sameEmail = await findUserByEmail(email);
    if (sameEmail && sameEmail.id !== id) {
      res.status(409).json({ error: "User already exists" });
      return;
    }
  } catch (e) {
    console.error("[ERROR]", "[db] user update lookup:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Database unavailable. Please retry shortly." });
    return;
  }
  const password = body.password == null ? "" : String(body.password);
  const updatedDraft = {
    ...existing,
    email,
    displayName,
    role,
    businessUnitAccess,
    canViewSensitiveFinancial,
    departmentKeys,
    pageAccess,
    ...(password.trim() ? { passwordHash: hashPassword(password) } : {}),
  };
  try {
    await persistUserToDb(updatedDraft);
  } catch (e) {
    console.error("[ERROR]", "[db] PUT /api/users/:id:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Database unavailable. Please retry shortly." });
    return;
  }
  const updated = updateUserRecord(existing, updatedDraft);
  // The kept token only matters to someone editing their own account.
  if (password.trim()) sessions.deleteForUsers([id], { keepToken: getTokenFromRequest(req) });
  appendAudit(req.authUser.id, req.authUser.role, "user.update", "user", id, {
    role,
    businessUnitAccess,
    passwordReset: Boolean(password.trim()),
  });
  const wasDesk = existing.role === "superuser" || existing.role === "sales_coordinator";
  const stillDesk = role === "superuser" || role === "sales_coordinator";
  if (wasDesk && !stillDesk) void enqueueUserDeactivated(id);
  res.json({ user: sanitizeUser(updated) });
});

app.delete("/api/users/:id", requireAuth, requireUserManagementAccess, requirePageAccess("admin_users"), async (req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  const id = String(req.params.id ?? "");
  if (id === String(req.authUser.id)) {
    res.status(400).json({ error: "You cannot remove your own account." });
    return;
  }
  const existing = usersById.get(id);
  if (!existing) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  const scopedCompanyId = await userCompanyId(req);
  if (!actorCanManageUser(req.authUser, existing, scopedCompanyId)) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  try {
    // Soft delete: user rows are referenced by ON DELETE RESTRICT foreign keys,
    // so we deactivate to revoke access while preserving historical records.
    await dbQuery(`UPDATE users SET is_active = false WHERE id = $1::uuid`, [id]);
    void enqueueUserDeactivated(id);
  } catch (e) {
    console.error("[ERROR]", "[db] DELETE /api/users/:id:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Database unavailable. Please retry shortly." });
    return;
  }
  usersById.delete(id);
  usersByEmail.delete(String(existing.email).toLowerCase());
  sessions.deleteForUsers([id]);
  appendAudit(req.authUser.id, req.authUser.role, "user.remove", "user", id, {
    email: existing.email,
    role: existing.role,
  });
  res.json({ ok: true });
});

app.patch("/api/users/:id/page-access", requireAuth, requireUserManagementAccess, requirePageAccess("admin_users"), async (req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  const id = String(req.params.id ?? "");
  const existing = usersById.get(id);
  if (!existing) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  const scopedCompanyId = await userCompanyId(req);
  if (!actorCanManageUser(req.authUser, existing, scopedCompanyId)) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  const body = req.body ?? {};
  const pageAccess = existing.role === "sales_officer"
    ? ["farm_pipeline"]
    : existing.role === "butcher"
      ? ["farm_market"]
      : normalizePageAccess(body.pageAccess, existing.pageAccess ?? PAGE_ACCESS_KEYS);
  const updatedDraft = {
    ...existing,
    pageAccess,
  };
  try {
    await persistUserToDb(updatedDraft);
  } catch (e) {
    console.error("[ERROR]", "[db] PATCH /api/users/:id/page-access:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Database unavailable. Please retry shortly." });
    return;
  }
  const updated = updateUserRecord(existing, { pageAccess });
  appendAudit(req.authUser.id, req.authUser.role, "user.page_access.update", "user", id, {
    pageAccessCount: pageAccess.length,
  });
  res.json({ user: sanitizeUser(updated) });
});

app.get("/api/audit", requireAuth, requireUserManagementAccess, async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
  const roleFilter = String(req.query.role ?? "").trim();
  const actionFilter = String(req.query.action ?? "").trim();
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);

  if (hasDb()) {
    try {
      const where = [];
      const params = [];
      let idx = 1;
      if (!isSuper) {
        where.push(`EXISTS (
          SELECT 1 FROM users u
           WHERE u.id::text = audit_events.actor_id
             AND u.company_id = $${idx++}::uuid
        )`);
        params.push(scopedCompanyId);
      }
      if (roleFilter) {
        where.push(`role = $${idx++}`);
        params.push(roleFilter);
      }
      if (actionFilter) {
        where.push(`action ILIKE $${idx++}`);
        params.push(`%${actionFilter}%`);
      }
      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const countRes = await dbQuery(`SELECT COUNT(*)::int AS total FROM audit_events ${whereSql}`, params);
      const total = Number(countRes.rows?.[0]?.total ?? 0);
      const start = (page - 1) * pageSize;
      const rowsRes = await dbQuery(
        `SELECT id, at, actor_id, role, action, resource, resource_id, metadata
           FROM audit_events
           ${whereSql}
          ORDER BY at DESC
          LIMIT $${idx++} OFFSET $${idx++}`,
        [...params, pageSize, start]
      );
      const events = rowsRes.rows.map((r) => ({
        id: String(r.id),
        at: r.at instanceof Date ? r.at.toISOString() : String(r.at),
        actor_id: r.actor_id == null ? null : String(r.actor_id),
        role: String(r.role ?? "unknown"),
        action: String(r.action ?? ""),
        resource: String(r.resource ?? ""),
        resource_id: r.resource_id == null ? null : String(r.resource_id),
        metadata: r.metadata && typeof r.metadata === "object" ? r.metadata : {},
      }));
      res.json({ events, total, page, pageSize });
      return;
    } catch (e) {
      console.error("[ERROR]", "[db] GET /api/audit:", e instanceof Error ? e.message : e);
    }
  }

  let list = auditEvents;
  if (!isSuper) {
    list = list.filter((e) => {
      const actor = e.actor_id ? usersById.get(String(e.actor_id)) : null;
      return actor && String(actor.companyId ?? "") === String(scopedCompanyId);
    });
  }
  if (roleFilter) list = list.filter((e) => e.role === roleFilter);
  if (actionFilter) list = list.filter((e) => e.action.includes(actionFilter));

  const total = list.length;
  const start = (page - 1) * pageSize;
  const events = list.slice(start, start + pageSize);
  res.json({ events, total, page, pageSize });
});

/** FIX: explicit audit POST (actor must match session; superuser may supply any actor_id for tooling) */
app.post("/api/audit", requireAuth, async (req, res) => {
  const body = req.body ?? {};
  const actorId = String(body.actor_id ?? req.authUser.id);
  if (req.authUser.role !== "superuser" && actorId !== req.authUser.id) {
    res.status(403).json({ error: "actor_id must match authenticated user" });
    return;
  }
  const role = String(body.role ?? req.authUser.role);
  const action = String(body.action ?? "");
  const resource = String(body.resource ?? "unknown");
  const resourceId = body.resource_id != null ? String(body.resource_id) : null;
  const timestamp = body.timestamp ? String(body.timestamp) : null;
  if (!action) {
    res.status(400).json({ error: "action is required" });
    return;
  }
  auditSeq += 1;
  const id = `aud_${auditSeq}`;
  const at = timestamp && !Number.isNaN(Date.parse(timestamp)) ? new Date(timestamp).toISOString() : new Date().toISOString();
  const row = {
    id,
    at,
    actor_id: actorId,
    role,
    action,
    resource,
    resource_id: resourceId,
    metadata: {},
  };
  auditEvents.unshift(row);
  if (hasDb()) {
    try {
      await persistAuditToDb(row);
    } catch (e) {
      console.error("[ERROR]", "[db] POST /api/audit:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Database unavailable. Please retry shortly." });
      return;
    }
  }
  res.status(201).json({ event: row });
});

app.get("/api/reference-options", requireAuth, requireFarmAccess, (_req, res) => {
  res.json({ categories: systemConfig.getActiveReferenceOptionsGrouped() });
});

app.get("/api/admin/system-config", requireAuth, requireLeadVetUp, requirePageAccess("admin_system_config"), (_req, res) => {
  res.json(systemConfig.packAdminSystemConfigPayload(loadBreedStandardsFileOnly));
});

app.put("/api/admin/system-config", requireAuth, requireLeadVetUp, requirePageAccess("admin_system_config"), async (req, res) => {
  try {
    const rawBody = req.body ?? {};
    const isSuper = req.authUser.role === "superuser";
    const sanitizedBody = isSuper
      ? rawBody
      : {
          version: rawBody.version,
          referenceOptions: Array.isArray(rawBody.referenceOptions)
            ? rawBody.referenceOptions.filter((x) => {
                const c = String(x?.category ?? "");
                return c === "medicine_category" || c === "feed_type";
              })
            : [],
        };
    await systemConfig.applyAdminSystemConfigPut(
      sanitizedBody,
      dbPool,
      dbQuery,
      hasDb,
      appendAudit,
      req.authUser.id,
      req.authUser.role,
    );
    res.json(systemConfig.packAdminSystemConfigPayload(loadBreedStandardsFileOnly));
  } catch (e) {
    if (e?.code === "CONFLICT") {
      res.status(409).json({
        error: "Configuration was updated elsewhere. Reload and try again.",
        version: e.currentVersion,
      });
      return;
    }
    if (e?.code === "INVALID_BREED" || e?.code === "INVALID_REFERENCE" || e?.code === "EMPTY") {
      res.status(400).json({ error: String(e.message ?? "Invalid request") });
      return;
    }
    console.error("[ERROR]", "[admin] PUT /api/admin/system-config:", e instanceof Error ? e.message : e);
    res.status(500).json({ error: "Unable to save configuration." });
  }
});

// ─── Dashboard widget visibility config ────────────────────────────────────
const DASHBOARD_WIDGETS_KEY = "dashboard_widgets_visible";
const DASHBOARD_WIDGETS_DEFAULT = [
  "exec_kpis","health_score","risk_intel","growth_metrics","ops_trends","blockers","flock_table","finance",
];

app.get("/api/admin/dashboard-widgets", requireAuth, requireManagerOrSuperuser, async (_req, res) => {
  try {
    if (hasDb) {
      const r = await dbQuery(
        "SELECT setting_value FROM app_settings WHERE setting_key = $1",
        [DASHBOARD_WIDGETS_KEY],
      );
      if (r.rows.length > 0) {
        let parsed;
        try { parsed = JSON.parse(r.rows[0].setting_value); } catch { parsed = null; }
        if (Array.isArray(parsed)) {
          res.json({ widgets: parsed });
          return;
        }
      }
    }
    res.json({ widgets: DASHBOARD_WIDGETS_DEFAULT });
  } catch (e) {
    console.error("[ERROR] GET /api/admin/dashboard-widgets:", e?.message);
    res.json({ widgets: DASHBOARD_WIDGETS_DEFAULT });
  }
});

app.put("/api/admin/dashboard-widgets", requireAuth, requireSuperuser, async (req, res) => {
  try {
    const { widgets } = req.body ?? {};
    if (!Array.isArray(widgets)) {
      res.status(400).json({ error: "widgets must be an array." });
      return;
    }
    const safe = widgets.filter(w => typeof w === "string");
    if (hasDb) {
      await dbQuery(
        `INSERT INTO app_settings (setting_key, setting_value)
         VALUES ($1, $2)
         ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
        [DASHBOARD_WIDGETS_KEY, JSON.stringify(safe)],
      );
    }
    res.json({ ok: true, widgets: safe });
  } catch (e) {
    console.error("[ERROR] PUT /api/admin/dashboard-widgets:", e?.message);
    res.status(500).json({ error: "Failed to save widget config." });
  }
});
// ───────────────────────────────────────────────────────────────────────────

app.get("/api/admin/field-payroll-rates", requireAuth, requireFarmAccess, requireManagerOrSuperuser, (_req, res) => {
  const r = systemConfig.getFieldPayrollRates();
  res.json({
    checkInRwf: r.checkInRwf,
    feedRwf: r.feedRwf,
    missedCheckInRwf: r.missedCheckInRwf,
    missedFeedRwf: r.missedFeedRwf,
    lateDeductionRwf: r.lateDeductionRwf,
    vetVisitRwf: r.vetVisitRwf,
    missedVetVisitRwf: r.missedVetVisitRwf,
    lateVetVisitDeductionRwf: r.lateVetVisitDeductionRwf,
  });
});

app.put("/api/admin/field-payroll-rates", requireAuth, requireFarmAccess, requireManagerOrSuperuser, async (req, res) => {
  const b = req.body ?? {};
  for (const key of ["checkInRwf", "feedRwf", "missedCheckInRwf", "missedFeedRwf", "vetVisitRwf", "missedVetVisitRwf"]) {
    const x = Number(b[key]);
    if (!Number.isFinite(x) || x < 0) {
      res.status(400).json({ error: "Each rate must be a non-negative number" });
      return;
    }
  }
  if (b.lateDeductionRwf != null) {
    const x = Number(b.lateDeductionRwf);
    if (!Number.isFinite(x) || x < 0) {
      res.status(400).json({ error: "lateDeductionRwf must be a non-negative number" });
      return;
    }
  }
  if (b.lateVetVisitDeductionRwf != null) {
    const x = Number(b.lateVetVisitDeductionRwf);
    if (!Number.isFinite(x) || x < 0) {
      res.status(400).json({ error: "lateVetVisitDeductionRwf must be a non-negative number" });
      return;
    }
  }
  try {
    await systemConfig.persistFieldPayrollRates(dbQuery, hasDb, {
      checkInRwf: b.checkInRwf,
      feedRwf: b.feedRwf,
      missedCheckInRwf: b.missedCheckInRwf,
      missedFeedRwf: b.missedFeedRwf,
      lateDeductionRwf: b.lateDeductionRwf,
      vetVisitRwf: b.vetVisitRwf,
      missedVetVisitRwf: b.missedVetVisitRwf,
      lateVetVisitDeductionRwf: b.lateVetVisitDeductionRwf,
    });
  } catch (e) {
    console.error("[ERROR]", "[admin] PUT field-payroll-rates:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Could not save field payroll rates." });
    return;
  }
  appendAudit(req.authUser.id, req.authUser.role, "field_payroll_rates.update", "app_settings", null, {});
  res.json(systemConfig.getFieldPayrollRates());
});

/** Rate-limited public translation (login screen when laborer_ui_locale is rw). Same Gemini cache as authenticated. */
const publicTranslateHits = new Map();
function publicTranslateLimiter(req, res, next) {
  const ip = req.ip || req.socket?.remoteAddress || "unknown";
  const now = Date.now();
  const windowMs = 60_000;
  const maxPerWindow = 60;
  let e = publicTranslateHits.get(ip);
  if (!e || now - e.start > windowMs) e = { start: now, n: 0 };
  e.n += 1;
  publicTranslateHits.set(ip, e);
  if (e.n > maxPerWindow) {
    res.status(429).json({ error: "Too many translation requests" });
    return;
  }
  next();
}

app.post("/api/i18n/translate-public", publicTranslateLimiter, async (req, res) => {
  const body = req.body ?? {};
  const targetLang = String(body.targetLang ?? "rw");
  const text = String(body.text ?? "");
  if (targetLang !== "rw") {
    res.json({ translation: text, usedGemini: false });
    return;
  }
  if (text.length > 4000) {
    res.status(400).json({ error: "Text too long" });
    return;
  }
  const out = await geminiTranslateToKinyarwanda(text);
  res.json({ translation: out.translation, usedGemini: out.usedGemini, cached: Boolean(out.cached) });
});

app.post("/api/laborer/translate", requireAuth, requireLaborer, async (req, res) => {
  const body = req.body ?? {};
  const targetLang = String(body.targetLang ?? "rw");
  const text = String(body.text ?? "");

  if (targetLang !== "rw") {
    res.json({ translation: text, usedGemini: false });
    return;
  }
  if (text.length > 8000) {
    res.status(400).json({ error: "Text too long" });
    return;
  }

  const out = await geminiTranslateToKinyarwanda(text);
  appendAudit(req.authUser.id, req.authUser.role, "laborer.translate", "gemini", null, {
    chars: text.length,
    usedGemini: out.usedGemini,
    cached: Boolean(out.cached),
  });
  res.json({ translation: out.translation, usedGemini: out.usedGemini, cached: Boolean(out.cached) });
});

async function ensurePoultryFlockCodeSequence() {
  if (!hasDb()) return;
  try {
    await dbQuery("CREATE SEQUENCE IF NOT EXISTS poultry_flock_code_seq");
  } catch (e) {
    console.error("[ERROR]", "[db] ensurePoultryFlockCodeSequence:", e instanceof Error ? e.message : e);
    throw e;
  }
}

function mapDbFlockRowToMemory(row, prev = {}) {
  return {
    ...prev,
    id: row.id,
    code: row.code != null ? String(row.code) : (prev.code ?? null),
    label: String(row.label ?? `Flock ${String(row.id).slice(0, 8)}`),
    barnNameId: row.barnNameId != null ? String(row.barnNameId) : (prev.barnNameId ?? null),
    barnName: row.barnName != null ? String(row.barnName) : (prev.barnName ?? null),
    placementDate: String(row.placementDate ?? new Date().toISOString().slice(0, 10)),
    initialCount: Math.max(1, Number(row.initialCount ?? prev.initialCount ?? 1)),
    targetWeightKg: row.targetWeightKg != null ? Number(row.targetWeightKg) : (prev.targetWeightKg ?? null),
    initialWeightKg: row.initialWeightKg != null ? Number(row.initialWeightKg) : (prev.initialWeightKg ?? 0),
    breedCode: row.breedCode != null ? String(row.breedCode) : (prev.breedCode ?? "generic_broiler"),
    verifiedLiveCount: row.verifiedLiveCount != null ? Math.max(0, Number(row.verifiedLiveCount)) : null,
    verifiedLiveNote: row.verifiedLiveNote != null ? String(row.verifiedLiveNote) : null,
    verifiedLiveAt: row.verifiedLiveAt != null ? String(row.verifiedLiveAt) : null,
    checkinBands: normalizeBands(row.checkinBands) ?? null,
    photosRequiredPerRound: Math.max(1, Math.min(5, Number(row.photosRequiredPerRound) || 1)),
    targetSlaughterDayMin: Math.max(1, Number(row.targetSlaughterDayMin) || 45),
    targetSlaughterDayMax: Math.max(
      Math.max(1, Number(row.targetSlaughterDayMin) || 45),
      Number(row.targetSlaughterDayMax) || 50
    ),
    status: String(row.status ?? "active"),
    failedReason: row.failedReason != null ? String(row.failedReason) : null,
    failedAt: row.failedAt != null ? String(row.failedAt) : null,
    createDraft: row.createDraft ?? null,
    purchaseCostRwf:
      row.purchaseCostRwf != null && row.purchaseCostRwf !== ""
        ? Number(row.purchaseCostRwf)
        : (prev.purchaseCostRwf ?? null),
    costPerChickRwf:
      row.costPerChickRwf != null && row.costPerChickRwf !== ""
        ? Number(row.costPerChickRwf)
        : (prev.costPerChickRwf ?? null),
    purchaseSupplier:
      row.purchaseSupplier != null ? String(row.purchaseSupplier) : (prev.purchaseSupplier ?? null),
    purchaseDate:
      row.purchaseDate != null && String(row.purchaseDate).trim() !== ""
        ? String(row.purchaseDate).slice(0, 10)
        : (prev.purchaseDate ?? null),
    companyId: row.companyId != null ? String(row.companyId) : (prev.companyId ?? null),
  };
}

async function loadFlockByIdFromDbToMemory(flockId) {
  const id = String(flockId ?? "").trim();
  if (!hasDb() || !isPersistableUuid(id)) return null;
  const r = await dbQuery(
    `SELECT f.id::text AS id,
            f.code AS "code",
            COALESCE(f.code, CONCAT('Flock ', LEFT(f.id::text, 8))) AS label,
            f.barn_name_id::text AS "barnNameId",
            bn.name AS "barnName",
            f.placement_date::text AS "placementDate",
            f.initial_count AS "initialCount",
            f.target_weight_kg AS "targetWeightKg",
            f.initial_weight_kg AS "initialWeightKg",
            f.breed_code AS "breedCode",
            f.verified_live_count AS "verifiedLiveCount",
            f.verified_live_note AS "verifiedLiveNote",
            f.verified_live_at AS "verifiedLiveAt",
            f.checkin_bands AS "checkinBands",
            f.photos_required_per_round AS "photosRequiredPerRound",
            f.target_slaughter_day_min AS "targetSlaughterDayMin",
            f.target_slaughter_day_max AS "targetSlaughterDayMax",
            f.failed_reason AS "failedReason",
            f.failed_at AS "failedAt",
            f.create_draft AS "createDraft",
            f.status,
            f.purchase_cost_rwf AS "purchaseCostRwf",
            f.cost_per_chick_rwf AS "costPerChickRwf",
            f.purchase_supplier AS "purchaseSupplier",
            f.purchase_date::text AS "purchaseDate",
            f.company_id::text AS "companyId"
       FROM poultry_flocks f
       LEFT JOIN poultry_barn_names bn ON bn.id = f.barn_name_id
      WHERE f.id::text = $1
      LIMIT 1`,
    [id]
  );
  const row = r.rows[0];
  if (!row) return null;
  const next = mapDbFlockRowToMemory(row, flocksById.get(id) ?? {});
  flocksById.set(id, next);
  return next;
}

async function syncFlocksFromDbToMemory() {
  if (!hasDb()) return;
  const statusInList = FLOCK_STATUS_SYNC.map((s) => `'${s}'`).join(",");
  try {
    const r = await dbQuery(
      `SELECT f.id::text AS id,
            f.code AS "code",
            COALESCE(f.code, CONCAT('Flock ', LEFT(f.id::text, 8))) AS label,
            f.barn_name_id::text AS "barnNameId",
            bn.name AS "barnName",
            f.placement_date::text AS "placementDate",
            f.initial_count AS "initialCount",
            f.target_weight_kg AS "targetWeightKg",
            f.initial_weight_kg AS "initialWeightKg",
            f.breed_code AS "breedCode",
            f.verified_live_count AS "verifiedLiveCount",
            f.verified_live_note AS "verifiedLiveNote",
            f.verified_live_at AS "verifiedLiveAt",
            f.checkin_bands AS "checkinBands",
            f.photos_required_per_round AS "photosRequiredPerRound",
            f.target_slaughter_day_min AS "targetSlaughterDayMin",
            f.target_slaughter_day_max AS "targetSlaughterDayMax",
            f.failed_reason AS "failedReason",
            f.failed_at AS "failedAt",
            f.create_draft AS "createDraft",
            f.status,
            f.purchase_cost_rwf AS "purchaseCostRwf",
            f.cost_per_chick_rwf AS "costPerChickRwf",
            f.purchase_supplier AS "purchaseSupplier",
            f.purchase_date::text AS "purchaseDate",
            f.company_id::text AS "companyId"
       FROM poultry_flocks f
       LEFT JOIN poultry_barn_names bn ON bn.id = f.barn_name_id
      WHERE f.status IN (${statusInList})
      ORDER BY f.placement_date DESC`
    );
    const nextFlocksById = new Map();
    for (const row of r.rows) {
      const prev = flocksById.get(row.id) ?? {};
      nextFlocksById.set(row.id, mapDbFlockRowToMemory(row, prev));
    }
    flocksById.clear();
    for (const [id, flock] of nextFlocksById.entries()) {
      flocksById.set(id, flock);
    }
    try {
      await syncLogSchedulesFromDb();
    } catch (e) {
      console.error("[ERROR]", "[db] syncLogSchedulesFromDb:", e instanceof Error ? e.message : e);
    }
    try {
      await syncVetLogsFromDb();
    } catch (e) {
      console.error("[ERROR]", "[db] syncVetLogsFromDb:", e instanceof Error ? e.message : e);
    }
    try {
      await syncFlockFeedEntriesFromDb();
    } catch (e) {
      console.error("[ERROR]", "[db] syncFlockFeedEntriesFromDb:", e instanceof Error ? e.message : e);
    }
    try {
      await syncCheckInsFromDb();
    } catch (e) {
      console.error("[ERROR]", "[db] syncCheckInsFromDb:", e instanceof Error ? e.message : e);
    }
    try {
      await syncMortalityEventsFromDb();
    } catch (e) {
      console.error("[ERROR]", "[db] syncMortalityEventsFromDb:", e instanceof Error ? e.message : e);
    }
    try {
      await syncDailyLogsFromDb();
    } catch (e) {
      console.error("[ERROR]", "[db] syncDailyLogsFromDb:", e instanceof Error ? e.message : e);
    }
    try {
      await syncPayrollImpactsFromDb();
    } catch (e) {
      console.error("[ERROR]", "[db] syncPayrollImpactsFromDb:", e instanceof Error ? e.message : e);
    }
    try {
      await syncInventoryTransactionsFromDb();
    } catch (e) {
      console.error("[ERROR]", "[db] syncInventoryTransactionsFromDb:", e instanceof Error ? e.message : e);
    }
    rebuildPayrollMissedKeysFromLoadedPayroll();
    lastSuccessfulFlockSyncAt = new Date().toISOString();
    lastFlockSyncError = null;
    hasEverSyncedFlocks = true;
  } catch (e) {
    lastFlockSyncError = e instanceof Error ? e.message : String(e);
    throw e;
  }
}

app.get("/api/flocks", requireAuth, requireFarmAccess, requireAnyPageAccess(["farm_flocks", "farm_checkin", "farm_feed"]), requireAction("flock.view"), async (req, res) => {
  let syncFailed = false;
  if (hasDb()) {
    try {
      await syncFlocksFromDbToMemory();
    } catch (e) {
      syncFailed = true;
      console.error("[ERROR]", "[db] GET /api/flocks:", e instanceof Error ? e.message : e);
    }
  }
  const cacheEmpty = flocksById.size === 0;
  if (syncFailed && cacheEmpty) {
    res.status(503).json({
      error: "Flock data is temporarily unavailable. Please retry.",
      code: "FLOCK_CACHE_UNAVAILABLE",
      syncError: lastFlockSyncError,
    });
    return;
  }
  const includeDepleted = String(req.query.includeDepleted ?? "").toLowerCase() === "true";
  const includeArchived = String(req.query.includeArchived ?? "").toLowerCase() === "true";
  const includeFailed = String(req.query.includeFailed ?? "").toLowerCase() === "true";
  const canArch = canViewArchivedFlocks(req.authUser);
  const canSeeFailed = req.authUser?.role === "superuser" || req.authUser?.role === "company_admin";
  const scopedCompanyId = await userCompanyId(req);
  // FIX: embed check-in urgency per flock for list + detail views
  const flocks = filterFlocksForUser(flocksById.values(), req.authUser, scopedCompanyId)
    .map((f) => {
      const birdsLiveEstimate = effectiveBirdsLiveEstimate(f);
      return { ...f, birdsLiveEstimate };
    })
    .filter((f) => {
      const isActive = String(f.status) === "active";
      const isArchived = String(f.status) === "archived";
      const isFailed = String(f.status) === "failed";
      if (isActive) return true;
      if (isFailed) return canSeeFailed && includeFailed;
      if (isArchived) {
        if (!canArch) return false;
        return includeArchived || includeDepleted;
      }
      return includeDepleted || Number(f.birdsLiveEstimate ?? 0) > 0;
    })
    .map((f) => {
    const st = checkinStatusPayload(f, req.authUser?.role ?? null);
    return {
      ...f,
      checkinBadge: st.checkinBadge,
      nextDueAt: st.nextDueAt,
      lastCheckinAt: st.lastCheckinAt,
      isOverdue: st.isOverdue,
      ageDays: st.ageDays,
      intervalHours: st.intervalHours,
    };
  });
  res.json({
    flocks,
    flockSync: {
      stale: syncFailed,
      lastSyncedAt: lastSuccessfulFlockSyncAt,
      syncError: syncFailed ? lastFlockSyncError : null,
      hasLoadedFromDb: hasEverSyncedFlocks,
    },
  });
});

app.get("/api/flocks/recovery-overview", requireAuth, requireFarmAccess, requireCompanyAdminUp, requirePageAccess("farm_flocks"), async (req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  const companyClause = isSuper ? "" : " AND company_id = $1::uuid";
  const companyParams = isSuper ? [] : [scopedCompanyId];
  try {
    const failed = await dbQuery(
      `SELECT id::text AS id,
              COALESCE(code, CONCAT('Flock ', LEFT(id::text, 8))) AS label,
              status::text AS status,
              failed_reason AS "failedReason",
              failed_at::text AS "failedAt",
              create_draft AS "createDraft"
         FROM poultry_flocks
        WHERE status::text = 'failed'${companyClause}
        ORDER BY failed_at DESC NULLS LAST, updated_at DESC
        LIMIT 200`,
      companyParams
    ).catch(() => ({ rows: [] }));
    const expectedIn = FLOCK_STATUS_RECOVERY_EXPECTED.map((s) => `'${s}'`).join(",");
    const unexpected = await dbQuery(
      `SELECT id::text AS id,
              COALESCE(code, CONCAT('Flock ', LEFT(id::text, 8))) AS label,
              status::text AS status
         FROM poultry_flocks
        WHERE status::text NOT IN (${expectedIn})${companyClause}
        ORDER BY updated_at DESC
        LIMIT 200`,
      companyParams
    ).catch(() => ({ rows: [] }));
    const orphanSources = [
      { tableName: "flock_feed_entries", columnName: "flock_id" },
      { tableName: "flock_mortality_events", columnName: "flock_id" },
      { tableName: "flock_slaughter_events", columnName: "flock_id" },
      { tableName: "poultry_daily_logs", columnName: "flock_id" },
      { tableName: "treatment_rounds", columnName: "flock_id" },
      { tableName: "flock_treatments", columnName: "flock_id" },
    ];
    const orphanRows = [];
    for (const src of orphanSources) {
      try {
        const q = await dbQuery(
          `SELECT $1::text AS source,
                  COUNT(*)::int AS count,
                  ARRAY(
                    SELECT DISTINCT t.${src.columnName}::text
                    FROM ${src.tableName} t
                    LEFT JOIN poultry_flocks f ON f.id::text = t.${src.columnName}::text
                    WHERE f.id IS NULL AND t.${src.columnName} IS NOT NULL
                    ORDER BY 1
                    LIMIT 10
                  ) AS sample_ids`,
          [src.tableName]
        );
        const row = q.rows[0];
        if (Number(row?.count ?? 0) > 0) {
          orphanRows.push({
            source: String(row.source),
            count: Number(row.count ?? 0),
            sampleIds: Array.isArray(row.sample_ids) ? row.sample_ids.map((v) => String(v)) : [],
          });
        }
      } catch {
        // Ignore optional-table differences across environments.
      }
    }
    res.json({
      failedFlocks: failed.rows ?? [],
      unexpectedStatusFlocks: unexpected.rows ?? [],
      orphanReferences: orphanRows,
      summary: {
        failedCount: (failed.rows ?? []).length,
        unexpectedStatusCount: (unexpected.rows ?? []).length,
        orphanReferenceCount: orphanRows.reduce((sum, r) => sum + Number(r.count ?? 0), 0),
      },
    });
  } catch (e) {
    console.error("[ERROR]", "[db] GET /api/flocks/recovery-overview:", e instanceof Error ? e.message : e);
    res.status(500).json({ error: "Could not load flock recovery overview." });
  }
});

app.post("/api/flocks", requireAuth, requireFarmAccess, requirePageAccess("farm_flocks"), requireAction("flock.create"), async (req, res) => {
  const body = req.body ?? {};
  const placementDateRaw = String(body.placementDate ?? "").trim();
  const placementDate = /^\d{4}-\d{2}-\d{2}$/.test(placementDateRaw) ? placementDateRaw : "";
  const initialCount = Number(body.initialCount);
  const breedCode = String(body.breedCode ?? "").trim().toLowerCase();
  const statusInput = String(body.status ?? "active").trim().toLowerCase();
  const targetWeightKgRaw = body.targetWeightKg;
  const targetWeightKg =
    targetWeightKgRaw == null || targetWeightKgRaw === "" ? null : Number(targetWeightKgRaw);
  let purchaseCostRwf = body.purchaseCostRwf == null || body.purchaseCostRwf === "" ? null : Number(body.purchaseCostRwf);
  let costPerChickRwf = body.costPerChickRwf == null || body.costPerChickRwf === "" ? null : Number(body.costPerChickRwf);
  const supplierId = String(body.supplierId ?? "").trim() || null;
  const purchaseSupplierInput = String(body.purchaseSupplier ?? "").trim() || null;
  const purchaseDateRaw = String(body.purchaseDate ?? "").trim();
  const purchaseDate = /^\d{4}-\d{2}-\d{2}$/.test(purchaseDateRaw) ? purchaseDateRaw : null;
  const barnNameIdInput = String(body.barnNameId ?? "").trim() || null;
  const barnNameInput = String(body.barnName ?? "").trim() || null;
  const scopedCompanyId = await userCompanyId(req);

  let supplier = null;
  try {
    supplier = await resolveSupplierForWrite(supplierId, purchaseSupplierInput, scopedCompanyId);
  } catch (e) {
    console.error("[ERROR]", "[db] resolve supplier for flock create:", e instanceof Error ? e.message : e);
  }
  const purchaseSupplier = supplier?.name ?? purchaseSupplierInput;

  let barn = null;
  try {
    barn = await resolveBarnForWrite(barnNameIdInput, barnNameInput);
  } catch (e) {
    console.error("[ERROR]", "[db] resolve barn for flock create:", e instanceof Error ? e.message : e);
  }
  if (!barn) {
    res.status(400).json({ error: "Barn name is required (barnNameId or barnName)." });
    return;
  }

  if (!placementDate || !Number.isFinite(initialCount) || initialCount <= 0 || !breedCode) {
    res.status(400).json({ error: "placementDate, initialCount (>0), and breedCode are required" });
    return;
  }
  if (!systemConfig.validateAgainstCategory("breed", breedCode, systemConfig.getStaticFallbackCodes("breed"))) {
    res.status(400).json({ error: "Invalid or inactive breedCode" });
    return;
  }
  if (targetWeightKg != null && (!Number.isFinite(targetWeightKg) || targetWeightKg <= 0)) {
    res.status(400).json({ error: "targetWeightKg must be a positive number when provided" });
    return;
  }
  if (purchaseCostRwf != null && (!Number.isFinite(purchaseCostRwf) || purchaseCostRwf <= 0)) {
    res.status(400).json({ error: "purchaseCostRwf must be a positive number when provided" });
    return;
  }
  if (costPerChickRwf != null && (!Number.isFinite(costPerChickRwf) || costPerChickRwf <= 0)) {
    res.status(400).json({ error: "costPerChickRwf must be a positive number when provided" });
    return;
  }
  // Allow user to provide either total cost OR per-chick cost and compute the other.
  if (purchaseCostRwf == null && costPerChickRwf != null) {
    purchaseCostRwf = Number(costPerChickRwf) * Math.floor(initialCount);
  } else if (purchaseCostRwf != null && costPerChickRwf == null) {
    costPerChickRwf = Math.floor(initialCount) > 0 ? Number(purchaseCostRwf) / Math.floor(initialCount) : null;
  }
  const status = statusInput === "planned" ? "planned" : "active";
  const flockCompanyId = await companyIdForUser(req.authUser.id);

  let createdId = `flk_${crypto.randomBytes(6).toString("hex")}`;
  let createdCode = `FM-MEM-${formatPlacementYymmdd(placementDate)}-${createdId.slice(4, 7)}`;
  let createdLabel = createdCode;
  try {
    if (hasDb()) {
      await ensurePoultryFlockCodeSequence();
      const seqRow = await dbQuery(`SELECT nextval('poultry_flock_code_seq') AS seq`);
      const flockCode = buildFlockCode(placementDate, Number(seqRow.rows[0]?.seq ?? 1));
      const inserted = await dbQuery(
        `INSERT INTO poultry_flocks
          (breed_code, placement_date, initial_count, target_weight_kg, status, code,
           purchase_cost_rwf, cost_per_chick_rwf, purchase_supplier, purchase_date, barn_name_id, company_id)
         VALUES ($1, $2::date, $3, $4, $5, $6,
                 $7, $8, $9, $10::date, $11::uuid, $12::uuid)
         RETURNING id::text AS id,
                   COALESCE(code, CONCAT('Flock ', LEFT(id::text, 8))) AS label,
                   code`,
        [breedCode, placementDate, Math.floor(initialCount), targetWeightKg, status, flockCode,
         purchaseCostRwf, costPerChickRwf, purchaseSupplier, purchaseDate, barn.id, flockCompanyId]
      );
      createdId = String(inserted.rows[0]?.id ?? createdId);
      createdCode = inserted.rows[0]?.code != null ? String(inserted.rows[0].code) : createdCode;
      createdLabel = String(inserted.rows[0]?.label ?? createdCode);
      if (purchaseCostRwf != null || costPerChickRwf != null) {
        dbQuery(
          `UPDATE poultry_flocks
              SET bio_asset_accounting_status = 'not_applicable',
                  purchase_cost_rwf = COALESCE(purchase_cost_rwf, $2::numeric),
                  cost_per_chick_rwf = COALESCE(cost_per_chick_rwf, $3::numeric),
                  updated_at = now()
            WHERE id::text = $1`,
          [createdId, purchaseCostRwf, costPerChickRwf]
        ).catch((e) => console.error("[ERROR]", "[accounting] flock bio_asset_accounting_status:", e instanceof Error ? e.message : e));
      }
    }
    const flockRow = {
      id: createdId,
      label: createdLabel,
      code: createdCode,
      barnNameId: barn.id,
      barnName: barn.name,
      placementDate,
      initialCount: Math.floor(initialCount),
      breedCode,
      initialWeightKg: 0,
      targetWeightKg,
      status,
      targetSlaughterDayMin: 45,
      targetSlaughterDayMax: 50,
      checkinBands: null,
      photosRequiredPerRound: 1,
      companyId: flockCompanyId,
    };
    flocksById.set(createdId, flockRow);
    appendAudit(req.authUser.id, req.authUser.role, "flock.create", "flock", createdId, {
      placementDate,
      initialCount: Math.floor(initialCount),
      breedCode,
      status,
      barnName: barn.name,
    });
    clevaSync("flock", createdId);
    res.status(201).json({ flock: flockRow });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const pgCode = typeof e === "object" && e && "code" in e ? String(e.code) : "";
    const createDraft = {
      placementDate,
      initialCount: Math.max(1, Math.floor(Number(initialCount) || 1)),
      breedCode,
      targetWeightKg,
      purchaseCostRwf,
      costPerChickRwf,
      purchaseSupplier,
      purchaseDate,
      barnNameId: barn?.id ?? null,
      barnName: barn?.name ?? null,
    };
    let failedId = `flk_failed_${crypto.randomBytes(6).toString("hex")}`;
    try {
      if (hasDb()) {
        const failedInsert = await dbQuery(
          `INSERT INTO poultry_flocks
            (breed_code, placement_date, initial_count, target_weight_kg, status,
             failed_reason, failed_at, create_draft, barn_name_id)
           VALUES ($1, $2::date, $3, $4, 'failed', $5, now(), $6::jsonb,
             (SELECT id FROM poultry_barn_names WHERE normalized_name = 'unassigned' LIMIT 1))
           RETURNING id::text AS id,
                     code AS "code",
                     COALESCE(code, CONCAT('Flock ', LEFT(id::text, 8))) AS label,
                     barn_name_id::text AS "barnNameId",
                     (SELECT name FROM poultry_barn_names n WHERE n.id = barn_name_id) AS "barnName",
                     placement_date::text AS "placementDate",
                     initial_count AS "initialCount",
                     target_weight_kg AS "targetWeightKg",
                     initial_weight_kg AS "initialWeightKg",
                     breed_code AS "breedCode",
                     verified_live_count AS "verifiedLiveCount",
                     verified_live_note AS "verifiedLiveNote",
                     verified_live_at AS "verifiedLiveAt",
                     checkin_bands AS "checkinBands",
                     photos_required_per_round AS "photosRequiredPerRound",
                     target_slaughter_day_min AS "targetSlaughterDayMin",
                     target_slaughter_day_max AS "targetSlaughterDayMax",
                     failed_reason AS "failedReason",
                     failed_at AS "failedAt",
                     create_draft AS "createDraft",
                     status`,
          [breedCode, placementDate, Math.max(1, Math.floor(Number(initialCount) || 1)), targetWeightKg, msg, JSON.stringify(createDraft)]
        );
        const failedRow = failedInsert.rows[0];
        if (failedRow?.id) {
          failedId = String(failedRow.id);
          flocksById.set(failedId, mapDbFlockRowToMemory(failedRow, {}));
        }
      } else {
        const failedRow = {
          id: failedId,
          label: `FAILED-${failedId.slice(-6).toUpperCase()}`,
          code: null,
          placementDate,
          initialCount: Math.max(1, Math.floor(Number(initialCount) || 1)),
          breedCode,
          initialWeightKg: 0,
          targetWeightKg,
          status: "failed",
          targetSlaughterDayMin: 45,
          targetSlaughterDayMax: 50,
          checkinBands: null,
          photosRequiredPerRound: 1,
          failedReason: msg,
          failedAt: new Date().toISOString(),
          createDraft,
        };
        flocksById.set(failedId, failedRow);
      }
    } catch (persistFail) {
      console.error("[ERROR]", "[db] POST /api/flocks failed-row persist:", persistFail instanceof Error ? persistFail.message : persistFail);
    }
    console.error("[ERROR]", "[db] POST /api/flocks:", msg, pgCode ? `(pg: ${pgCode})` : "");
    res.status(503).json({
      error: "Unable to create flock right now.",
      failedFlockId: failedId,
      ...(process.env.NODE_ENV !== "production" ? { detail: msg, pgCode: pgCode || undefined } : {}),
    });
  }
});

app.post("/api/flocks/:id/retry-create", requireAuth, requireFarmAccess, requireCompanyAdminUp, requirePageAccess("farm_flocks"), requireAction("flock.create"), async (req, res) => {
  const id = String(req.params.id ?? "").trim();
  const f = flocksById.get(id) ?? await loadFlockByIdFromDbToMemory(id);
  if (!f || String(f.status) !== "failed") {
    res.status(404).json({ error: "Failed flock not found" });
    return;
  }
  const draft = f.createDraft ?? {};
  const placementDateRaw = String(draft.placementDate ?? "").trim();
  const placementDate = /^\d{4}-\d{2}-\d{2}$/.test(placementDateRaw) ? placementDateRaw : "";
  const initialCount = Number(draft.initialCount);
  const breedCode = String(draft.breedCode ?? "").trim().toLowerCase();
  const targetWeightKg = draft.targetWeightKg == null || draft.targetWeightKg === "" ? null : Number(draft.targetWeightKg);
  const purchaseCostRwf = draft.purchaseCostRwf == null || draft.purchaseCostRwf === "" ? null : Number(draft.purchaseCostRwf);
  const costPerChickRwf = draft.costPerChickRwf == null || draft.costPerChickRwf === "" ? null : Number(draft.costPerChickRwf);
  const purchaseSupplierInput = String(draft.purchaseSupplier ?? "").trim() || null;
  let purchaseSupplier = purchaseSupplierInput;
  try {
    const scopedCompanyId = f.companyId ?? (await userCompanyId(req));
    const s = await resolveSupplierForWrite(null, purchaseSupplierInput, scopedCompanyId);
    purchaseSupplier = s?.name ?? purchaseSupplierInput;
  } catch {
    purchaseSupplier = purchaseSupplierInput;
  }
  const purchaseDateRaw = String(draft.purchaseDate ?? "").trim();
  const purchaseDate = /^\d{4}-\d{2}-\d{2}$/.test(purchaseDateRaw) ? purchaseDateRaw : null;
  if (!placementDate || !Number.isFinite(initialCount) || initialCount <= 0 || !breedCode) {
    res.status(400).json({ error: "Failed flock draft is incomplete. Delete it and create a fresh flock." });
    return;
  }
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Retry later." });
    return;
  }
  let barnRetry = null;
  try {
    barnRetry = await resolveBarnForWrite(draft.barnNameId ?? null, draft.barnName ?? null);
  } catch {
    barnRetry = null;
  }
  if (!barnRetry) {
    try {
      const u = await dbQuery(
        `SELECT id::text AS id, name, normalized_name AS "normalizedName" FROM poultry_barn_names WHERE normalized_name = 'unassigned' LIMIT 1`
      );
      const ur = u.rows[0];
      if (ur?.id) {
        barnRetry = { id: String(ur.id), name: String(ur.name), normalizedName: String(ur.normalizedName) };
      }
    } catch {
      barnRetry = null;
    }
  }
  if (!barnRetry) {
    res.status(503).json({ error: "Barn master data unavailable. Run migrations and retry." });
    return;
  }
  try {
    await ensurePoultryFlockCodeSequence();
    const seqRow = await dbQuery(`SELECT nextval('poultry_flock_code_seq') AS seq`);
    const flockCode = buildFlockCode(placementDate, Number(seqRow.rows[0]?.seq ?? 1));
    const inserted = await dbQuery(
      `INSERT INTO poultry_flocks
        (breed_code, placement_date, initial_count, target_weight_kg, status, code,
         purchase_cost_rwf, cost_per_chick_rwf, purchase_supplier, purchase_date, barn_name_id)
       VALUES ($1, $2::date, $3, $4, 'active', $5,
               $6, $7, $8, $9::date, $10::uuid)
       RETURNING id::text AS id,
                 COALESCE(code, CONCAT('Flock ', LEFT(id::text, 8))) AS label,
                 code`,
      [breedCode, placementDate, Math.floor(initialCount), targetWeightKg, flockCode,
       purchaseCostRwf, costPerChickRwf, purchaseSupplier, purchaseDate, barnRetry.id]
    );
    const createdId = String(inserted.rows[0]?.id ?? "");
    const createdCode = inserted.rows[0]?.code != null ? String(inserted.rows[0].code) : null;
    const createdLabel = String(inserted.rows[0]?.label ?? createdCode ?? createdId);
    if (hasDb()) {
      await dbQuery(`DELETE FROM poultry_flocks WHERE id::text = $1 AND status::text = 'failed'`, [id]);
    }
    flocksById.delete(id);
    flocksById.set(createdId, {
      id: createdId,
      label: createdLabel,
      code: createdCode,
      barnNameId: barnRetry.id,
      barnName: barnRetry.name,
      placementDate,
      initialCount: Math.floor(initialCount),
      breedCode,
      initialWeightKg: 0,
      targetWeightKg,
      status: "active",
      targetSlaughterDayMin: 45,
      targetSlaughterDayMax: 50,
      checkinBands: null,
      photosRequiredPerRound: 1,
    });
    appendAudit(req.authUser.id, req.authUser.role, "flock.retry_create", "flock", createdId, {
      fromFailedFlockId: id,
    });
    res.json({ ok: true, flock: flocksById.get(createdId), fromFailedFlockId: id });
  } catch (e) {
    console.error("[ERROR]", "[db] POST /api/flocks/:id/retry-create:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Retry create failed. Please try again." });
  }
});

app.patch("/api/flocks/:id", requireAuth, requireFarmAccess, requireCompanyAdminUp, requirePageAccess("farm_flocks"), async (req, res) => {
  const id = String(req.params.id ?? "").trim();
  if (!isPersistableUuid(id)) {
    res.status(400).json({ error: "Invalid flock id" });
    return;
  }
  const f = flocksById.get(id) ?? (await loadFlockByIdFromDbToMemory(id));
  if (!f || String(f.status) === "failed") {
    res.status(404).json({ error: "Flock not found" });
    return;
  }
  const body = req.body ?? {};
  const placementDateRaw = String(body.placementDate ?? "").trim();
  const placementDate = /^\d{4}-\d{2}-\d{2}$/.test(placementDateRaw) ? placementDateRaw : "";
  const initialCount = Number(body.initialCount);
  const breedCode = String(body.breedCode ?? "").trim().toLowerCase();
  const targetWeightKgRaw = body.targetWeightKg;
  const targetWeightKg =
    targetWeightKgRaw == null || targetWeightKgRaw === "" ? null : Number(targetWeightKgRaw);
  let purchaseCostRwf = body.purchaseCostRwf == null || body.purchaseCostRwf === "" ? null : Number(body.purchaseCostRwf);
  let costPerChickRwf = body.costPerChickRwf == null || body.costPerChickRwf === "" ? null : Number(body.costPerChickRwf);
  const supplierId = String(body.supplierId ?? "").trim() || null;
  const purchaseSupplierInput = String(body.purchaseSupplier ?? "").trim() || null;
  const purchaseDateRaw = String(body.purchaseDate ?? "").trim();
  const purchaseDate = /^\d{4}-\d{2}-\d{2}$/.test(purchaseDateRaw) ? purchaseDateRaw : null;
  const barnNameIdInput = String(body.barnNameId ?? "").trim() || null;
  const barnNameInput = String(body.barnName ?? "").trim() || null;
  const scopedCompanyId = await userCompanyId(req);

  let supplier = null;
  try {
    supplier = await resolveSupplierForWrite(supplierId, purchaseSupplierInput, scopedCompanyId);
  } catch (e) {
    console.error("[ERROR]", "[db] resolve supplier for flock patch:", e instanceof Error ? e.message : e);
  }
  const purchaseSupplier = supplier?.name ?? purchaseSupplierInput;

  let barn = null;
  try {
    barn = await resolveBarnForWrite(barnNameIdInput, barnNameInput);
  } catch (e) {
    console.error("[ERROR]", "[db] resolve barn for flock patch:", e instanceof Error ? e.message : e);
  }
  if (!barn) {
    res.status(400).json({ error: "Barn name is required (barnNameId or barnName)." });
    return;
  }
  if (!placementDate || !Number.isFinite(initialCount) || initialCount <= 0 || !breedCode) {
    res.status(400).json({ error: "placementDate, initialCount (>0), and breedCode are required" });
    return;
  }
  if (!systemConfig.validateAgainstCategory("breed", breedCode, systemConfig.getStaticFallbackCodes("breed"))) {
    res.status(400).json({ error: "Invalid or inactive breedCode" });
    return;
  }
  if (targetWeightKg != null && (!Number.isFinite(targetWeightKg) || targetWeightKg <= 0)) {
    res.status(400).json({ error: "targetWeightKg must be a positive number when provided" });
    return;
  }
  if (purchaseCostRwf != null && (!Number.isFinite(purchaseCostRwf) || purchaseCostRwf <= 0)) {
    res.status(400).json({ error: "purchaseCostRwf must be a positive number when provided" });
    return;
  }
  if (costPerChickRwf != null && (!Number.isFinite(costPerChickRwf) || costPerChickRwf <= 0)) {
    res.status(400).json({ error: "costPerChickRwf must be a positive number when provided" });
    return;
  }
  if (purchaseCostRwf == null && costPerChickRwf != null) {
    purchaseCostRwf = Number(costPerChickRwf) * Math.floor(initialCount);
  } else if (purchaseCostRwf != null && costPerChickRwf == null) {
    costPerChickRwf = Math.floor(initialCount) > 0 ? Number(purchaseCostRwf) / Math.floor(initialCount) : null;
  }

  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable." });
    return;
  }
  try {
    await dbQuery(
      `UPDATE poultry_flocks SET
         breed_code = $2,
         placement_date = $3::date,
         initial_count = $4,
         target_weight_kg = $5,
         purchase_cost_rwf = $6,
         cost_per_chick_rwf = $7,
         purchase_supplier = $8,
         purchase_date = $9::date,
         barn_name_id = $10::uuid,
         updated_at = now()
       WHERE id::text = $1`,
      [
        id,
        breedCode,
        placementDate,
        Math.floor(initialCount),
        targetWeightKg,
        purchaseCostRwf,
        costPerChickRwf,
        purchaseSupplier,
        purchaseDate,
        barn.id,
      ]
    );
    const refreshed = await loadFlockByIdFromDbToMemory(id);
    appendAudit(req.authUser.id, req.authUser.role, "flock.update", "flock", id, {
      breedCode,
      placementDate,
      barnName: barn.name,
    });
    clevaSync("flock", id);
    res.json({ flock: refreshed ?? flocksById.get(id) });
  } catch (e) {
    console.error("[ERROR]", "[db] PATCH /api/flocks/:id:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Could not update flock." });
  }
});

app.delete("/api/flocks/:id/failed", requireAuth, requireFarmAccess, requireCompanyAdminUp, requirePageAccess("farm_flocks"), async (req, res) => {
  const id = String(req.params.id ?? "").trim();
  const f = flocksById.get(id) ?? await loadFlockByIdFromDbToMemory(id);
  if (!f || String(f.status) !== "failed") {
    res.status(404).json({ error: "Failed flock not found" });
    return;
  }
  try {
    await enqueueFlockTombstoneSync(id, {
      terminalStatus: "closed",
      reason: "failed_delete",
      event: "on_delete",
    });
    if (hasDb() && isPersistableUuid(id)) {
      await dbQuery(`DELETE FROM poultry_flocks WHERE id::text = $1 AND status::text = 'failed'`, [id]);
    }
    flocksById.delete(id);
    appendAudit(req.authUser.id, req.authUser.role, "flock.failed_delete", "flock", id, {});
    res.json({ ok: true, deletedFailedFlockId: id });
  } catch (e) {
    console.error("[ERROR]", "[flock] DELETE /api/flocks/:id/failed:", e instanceof Error ? e.message : e);
    res.status(500).json({ error: "Unable to delete failed flock." });
  }
});

app.delete("/api/flocks/:id/purge", requireAuth, requireFarmAccess, requireCompanyAdminUp, requirePageAccess("farm_flocks"), async (req, res) => {
  const id = String(req.params.id ?? "").trim();
  if (!id) {
    res.status(400).json({ error: "Invalid flock id" });
    return;
  }
  if (!flocksById.has(id)) {
    await loadFlockByIdFromDbToMemory(id);
  }
  if (!flocksById.has(id)) {
    res.status(404).json({ error: "Flock not found" });
    return;
  }
  try {
    await enqueueFlockTombstoneSync(id, {
      terminalStatus: "closed",
      reason: "purged",
      event: "on_delete",
    });
    if (hasDb()) {
      await dbQuery(
        `DELETE FROM pipeline_matches
          WHERE lot_id IN (SELECT id FROM pipeline_lots WHERE flock_id::text = $1)`,
        [id]
      );
      await dbQuery(`DELETE FROM pipeline_lots WHERE flock_id::text = $1`, [id]);
      await dbQuery(`DELETE FROM poultry_flocks WHERE id::text = $1`, [id]);
    }
    flocksById.delete(id);
    const filterOutFlock = (row) => String(row?.flockId ?? "") !== id;
    for (const bucket of [roundCheckins, flockFeedEntries, mortalityEvents, logSchedules, payrollImpacts, flockTreatments, slaughterEvents, inventoryTransactions, dailyLogs]) {
      const keep = bucket.filter(filterOutFlock);
      bucket.length = 0;
      bucket.push(...keep);
    }
    appendAudit(req.authUser.id, req.authUser.role, "flock.purge", "flock", id, {});
    res.json({ ok: true, flockId: id });
  } catch (e) {
    console.error("[ERROR]", "[flock] DELETE /api/flocks/:id/purge:", e instanceof Error ? e.message : e);
    res.status(500).json({ error: "Unable to purge flock." });
  }
});

app.patch("/api/flocks/:id/archive", requireAuth, requireFarmAccess, requireCompanyAdminUp, requirePageAccess("farm_flocks"), async (req, res) => {
  const id = String(req.params.id ?? "").trim();
  const f = await getFlockByIdForUser(id, req.authUser, res);
  if (!f) return;
  if (String(f.status) === "archived") {
    res.json({ ok: true, flock: f });
    return;
  }
  if (hasDb() && isPersistableUuid(id)) {
    try {
      await dbQuery(`UPDATE poultry_flocks SET status = 'archived', updated_at = now() WHERE id::text = $1`, [id]);
    } catch (e) {
      console.error("[ERROR]", "[flock] PATCH /api/flocks/:id/archive:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not archive flock." });
      return;
    }
  }
  const next = { ...f, status: "archived" };
  flocksById.set(id, next);
  appendAudit(req.authUser.id, req.authUser.role, "flock.manual_archive", "flock", id, {});
  clevaSync("flock", id);
  res.json({ ok: true, flock: next });
});

app.get("/api/flocks/:id/checkin-status", requireAuth, requireFarmAccess, requirePageAccess("farm_checkin"), requireAction("flock.view"), async (req, res) => {
  if (hasDb()) {
    try {
      await syncFlocksFromDbToMemory();
    } catch {
      /* ignore */
    }
  }
  const flock = await getFlockByIdForUser(req.params.id, req.authUser, res);
  if (!flock) return;
  const payload = await checkinStatusPayloadWithFcrHint(req.params.id, req.authUser?.role ?? null, req.authUser);
  if (!payload) {
    res.status(404).json({ error: "Flock not found" });
    return;
  }
  res.json(payload);
});

app.get("/api/me/aggregate-checkin-status", requireAuth, requireFarmAccess, requireAnyPageAccess(["dashboard_laborer", "dashboard_vet", "dashboard_management"]), requireAction("flock.view"), async (req, res) => {
  try {
    if (hasDb()) {
      try {
        await syncFlocksFromDbToMemory();
      } catch {
        /* ignore */
      }
    }
    const now = Date.now();
    const scopedCompanyId = await userCompanyId(req);
    const flocks = filterFlocksForUser(flocksById.values(), req.authUser, scopedCompanyId).filter(
      (f) => !(String(f.status) === "archived" && !canViewArchivedFlocks(req.authUser))
    );
    const perFlock = flocks.map((f) => {
      const status = checkinStatusPayload(f, req.authUser?.role ?? null);
      return { flockId: f.id, label: f.label ?? f.code ?? f.id, status };
    });

    let anyOverdue = false;
    let overdueCount = 0;
    let maxOverdueMinutes = 0;
    const overdueLabels = [];
    let soonestNextMs = Infinity;
    let soonestFlockId = null;
    let soonestFlockLabel = null;
    let worstOverdueFlockId = null;

    for (const { flockId, label, status } of perFlock) {
      if (status.isOverdue) {
        anyOverdue = true;
        overdueCount += 1;
        const mins = Math.floor(status.overdueMs / 60000);
        if (mins >= maxOverdueMinutes) {
          maxOverdueMinutes = mins;
          worstOverdueFlockId = flockId;
        }
        if (overdueLabels.length < 3) overdueLabels.push(String(label));
      } else {
        const nextMs = new Date(status.nextDueAt).getTime();
        if (Number.isFinite(nextMs) && nextMs < soonestNextMs) {
          soonestNextMs = nextMs;
          soonestFlockId = flockId;
          soonestFlockLabel = String(label);
        }
      }
    }

    const primaryFlockId = anyOverdue ? worstOverdueFlockId : soonestFlockId;
    let primaryStatus = null;
    if (primaryFlockId) {
      const primaryFlock = flocksById.get(primaryFlockId);
      primaryStatus =
        (await checkinStatusPayloadWithFcrHint(primaryFlockId, req.authUser?.role ?? null, req.authUser))
        ?? (primaryFlock ? checkinStatusPayload(primaryFlock, req.authUser?.role ?? null) : null);
    }

    let opsGlance = null;
    let flockList = perFlock
      .map(({ flockId, label, status }) => ({
        flockId,
        label: String(label),
        isOverdue: Boolean(status.isOverdue),
        overdueMinutes: Math.max(0, Math.floor(Number(status.overdueMs ?? 0) / 60000)),
        nextDueAt: String(status.nextDueAt),
        checkinDoneToday: false,
        feedLoggedToday: false,
        vetLoggedRecent: false,
        lastCheckinAt: null,
        lastFeedAt: null,
        lastVetAt: null,
      }))
      .sort((a, b) => {
        if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
        if (a.isOverdue && b.isOverdue) return b.overdueMinutes - a.overdueMinutes;
        return new Date(a.nextDueAt).getTime() - new Date(b.nextDueAt).getTime();
      });
    try {
      const todayKigali = kigaliYmd(new Date(now));
      const activeFlocks = flocks.filter((f) => String(f.status) === "active");
      const activeIds = new Set(activeFlocks.map((f) => String(f.id)));
      const activeLabels = new Map(activeFlocks.map((f) => [String(f.id), String(f.label ?? f.code ?? f.id)]));

      function updateLatest(map, id, atIso) {
        const t = new Date(atIso).getTime();
        if (!Number.isFinite(t)) return;
        const cur = map.get(id) ?? -Infinity;
        if (t > cur) map.set(id, t);
      }

      const lastCheckinByFlock = new Map();
      for (const c of roundCheckins) {
        const fid = String(c.flockId ?? "");
        if (!activeIds.has(fid)) continue;
        updateLatest(lastCheckinByFlock, fid, c.at);
      }
      const lastFeedByFlock = new Map();
      for (const e of flockFeedEntries) {
        const fid = String(e.flockId ?? "");
        if (!activeIds.has(fid)) continue;
        updateLatest(lastFeedByFlock, fid, e.recordedAt);
      }
      const lastVetByFlock = new Map();
      for (const v of vetLogs) {
        const fid = String(v.flockId ?? "");
        if (!activeIds.has(fid)) continue;
        const atIso = v.createdAt ?? v.logDate;
        updateLatest(lastVetByFlock, fid, atIso);
      }

      const recentVetCutoff = now - 3 * 24 * 60 * 60 * 1000;
      let checkinDoneTodayCount = 0;
      let feedLoggedTodayCount = 0;
      let vetLoggedRecentCount = 0;
      let oldestCheckin = null;
      let oldestFeed = null;
      let oldestVet = null;

      for (const f of activeFlocks) {
        const fid = String(f.id);
        const checkinMs = lastCheckinByFlock.get(fid) ?? null;
        const feedMs = lastFeedByFlock.get(fid) ?? null;
        const vetMs = lastVetByFlock.get(fid) ?? null;
        if (checkinMs != null && kigaliYmd(new Date(checkinMs)) === todayKigali) checkinDoneTodayCount += 1;
        if (feedMs != null && kigaliYmd(new Date(feedMs)) === todayKigali) feedLoggedTodayCount += 1;
        if (vetMs != null && vetMs >= recentVetCutoff) vetLoggedRecentCount += 1;

        const checkinHours = checkinMs == null ? 999999 : Math.max(0, Math.floor((now - checkinMs) / 3600000));
        const feedHours = feedMs == null ? 999999 : Math.max(0, Math.floor((now - feedMs) / 3600000));
        const vetDays = vetMs == null ? 999999 : Math.max(0, Math.floor((now - vetMs) / 86400000));
        if (!oldestCheckin || checkinHours > oldestCheckin.hours) {
          oldestCheckin = { flockId: fid, label: activeLabels.get(fid) ?? fid, hours: checkinHours };
        }
        if (!oldestFeed || feedHours > oldestFeed.hours) {
          oldestFeed = { flockId: fid, label: activeLabels.get(fid) ?? fid, hours: feedHours };
        }
        if (!oldestVet || vetDays > oldestVet.days) {
          oldestVet = { flockId: fid, label: activeLabels.get(fid) ?? fid, days: vetDays };
        }
      }

      const focus = [
        { key: "checkin", value: oldestCheckin?.hours ?? -1 },
        { key: "feed", value: oldestFeed?.hours ?? -1 },
        { key: "vet", value: oldestVet?.days ?? -1 },
      ].sort((a, b) => b.value - a.value)[0]?.key ?? null;

      flockList = perFlock
        .map(({ flockId, label, status }) => {
          const checkinMs = lastCheckinByFlock.get(String(flockId)) ?? null;
          const feedMs = lastFeedByFlock.get(String(flockId)) ?? null;
          const vetMs = lastVetByFlock.get(String(flockId)) ?? null;
          return {
            flockId: String(flockId),
            label: String(label),
            isOverdue: Boolean(status.isOverdue),
            overdueMinutes: Math.max(0, Math.floor(Number(status.overdueMs ?? 0) / 60000)),
            nextDueAt: String(status.nextDueAt),
            checkinDoneToday: checkinMs != null && kigaliYmd(new Date(checkinMs)) === todayKigali,
            feedLoggedToday: feedMs != null && kigaliYmd(new Date(feedMs)) === todayKigali,
            vetLoggedRecent: vetMs != null && vetMs >= recentVetCutoff,
            lastCheckinAt: checkinMs != null ? new Date(checkinMs).toISOString() : null,
            lastFeedAt: feedMs != null ? new Date(feedMs).toISOString() : null,
            lastVetAt: vetMs != null ? new Date(vetMs).toISOString() : null,
          };
        })
        .sort((a, b) => {
          if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
          if (a.isOverdue && b.isOverdue) return b.overdueMinutes - a.overdueMinutes;
          return new Date(a.nextDueAt).getTime() - new Date(b.nextDueAt).getTime();
        });

      opsGlance = {
        activeFlockCount: activeFlocks.length,
        checkinDoneTodayCount,
        feedLoggedTodayCount,
        vetLoggedRecentCount,
        vetRecentWindowDays: 3,
        oldestMissing: {
          checkin: oldestCheckin,
          feed: oldestFeed,
          vet: oldestVet,
        },
        focus,
      };
    } catch (e) {
      console.error("[ERROR]", "[api] aggregate-checkin-status opsGlance:", e instanceof Error ? e.message : e);
      opsGlance = null;
    }

    const summary = {
      anyOverdue,
      overdueCount,
      maxOverdueMinutes,
      overdueLabels,
      minutesUntilSoonestNext:
        anyOverdue || soonestNextMs === Infinity ? null : Math.max(0, Math.floor((soonestNextMs - now) / 60000)),
      soonestFlockLabel: anyOverdue ? null : soonestFlockLabel,
      soonestFlockId: anyOverdue ? null : soonestFlockId,
      primaryFlockId,
      opsGlance,
      flockList,
    };

    res.json({ summary, primaryFlockId, primaryStatus });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[ERROR]", "[api] GET /api/me/aggregate-checkin-status:", msg);
    if (!res.headersSent) {
      res.status(500).json({ error: "Could not load check-in schedule. Try again." });
    }
  }
});

app.get("/api/me/aggregate-vet-visit-status", requireAuth, requireFarmAccess, requireAnyPageAccess(["dashboard_vet", "dashboard_management"]), requireAction("flock.view"), async (req, res) => {
  try {
    if (hasDb()) {
      try {
        await syncFlocksFromDbToMemory();
        await syncVetLogsFromDb();
        await syncLogSchedulesFromDb();
      } catch {
        /* ignore */
      }
    }
    const now = Date.now();
    const scopedCompanyId = await userCompanyId(req);
    const role = req.authUser?.role === "vet" ? "vet" : req.authUser?.role ?? "vet";
    const flocks = filterFlocksForUser(flocksById.values(), req.authUser, scopedCompanyId).filter(
      (f) => !(String(f.status) === "archived" && !canViewArchivedFlocks(req.authUser))
    );
    const perFlock = flocks.map((f) => {
      const status = vetVisitStatusPayload(f, role);
      return { flockId: f.id, label: f.label ?? f.code ?? f.id, status };
    });

    let anyOverdue = false;
    let overdueCount = 0;
    let maxOverdueMinutes = 0;
    const overdueLabels = [];
    let soonestNextMs = Infinity;
    let soonestFlockId = null;
    let soonestFlockLabel = null;
    let worstOverdueFlockId = null;

    for (const { flockId, label, status } of perFlock) {
      if (status.isOverdue) {
        anyOverdue = true;
        overdueCount += 1;
        const mins = Math.floor(status.overdueMs / 60000);
        if (mins >= maxOverdueMinutes) {
          maxOverdueMinutes = mins;
          worstOverdueFlockId = flockId;
        }
        if (overdueLabels.length < 3) overdueLabels.push(String(label));
      } else {
        const nextMs = new Date(status.nextDueAt).getTime();
        if (Number.isFinite(nextMs) && nextMs < soonestNextMs) {
          soonestNextMs = nextMs;
          soonestFlockId = flockId;
          soonestFlockLabel = String(label);
        }
      }
    }

    const primaryFlockId = anyOverdue ? worstOverdueFlockId : soonestFlockId;
    let primaryStatus = null;
    if (primaryFlockId) {
      const primaryFlock = flocksById.get(primaryFlockId);
      primaryStatus = primaryFlock ? vetVisitStatusPayload(primaryFlock, role) : null;
    }

    const summary = {
      anyOverdue,
      overdueCount,
      maxOverdueMinutes,
      overdueLabels,
      minutesUntilSoonestNext:
        anyOverdue || soonestNextMs === Infinity ? null : Math.max(0, Math.floor((soonestNextMs - now) / 60000)),
      soonestFlockLabel: anyOverdue ? null : soonestFlockLabel,
      soonestFlockId: anyOverdue ? null : soonestFlockId,
      primaryFlockId,
      flockList: perFlock.map(({ flockId, label, status }) => ({
        flockId: String(flockId),
        label: String(label),
        isOverdue: Boolean(status.isOverdue),
        overdueMinutes: Math.max(0, Math.floor(Number(status.overdueMs ?? 0) / 60000)),
        nextDueAt: String(status.nextDueAt),
        visitDoneToday: Boolean(status.lastVisitAt && kigaliYmd(new Date(status.lastVisitAt)) === kigaliYmd(new Date(now))),
        lastVisitAt: status.lastVisitAt,
      })),
    };

    res.json({ summary, primaryFlockId, primaryStatus });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[ERROR]", "[api] GET /api/me/aggregate-vet-visit-status:", msg);
    if (!res.headersSent) {
      res.status(500).json({ error: "Could not load vet visit schedule. Try again." });
    }
  }
});

app.get("/api/company/field-reporting-mode", requireAuth, requireFarmAccess, requirePageAccess("farm_schedule_settings"), async (req, res) => {
  const companyId = await userCompanyId(req);
  const mode = await companyFieldReportingMode(companyId);
  res.json({ fieldReportingMode: mode });
});

app.patch("/api/company/field-reporting-mode", requireAuth, requireFarmAccess, requireManagerOrSuperuser, async (req, res) => {
  const mode = normalizeFieldReportingMode(req.body?.fieldReportingMode ?? req.body?.mode);
  const companyId = await userCompanyId(req);
  if (hasDb()) {
    try {
      await dbQuery(
        `UPDATE companies SET field_reporting_mode = $1 WHERE id = $2::uuid`,
        [mode, companyId]
      );
    } catch (e) {
      console.error("[ERROR]", "[db] PATCH field-reporting-mode:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not save field reporting mode." });
      return;
    }
  }
  appendAudit(req.authUser.id, req.authUser.role, "company.field_reporting_mode.update", "company", companyId, { mode });
  clevaSync("farm_company", companyId);
  res.json({ fieldReportingMode: mode });
});

app.patch("/api/flocks/:id/checkin-schedule", requireAuth, requireFarmAccess, requireCheckinScheduleEditor, async (req, res) => {
  const f = await getFlockForApi(req, res);
  if (!f) return;
  if (!assertFlockNotArchivedForMutation(f, res)) return;
  const body = req.body ?? {};
  const next = {
    checkinBands: body.checkinBands !== undefined ? normalizeBands(body.checkinBands) : (f.checkinBands ?? null),
    photosRequiredPerRound: f.photosRequiredPerRound ?? 1,
    targetSlaughterDayMin: f.targetSlaughterDayMin ?? 45,
    targetSlaughterDayMax: f.targetSlaughterDayMax ?? 50,
  };
  if (body.checkinBands !== undefined) {
    next.checkinBands = normalizeBands(body.checkinBands);
  }
  if (body.photosRequiredPerRound !== undefined) {
    const n = Number(body.photosRequiredPerRound);
    next.photosRequiredPerRound = Math.max(1, Math.min(5, Number.isFinite(n) ? n : 1));
  }
  if (body.targetSlaughterDayMin !== undefined) {
    next.targetSlaughterDayMin = Math.max(1, Number(body.targetSlaughterDayMin) || 45);
  }
  if (body.targetSlaughterDayMax !== undefined) {
    next.targetSlaughterDayMax = Math.max(next.targetSlaughterDayMin, Number(body.targetSlaughterDayMax) || 50);
  }
  if (hasDb() && isPersistableUuid(f.id)) {
    try {
      await dbQuery(
        `UPDATE poultry_flocks
            SET checkin_bands = $2::jsonb,
                photos_required_per_round = $3,
                target_slaughter_day_min = $4,
                target_slaughter_day_max = $5,
                updated_at = now()
          WHERE id::text = $1`,
        [
          f.id,
          next.checkinBands ? JSON.stringify(next.checkinBands) : null,
          next.photosRequiredPerRound,
          next.targetSlaughterDayMin,
          next.targetSlaughterDayMax,
        ]
      );
    } catch (e) {
      console.error("[ERROR]", "[db] PATCH /api/flocks/:id/checkin-schedule:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not save flock schedule settings." });
      return;
    }
  }
  f.checkinBands = next.checkinBands;
  f.photosRequiredPerRound = next.photosRequiredPerRound;
  f.targetSlaughterDayMin = next.targetSlaughterDayMin;
  f.targetSlaughterDayMax = next.targetSlaughterDayMax;
  appendAudit(req.authUser.id, req.authUser.role, "flock.checkin_schedule.update", "flock", f.id, {
    hasCustomBands: Boolean(f.checkinBands?.length),
    photosRequiredPerRound: f.photosRequiredPerRound,
  });
  res.json({ flock: f, status: checkinStatusPayload(f, req.authUser?.role ?? null) });
});

app.post("/api/flocks/:id/round-checkins", requireAuth, requireFarmAccess, requirePageAccess("farm_checkin"), requireAction("flock.view"), async (req, res) => {
  const f = await getFlockForApi(req, res);
  if (!f) return;
  if (!assertFlockNotArchivedForMutation(f, res)) return;
  // PROD-FIX: prevents malformed data and injection
  const checkinParsed = checkinSchema.safeParse(req.body ?? {});
  if (!checkinParsed.success) {
    res.status(400).json({ error: checkinParsed.error.issues[0]?.message ?? "Invalid check-in payload" });
    return;
  }
  const body = checkinParsed.data;
  const sanitizePhotos = (arr) =>
    Array.isArray(arr) ? arr.filter((p) => typeof p === "string" && p.length > 40) : [];
  const legacyPhotos = sanitizePhotos(body.photos);
  const photosFlockSign = sanitizePhotos(body.photosFlockSign ?? legacyPhotos);
  const photosThermometer = sanitizePhotos(body.photosThermometer);
  const photosFeed = sanitizePhotos(body.photosFeed);
  const photosWater = sanitizePhotos(body.photosWater);
  const uploadError =
    validateImageDataUrls(photosFlockSign)
    || validateImageDataUrls(photosThermometer)
    || validateImageDataUrls(photosFeed)
    || validateImageDataUrls(photosWater);
  if (uploadError) {
    res.status(400).json({ error: uploadError });
    return;
  }
  const minPhotos = f.photosRequiredPerRound ?? 1;
  const feedKg = Number(body.feedKg);
  const waterL = Number(body.waterL);
  const feedAvailable = Boolean(body.feedAvailable);
  const waterAvailable = Boolean(body.waterAvailable);
  const coopTemperatureC = body.coopTemperatureC == null ? null : Number(body.coopTemperatureC);
  if (!Number.isFinite(coopTemperatureC)) {
    res.status(400).json({ error: "coopTemperatureC is required." });
    return;
  }
  if (photosFlockSign.length < minPhotos) {
    res.status(400).json({ error: `At least ${minPhotos} flock sign photo(s) required for this check-in` });
    return;
  }
  if (photosThermometer.length < 1) {
    res.status(400).json({ error: "At least one thermometer photo is required." });
    return;
  }
  if (feedAvailable && photosFeed.length < 1) {
    res.status(400).json({ error: "At least one feed photo is required when feed is available." });
    return;
  }
  if (waterAvailable && photosWater.length < 1) {
    res.status(400).json({ error: "At least one water photo is required when water is available." });
    return;
  }
  const notes = String(body.notes ?? "").slice(0, 4000);
  const mortalityAtCheckin = body.mortalityAtCheckin != null ? Math.max(0, Number(body.mortalityAtCheckin)) : 0;
  const mortalityReportedInMortalityLog = Boolean(body.mortalityReportedInMortalityLog);
  const submissionStatus = needsFieldCheckinApproval(req.authUser) ? "pending_review" : "approved";
  const photos = [...photosFlockSign, ...photosThermometer, ...photosFeed, ...photosWater];
  const photoSlots = {
    flockSign: photosFlockSign,
    thermometer: photosThermometer,
    feed: photosFeed,
    water: photosWater,
  };

  let id = `chk_${crypto.randomBytes(8).toString("hex")}`;
  const at = new Date().toISOString();
  const row = {
    id,
    flockId: f.id,
    laborerId: req.authUser.id,
    at,
    photos,
    photosFlockSign,
    photosThermometer,
    photosFeed,
    photosWater,
    photoUrl: photosFlockSign[0] ?? photos[0] ?? null,
    coopTemperatureC: Number(coopTemperatureC.toFixed(2)),
    feedKg: Number.isFinite(feedKg) ? feedKg : 0,
    waterL: Number.isFinite(waterL) ? waterL : 0,
    feedAvailable,
    waterAvailable,
    notes,
    mortalityAtCheckin,
    mortalityReportedInMortalityLog,
    submissionStatus,
  };
  if (hasDb() && isPersistableUuid(f.id) && isPersistableUuid(req.authUser.id)) {
    try {
      const ins = await dbQuery(
        `INSERT INTO check_ins (flock_id, laborer_id, at, photo_url, photo_urls, coop_temperature_c, feed_kg, water_l, notes, mortality_at_checkin, feed_available, water_available, mortality_reported_in_mortality_log, submission_status)
         VALUES ($1::uuid, $2::uuid, $3::timestamptz, $4, $5::jsonb, $6::numeric, $7::numeric, $8::numeric, $9, $10, $11, $12, $13, $14)
         RETURNING id::text AS id`,
        [
          f.id,
          req.authUser.id,
          at,
          photosFlockSign[0] ?? photos[0] ?? null,
          JSON.stringify(photoSlots),
          row.coopTemperatureC,
          row.feedKg,
          row.waterL,
          notes && notes.trim() ? notes.slice(0, 4000) : null,
          mortalityAtCheckin,
          feedAvailable,
          waterAvailable,
          mortalityReportedInMortalityLog,
          submissionStatus,
        ]
      );
      const rid = ins.rows[0]?.id;
      if (rid) {
        id = String(rid);
        row.id = id;
        clevaSync("farm_checkin", id);
      }
      try {
        await syncCheckInsFromDb();
      } catch (syncErr) {
        console.error("[ERROR]", "[db] syncCheckInsFromDb after check-in:", syncErr instanceof Error ? syncErr.message : syncErr);
      }
    } catch (e) {
      console.error("[ERROR]", "[db] POST round-checkins:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not save round check-in." });
      return;
    }
  } else {
    roundCheckins.push(row);
  }
  const { payrollImpact, payrollSaved, status: derivedStatus } = await handleRoundCheck({
    reqUser: req.authUser,
    flockId: f.id,
    checkinId: id,
    submittedAtIso: at,
    submissionStatus,
  });
  appendAudit(req.authUser.id, req.authUser.role, "farm.round_checkin.create", "flock", f.id, {
    checkinId: id,
    photoCount: photos.length,
  });
  if (mortalityAtCheckin > 0) {
    const affectsLiveCount = mortalityReportedInMortalityLog;
    let mid = `mort_${crypto.randomBytes(8).toString("hex")}`;
    const mortRow = {
      id: mid,
      flockId: f.id,
      laborerId: req.authUser.id,
      at,
      count: mortalityAtCheckin,
      isEmergency: false,
      photos: photos.slice(0, 2),
      notes: "Logged at scheduled round check-in",
      linkedCheckinId: id,
      source: "round_checkin",
      submissionStatus: submissionStatus,
      affectsLiveCount: submissionStatus === "approved" ? affectsLiveCount : false,
    };
    let linkedMortalitySavedToDb = false;
    if (hasDb() && isPersistableUuid(f.id) && isPersistableUuid(req.authUser.id)) {
      try {
        const linkUuid = isPersistableUuid(id) ? id : null;
        const ins = await dbQuery(
          `INSERT INTO flock_mortality_events (flock_id, laborer_id, at, count, is_emergency, photos, notes, linked_checkin_id, source, submission_status, affects_live_count)
           VALUES ($1::uuid, $2::uuid, $3::timestamptz, $4, $5, $6::jsonb, $7, $8::uuid, $9, $10, $11)
           RETURNING id::text AS id`,
          [
            f.id,
            req.authUser.id,
            at,
            mortalityAtCheckin,
            false,
            JSON.stringify(photos.slice(0, 2)),
            mortRow.notes,
            linkUuid,
            "round_checkin",
            mortRow.submissionStatus,
            mortRow.affectsLiveCount,
          ]
        );
        const mr = ins.rows[0]?.id;
        if (mr) {
          mid = String(mr);
          mortRow.id = mid;
          clevaSync("mortality_log", mid);
        }
        linkedMortalitySavedToDb = true;
      } catch (e) {
        console.error("[ERROR]", "[db] round-checkin mortality:", e instanceof Error ? e.message : e);
        res.status(503).json({ error: "Could not save mortality linked to check-in." });
        return;
      }
    }
    if (linkedMortalitySavedToDb) {
      if (hasDb() && mid && mortalityAtCheckin > 0) {
        const checkinPerBirdValue = await estimateBirdValueRwfForFlock(f.id);
        const checkinImpairmentRwf =
          checkinPerBirdValue != null && checkinPerBirdValue > 0
            ? Number(checkinPerBirdValue) * Number(mortalityAtCheckin)
            : 0;
        dbQuery(
          `UPDATE flock_mortality_events
              SET accounting_status = 'not_applicable',
                  impairment_value_rwf = CASE WHEN $2::numeric > 0 THEN $2::numeric ELSE impairment_value_rwf END,
                  updated_at = now()
            WHERE id::text = $1`,
          [mid, checkinImpairmentRwf > 0 ? checkinImpairmentRwf : null]
        ).catch((e) => console.error("[ERROR]", "[accounting] check-in mortality accounting_status:", e instanceof Error ? e.message : e));
      }
      try {
        await syncMortalityEventsFromDb();
      } catch (syncErr) {
        console.error("[ERROR]", "[db] syncMortalityEventsFromDb after check-in mortality:", syncErr instanceof Error ? syncErr.message : syncErr);
      }
    } else {
      mortalityEvents.push(mortRow);
    }
    appendAudit(req.authUser.id, req.authUser.role, "farm.mortality.create", "flock", f.id, {
      mortalityId: mid,
      count: mortalityAtCheckin,
      affectsLiveCount,
    });
  }
  const statusOut =
    derivedStatus
    ?? ((await checkinStatusPayloadWithFcrHint(f.id, req.authUser?.role ?? null, req.authUser))
      ?? checkinStatusPayload(f, req.authUser?.role ?? null));
  if (submissionStatus === "approved" && mortalityAtCheckin > 0) {
    await maybeAutoArchiveFlock(f.id, { userId: req.authUser.id, role: req.authUser.role });
  }
  res.json({
    ok: true,
    checkin: row,
    flockDay: flockAgeDays(f, new Date(at)),
    status: statusOut,
    payrollImpact,
    payrollSaved,
  });
});

app.post("/api/flocks/:id/feed-entries", requireAuth, requireFarmAccess, requirePageAccess("farm_feed"), requireAction("flock.view"), async (req, res) => {
  try {
    const flockId = String(req.params.id ?? "").trim();
    const f = await getFlockByIdForUser(flockId, req.authUser, res);
    if (!f) return;
    if (!assertFlockNotArchivedForMutation(f, res)) return;
    const parsed = feedEntrySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid feed entry" });
      return;
    }
    const { feedKg, notes, feedType: feedTypeRaw } = parsed.data;
    const feedType = String(feedTypeRaw ?? "").trim();
    if (!systemConfig.validateAgainstCategory("feed_type", feedType, systemConfig.getStaticFallbackCodes("feed_type"))) {
      res.status(400).json({ error: "Invalid feedType" });
      return;
    }
    if (hasDb()) {
      const stockCheck = assertFeedStockAvailable(feedType, feedKg, await getAvailableFeedStockRows(f.companyId ?? await userCompanyId(req)));
      if (!stockCheck.ok) {
        res.status(400).json({ error: stockCheck.error });
        return;
      }
    }
    let atIso = new Date().toISOString();
    const recRaw = parsed.data.recordedAt;
    if (recRaw) {
      const p = parseOptionalIsoDate(recRaw);
      if (p) atIso = p;
    }
    const submissionStatus = needsApproval(req.authUser) ? "pending_review" : "approved";
    let id = `ffe_${crypto.randomBytes(8).toString("hex")}`;
    const row = {
      id,
      flockId: f.id,
      recordedAt: atIso,
      feedKg,
      feedType,
      notes: notes ?? "",
      enteredByUserId: req.authUser.id,
      submissionStatus,
    };
    let feedSavedToDb = false;
    if (hasDb()) {
      try {
        const ins = await dbQuery(
          `INSERT INTO flock_feed_entries (flock_id, recorded_at, feed_kg, feed_type, notes, entered_by_user_id, submission_status)
           VALUES ($1::uuid, $2::timestamptz, $3::numeric, $4, $5, $6::uuid, $7)
           RETURNING id::text AS id, recorded_at AS "recordedAt"`,
          [f.id, atIso, feedKg, feedType, notes && String(notes).trim() ? String(notes).slice(0, 4000) : null, req.authUser.id, submissionStatus]
        );
        const r0 = ins.rows[0];
        id = String(r0?.id ?? id);
        const ra = r0?.recordedAt;
        row.id = id;
        row.recordedAt = ra instanceof Date ? ra.toISOString() : String(ra ?? atIso);
        feedSavedToDb = true;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error("[ERROR]", "[db] POST /api/flocks/:id/feed-entries:", msg);
        if (/duplicate key|unique constraint/i.test(msg)) {
          res.status(400).json({ error: "A feed entry for this flock at this time may already exist." });
          return;
        }
        res.status(503).json({ error: "Could not save feed entry." });
        return;
      }
    }
    if (feedSavedToDb) {
      upsertFeedEntryInMemory(row);
    } else {
      flockFeedEntries.push(row);
    }
    const { payrollImpact, payrollSaved } = await maybeAutoPayrollForSubmit(
      req.authUser,
      f.id,
      "feed_entry",
      id,
      row.recordedAt,
    );
    appendAudit(req.authUser.id, req.authUser.role, "farm.feed_entry.create", "flock", f.id, {
      feedEntryId: row.id,
      feedKg,
      feedType,
      submissionStatus,
    });
    if (feedSavedToDb && submissionStatus === "approved") {
      await deductFeedStockForEntry(row, req.authUser.id);
    }
    if (feedSavedToDb) clevaSync("feed_log", id);
    let feedToDateKg = Number(totalFeedKgForFlock(f.id).toFixed(2));
    try {
      const summary = await buildFlockPerformanceSummary(f.id);
      if (summary?.feedToDateKg != null) feedToDateKg = summary.feedToDateKg;
    } catch (e) {
      console.error("[ERROR]", "[feed] performance summary after entry:", e instanceof Error ? e.message : e);
    }
    res.json({
      ok: true,
      entry: {
        id: row.id,
        recordedAt: row.recordedAt,
        feedKg: row.feedKg,
        feedType: row.feedType,
        notes: row.notes,
        submissionStatus,
      },
      feedToDateKg,
      payrollImpact,
      payrollSaved,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[ERROR]", "POST /api/flocks/:id/feed-entries:", msg);
    res.status(500).json({ error: msg || "Could not save feed entry." });
  }
});

app.get("/api/flocks/:id/feed-entries", requireAuth, requireFarmAccess, requirePageAccess("farm_feed"), requireAction("flock.view"), async (req, res) => {
  const flockId = String(req.params.id ?? "").trim();
  const f = await getFlockByIdForUser(flockId, req.authUser, res);
  if (!f) return;
  if (hasDb()) {
    try {
      await syncFlockFeedEntriesFromDb();
    } catch (e) {
      console.error("[ERROR]", "[db] GET feed-entries sync:", e instanceof Error ? e.message : e);
    }
  }
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 40));
  const list = flockFeedEntries
    .filter((e) => sameFlockId(e.flockId, flockId))
    .sort((a, b) => (a.recordedAt < b.recordedAt ? 1 : -1))
    .slice(0, limit)
    .map((e) => ({
      id: e.id,
      recordedAt: e.recordedAt,
      feedKg: e.feedKg,
      feedType: e.feedType ?? null,
      notes: e.notes,
      submissionStatus: e.submissionStatus ?? "approved",
    }));
  res.json({ entries: list, feedToDateKg: Number(totalFeedKgForFlock(flockId).toFixed(2)) });
});

app.post("/api/flocks/:id/mortality-events", requireAuth, requireFarmAccess, requirePageAccess("farm_mortality_log"), requireAction("mortality.record"), async (req, res) => {
  const f = await getFlockForApi(req, res);
  if (!f) return;
  if (!assertFlockNotArchivedForMutation(f, res)) return;
  const body = req.body ?? {};
  const photos = Array.isArray(body.photos) ? body.photos.filter((p) => typeof p === "string" && p.length > 40) : [];
  if (photos.length < 1) {
    res.status(400).json({ error: "At least one mortality photo is required" });
    return;
  }
  const uploadError = validateImageDataUrls(photos);
  if (uploadError) {
    res.status(400).json({ error: uploadError });
    return;
  }
  const count = Math.max(1, Number(body.count) || 0);
  if (!Number.isFinite(count)) {
    res.status(400).json({ error: "Invalid count" });
    return;
  }
  const isEmergency = Boolean(body.isEmergency);
  const notes = String(body.notes ?? "").slice(0, 4000);
  const linkedCheckinId = body.linkedCheckinId ? String(body.linkedCheckinId) : null;

  // FIX: duplicate mortality debounce — same flock/day/cause pattern within 5 minutes
  const dayKey = new Date().toISOString().slice(0, 10);
  const dedupeKey = `${f.id}|${req.authUser.id}|${dayKey}|${isEmergency}|${count}|${notes.slice(0, 120)}`;
  const prev = mortalityRecentByKey.get(dedupeKey);
  const nowMs = Date.now();
  if (prev != null && nowMs - prev < MORTALITY_DEBOUNCE_MS) {
    res.status(409).json({
      error: "Duplicate mortality entry",
      code: "MORTALITY_DUPLICATE_WITHIN_WINDOW",
      hint: "Wait a few minutes or change details before resubmitting.",
    });
    return;
  }

  const submissionStatus = needsApproval(req.authUser) ? "pending_review" : "approved";
  let id = `mort_${crypto.randomBytes(8).toString("hex")}`;
  const at = new Date().toISOString();
  const row = {
    id,
    flockId: f.id,
    laborerId: req.authUser.id,
    at,
    count,
    isEmergency,
    photos,
    notes,
    linkedCheckinId,
    source: linkedCheckinId ? "linked" : isEmergency ? "emergency" : "adhoc",
    submissionStatus,
    affectsLiveCount: true,
  };
  let mortalitySavedToDb = false;
  if (hasDb() && isPersistableUuid(f.id) && isPersistableUuid(req.authUser.id)) {
    try {
      const linkUuid =
        linkedCheckinId && isPersistableUuid(String(linkedCheckinId)) ? String(linkedCheckinId) : null;
      const ins = await dbQuery(
        `INSERT INTO flock_mortality_events (flock_id, laborer_id, at, count, is_emergency, photos, notes, linked_checkin_id, source, submission_status, affects_live_count)
         VALUES ($1::uuid, $2::uuid, $3::timestamptz, $4, $5, $6::jsonb, $7, $8::uuid, $9, $10, $11)
         RETURNING id::text AS id`,
        [
          f.id,
          req.authUser.id,
          at,
          count,
          isEmergency,
          JSON.stringify(photos),
          notes && notes.trim() ? notes.slice(0, 4000) : null,
          linkUuid,
          row.source,
          submissionStatus,
          row.affectsLiveCount,
        ]
      );
      const rid = ins.rows[0]?.id;
      if (rid) {
        id = String(rid);
        row.id = id;
        clevaSync("mortality_log", id);
      }
      mortalitySavedToDb = true;
    } catch (e) {
      console.error("[ERROR]", "[db] POST mortality-events:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not save mortality event." });
      return;
    }
  }
  if (mortalitySavedToDb) {
    try {
      await syncMortalityEventsFromDb();
    } catch (syncErr) {
      console.error("[ERROR]", "[db] syncMortalityEventsFromDb after mortality POST:", syncErr instanceof Error ? syncErr.message : syncErr);
    }
  } else {
    mortalityEvents.push(row);
  }
  mortalityRecentByKey.set(dedupeKey, nowMs);
  appendAudit(req.authUser.id, req.authUser.role, "farm.mortality.create", "flock", f.id, {
    mortalityId: id,
    count,
    isEmergency,
    submissionStatus,
  });

  // Store derived impairment value when available (ERPNext sync via clevaSync elsewhere).
  if (hasDb() && mortalitySavedToDb && id && count > 0) {
    const perBirdValue = await estimateBirdValueRwfForFlock(f.id);
    const impairmentValueRwf =
      perBirdValue != null && perBirdValue > 0 ? Number(perBirdValue) * Number(count) : 0;
    dbQuery(
      `UPDATE flock_mortality_events
          SET accounting_status = 'not_applicable',
              impairment_value_rwf = CASE WHEN $2::numeric > 0 THEN $2::numeric ELSE impairment_value_rwf END,
              updated_at = now()
        WHERE id::text = $1`,
      [id, impairmentValueRwf > 0 ? impairmentValueRwf : null]
    ).catch((e) => console.error("[ERROR]", "[accounting] mortality accounting_status:", e instanceof Error ? e.message : e));
  }

  const processed = await handleMortalityLog({
    flockId: f.id,
    mortalityId: id,
    submissionStatus,
    role: req.authUser?.role ?? null,
    auditUser: req.authUser,
  });
  res.json({
    ok: true,
    mortality: row,
    status: processed.status ?? checkinStatusPayload(f, req.authUser?.role ?? null),
    performance: processed.performance ?? null,
    payrollImpact: null,
  });
});

app.get("/api/flocks/:id/mortality-events", requireAuth, requireFarmAccess, requirePageAccess("farm_mortality"), async (req, res) => {
  const f = await getFlockForApi(req, res);
  if (!f) return;
  const list = mortalityEvents
    .filter((m) => String(m.flockId) === String(f.id))
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .map((m) => ({
      ...m,
      submissionStatus: m.submissionStatus ?? "approved",
      affectsLiveCount: m.affectsLiveCount ?? true,
    }));
  res.json({ events: list });
});

app.get("/api/flocks/:id/round-checkins", requireAuth, requireFarmAccess, requirePageAccess("farm_checkin"), async (req, res) => {
  const f = await getFlockForApi(req, res);
  if (!f) return;
  const list = roundCheckins
    .filter((c) => sameFlockId(c.flockId, f.id))
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .map((c) => ({
      ...c,
      submissionStatus: c.submissionStatus ?? "approved",
    }));
  res.json({ checkins: list });
});

function checkinHasPhotos(photoUrl, photoUrls) {
  if (photoUrl && String(photoUrl).length > 20) return true;
  if (!photoUrls) return false;
  if (Array.isArray(photoUrls)) return photoUrls.length > 0;
  if (typeof photoUrls === "object") {
    for (const k of ["flockSign", "thermometer", "feed", "water", "photos"]) {
      const arr = photoUrls[k];
      if (Array.isArray(arr) && arr.length > 0) return true;
    }
  }
  return false;
}

function mapCheckinListRow(row) {
  return {
    id: String(row.id),
    flockId: String(row.flockId),
    flockCode: row.flockCode ?? null,
    laborerId: String(row.laborerId),
    laborerName: row.laborerName ?? null,
    at: row.at instanceof Date ? row.at.toISOString() : String(row.at),
    submissionStatus: row.submissionStatus ?? "approved",
    coopTemperatureC: row.coopTemperatureC != null ? Number(row.coopTemperatureC) : null,
    feedKg: Number(row.feedKg ?? 0),
    waterL: Number(row.waterL ?? 0),
    mortalityAtCheckin: Number(row.mortalityAtCheckin ?? 0),
    mortalityReportedInMortalityLog: Boolean(row.mortalityReportedInMortalityLog),
    feedAvailable: Boolean(row.feedAvailable),
    waterAvailable: Boolean(row.waterAvailable),
    notesExcerpt: String(row.notes ?? "").slice(0, 160),
    hasPhotos: row.hasPhotos != null ? Boolean(row.hasPhotos) : checkinHasPhotos(row.photoUrl, row.photoUrls),
    reviewedByUserId: row.reviewedByUserId ?? null,
    reviewedAt: row.reviewedAt ?? null,
    reviewNotes: row.reviewNotes ?? null,
  };
}

function mapCheckinDetailRow(row) {
  return {
    ...mapCheckinListRow(row),
    notes: row.notes ?? "",
    photoUrl: row.photoUrl ?? null,
    photoUrls: row.photoUrls ?? null,
  };
}

app.get("/api/check-ins", requireAuth, requireFarmAccess, requireAnyPageAccess(["farm_reports", "farm_checkin_review", "farm_checkin"]), requireVetUp, async (req, res) => {
  const flockId = req.query.flockId ? String(req.query.flockId) : null;
  const statusRaw = req.query.status ? String(req.query.status) : "all";
  const from = req.query.from ? String(req.query.from) : null;
  const to = req.query.to ? String(req.query.to) : null;
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 30));
  const offset = (page - 1) * pageSize;
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);

  if (hasDb()) {
    try {
      let sql = `SELECT c.id::text AS id, c.flock_id::text AS "flockId", c.laborer_id::text AS "laborerId",
                        c.at, c.submission_status AS "submissionStatus",
                        c.coop_temperature_c AS "coopTemperatureC",
                        COALESCE(c.feed_kg, 0) AS "feedKg",
                        COALESCE(c.water_l, 0) AS "waterL",
                        COALESCE(c.mortality_at_checkin, 0) AS "mortalityAtCheckin",
                        COALESCE(c.mortality_reported_in_mortality_log, false) AS "mortalityReportedInMortalityLog",
                        COALESCE(c.feed_available, false) AS "feedAvailable",
                        COALESCE(c.water_available, false) AS "waterAvailable",
                        COALESCE(c.notes, '') AS notes,
                        COALESCE(u.full_name, u.email, '') AS "laborerName",
                        f.code AS "flockCode",
                        c.reviewed_by_user_id::text AS "reviewedByUserId",
                        c.reviewed_at AS "reviewedAt",
                        c.review_notes AS "reviewNotes",
                        (
                          (c.photo_url IS NOT NULL AND length(c.photo_url) > 20) OR
                          (c.photo_urls IS NOT NULL AND c.photo_urls::text NOT IN ('null', '{}', '[]', '{"flockSign":[],"thermometer":[],"feed":[],"water":[]}'))
                        ) AS "hasPhotos"
                   FROM check_ins c
                   LEFT JOIN users u ON u.id = c.laborer_id
                   LEFT JOIN poultry_flocks f ON f.id = c.flock_id
                  WHERE 1=1`;
      const params = [];
      if (!isSuper) {
        sql = appendSqlFlockCompanyFilter(sql, params, scopedCompanyId, "f");
      }
      if (flockId) {
        params.push(flockId);
        sql += ` AND c.flock_id = $${params.length}::uuid`;
      }
      if (statusRaw && statusRaw !== "all") {
        params.push(statusRaw);
        sql += ` AND c.submission_status = $${params.length}`;
      }
      if (from) {
        params.push(from);
        sql += ` AND c.at >= $${params.length}::timestamptz`;
      }
      if (to) {
        params.push(`${to}T23:59:59.999Z`);
        sql += ` AND c.at <= $${params.length}::timestamptz`;
      }
      const countSql = sql.replace(/SELECT[\s\S]+?FROM/, "SELECT count(*)::int AS total FROM");
      const countR = await dbQuery(countSql, params);
      const total = countR.rows[0]?.total ?? 0;
      sql += ` ORDER BY c.at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
      params.push(pageSize, offset);
      const r = await dbQuery(sql, params);
      res.json({
        checkins: r.rows.map(mapCheckinListRow),
        total,
        page,
        pageSize,
      });
      return;
    } catch (e) {
      console.error("[ERROR]", "[db] GET /api/check-ins:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not load check-ins." });
      return;
    }
  }

  let list = [...roundCheckins];
  if (!authIsSuperuser(req)) {
    list = list.filter((c) => memoryFlockIdVisible(c.flockId, flocksById, req.authUser, scopedCompanyId));
  }
  if (flockId) list = list.filter((c) => sameFlockId(c.flockId, flockId));
  if (statusRaw && statusRaw !== "all") {
    list = list.filter((c) => (c.submissionStatus ?? "approved") === statusRaw);
  }
  if (from) {
    const fromMs = new Date(from).getTime();
    list = list.filter((c) => new Date(c.at).getTime() >= fromMs);
  }
  if (to) {
    const toMs = new Date(`${to}T23:59:59.999Z`).getTime();
    list = list.filter((c) => new Date(c.at).getTime() <= toMs);
  }
  list.sort((a, b) => (a.at < b.at ? 1 : -1));
  const total = list.length;
  res.json({
    checkins: list.slice(offset, offset + pageSize).map((c) =>
      mapCheckinListRow({
        ...c,
        laborerName: usersById.get(c.laborerId)?.displayName ?? c.laborerId,
        flockCode: flocksById.get(c.flockId)?.code ?? null,
        notes: c.notes ?? "",
      })
    ),
    total,
    page,
    pageSize,
  });
});

// Must be registered before /api/check-ins/:id (otherwise "pending" is treated as an id).
app.get("/api/check-ins/pending", requireAuth, requireFarmAccess, requirePageAccess("farm_checkin_review"), requireVetUp, async (req, res) => {
  const flockId = req.query.flockId ? String(req.query.flockId) : null;
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  const memPending = roundCheckins.filter(
    (c) =>
      (c.submissionStatus ?? "approved") === "pending_review" &&
      (isSuper || memoryFlockIdVisible(c.flockId, flocksById, req.authUser, scopedCompanyId))
  );
  const mapMemPendingRow = (c) =>
    mapCheckinListRow({
      ...c,
      laborerName: usersById.get(c.laborerId)?.displayName ?? c.laborerId,
      flockCode: flocksById.get(c.flockId)?.code ?? null,
      notes: c.notes ?? "",
    });
  if (hasDb()) {
    try {
      let sql = `SELECT c.id::text AS id, c.flock_id::text AS "flockId", c.laborer_id::text AS "laborerId",
                        c.at, c.submission_status AS "submissionStatus",
                        c.coop_temperature_c AS "coopTemperatureC",
                        COALESCE(c.feed_kg, 0) AS "feedKg",
                        COALESCE(c.water_l, 0) AS "waterL",
                        COALESCE(c.mortality_at_checkin, 0) AS "mortalityAtCheckin",
                        COALESCE(c.mortality_reported_in_mortality_log, false) AS "mortalityReportedInMortalityLog",
                        COALESCE(c.feed_available, false) AS "feedAvailable",
                        COALESCE(c.water_available, false) AS "waterAvailable",
                        COALESCE(c.notes, '') AS notes,
                        COALESCE(u.full_name, u.email, '') AS "laborerName",
                        f.code AS "flockCode",
                        c.reviewed_by_user_id::text AS "reviewedByUserId",
                        c.reviewed_at AS "reviewedAt",
                        c.review_notes AS "reviewNotes",
                        (
                          (c.photo_url IS NOT NULL AND length(c.photo_url) > 20) OR
                          (c.photo_urls IS NOT NULL AND c.photo_urls::text NOT IN ('null', '{}', '[]', '{"flockSign":[],"thermometer":[],"feed":[],"water":[]}'))
                        ) AS "hasPhotos"
                   FROM check_ins c
                   LEFT JOIN users u ON u.id = c.laborer_id
                   LEFT JOIN poultry_flocks f ON f.id = c.flock_id
                  WHERE c.submission_status = 'pending_review'`;
      const params = [];
      if (!isSuper) {
        sql = appendSqlFlockCompanyFilter(sql, params, scopedCompanyId, "f");
      }
      if (flockId) {
        params.push(flockId);
        sql += ` AND c.flock_id = $${params.length}::uuid`;
      }
      sql += ` ORDER BY c.at DESC LIMIT 200`;
      const r = await dbQuery(sql, params);
      const merged = [...r.rows.map(mapCheckinListRow), ...memPending.map(mapMemPendingRow)]
        .filter((c) => (flockId ? String(c.flockId) === flockId : true))
        .sort((a, b) => (String(a.at) < String(b.at) ? 1 : -1))
        .slice(0, 200);
      res.json({ checkins: merged, total: merged.length });
      return;
    } catch (e) {
      console.error("[ERROR]", "[db] GET check-ins/pending:", e instanceof Error ? e.message : e);
    }
  }
  let list = memPending;
  if (flockId) list = list.filter((c) => String(c.flockId) === flockId);
  const mapped = list.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 200).map(mapMemPendingRow);
  res.json({
    checkins: mapped,
    total: mapped.length,
  });
});

app.get("/api/check-ins/:id", requireAuth, requireFarmAccess, requireAnyPageAccess(["farm_reports", "farm_checkin_review", "farm_checkin"]), requireVetUp, async (req, res) => {
  const checkinId = String(req.params.id);
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);

  if (hasDb() && isPersistableUuid(checkinId)) {
    try {
      let sql = `SELECT c.id::text AS id, c.flock_id::text AS "flockId", c.laborer_id::text AS "laborerId",
                        c.at, c.submission_status AS "submissionStatus",
                        c.photo_url AS "photoUrl", c.photo_urls AS "photoUrls",
                        c.coop_temperature_c AS "coopTemperatureC",
                        COALESCE(c.feed_kg, 0) AS "feedKg",
                        COALESCE(c.water_l, 0) AS "waterL",
                        COALESCE(c.mortality_at_checkin, 0) AS "mortalityAtCheckin",
                        COALESCE(c.mortality_reported_in_mortality_log, false) AS "mortalityReportedInMortalityLog",
                        COALESCE(c.feed_available, false) AS "feedAvailable",
                        COALESCE(c.water_available, false) AS "waterAvailable",
                        COALESCE(c.notes, '') AS notes,
                        COALESCE(u.full_name, u.email, '') AS "laborerName",
                        f.code AS "flockCode",
                        c.reviewed_by_user_id::text AS "reviewedByUserId",
                        c.reviewed_at AS "reviewedAt",
                        c.review_notes AS "reviewNotes"
                   FROM check_ins c
                   LEFT JOIN users u ON u.id = c.laborer_id
                   LEFT JOIN poultry_flocks f ON f.id = c.flock_id
                  WHERE c.id = $1::uuid`;
      const params = [checkinId];
      if (!isSuper) {
        sql = appendSqlFlockCompanyFilter(sql, params, scopedCompanyId, "f");
      }
      const r = await dbQuery(sql, params);
      if (!r.rows[0]) {
        res.status(404).json({ error: "Check-in not found" });
        return;
      }
      res.json({ checkin: mapCheckinDetailRow(r.rows[0]) });
      return;
    } catch (e) {
      console.error("[ERROR]", "[db] GET /api/check-ins/:id:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not load check-in." });
      return;
    }
  }

  const mem = roundCheckins.find((c) => String(c.id) === checkinId);
  if (!mem) {
    res.status(404).json({ error: "Check-in not found" });
    return;
  }
  if (!memoryFlockIdVisible(mem.flockId, flocksById, req.authUser, scopedCompanyId)) {
    res.status(404).json({ error: "Check-in not found" });
    return;
  }
  res.json({
    checkin: mapCheckinDetailRow({
      ...mem,
      laborerName: usersById.get(mem.laborerId)?.displayName ?? mem.laborerId,
      flockCode: flocksById.get(mem.flockId)?.code ?? null,
      notes: mem.notes ?? "",
    }),
  });
});

app.patch("/api/check-ins/:id/review", requireAuth, requireFarmAccess, requirePageAccess("farm_checkin_review"), requireVetUp, async (req, res) => {
  const checkinId = String(req.params.id);
  const action = String(req.body?.action ?? "");
  if (action !== "approve" && action !== "reject") {
    res.status(400).json({ error: "action must be 'approve' or 'reject'" });
    return;
  }
  const reviewNotes = String(req.body?.reviewNotes ?? "").slice(0, 4000) || null;
  const newStatus = action === "approve" ? "approved" : "rejected";
  if (hasDb() && isPersistableUuid(checkinId)) {
    if (!(await verifyResourceByFlockTable("check_ins", checkinId, req, res))) return;
    try {
      const r = await dbQuery(
        `UPDATE check_ins
            SET submission_status = $1,
                reviewed_by_user_id = $2::uuid,
                reviewed_at = now(),
                review_notes = $3
          WHERE id = $4::uuid AND submission_status = 'pending_review'
          RETURNING id::text AS id`,
        [newStatus, req.authUser.id, reviewNotes, checkinId]
      );
      if (r.rowCount === 0) {
        res.status(404).json({ error: "Check-in not found or already reviewed" });
        return;
      }
    } catch (e) {
      console.error("[ERROR]", "[db] PATCH check-ins review:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not update check-in." });
      return;
    }
    try {
      await syncCheckInsFromDb();
    } catch (e) {
      console.error("[ERROR]", "syncCheckInsFromDb after review:", e instanceof Error ? e.message : e);
    }
  }
  const mem = roundCheckins.find((c) => String(c.id) === checkinId);
  if (mem) {
    mem.submissionStatus = newStatus;
    mem.reviewedByUserId = req.authUser.id;
    mem.reviewedAt = new Date().toISOString();
    mem.reviewNotes = reviewNotes;
  }
  if (action === "approve" && mem) {
    const workerUser = usersById.get(mem.laborerId);
    if (workerUser) {
      await maybeAutoPayrollForSubmit(workerUser, mem.flockId, "check_in", checkinId, mem.at);
    } else {
      console.warn("[WARN] check-in approve: laborer not in usersById", mem.laborerId);
    }
    if (hasDb() && isPersistableUuid(checkinId)) {
      try {
        await dbQuery(
          `UPDATE flock_mortality_events
              SET submission_status = 'approved',
                  affects_live_count = CASE WHEN source = 'round_checkin' THEN affects_live_count ELSE affects_live_count END
            WHERE linked_checkin_id = $1::uuid AND submission_status = 'pending_review'`,
          [checkinId]
        );
      } catch (e) {
        console.error("[ERROR]", "[db] cascade approve to linked mortality:", e instanceof Error ? e.message : e);
      }
    }
    for (const m of mortalityEvents) {
      if (String(m.linkedCheckinId) === checkinId && m.submissionStatus === "pending_review") {
        m.submissionStatus = "approved";
      }
    }
    try {
      await syncMortalityEventsFromDb();
    } catch (e) {
      console.error("[ERROR]", "syncMortalityEventsFromDb after check-in approve:", e instanceof Error ? e.message : e);
    }
    if (mem?.flockId) {
      await maybeAutoArchiveFlock(String(mem.flockId), { userId: req.authUser.id, role: req.authUser.role });
    }
  }
  if (action === "reject") {
    await removePayrollImpactByLog(checkinId, "check_in");
    if (hasDb() && isPersistableUuid(checkinId)) {
      try {
        await dbQuery(
          `UPDATE flock_mortality_events
              SET submission_status = 'rejected', affects_live_count = false,
                  reviewed_by_user_id = $1::uuid, reviewed_at = now(), review_notes = $2
            WHERE linked_checkin_id = $3::uuid AND submission_status IN ('pending_review', 'approved')`,
          [req.authUser.id, reviewNotes ?? "Linked check-in rejected", checkinId]
        );
      } catch (e) {
        console.error("[ERROR]", "[db] cascade reject to linked mortality:", e instanceof Error ? e.message : e);
      }
    }
    for (const m of mortalityEvents) {
      if (String(m.linkedCheckinId) === checkinId && m.submissionStatus !== "rejected") {
        m.submissionStatus = "rejected";
        m.affectsLiveCount = false;
      }
    }
  }
  appendAudit(req.authUser.id, req.authUser.role, `farm.check_in.${action}`, "check_in", checkinId, { reviewNotes });
  clevaSync("farm_checkin", checkinId);
  res.json({ ok: true, status: newStatus });
});

// ── Feed entries: pending review queue + review action ──

app.get("/api/feed-entries/pending", requireAuth, requireFarmAccess, requireLeadVetUp, async (req, res) => {
  const flockId = req.query.flockId ? String(req.query.flockId) : null;
  const from = req.query.from ? String(req.query.from) : null;
  const to = req.query.to ? String(req.query.to) : null;
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  if (hasDb()) {
    try {
      await syncFlockFeedEntriesFromDb();
    } catch (e) {
      console.error("[ERROR]", "[db] GET feed-entries/pending sync:", e instanceof Error ? e.message : e);
    }
  }
  if (hasDb()) {
    try {
      let sql = `SELECT e.id::text AS id, e.flock_id AS "flockId", e.recorded_at AS "recordedAt",
                        e.feed_kg AS "feedKg", e.feed_type AS "feedType", e.notes, e.entered_by_user_id AS "enteredByUserId",
                        e.submission_status AS "submissionStatus", u.full_name AS "enteredByName"
                   FROM flock_feed_entries e
                   LEFT JOIN users u ON u.id = e.entered_by_user_id
                   JOIN poultry_flocks f ON f.id = e.flock_id
                  WHERE e.submission_status = 'pending_review'`;
      const params = [];
      if (!isSuper) {
        sql = appendSqlFlockCompanyFilter(sql, params, scopedCompanyId, "f");
      }
      if (flockId) { params.push(flockId); sql += ` AND e.flock_id = $${params.length}::uuid`; }
      if (from) { params.push(from); sql += ` AND e.recorded_at >= $${params.length}::timestamptz`; }
      if (to) { params.push(to); sql += ` AND e.recorded_at <= $${params.length}::timestamptz`; }
      sql += ` ORDER BY e.recorded_at DESC LIMIT 200`;
      const r = await dbQuery(sql, params);
      res.json({ entries: r.rows });
      return;
    } catch (e) {
      console.error("[ERROR]", "[db] GET feed-entries/pending:", e instanceof Error ? e.message : e);
    }
  }
  let entries = flockFeedEntries.filter(
    (e) =>
      (e.submissionStatus ?? "approved") === "pending_review" &&
      (isSuper || memoryFlockIdVisible(e.flockId, flocksById, req.authUser, scopedCompanyId))
  );
  if (flockId) entries = entries.filter((e) => sameFlockId(e.flockId, flockId));
  res.json({ entries: entries.sort((a, b) => (a.recordedAt < b.recordedAt ? 1 : -1)).slice(0, 200) });
});

app.patch("/api/feed-entries/:id/review", requireAuth, requireFarmAccess, requireLeadVetUp, async (req, res) => {
  const entryId = String(req.params.id);
  const action = String(req.body?.action ?? "");
  if (action !== "approve" && action !== "reject") {
    res.status(400).json({ error: "action must be 'approve' or 'reject'" });
    return;
  }
  const reviewNotes = String(req.body?.reviewNotes ?? "").slice(0, 4000) || null;
  const newStatus = action === "approve" ? "approved" : "rejected";

  if (hasDb()) {
    try {
      await syncFlockFeedEntriesFromDb();
    } catch (e) {
      console.error("[ERROR]", "syncFlockFeedEntriesFromDb before review:", e instanceof Error ? e.message : e);
    }
  }
  const entryBefore = flockFeedEntries.find((e) => String(e.id) === entryId);
  if (!entryBefore || (entryBefore.submissionStatus ?? "approved") !== "pending_review") {
    res.status(404).json({ error: "Entry not found or already reviewed" });
    return;
  }
  if (
    !authIsSuperuser(req) &&
    !memoryFlockIdVisible(entryBefore.flockId, flocksById, req.authUser, await userCompanyId(req))
  ) {
    res.status(404).json({ error: "Entry not found or already reviewed" });
    return;
  }

  if (action === "approve") {
    const feedType = entryBefore.feedType != null ? String(entryBefore.feedType).trim() : null;
    const feedKg = Number(entryBefore.feedKg ?? 0);
    if (!feedType) {
      res.status(400).json({ error: "Feed entry is missing feedType; cannot approve without stock type." });
      return;
    }
    if (feedKg > 0) {
      const entryFlock = flocksById.get(String(entryBefore.flockId ?? ""));
      const stockCompanyId = entryFlock?.companyId ?? (await userCompanyId(req));
      const stockCheck = assertFeedStockAvailable(feedType, feedKg, await getAvailableFeedStockRows(stockCompanyId));
      if (!stockCheck.ok) {
        res.status(400).json({ error: stockCheck.error });
        return;
      }
    }
  }

  if (hasDb()) {
    if (!(await verifyResourceByFlockTable("flock_feed_entries", entryId, req, res))) return;
    try {
      const r = await dbQuery(
        `UPDATE flock_feed_entries
            SET submission_status = $1, reviewed_by_user_id = $2::uuid, reviewed_at = now(), review_notes = $3
          WHERE id = $4::uuid AND submission_status = 'pending_review'
          RETURNING id::text AS id`,
        [newStatus, req.authUser.id, reviewNotes, entryId]
      );
      if (r.rowCount === 0) {
        res.status(404).json({ error: "Entry not found or already reviewed" });
        return;
      }
    } catch (e) {
      console.error("[ERROR]", "[db] PATCH feed-entries review:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not update feed entry." });
      return;
    }
  }
  if (hasDb()) {
    try {
      await syncFlockFeedEntriesFromDb();
    } catch (e) {
      console.error("[ERROR]", "syncFlockFeedEntriesFromDb after review:", e instanceof Error ? e.message : e);
    }
  }
  const mem = flockFeedEntries.find((e) => String(e.id) === entryId) ?? entryBefore;
  if (mem) {
    mem.submissionStatus = newStatus;
    mem.reviewedByUserId = req.authUser.id;
    mem.reviewedAt = new Date().toISOString();
    mem.reviewNotes = reviewNotes;
  }
  if (action === "approve" && hasDb() && isPersistableUuid(entryId) && isPersistableUuid(req.authUser.id)) {
    await deductFeedStockForEntry(mem ?? entryBefore, req.authUser.id);
  }
  clevaSync("feed_log", entryId);

  appendAudit(req.authUser.id, req.authUser.role, `farm.feed_entry.${action}`, "feed_entry", entryId, { reviewNotes });
  res.json({ ok: true, status: newStatus });
});

// ── Mortality events: pending review queue + review action ──

app.get("/api/mortality-events/pending", requireAuth, requireFarmAccess, requireLeadVetUp, async (req, res) => {
  const flockId = req.query.flockId ? String(req.query.flockId) : null;
  const from = req.query.from ? String(req.query.from) : null;
  const to = req.query.to ? String(req.query.to) : null;
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  if (hasDb()) {
    try {
      let sql = `SELECT e.id::text AS id, e.flock_id AS "flockId", e.laborer_id AS "laborerId",
                        e.at, e.count, e.is_emergency AS "isEmergency", e.notes,
                        e.submission_status AS "submissionStatus", u.full_name AS "reportedByName"
                   FROM flock_mortality_events e
                   LEFT JOIN users u ON u.id = e.laborer_id
                   JOIN poultry_flocks f ON f.id = e.flock_id
                  WHERE e.submission_status = 'pending_review'`;
      const params = [];
      if (!isSuper) {
        sql = appendSqlFlockCompanyFilter(sql, params, scopedCompanyId, "f");
      }
      if (flockId) { params.push(flockId); sql += ` AND e.flock_id = $${params.length}::uuid`; }
      if (from) { params.push(from); sql += ` AND e.at >= $${params.length}::timestamptz`; }
      if (to) { params.push(to); sql += ` AND e.at <= $${params.length}::timestamptz`; }
      sql += ` ORDER BY e.at DESC LIMIT 200`;
      const r = await dbQuery(sql, params);
      res.json({ events: r.rows });
      return;
    } catch (e) {
      console.error("[ERROR]", "[db] GET mortality-events/pending:", e instanceof Error ? e.message : e);
    }
  }
  let events = mortalityEvents.filter(
    (e) =>
      (e.submissionStatus ?? "approved") === "pending_review" &&
      (isSuper || memoryFlockIdVisible(e.flockId, flocksById, req.authUser, scopedCompanyId))
  );
  if (flockId) events = events.filter((e) => sameFlockId(e.flockId, flockId));
  res.json({ events: events.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 200) });
});

app.patch("/api/mortality-events/:id/review", requireAuth, requireFarmAccess, requireLeadVetUp, async (req, res) => {
  const eventId = String(req.params.id);
  const action = String(req.body?.action ?? "");
  if (action !== "approve" && action !== "reject") {
    res.status(400).json({ error: "action must be 'approve' or 'reject'" });
    return;
  }
  const reviewNotes = String(req.body?.reviewNotes ?? "").slice(0, 4000) || null;
  const newStatus = action === "approve" ? "approved" : "rejected";
  const affectsLiveCount = action === "approve";
  let reviewedFlockId = null;
  if (hasDb()) {
    if (!(await verifyResourceByFlockTable("flock_mortality_events", eventId, req, res))) return;
    try {
      const r = await dbQuery(
        `UPDATE flock_mortality_events
            SET submission_status = $1, reviewed_by_user_id = $2::uuid, reviewed_at = now(),
                review_notes = $3, affects_live_count = $4
          WHERE id = $5::uuid AND submission_status = 'pending_review'
          RETURNING id::text AS id, flock_id::text AS "flockId"`,
        [newStatus, req.authUser.id, reviewNotes, affectsLiveCount, eventId]
      );
      if (r.rowCount === 0) {
        res.status(404).json({ error: "Event not found or already reviewed" });
        return;
      }
      reviewedFlockId = r.rows[0]?.flockId ? String(r.rows[0].flockId) : null;
    } catch (e) {
      console.error("[ERROR]", "[db] PATCH mortality-events review:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not update mortality event." });
      return;
    }
    try {
      await syncMortalityEventsFromDb();
    } catch (e) {
      console.error("[ERROR]", "syncMortalityEventsFromDb after review:", e instanceof Error ? e.message : e);
    }
  }
  const mem = mortalityEvents.find((e) => String(e.id) === eventId);
  if (mem) {
    mem.submissionStatus = newStatus;
    mem.affectsLiveCount = affectsLiveCount;
    mem.reviewedByUserId = req.authUser.id;
    mem.reviewedAt = new Date().toISOString();
    mem.reviewNotes = reviewNotes;
  }
  appendAudit(req.authUser.id, req.authUser.role, `farm.mortality.${action}`, "mortality_event", eventId, { reviewNotes });
  const processed = await handleMortalityLog({
    flockId: mem?.flockId ?? reviewedFlockId ?? "",
    mortalityId: eventId,
    submissionStatus: newStatus,
    role: req.authUser?.role ?? null,
    auditUser: req.authUser,
  });
  res.json({
    ok: true,
    status: newStatus,
    affectsLiveCount,
    flockStatus: processed.status ?? null,
    performance: processed.performance ?? null,
  });
});

// ── Vet logs (replaces daily logs for vet+ roles) ──

app.get("/api/flocks/:id/vet-log-mortality-review", requireAuth, requireFarmAccess, requirePageAccess("farm_vet_logs"), requireVetUp, async (req, res) => {
  const flockId = String(req.params.id ?? "").trim();
  const beforeDate = req.query.beforeDate ? String(req.query.beforeDate).slice(0, 10) : null;
  const f = await getFlockByIdForUser(flockId, req.authUser, res);
  if (!f) return;
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable." });
    return;
  }
  try {
    await syncFlocksFromDbToMemory();
    await syncMortalityEventsFromDb();
  } catch {
    /* ignore cache refresh errors */
  }
  try {
    const perf = await buildFlockPerformanceSummary(flockId);
    const client = { query: (...args) => dbQuery(...args) };
    const context = await buildMortalityReviewContext({
      client,
      flockId,
      beforeDate: beforeDate ?? undefined,
      initialCount: f.initialCount ?? 0,
      slaughterToDate: perf?.slaughterToDate ?? 0,
      mortalityToDate: perf?.mortalityToDate ?? 0,
    });
    res.json({ review: context });
  } catch (e) {
    console.error("[ERROR]", "[db] GET vet-log-mortality-review:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Could not load mortality review context." });
  }
});

app.post("/api/vet-logs", requireAuth, requireFarmAccess, requirePageAccess("farm_vet_logs"), async (req, res) => {
  if (!canCreateVetLog(req.authUser)) {
    res.status(403).json({ error: "Only vet, vet manager, manager, company admin, or superuser can create vet logs" });
    return;
  }
  const parsed = vetLogSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid vet log payload" });
    return;
  }
  const {
    flockId,
    logDate,
    observations,
    actionsTaken,
    recommendations,
    weightSample,
    medicine,
    mortalityReview,
    visitSlot: visitSlotRaw,
    photosFlockSign: photosFlockSignRaw,
    photosThermometer: photosThermometerRaw,
    photosFeed: photosFeedRaw,
    photosWater: photosWaterRaw,
    coopTemperatureC: coopTemperatureCRaw,
    feedAvailable: feedAvailableRaw,
    waterAvailable: waterAvailableRaw,
  } = parsed.data;
  const f = await getFlockByIdForUser(flockId, req.authUser, res);
  if (!f) return;
  if (!assertFlockNotArchivedForMutation(f, res)) return;
  const submissionStatus = needsVetLogApproval(req.authUser) ? "pending_review" : "approved";
  const now = new Date().toISOString();
  const inferVisitSlot = () => {
    const sub = minutesSinceMidnightKigali(new Date(now));
    if (sub >= 7 * 60 && sub <= 10 * 60) return "am";
    if (sub >= 17 * 60 && sub <= 20 * 60) return "pm";
    return sub < 14 * 60 ? "am" : "pm";
  };
  const visitSlot = visitSlotRaw ?? (isJuniorVetUser(req.authUser) ? inferVisitSlot() : "spot");
  const requiresHouseRound = visitSlot === "am" || visitSlot === "pm" || isJuniorVetUser(req.authUser);
  const sanitizePhotos = (arr) => (Array.isArray(arr) ? arr.filter((p) => typeof p === "string" && p.length > 40) : []);
  const photosFlockSign = sanitizePhotos(photosFlockSignRaw);
  const photosThermometer = sanitizePhotos(photosThermometerRaw);
  const photosFeed = sanitizePhotos(photosFeedRaw);
  const photosWater = sanitizePhotos(photosWaterRaw);
  const feedAvailable = Boolean(feedAvailableRaw);
  const waterAvailable = Boolean(waterAvailableRaw);
  const coopTemperatureC = coopTemperatureCRaw == null ? null : Number(coopTemperatureCRaw);
  if (requiresHouseRound) {
    const uploadError =
      validateImageDataUrls(photosFlockSign)
      || validateImageDataUrls(photosThermometer)
      || validateImageDataUrls(photosFeed)
      || validateImageDataUrls(photosWater);
    if (uploadError) {
      res.status(400).json({ error: uploadError });
      return;
    }
    const minPhotos = f.photosRequiredPerRound ?? 1;
    if (!Number.isFinite(coopTemperatureC)) {
      res.status(400).json({ error: "coopTemperatureC is required." });
      return;
    }
    if (photosFlockSign.length < minPhotos) {
      res.status(400).json({ error: `At least ${minPhotos} flock sign photo(s) required for this visit` });
      return;
    }
    if (photosThermometer.length < 1) {
      res.status(400).json({ error: "At least one thermometer photo is required." });
      return;
    }
    if (feedAvailable && photosFeed.length < 1) {
      res.status(400).json({ error: "At least one feed photo is required when feed is available." });
      return;
    }
    if (waterAvailable && photosWater.length < 1) {
      res.status(400).json({ error: "At least one water photo is required when water is available." });
      return;
    }
  }
  const photoUrls = requiresHouseRound
    ? { flockSign: photosFlockSign, thermometer: photosThermometer, feed: photosFeed, water: photosWater }
    : null;
  let fcrAtLogTime = null;
  let fcrStatus = null;
  let fcrTargetMin = null;
  let fcrTargetMax = null;
  let defaultFeedKg = 0;
  let ageDays = flockAgeDays(f, new Date(logDate));
  try {
    const perf = await buildFlockPerformanceSummary(flockId);
    const broiler = perf?.fcrBroiler;
    if (broiler) {
      fcrAtLogTime = broiler.fcrCumulative != null ? Number(broiler.fcrCumulative) : null;
      fcrStatus = broiler.status ?? null;
      fcrTargetMin = broiler.fcrTargetMin != null ? Number(broiler.fcrTargetMin) : null;
      fcrTargetMax = broiler.fcrTargetMax != null ? Number(broiler.fcrTargetMax) : null;
    }
    defaultFeedKg = perf?.feedToDateKg != null ? Number(perf.feedToDateKg) : 0;
    if (perf?.ageDays != null) ageDays = Number(perf.ageDays);
  } catch (e) {
    console.warn("[WARN] vet-log FCR snapshot:", e instanceof Error ? e.message : e);
  }

  if (weightSample && (!hasDb() || !isPersistableUuid(flockId) || !isPersistableUuid(req.authUser.id))) {
    res.status(503).json({ error: "Weight samples require database persistence." });
    return;
  }
  if (medicine && (!hasDb() || !isPersistableUuid(flockId) || !isPersistableUuid(req.authUser.id))) {
    res.status(503).json({ error: "Medicine logging requires database persistence." });
    return;
  }

  let id = `vl_${crypto.randomBytes(8).toString("hex")}`;
  const row = {
    id,
    flockId,
    authorUserId: req.authUser.id,
    logDate: String(logDate).slice(0, 10),
    observations: observations ?? null,
    actionsTaken: actionsTaken ?? null,
    recommendations: recommendations ?? null,
    submissionStatus,
    fcrAtLogTime,
    fcrStatus,
    fcrTargetMin,
    fcrTargetMax,
    createdAt: now,
    updatedAt: now,
    weighInId: null,
    treatmentId: null,
    hasWeightSample: Boolean(weightSample),
    medicineName: medicine?.medicineName ?? null,
    visitSlot,
    visitedAt: now,
    coopTemperatureC: coopTemperatureC != null ? Number(coopTemperatureC.toFixed(2)) : null,
    feedAvailable,
    waterAvailable,
    photoUrls,
  };

  let vetLogSavedToDb = false;
  let mortalitySyncIds = [];
  if (hasDb() && isPersistableUuid(flockId) && isPersistableUuid(req.authUser.id)) {
    const client = await dbPool.connect();
    try {
      await client.query("BEGIN");
      const ins = await client.query(
        `INSERT INTO farm_vet_logs (
           flock_id, author_user_id, log_date, observations, actions_taken, recommendations, submission_status,
           fcr_at_log_time, fcr_status, fcr_target_min, fcr_target_max,
           visit_slot, visited_at, coop_temperature_c, feed_available, water_available, photo_urls
         )
         VALUES ($1::uuid, $2::uuid, $3::date, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::timestamptz, $14::numeric, $15, $16, $17::jsonb)
         RETURNING id::text AS id, created_at AS "createdAt"`,
        [
          flockId,
          req.authUser.id,
          row.logDate,
          row.observations,
          row.actionsTaken,
          row.recommendations,
          submissionStatus,
          fcrAtLogTime,
          fcrStatus,
          fcrTargetMin,
          fcrTargetMax,
          visitSlot,
          now,
          row.coopTemperatureC,
          feedAvailable,
          waterAvailable,
          photoUrls ? JSON.stringify(photoUrls) : null,
        ]
      );
      const r0 = ins.rows[0];
      if (!r0?.id) throw new Error("Vet log insert failed");
      row.id = String(r0.id);
      id = row.id;
      if (r0.createdAt) row.createdAt = r0.createdAt instanceof Date ? r0.createdAt.toISOString() : String(r0.createdAt);

      if (weightSample) {
        row.weighInId = await attachWeightSampleToVetLog({
          client,
          vetLogId: id,
          flockId,
          authorUserId: req.authUser.id,
          logDate: row.logDate,
          weightSample,
          ageDays,
          defaultFeedKg,
        });
      }

      if (medicine) {
        row.treatmentId = await attachMedicineToVetLog({
          client,
          vetLogId: id,
          flockId,
          authorUserId: req.authUser.id,
          medicine,
          systemConfig,
          treatmentReasonCodes: TREATMENT_REASON_CODES,
        });
      }

      if (mortalityReview) {
        const perfBefore = await buildFlockPerformanceSummary(flockId);
        const applied = await applyMortalityReview({
          client,
          flockId,
          vetLogId: id,
          authorUserId: req.authUser.id,
          logDate: row.logDate,
          mortalityReview,
          initialCount: f.initialCount ?? 0,
          slaughterToDate: perfBefore?.slaughterToDate ?? 0,
        });
        mortalitySyncIds = applied.syncedMortalityIds;
        row.confirmedLiveCount = applied.confirmedLiveCount;
        row.mortalityConfirmedSinceLastVisit = applied.mortalityConfirmedSinceLastVisit;
        row.mortalityToDate = applied.mortalityToDate;
      }

      await client.query("COMMIT");
      vetLogSavedToDb = true;
    } catch (e) {
      await client.query("ROLLBACK");
      const msg = e instanceof Error ? e.message : String(e);
      console.error("[ERROR]", "[db] POST /api/vet-logs:", msg);
      let clientMsg = msg || "Could not save vet log.";
      if (/duplicate key|unique constraint/i.test(msg)) {
        clientMsg = "A vet log already exists for this flock, date, and visit slot.";
      } else if (/column .+ does not exist/i.test(msg)) {
        clientMsg = "Vet log storage is not fully migrated yet. Retry after the next deploy.";
      }
      res.status(400).json({ error: clientMsg });
      return;
    } finally {
      client.release();
    }
    vetLogs.push(row);
  } else if (!vetLogSavedToDb) {
    vetLogs.push(row);
  }

  let payrollImpact = null;
  let payrollSaved = true;
  if (submissionStatus === "approved") {
    const pay = await maybeAutoPayrollForSubmit(req.authUser, flockId, "vet_log", id, now);
    payrollImpact = pay.payrollImpact;
    payrollSaved = pay.payrollSaved;
  }

  appendAudit(req.authUser.id, req.authUser.role, "farm.vet_log.create", "flock", flockId, {
    vetLogId: id,
    submissionStatus,
    weighInId: row.weighInId,
    treatmentId: row.treatmentId,
    confirmedLiveCount: row.confirmedLiveCount ?? null,
  });

  if (vetLogSavedToDb && mortalityReview) {
    try {
      await syncFlocksFromDbToMemory();
      await syncMortalityEventsFromDb();
    } catch (e) {
      console.warn("[WARN] post vet-log mortality review cache refresh:", e instanceof Error ? e.message : e);
    }
    const adjustedIds = mortalitySyncIds ?? [];
    syncMortalityReviewToErp(clevaSync, flockId, adjustedIds);
  }

  if (vetLogSavedToDb && shouldSyncVetLogOnCreate(submissionStatus)) {
    const client = { query: (...args) => dbQuery(...args) };
    await syncApprovedVetLogEntities(clevaSync, client, id);
  }

  res.json({ ok: true, log: row, payrollImpact, payrollSaved });
});

app.get("/api/vet-logs", requireAuth, requireFarmAccess, requireAnyPageAccess(["farm_vet_logs", "farm_reports"]), requireVetUp, async (req, res) => {
  const flockId = req.query.flockId ? String(req.query.flockId) : null;
  const status = req.query.status ? String(req.query.status) : null;
  const from = req.query.from ? String(req.query.from) : null;
  const to = req.query.to ? String(req.query.to) : null;
  const q = req.query.q ? String(req.query.q).toLowerCase() : null;
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize) || 40));
  const offset = (page - 1) * pageSize;
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  if (hasDb()) {
    const buildVetLogListSql = (extraSelect) => {
      let sql = `SELECT v.id::text AS id, v.flock_id AS "flockId", v.author_user_id AS "authorUserId",
                        v.log_date AS "logDate", v.observations, v.actions_taken AS "actionsTaken",
                        v.recommendations, v.submission_status AS "submissionStatus",
                        v.reviewed_by_user_id AS "reviewedByUserId", v.reviewed_at AS "reviewedAt",
                        v.review_notes AS "reviewNotes", v.created_at AS "createdAt",
                        v.fcr_at_log_time AS "fcrAtLogTime", v.fcr_status AS "fcrStatus",
                        v.fcr_target_min AS "fcrTargetMin", v.fcr_target_max AS "fcrTargetMax",
                        ${extraSelect},
                        u.full_name AS "authorName", f.code AS "flockCode"
                   FROM farm_vet_logs v
                   ${VET_LOG_LIST_EXTRA_JOINS}
                   LEFT JOIN users u ON u.id = v.author_user_id
                   LEFT JOIN poultry_flocks f ON f.id = v.flock_id
                  WHERE 1=1`;
      const params = [];
      if (!isSuper) {
        sql = appendSqlFlockCompanyFilter(sql, params, scopedCompanyId, "f");
      }
      if (flockId) { params.push(flockId); sql += ` AND v.flock_id = $${params.length}::uuid`; }
      if (status) { params.push(status); sql += ` AND v.submission_status = $${params.length}`; }
      if (from) { params.push(from); sql += ` AND v.log_date >= $${params.length}::date`; }
      if (to) { params.push(to); sql += ` AND v.log_date <= $${params.length}::date`; }
      if (q) { params.push(`%${q}%`); sql += ` AND (v.observations ILIKE $${params.length} OR v.actions_taken ILIKE $${params.length} OR v.recommendations ILIKE $${params.length})`; }
      return { sql, params };
    };
    const runVetLogListQuery = async (extraSelect) => {
      const { sql, params } = buildVetLogListSql(extraSelect);
      const countSql = sql.replace(/SELECT[\s\S]+?FROM/, "SELECT count(*)::int AS total FROM");
      const countR = await dbQuery(countSql, params);
      const total = countR.rows[0]?.total ?? 0;
      const listSql = `${sql} ORDER BY v.log_date DESC, v.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
      const listParams = [...params, pageSize, offset];
      const r = await dbQuery(listSql, listParams);
      return { logs: r.rows, total, page, pageSize };
    };
    try {
      let payload;
      try {
        payload = await runVetLogListQuery(VET_LOG_LIST_EXTRA_SELECT);
      } catch (e) {
        if (!isPgMissingColumnError(e)) throw e;
        console.warn("[WARN]", "[db] GET /api/vet-logs: falling back to minimal select:", e instanceof Error ? e.message : e);
        payload = await runVetLogListQuery(VET_LOG_LIST_EXTRA_SELECT_MINIMAL);
      }
      res.json(payload);
      return;
    } catch (e) {
      console.error("[ERROR]", "[db] GET /api/vet-logs:", e instanceof Error ? e.message : e);
    }
  }
  let logs = [...vetLogs];
  if (!isSuper) {
    logs = logs.filter((l) => memoryFlockIdVisible(l.flockId, flocksById, req.authUser, scopedCompanyId));
  }
  if (flockId) logs = logs.filter((l) => sameFlockId(l.flockId, flockId));
  if (status) logs = logs.filter((l) => l.submissionStatus === status);
  if (q) logs = logs.filter((l) => [l.observations, l.actionsTaken, l.recommendations].some((s) => s && String(s).toLowerCase().includes(q)));
  logs.sort((a, b) => (a.logDate < b.logDate ? 1 : -1));
  const total = logs.length;
  res.json({ logs: logs.slice(offset, offset + pageSize), total, page, pageSize });
});

app.get("/api/vet-logs/:id", requireAuth, requireFarmAccess, requireAnyPageAccess(["farm_vet_logs", "farm_reports"]), requireVetUp, async (req, res) => {
  const logId = String(req.params.id);
  if (hasDb() && isPersistableUuid(logId)) {
    const buildDetailSql = (extraSelect, visitSelect) => `
      SELECT v.id::text AS id, v.flock_id::text AS "flockId", v.author_user_id::text AS "authorUserId",
             v.log_date AS "logDate", v.observations, v.actions_taken AS "actionsTaken",
             v.recommendations, v.submission_status AS "submissionStatus",
             v.reviewed_by_user_id::text AS "reviewedByUserId", v.reviewed_at AS "reviewedAt",
             v.review_notes AS "reviewNotes", v.created_at AS "createdAt",
             v.fcr_at_log_time AS "fcrAtLogTime", v.fcr_status AS "fcrStatus",
             v.fcr_target_min AS "fcrTargetMin", v.fcr_target_max AS "fcrTargetMax",
             ${visitSelect ? `${visitSelect},` : ""}
             ${extraSelect},
             u.full_name AS "authorName", f.code AS "flockCode"
        FROM farm_vet_logs v
        ${VET_LOG_LIST_EXTRA_JOINS}
        LEFT JOIN users u ON u.id = v.author_user_id
        LEFT JOIN poultry_flocks f ON f.id = v.flock_id
       WHERE v.id = $1::uuid`;
    try {
      let r;
      try {
        r = await dbQuery(buildDetailSql(VET_LOG_LIST_EXTRA_SELECT, VET_LOG_VISIT_SELECT), [logId]);
      } catch (e) {
        if (!isPgMissingColumnError(e)) throw e;
        console.warn("[WARN]", "[db] GET /api/vet-logs/:id: falling back without visit columns:", e instanceof Error ? e.message : e);
        try {
          r = await dbQuery(buildDetailSql(VET_LOG_LIST_EXTRA_SELECT, null), [logId]);
        } catch (e2) {
          if (!isPgMissingColumnError(e2)) throw e2;
          console.warn("[WARN]", "[db] GET /api/vet-logs/:id: falling back to minimal select:", e2 instanceof Error ? e2.message : e2);
          r = await dbQuery(buildDetailSql(VET_LOG_LIST_EXTRA_SELECT_MINIMAL, null), [logId]);
        }
      }
      if (!r.rows[0]) {
        res.status(404).json({ error: "Vet log not found" });
        return;
      }
      const flockId = String(r.rows[0].flockId);
      if (!(await getFlockByIdForUser(flockId, req.authUser, res))) return;
      res.json({ log: r.rows[0] });
      return;
    } catch (e) {
      console.error("[ERROR]", "[db] GET /api/vet-logs/:id:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not load vet log." });
      return;
    }
  }
  const mem = vetLogs.find((l) => String(l.id) === logId);
  if (!mem) {
    res.status(404).json({ error: "Vet log not found" });
    return;
  }
  if (!(await getFlockByIdForUser(mem.flockId, req.authUser, res))) return;
  res.json({ log: mem });
});

app.patch("/api/vet-logs/:id/review", requireAuth, requireFarmAccess, requireLeadVetUp, async (req, res) => {
  const logId = String(req.params.id);
  const action = String(req.body?.action ?? "");
  if (action !== "approve" && action !== "reject") {
    res.status(400).json({ error: "action must be 'approve' or 'reject'" });
    return;
  }
  const reviewNotes = String(req.body?.reviewNotes ?? "").slice(0, 4000) || null;
  const newStatus = action === "approve" ? "approved" : "rejected";
  if (hasDb()) {
    if (!(await verifyResourceByFlockTable("farm_vet_logs", logId, req, res))) return;
    try {
      const r = await dbQuery(
        `UPDATE farm_vet_logs
            SET submission_status = $1, reviewed_by_user_id = $2::uuid, reviewed_at = now(), review_notes = $3, updated_at = now()
          WHERE id = $4::uuid AND submission_status = 'pending_review'
          RETURNING id::text AS id, flock_id::text AS "flockId", author_user_id::text AS "authorUserId", COALESCE(visited_at, created_at) AS "visitedAt"`,
        [newStatus, req.authUser.id, reviewNotes, logId]
      );
      if (r.rowCount === 0) {
        res.status(404).json({ error: "Vet log not found or already reviewed" });
        return;
      }
      if (action === "approve") {
        const approved = r.rows[0];
        const submittedAt =
          approved?.visitedAt instanceof Date
            ? approved.visitedAt.toISOString()
            : approved?.visitedAt
              ? String(approved.visitedAt)
              : new Date().toISOString();
        const author = usersById.get(String(approved.authorUserId ?? ""));
        if (author) {
          await maybeAutoPayrollForSubmit(author, approved.flockId, "vet_log", logId, submittedAt);
        }
        try {
          await syncVetLogsFromDb();
        } catch {
          /* ignore */
        }
      }
    } catch (e) {
      console.error("[ERROR]", "[db] PATCH vet-logs review:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not update vet log." });
      return;
    }
  }
  const mem = vetLogs.find((l) => String(l.id) === logId);
  if (mem) {
    mem.submissionStatus = newStatus;
    mem.reviewedByUserId = req.authUser.id;
    mem.reviewedAt = new Date().toISOString();
    mem.reviewNotes = reviewNotes;
    mem.updatedAt = new Date().toISOString();
  }
  appendAudit(req.authUser.id, req.authUser.role, `farm.vet_log.${action}`, "vet_log", logId, { reviewNotes });
  if (shouldSyncVetLogOnReview(action) && hasDb()) {
    const client = { query: (...args) => dbQuery(...args) };
    await syncApprovedVetLogEntities(clevaSync, client, logId);
  }
  res.json({ ok: true, status: newStatus });
});

function reportDateValue(raw) {
  const v = String(raw ?? "").trim();
  if (!v) return null;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function canGenerateFarmReports(user) {
  const r = String(user?.role ?? "");
  return r === "vet" || r === "vet_manager" || r === "manager" || r === "company_admin" || r === "superuser";
}

async function collectReportRowsForFlockSet(flockIds, fromIso, toIso) {
  const fidSet = new Set((flockIds ?? []).map((x) => String(x)));
  const range = (at) => {
    const t = new Date(at).getTime();
    if (!Number.isFinite(t)) return false;
    if (fromIso && t < new Date(fromIso).getTime()) return false;
    if (toIso && t > new Date(toIso).getTime()) return false;
    return true;
  };
  const checkins = roundCheckins.filter((r) => fidSet.has(String(r.flockId)) && range(r.at));
  const feedEntries = flockFeedEntries.filter((r) => fidSet.has(String(r.flockId)) && range(r.recordedAt));
  const mortality = mortalityEvents.filter((r) => fidSet.has(String(r.flockId)) && range(r.at));
  const vets = vetLogs.filter((r) => fidSet.has(String(r.flockId)) && range(r.createdAt ?? r.logDate));

  const treatments = [];
  const slaughter = [];
  for (const fid of fidSet) {
    const t = await listTreatmentsForFlock(fid, fromIso, toIso).catch(() => []);
    const s = await listSlaughterForFlock(fid, fromIso, toIso).catch(() => []);
    treatments.push(...t);
    slaughter.push(...s);
  }
  return { checkins, feedEntries, mortality, vets, treatments, slaughter };
}

app.post("/api/reports/flock/deep-dive/preview", requireAuth, requireFarmAccess, requireAnyPageAccess(["farm_flocks", "dashboard_management", "dashboard_vet"]), requireVetUp, async (req, res) => {
  if (!canGenerateFarmReports(req.authUser)) {
    res.status(403).json({ error: "Not allowed to generate reports." });
    return;
  }
  const flockId = String(req.body?.flockId ?? "").trim();
  if (!flockId) {
    res.status(400).json({ error: "flockId is required." });
    return;
  }
  const flock = await requireFlockForReport(req, res, flockId);
  if (!flock) return;
  const fromIso = reportDateValue(req.body?.from);
  const toIso = reportDateValue(req.body?.to);
  const rows = await collectReportRowsForFlockSet([flockId], fromIso, toIso);
  const report = buildFlockDeepDiveReport({
    flock,
    checkins: rows.checkins,
    feedEntries: rows.feedEntries,
    mortalityEvents: rows.mortality,
    vetLogs: rows.vets,
    treatments: rows.treatments,
    slaughterEvents: rows.slaughter,
    from: fromIso,
    to: toIso,
  });
  res.json({ report });
});

app.post("/api/reports/flock/deep-dive/pdf", requireAuth, requireFarmAccess, requireAnyPageAccess(["farm_flocks", "dashboard_management", "dashboard_vet"]), requireVetUp, async (req, res) => {
  const flockId = String(req.body?.flockId ?? "").trim();
  if (!flockId) return res.status(400).json({ error: "flockId is required." });
  const flock = await requireFlockForReport(req, res, flockId);
  if (!flock) return;
  const fromIso = reportDateValue(req.body?.from);
  const toIso = reportDateValue(req.body?.to);
  const rows = await collectReportRowsForFlockSet([flockId], fromIso, toIso);
  const report = buildFlockDeepDiveReport({
    flock,
    checkins: rows.checkins,
    feedEntries: rows.feedEntries,
    mortalityEvents: rows.mortality,
    vetLogs: rows.vets,
    treatments: rows.treatments,
    slaughterEvents: rows.slaughter,
    from: fromIso,
    to: toIso,
  });
  const buf = await buildFlockDeepDivePdfBuffer(report);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="flock-deep-dive-${encodeURIComponent(flockId)}.pdf"`);
  res.send(buf);
});

app.post("/api/reports/flocks/compare/preview", requireAuth, requireFarmAccess, requireAnyPageAccess(["farm_flocks", "dashboard_management", "dashboard_vet"]), requireVetUp, async (req, res) => {
  const ids = Array.isArray(req.body?.flockIds) ? req.body.flockIds.map((x) => String(x).trim()).filter(Boolean) : [];
  if (ids.length < 2) return res.status(400).json({ error: "Provide at least 2 flockIds." });
  if (ids.length > 20) return res.status(400).json({ error: "Maximum 20 flockIds per comparison." });
  const fromIso = reportDateValue(req.body?.from);
  const toIso = reportDateValue(req.body?.to);
  const flocks = [];
  for (const id of ids) {
    const f = await requireFlockForReport(req, res, id);
    if (!f) return;
    flocks.push(f);
  }
  if (flocks.length < 2) return res.status(404).json({ error: "Not enough valid flocks found." });
  const rows = await collectReportRowsForFlockSet(flocks.map((f) => f.id), fromIso, toIso);
  const report = buildFlockComparisonReport({
    flocks,
    checkins: rows.checkins,
    feedEntries: rows.feedEntries,
    mortalityEvents: rows.mortality,
    vetLogs: rows.vets,
    from: fromIso,
    to: toIso,
  });
  res.json({ report });
});

app.post("/api/reports/flocks/compare/pdf", requireAuth, requireFarmAccess, requireAnyPageAccess(["farm_flocks", "dashboard_management", "dashboard_vet"]), requireVetUp, async (req, res) => {
  const ids = Array.isArray(req.body?.flockIds) ? req.body.flockIds.map((x) => String(x).trim()).filter(Boolean) : [];
  if (ids.length < 2) return res.status(400).json({ error: "Provide at least 2 flockIds." });
  if (ids.length > 20) return res.status(400).json({ error: "Maximum 20 flockIds per comparison." });
  const fromIso = reportDateValue(req.body?.from);
  const toIso = reportDateValue(req.body?.to);
  const flocks = [];
  for (const id of ids) {
    const f = await requireFlockForReport(req, res, id);
    if (!f) return;
    flocks.push(f);
  }
  if (flocks.length < 2) return res.status(404).json({ error: "Not enough valid flocks found." });
  const rows = await collectReportRowsForFlockSet(flocks.map((f) => f.id), fromIso, toIso);
  const report = buildFlockComparisonReport({
    flocks,
    checkins: rows.checkins,
    feedEntries: rows.feedEntries,
    mortalityEvents: rows.mortality,
    vetLogs: rows.vets,
    from: fromIso,
    to: toIso,
  });
  const buf = await buildFlockComparisonPdfBuffer(report);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", "attachment; filename=\"flock-comparison-report.pdf\"");
  res.send(buf);
});

app.post("/api/reports/farm/operations/preview", requireAuth, requireFarmAccess, requireAnyPageAccess(["dashboard_management", "dashboard_vet", "farm_inventory"]), requireVetUp, async (req, res) => {
  const fromIso = reportDateValue(req.body?.from);
  const toIso = reportDateValue(req.body?.to);
  const scopedCompanyId = await userCompanyId(req);
  const companyFlocks = filterFlocksForUser(flocksById.values(), req.authUser, scopedCompanyId);
  const companyFlockIds = new Set(companyFlocks.map((f) => String(f.id)));
  const activeFlocks = companyFlocks.filter((f) => String(f.status ?? "active") === "active");
  const report = buildFarmOperationsReport({
    flocks: activeFlocks,
    checkins: roundCheckins.filter((c) => companyFlockIds.has(String(c.flockId))),
    feedEntries: flockFeedEntries.filter((e) => companyFlockIds.has(String(e.flockId))),
    mortalityEvents: mortalityEvents.filter((e) => companyFlockIds.has(String(e.flockId))),
    vetLogs: vetLogs.filter((l) => companyFlockIds.has(String(l.flockId))),
    inventoryTransactions: filterInventoryForUser(inventoryTransactions, req.authUser, scopedCompanyId, usersById),
    from: fromIso,
    to: toIso,
  });
  res.json({ report });
});

app.post("/api/reports/farm/operations/pdf", requireAuth, requireFarmAccess, requireAnyPageAccess(["dashboard_management", "dashboard_vet", "farm_inventory"]), requireVetUp, async (req, res) => {
  const fromIso = reportDateValue(req.body?.from);
  const toIso = reportDateValue(req.body?.to);
  const scopedCompanyId = await userCompanyId(req);
  const companyFlocks = filterFlocksForUser(flocksById.values(), req.authUser, scopedCompanyId);
  const companyFlockIds = new Set(companyFlocks.map((f) => String(f.id)));
  const activeFlocks = companyFlocks.filter((f) => String(f.status ?? "active") === "active");
  const report = buildFarmOperationsReport({
    flocks: activeFlocks,
    checkins: roundCheckins.filter((c) => companyFlockIds.has(String(c.flockId))),
    feedEntries: flockFeedEntries.filter((e) => companyFlockIds.has(String(e.flockId))),
    mortalityEvents: mortalityEvents.filter((e) => companyFlockIds.has(String(e.flockId))),
    vetLogs: vetLogs.filter((l) => companyFlockIds.has(String(l.flockId))),
    inventoryTransactions: filterInventoryForUser(inventoryTransactions, req.authUser, scopedCompanyId, usersById),
    from: fromIso,
    to: toIso,
  });
  const buf = await buildFarmOperationsPdfBuffer(report);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", "attachment; filename=\"farm-operations-report.pdf\"");
  res.send(buf);
});

// ── Report CSV exports ──

app.get("/api/reports/mortality.csv", requireAuth, requireFarmAccess, requireLeadVetUp, async (req, res) => {
  const flockId = req.query.flockId ? String(req.query.flockId) : null;
  const from = req.query.from ? String(req.query.from) : null;
  const to = req.query.to ? String(req.query.to) : null;
  const status = req.query.status ? String(req.query.status) : null;
  const includeSlaughtered = req.query.includeSlaughtered === "true";
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  if (hasDb()) {
    try {
      let sql = `SELECT e.id, e.flock_id, f.code AS flock_code, e.at, e.count, e.is_emergency,
                        e.source, e.notes, e.submission_status, e.affects_live_count,
                        u.full_name AS reported_by, e.review_notes
                   FROM flock_mortality_events e
                   JOIN poultry_flocks f ON f.id = e.flock_id
                   LEFT JOIN users u ON u.id = e.laborer_id
                  WHERE 1=1`;
      const params = [];
      if (!isSuper) {
        sql = appendSqlFlockCompanyFilter(sql, params, scopedCompanyId, "f");
      }
      if (flockId) { params.push(flockId); sql += ` AND e.flock_id = $${params.length}::uuid`; }
      if (from) { params.push(from); sql += ` AND e.at >= $${params.length}::timestamptz`; }
      if (to) { params.push(to); sql += ` AND e.at <= $${params.length}::timestamptz`; }
      if (status) { params.push(status); sql += ` AND e.submission_status = $${params.length}`; }
      if (!includeSlaughtered) sql += ` AND f.status != 'slaughtered'`;
      sql += ` ORDER BY e.at DESC LIMIT 5000`;
      const r = await dbQuery(sql, params);
      const header = "id,flock_id,flock_code,at,count,is_emergency,source,notes,submission_status,affects_live_count,reported_by,review_notes";
      const csvRows = r.rows.map((row) =>
        [row.id, row.flock_id, row.flock_code, row.at, row.count, row.is_emergency, row.source, `"${String(row.notes ?? "").replace(/"/g, '""')}"`, row.submission_status, row.affects_live_count, row.reported_by, `"${String(row.review_notes ?? "").replace(/"/g, '""')}"`].join(",")
      );
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", "attachment; filename=mortality_report.csv");
      res.send([header, ...csvRows].join("\n"));
      return;
    } catch (e) {
      console.error("[ERROR]", "[db] GET /api/reports/mortality.csv:", e instanceof Error ? e.message : e);
    }
  }
  res.status(503).json({ error: "Database required for CSV export" });
});

app.get("/api/reports/feed-inventory.csv", requireAuth, requireFarmAccess, requireLeadVetUp, async (req, res) => {
  const flockId = req.query.flockId ? String(req.query.flockId) : null;
  const from = req.query.from ? String(req.query.from) : null;
  const to = req.query.to ? String(req.query.to) : null;
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  if (hasDb()) {
    try {
      let sql = `SELECT e.id, e.flock_id, f.code AS flock_code, e.recorded_at, e.feed_kg,
                        e.notes, e.submission_status, u.full_name AS entered_by, e.review_notes
                   FROM flock_feed_entries e
                   JOIN poultry_flocks f ON f.id = e.flock_id
                   LEFT JOIN users u ON u.id = e.entered_by_user_id
                  WHERE 1=1`;
      const params = [];
      if (!isSuper) {
        sql = appendSqlFlockCompanyFilter(sql, params, scopedCompanyId, "f");
      }
      if (flockId) { params.push(flockId); sql += ` AND e.flock_id = $${params.length}::uuid`; }
      if (from) { params.push(from); sql += ` AND e.recorded_at >= $${params.length}::timestamptz`; }
      if (to) { params.push(to); sql += ` AND e.recorded_at <= $${params.length}::timestamptz`; }
      sql += ` ORDER BY e.recorded_at DESC LIMIT 5000`;
      const r = await dbQuery(sql, params);
      const header = "id,flock_id,flock_code,recorded_at,feed_kg,notes,submission_status,entered_by,review_notes";
      const csvRows = r.rows.map((row) =>
        [row.id, row.flock_id, row.flock_code, row.recorded_at, row.feed_kg, `"${String(row.notes ?? "").replace(/"/g, '""')}"`, row.submission_status, row.entered_by, `"${String(row.review_notes ?? "").replace(/"/g, '""')}"`].join(",")
      );
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", "attachment; filename=feed_inventory_report.csv");
      res.send([header, ...csvRows].join("\n"));
      return;
    } catch (e) {
      console.error("[ERROR]", "[db] GET /api/reports/feed-inventory.csv:", e instanceof Error ? e.message : e);
    }
  }
  res.status(503).json({ error: "Database required for CSV export" });
});

app.get("/api/reports/medicine-tracking.csv", requireAuth, requireFarmAccess, requireLeadVetUp, async (req, res) => {
  const flockId = req.query.flockId ? String(req.query.flockId) : null;
  const from = req.query.from ? String(req.query.from) : null;
  const to = req.query.to ? String(req.query.to) : null;
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  if (hasDb()) {
    try {
      let sql = `SELECT t.id, t.flock_id, f.code AS flock_code, t.at, t.disease_or_reason, t.medicine_name,
                        t.dose AS dosage_value, t.dose_unit AS dosage_unit, t.route, t.notes, u.full_name AS administered_by
                   FROM flock_treatments t
                   JOIN poultry_flocks f ON f.id = t.flock_id::uuid
                   LEFT JOIN users u ON u.id::text = t.administered_by_user_id
                  WHERE 1=1`;
      const params = [];
      if (!isSuper) {
        sql = appendSqlFlockCompanyFilter(sql, params, scopedCompanyId, "f");
      }
      if (flockId) { params.push(flockId); sql += ` AND t.flock_id = $${params.length}`; }
      if (from) { params.push(from); sql += ` AND t.at >= $${params.length}::timestamptz`; }
      if (to) { params.push(to); sql += ` AND t.at <= $${params.length}::timestamptz`; }
      sql += ` ORDER BY t.at DESC LIMIT 5000`;
      const r = await dbQuery(sql, params);
      const header = "id,flock_id,flock_code,at,disease_or_reason,medicine_name,dosage_value,dosage_unit,route,notes,administered_by";
      const csvRows = r.rows.map((row) =>
        [row.id, row.flock_id, row.flock_code, row.at, `"${String(row.disease_or_reason ?? "").replace(/"/g, '""')}"`, `"${String(row.medicine_name ?? "").replace(/"/g, '""')}"`, row.dosage_value, row.dosage_unit, row.route, `"${String(row.notes ?? "").replace(/"/g, '""')}"`, row.administered_by].join(",")
      );
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", "attachment; filename=medicine_tracking_report.csv");
      res.send([header, ...csvRows].join("\n"));
      return;
    } catch (e) {
      console.error("[ERROR]", "[db] GET /api/reports/medicine-tracking.csv:", e instanceof Error ? e.message : e);
    }
  }
  res.status(503).json({ error: "Database required for CSV export" });
});

app.get("/api/reports/flocks.csv", requireAuth, requireFarmAccess, requireLeadVetUp, async (req, res) => {
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  if (hasDb()) {
    try {
      let sql = `SELECT f.id, f.code AS flock_code, f.breed_code, f.placement_date, f.initial_count,
                f.status, f.target_weight_kg, f.created_at,
                COALESCE(bn.name, '') AS barn_name
           FROM poultry_flocks f
           LEFT JOIN poultry_barn_names bn ON bn.id = f.barn_name_id
          WHERE 1=1`;
      const params = [];
      if (!isSuper) {
        sql = appendSqlFlockCompanyFilter(sql, params, scopedCompanyId, "f");
      }
      sql += ` ORDER BY f.placement_date DESC LIMIT 5000`;
      const r = await dbQuery(sql, params);
      const header = "id,flock_code,breed_code,barn_name,placement_date,initial_count,status,target_weight_kg,created_at";
      const csvRows = r.rows.map((row) =>
        [row.id, row.flock_code, row.breed_code, row.barn_name ?? "", row.placement_date, row.initial_count, row.status, row.target_weight_kg ?? "", row.created_at].join(",")
      );
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", "attachment; filename=flocks_report.csv");
      res.send([header, ...csvRows].join("\n"));
      return;
    } catch (e) {
      console.error("[ERROR]", "[db] GET /api/reports/flocks.csv:", e instanceof Error ? e.message : e);
    }
  }
  res.status(503).json({ error: "Database required for CSV export" });
});

async function listTreatmentsForFlock(flockId, startIso = null, endIso = null) {
  const fid = String(flockId);
  if (hasDb()) {
    try {
      const r = await dbQuery(
        `SELECT id, flock_id AS "flockId", at, disease_or_reason AS "diseaseOrReason", medicine_name AS "medicineName",
                reason_code AS "reasonCode", dose, dose_unit AS "doseUnit", route, duration_days AS "durationDays", withdrawal_days AS "withdrawalDays",
                notes, administered_by_user_id AS "administeredByUserId"
           FROM flock_treatments
          WHERE flock_id = $1
            AND ($2::timestamptz IS NULL OR at >= $2::timestamptz)
            AND ($3::timestamptz IS NULL OR at <= $3::timestamptz)
          ORDER BY at DESC`,
        [fid, startIso, endIso]
      );
      return r.rows;
    } catch (e) {
      console.error("[ERROR]", "[db] listTreatmentsForFlock failed:", e instanceof Error ? e.message : e);
      throw e;
    }
  }
  const startMs = startIso ? new Date(startIso).getTime() : Number.NEGATIVE_INFINITY;
  const endMs = endIso ? new Date(endIso).getTime() : Number.POSITIVE_INFINITY;
  return flockTreatments
    .filter(
      (t) =>
        sameFlockId(t.flockId, fid) &&
        new Date(t.at).getTime() >= startMs &&
        new Date(t.at).getTime() <= endMs,
    )
    .sort((a, b) => (a.at < b.at ? 1 : -1));
}

async function listSlaughterForFlock(flockId, startIso = null, endIso = null) {
  const fid = String(flockId);
  if (hasDb()) {
    try {
      const r = await dbQuery(
        `SELECT id, flock_id AS "flockId", at, birds_slaughtered AS "birdsSlaughtered",
                reason_code AS "reasonCode", avg_live_weight_kg AS "avgLiveWeightKg", avg_carcass_weight_kg AS "avgCarcassWeightKg",
                notes, entered_by_user_id AS "enteredByUserId",
                accounting_status AS "accountingStatus"
           FROM flock_slaughter_events
          WHERE flock_id = $1
            AND ($2::timestamptz IS NULL OR at >= $2::timestamptz)
            AND ($3::timestamptz IS NULL OR at <= $3::timestamptz)
          ORDER BY at DESC`,
        [fid, startIso, endIso]
      );
      return r.rows;
    } catch (e) {
      console.error("[ERROR]", "[db] listSlaughterForFlock failed:", e instanceof Error ? e.message : e);
      return [];
    }
  }
  const startMs = startIso ? new Date(startIso).getTime() : Number.NEGATIVE_INFINITY;
  const endMs = endIso ? new Date(endIso).getTime() : Number.POSITIVE_INFINITY;
  return slaughterEvents
    .filter(
      (s) =>
        sameFlockId(s.flockId, fid) &&
        new Date(s.at).getTime() >= startMs &&
        new Date(s.at).getTime() <= endMs,
    )
    .sort((a, b) => (a.at < b.at ? 1 : -1));
}

const BENCHMARK_CACHE = {
  expectedWeightByDay: [
    [0, 0.04],
    [7, 0.15],
    [14, 0.4],
    [21, 0.88],
    [28, 1.55],
    [35, 2.3],
    [42, 3.05],
  ],
  expectedMortalityByDay: [
    [0, 0],
    [7, 1.0],
    [14, 2.0],
    [21, 2.8],
    [28, 3.5],
    [35, 4.2],
    [42, 5.0],
  ],
  expectedFcrRangeByDay: [
    [14, [1.2, 1.6]],
    [21, [1.35, 1.8]],
    [28, [1.5, 1.95]],
    [35, [1.65, 2.1]],
    [42, [1.75, 2.25]],
    [50, [1.85, 2.4]],
  ],
};

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function isPgMissingColumnError(e) {
  const code = e && typeof e === "object" ? e.code : null;
  const msg = e instanceof Error ? e.message : String(e ?? "");
  return code === "42703" || /column .* does not exist/i.test(msg);
}

function interpolateCurve(curve, x) {
  if (!curve.length) return 0;
  const sorted = [...curve].sort((a, b) => Number(a[0]) - Number(b[0]));
  if (x <= sorted[0][0]) return Number(sorted[0][1]);
  if (x >= sorted[sorted.length - 1][0]) return Number(sorted[sorted.length - 1][1]);
  for (let i = 1; i < sorted.length; i += 1) {
    const [x1, y1] = sorted[i - 1];
    const [x2, y2] = sorted[i];
    if (x <= x2) {
      const t = (x - x1) / (x2 - x1 || 1);
      return Number(y1) + (Number(y2) - Number(y1)) * t;
    }
  }
  return Number(sorted[sorted.length - 1][1]);
}

function expectedFcrRangeForDay(day) {
  const curve = BENCHMARK_CACHE.expectedFcrRangeByDay;
  if (day <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i += 1) {
    if (day <= curve[i][0]) return curve[i][1];
  }
  return curve[curve.length - 1][1];
}

/**
 * Broiler cumulative FCR: kg feed to date / kg flock biomass gained since placement.
 * Gain = (live head × latest avg weight) − initial batch weight at placement.
 */
function computeBroilerFcrPack(flock, { feedToDate, birdsLiveEstimate, latestAvgWeightKg, latestWeighDate, ageDays }) {
  const [fcrTargetMin, fcrTargetMax] = expectedFcrRangeForDay(ageDays);
  const initialTotalWeightKg = initialTotalWeightKgForFlock(flock);
  if (latestAvgWeightKg == null || !Number.isFinite(latestAvgWeightKg) || latestAvgWeightKg <= 0) {
    return {
      fcrCumulative: null,
      reason: "no_weigh_in",
      fcrTargetMin,
      fcrTargetMax,
      ageDays,
      feedToDateKg: Number(feedToDate.toFixed(2)),
      weightGainedKg: null,
      initialTotalWeightKg: Number(initialTotalWeightKg.toFixed(3)),
      currentTotalBiomassKg: null,
      birdsLiveEstimate,
      latestWeighDate: latestWeighDate ?? null,
      status: "unknown",
      playbook: [],
    };
  }
  const currentTotalBiomassKg = birdsLiveEstimate * latestAvgWeightKg;
  const weightGainedKg = Math.max(0, currentTotalBiomassKg - initialTotalWeightKg);
  const fcrCumulative =
    weightGainedKg > 1e-9 ? feedToDate / weightGainedKg : null;
  let status = "on_track";
  if (fcrCumulative == null || !Number.isFinite(fcrCumulative)) {
    status = "unknown";
  } else if (fcrCumulative > fcrTargetMax * 1.08) {
    status = "warning";
  } else if (fcrCumulative > fcrTargetMax) {
    status = "watch";
  }
  const playbook =
    status === "warning" || status === "watch"
      ? [
        "Check feed wastage (spillage, flicking from trays).",
        "Confirm drinker flow and water quality.",
        "Review house temperature and ventilation (cold stress increases feed use for heat).",
      ]
      : [];
  return {
    fcrCumulative: fcrCumulative != null ? Number(fcrCumulative.toFixed(3)) : null,
    reason: fcrCumulative == null && weightGainedKg <= 1e-9 ? "no_weight_gain" : null,
    fcrTargetMin,
    fcrTargetMax,
    ageDays,
    feedToDateKg: Number(feedToDate.toFixed(2)),
    weightGainedKg: Number(weightGainedKg.toFixed(2)),
    initialTotalWeightKg: Number(initialTotalWeightKg.toFixed(3)),
    currentTotalBiomassKg: Number(currentTotalBiomassKg.toFixed(2)),
    birdsLiveEstimate,
    latestWeighDate: latestWeighDate ?? null,
    status,
    playbook,
  };
}

async function buildFlockPerformanceSummary(flockId, atIso = null) {
  const fid = String(flockId);
  const flock = flocksById.get(fid);
  if (!flock) return null;
  const cutoffMs = atIso ? new Date(atIso).getTime() : Number.POSITIVE_INFINITY;
  const feedToDate = totalFeedKgForFlock(fid, cutoffMs);
  const mortalityFromEvents = mortalityEvents
    .filter(
      (m) =>
        sameFlockId(m.flockId, fid) &&
        new Date(m.at).getTime() <= cutoffMs &&
        shouldCountMortalityForLiveEstimate(m),
    )
    .reduce((s, m) => s + (Number(m.count) || 0), 0);
  const mortalityFromDaily = dailyLogs
    .filter((log) => {
      if (!sameFlockId(log.flockId, fid)) return false;
      if (!shouldCountDailyLogMortality(log)) return false;
      const d = String(log.logDate ?? "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
      const dayEndMs = new Date(`${d}T23:59:59.999Z`).getTime();
      return dayEndMs <= cutoffMs;
    })
    .reduce((s, log) => s + Math.max(0, Number(log.mortality) || 0), 0);
  const mortalityToDate = mortalityFromEvents + mortalityFromDaily;
  const slRows = await listSlaughterForFlock(fid);
  const slaughterToDate = slRows
    .filter((s) => new Date(s.at).getTime() <= cutoffMs)
    .reduce((sum, s) => sum + (Number(s.birdsSlaughtered) || 0), 0);
  const computedBirdsLive = Math.max(0, (Number(flock.initialCount) || 0) - mortalityToDate - slaughterToDate);
  const v = flock.verifiedLiveCount;
  const birdsLiveEstimate =
    v != null && Number.isFinite(Number(v)) ? Math.max(0, Math.floor(Number(v))) : computedBirdsLive;
  const latestSlaughter = slRows
    .filter((s) => new Date(s.at).getTime() <= cutoffMs)
    .sort((a, b) => (a.at < b.at ? 1 : -1))[0] ?? null;
  const fcrSlaughter =
    latestSlaughter && latestSlaughter.birdsSlaughtered > 0 && latestSlaughter.avgLiveWeightKg > 0
      ? feedToDate / (latestSlaughter.birdsSlaughtered * latestSlaughter.avgLiveWeightKg)
      : null;

  /** DB column: feed_kg / (avg_weight_kg * sample_size) — sample biomass ratio, not cumulative FCR. */
  let fcrSampleBiomassRatio = null;
  let latestWeighIn = null;
  if (hasDb()) {
    try {
      const wr = await dbQuery(
        `SELECT id,
                weigh_date::text AS "weighDate",
                avg_weight_kg AS "avgWeightKg",
                fcr,
                variance_pct AS "variancePct",
                total_feed_used_kg AS "totalFeedUsedKg"
           FROM weigh_ins
          WHERE flock_id = $1
          ORDER BY weigh_date DESC, created_at DESC
          LIMIT 1`,
        [fid]
      );
      const row = wr.rows[0];
      if (row) {
        fcrSampleBiomassRatio = row.fcr != null ? Number(row.fcr) : null;
        latestWeighIn = {
          id: String(row.id),
          weighDate: String(row.weighDate ?? ""),
          avgWeightKg: Number(row.avgWeightKg),
          feedPerKgSampleBiomass: fcrSampleBiomassRatio,
          variancePct: row.variancePct != null ? Number(row.variancePct) : null,
          totalFeedUsedKg: row.totalFeedUsedKg != null ? Number(row.totalFeedUsedKg) : null,
        };
      }
    } catch (e) {
      console.error("[ERROR]", "[db] buildFlockPerformanceSummary weigh_ins:", e instanceof Error ? e.message : e);
    }
  }

  const ageDaysNow = flockAgeDays(flock, new Date());
  const fcrBroiler = computeBroilerFcrPack(flock, {
    feedToDate,
    birdsLiveEstimate,
    latestAvgWeightKg: latestWeighIn?.avgWeightKg ?? null,
    latestWeighDate: latestWeighIn?.weighDate ?? null,
    ageDays: ageDaysNow,
  });

  const fcr = fcrBroiler.fcrCumulative ?? fcrSlaughter ?? null;

  return {
    flockId: fid,
    placementDate: flock.placementDate,
    ageDays: ageDaysNow,
    feedToDateKg: Number(feedToDate.toFixed(2)),
    mortalityToDate,
    slaughterToDate,
    birdsLiveEstimate,
    computedBirdsLiveEstimate: computedBirdsLive,
    verifiedLiveCount: flock.verifiedLiveCount != null ? Math.floor(Number(flock.verifiedLiveCount)) : null,
    latestSlaughter,
    latestWeighIn,
    fcr,
    fcrBroiler,
    fcrSampleBiomassRatio,
    fcrSlaughter,
  };
}

app.post("/api/flocks/:id/treatments", requireAuth, requireFarmAccess, requirePageAccess("farm_treatments"), requireAction("treatment.execute"), requireTreatmentLogger, async (req, res) => {
  const f = await getFlockForApi(req, res);
  if (!f) return;
  if (!assertFlockNotArchivedForMutation(f, res)) return;
  const body = req.body ?? {};
  const medicineName = String(body.medicineName ?? "").trim();
  const reasonCode = String(body.reasonCode ?? "").trim() || "other";
  if (!systemConfig.validateAgainstCategory("treatment_reason", reasonCode, TREATMENT_REASON_CODES)) {
    res.status(400).json({ error: "Invalid reasonCode for treatment" });
    return;
  }
  const diseaseOrReason = String(body.diseaseOrReason ?? reasonCode).trim();
  const dose = Number(body.dose);
  const doseUnit = String(body.doseUnit ?? "").trim();
  const route = String(body.route ?? "").trim();
  if (!systemConfig.validateAgainstCategory("treatment_dose_unit", doseUnit, systemConfig.getStaticFallbackCodes("treatment_dose_unit"))) {
    res.status(400).json({ error: "Invalid doseUnit for treatment" });
    return;
  }
  if (!systemConfig.validateAgainstCategory("treatment_route", route, systemConfig.getStaticFallbackCodes("treatment_route"))) {
    res.status(400).json({ error: "Invalid route for treatment" });
    return;
  }
  const durationDays = Math.max(1, Number(body.durationDays) || 1);
  const withdrawalDays = Math.max(0, Number(body.withdrawalDays) || 0);
  const notes = String(body.notes ?? "").slice(0, 4000);
  if (!medicineName || !diseaseOrReason || !Number.isFinite(dose) || dose <= 0 || !doseUnit || !route) {
    res.status(400).json({ error: "medicineName, diseaseOrReason, dose, doseUnit, route are required" });
    return;
  }
  const row = {
    id: `trt_${crypto.randomBytes(6).toString("hex")}`,
    flockId: f.id,
    at: new Date().toISOString(),
    diseaseOrReason,
    medicineName,
    dose,
    doseUnit,
    route,
    durationDays,
    withdrawalDays,
    notes,
    administeredByUserId: req.authUser.id,
    reasonCode,
  };
  try {
    if (hasDb()) {
      await dbQuery(
        `INSERT INTO flock_treatments
          (id, flock_id, at, disease_or_reason, medicine_name, reason_code, dose, dose_unit, route, duration_days, withdrawal_days, notes, administered_by_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [row.id, row.flockId, row.at, row.diseaseOrReason, row.medicineName, row.reasonCode, row.dose, row.doseUnit, row.route, row.durationDays, row.withdrawalDays, row.notes, row.administeredByUserId]
      );
    } else {
      flockTreatments.unshift(row);
    }
  } catch {
    res.status(503).json({ error: "Database unavailable. Please retry shortly." });
    return;
  }
  appendAudit(req.authUser.id, req.authUser.role, "flock.treatment.create", "flock", f.id, { treatmentId: row.id });
  clevaSync("farm_treatment", row.id);
  res.status(201).json({ treatment: row });
});

app.get("/api/flocks/:id/treatments", requireAuth, requireFarmAccess, requirePageAccess("farm_treatments"), requireAction("flock.view"), async (req, res) => {
  const f = await getFlockForApi(req, res);
  if (!f) return;
  const startIso = parseOptionalIsoDate(req.query.start_at);
  const endIso = parseOptionalIsoDate(req.query.end_at);
  try {
    const list = await listTreatmentsForFlock(f.id, startIso, endIso);
    res.json({ treatments: list });
  } catch {
    res.status(503).json({ error: "Database unavailable. Please retry shortly." });
  }
});

app.post("/api/flocks/:id/slaughter-events", requireAuth, requireFarmAccess, requirePageAccess("farm_slaughter"), requireAction("slaughter.record"), requireSlaughterEventLogger, async (req, res) => {
  const f = await getFlockForApi(req, res);
  if (!f) return;
  if (!assertFlockNotArchivedForMutation(f, res)) return;
  const body = req.body ?? {};
  const birdsSlaughtered = Number(body.birdsSlaughtered);
  const avgLiveWeightKg = Number(body.avgLiveWeightKg);
  const avgCarcassWeightKg =
    body.avgCarcassWeightKg == null || body.avgCarcassWeightKg === "" ? null : Number(body.avgCarcassWeightKg);
  const reasonCode = String(body.reasonCode ?? "").trim() || "planned_market";
  if (!systemConfig.validateAgainstCategory("slaughter_reason", reasonCode, SLAUGHTER_REASON_CODES)) {
    res.status(400).json({ error: "Invalid reasonCode for slaughter event" });
    return;
  }
  const notes = String(body.notes ?? reasonCode).slice(0, 4000);
  const fairValueRwfInput =
    body.fairValueRwf == null || body.fairValueRwf === "" ? null : Number(body.fairValueRwf);
  const pricePerKgRwfInput =
    body.pricePerKgRwf == null || body.pricePerKgRwf === "" ? null : Number(body.pricePerKgRwf);
  if (!Number.isFinite(birdsSlaughtered) || birdsSlaughtered <= 0 || !Number.isFinite(avgLiveWeightKg) || avgLiveWeightKg <= 0) {
    res.status(400).json({ error: "birdsSlaughtered and avgLiveWeightKg are required and must be > 0" });
    return;
  }
  if (fairValueRwfInput != null && (!Number.isFinite(fairValueRwfInput) || fairValueRwfInput <= 0)) {
    res.status(400).json({ error: "fairValueRwf must be a positive number when provided." });
    return;
  }
  if (pricePerKgRwfInput != null && (!Number.isFinite(pricePerKgRwfInput) || pricePerKgRwfInput <= 0)) {
    res.status(400).json({ error: "pricePerKgRwf must be a positive number when provided." });
    return;
  }
  const at = new Date().toISOString();
  let prePerf = null;
  try {
    prePerf = await buildFlockPerformanceSummary(f.id, at);
  } catch {}
  const preLive = Number(prePerf?.birdsLiveEstimate ?? 0);
  if (prePerf != null && birdsSlaughtered > preLive) {
    res.status(400).json({
      error: `Cannot slaughter ${birdsSlaughtered} birds — only ${preLive} birds are estimated live in flock ${f.code ?? f.label ?? f.id}. Update flock counts if this is incorrect.`,
      birdsLive: preLive,
    });
    return;
  }
  let treatments = [];
  try {
    treatments = await listTreatmentsForFlock(f.id);
  } catch {
    res.status(503).json({ error: "Database unavailable. Please retry shortly." });
    return;
  }
  const activeWithdrawal = treatments.filter((t) => {
    const treatmentAt = new Date(t.at).getTime();
    const withdrawalMs = Math.max(0, Number(t.withdrawalDays) || 0) * 24 * 60 * 60 * 1000;
    return new Date(at).getTime() < treatmentAt + withdrawalMs;
  });
  if (activeWithdrawal.length > 0) {
    res.status(400).json({
      error: "Withdrawal period still active for this flock.",
      activeMedicines: activeWithdrawal.map((t) => ({
        medicineName: t.medicineName,
        withdrawalDays: t.withdrawalDays,
        treatmentAt: t.at,
      })),
    });
    return;
  }
  const row = {
    id: `slh_${crypto.randomBytes(6).toString("hex")}`,
    flockId: f.id,
    at,
    birdsSlaughtered,
    avgLiveWeightKg,
    avgCarcassWeightKg: Number.isFinite(avgCarcassWeightKg) ? avgCarcassWeightKg : null,
    notes,
    enteredByUserId: req.authUser.id,
    reasonCode,
  };
  try {
    if (hasDb()) {
      await dbQuery(
        `INSERT INTO flock_slaughter_events
          (id, flock_id, at, birds_slaughtered, reason_code, avg_live_weight_kg, avg_carcass_weight_kg, notes, entered_by_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [row.id, row.flockId, row.at, row.birdsSlaughtered, row.reasonCode, row.avgLiveWeightKg, row.avgCarcassWeightKg, row.notes, row.enteredByUserId]
      );
      slaughterEvents.unshift(row);
    } else {
      slaughterEvents.unshift(row);
    }
  } catch {
    res.status(503).json({ error: "Database unavailable. Please retry shortly." });
    return;
  }
  let perf = null;
  try {
    perf = await buildFlockPerformanceSummary(f.id, at);
  } catch {
    // Submission already persisted above; return success without summary to avoid duplicate retries.
    perf = null;
  }
  appendAudit(req.authUser.id, req.authUser.role, "flock.slaughter.create", "flock", f.id, { slaughterId: row.id });
  clevaSync("slaughter_record", row.id);
  if (hasDb()) {
    void syncManagedLotFromFlock(dbQuery, f.id).catch((e) =>
      console.error("[ERROR]", "[market] sync lot after slaughter:", e instanceof Error ? e.message : e)
    );
  }
  await maybeAutoArchiveFlock(f.id, { userId: req.authUser.id, role: req.authUser.role });

  // Persist fair value fields when provided (ERPNext sync via clevaSync).
  if (hasDb()) {
    const carcassKg = Number((row.avgCarcassWeightKg ?? row.avgLiveWeightKg) || 0) * Number(row.birdsSlaughtered || 0);
    const fairValueRwf =
      fairValueRwfInput != null
        ? fairValueRwfInput
        : (pricePerKgRwfInput != null ? pricePerKgRwfInput * carcassKg : 0);

    dbQuery(
      `UPDATE flock_slaughter_events
          SET accounting_status = 'not_applicable',
              fair_value_rwf = CASE WHEN COALESCE($2::numeric, 0) > 0 THEN $2::numeric ELSE fair_value_rwf END,
              fair_value_basis = CASE
                                  WHEN COALESCE($3::numeric, 0) > 0 THEN 'price_per_kg'
                                  WHEN COALESCE($2::numeric, 0) > 0 THEN 'entered_directly'
                                  ELSE fair_value_basis
                                END,
              updated_at = now()
        WHERE id = $1`,
      [row.id, fairValueRwf > 0 ? fairValueRwf : null, pricePerKgRwfInput]
    ).catch((e) => console.error("[ERROR]", "[accounting] slaughter accounting_status:", e instanceof Error ? e.message : e));
  }

  res.status(201).json({
    slaughter: row,
    fcr: perf?.fcr ?? null,
    performance: perf,
    birdsLive: perf?.birdsLiveEstimate ?? null,
  });
});

app.get("/api/flocks/:id/slaughter-events", requireAuth, requireFarmAccess, requirePageAccess("farm_slaughter"), requireAction("flock.view"), async (req, res) => {
  const f = await getFlockForApi(req, res);
  if (!f) return;
  const startIso = parseOptionalIsoDate(req.query.start_at);
  const endIso = parseOptionalIsoDate(req.query.end_at);
  try {
    const list = await listSlaughterForFlock(f.id, startIso, endIso);
    res.json({ slaughterEvents: list });
  } catch {
    res.status(503).json({ error: "Database unavailable. Please retry shortly." });
  }
});

app.get("/api/flocks/:id/performance-summary", requireAuth, requireFarmAccess, requireAnyPageAccess(["farm_flocks", "farm_checkin", "farm_feed"]), requireAction("flock.view"), async (req, res) => {
  const f = await getFlockForApi(req, res);
  if (!f) return;
  let summary = null;
  try {
    summary = await buildFlockPerformanceSummary(f.id);
  } catch {
    res.status(503).json({ error: "Database unavailable. Please retry shortly." });
    return;
  }
  if (!summary) {
    res.status(404).json({ error: "Flock not found" });
    return;
  }
  res.json(summary);
});

app.get("/api/flocks/:id/fcr-snapshot", requireAuth, requireFarmAccess, requirePageAccess("farm_flocks"), requireAction("flock.view"), async (req, res) => {
  const f = await getFlockForApi(req, res);
  if (!f) return;
  try {
    const summary = await buildFlockPerformanceSummary(f.id);
    if (!summary) {
      res.status(404).json({ error: "Flock not found" });
      return;
    }
    res.json(summary.fcrBroiler ?? {});
  } catch {
    res.status(503).json({ error: "Database unavailable. Please retry shortly." });
  }
});

function mapWeighInRow(row) {
  const feedPerKgSampleBiomass = row.fcr != null ? Number(row.fcr) : null;
  return {
    id: String(row.id),
    weighDate: String(row.weighDate ?? row.weigh_date ?? ""),
    avgWeightKg: Number(row.avgWeightKg ?? row.avg_weight_kg),
    feedPerKgSampleBiomass,
    fcr: feedPerKgSampleBiomass,
    variancePct: row.variancePct != null ? Number(row.variancePct) : row.variance_pct != null ? Number(row.variance_pct) : null,
    totalFeedUsedKg: row.totalFeedUsedKg != null ? Number(row.totalFeedUsedKg) : row.total_feed_used_kg != null ? Number(row.total_feed_used_kg) : null,
  };
}

app.patch("/api/flocks/:id/live-verification", requireAuth, requireFarmAccess, async (req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  if (!isManagerTierRole(req.authUser.role)) {
    res.status(403).json({ error: "Only managers can set verified head count." });
    return;
  }
  const flockId = String(req.params.id ?? "").trim();
  const body = req.body ?? {};
  const clear = body.clear === true || body.liveCount === null || body.liveCount === "";
  try {
    await syncFlocksFromDbToMemory();
  } catch {
    /* ignore */
  }
  const fLive = await getFlockByIdForUser(flockId, req.authUser, res);
  if (!fLive) return;
  if (!assertFlockNotArchivedForMutation(fLive, res)) return;
  try {
    if (clear) {
      await dbQuery(
        `UPDATE poultry_flocks
            SET verified_live_count = NULL, verified_live_note = NULL, verified_live_at = NULL, updated_at = now()
          WHERE id::text = $1`,
        [flockId]
      );
    } else {
      const liveCount = Math.floor(Number(body.liveCount));
      if (!Number.isFinite(liveCount) || liveCount < 0) {
        res.status(400).json({ error: "liveCount must be a non-negative integer (or send clear: true)." });
        return;
      }
      const note = body.note == null ? null : String(body.note).trim().slice(0, 2000) || null;
      await dbQuery(
        `UPDATE poultry_flocks
            SET verified_live_count = $2,
                verified_live_note = $3,
                verified_live_at = now(),
                updated_at = now()
          WHERE id::text = $1`,
        [flockId, liveCount, note]
      );
    }
    await syncFlocksFromDbToMemory();
    appendAudit(req.authUser.id, req.authUser.role, "flock.live_verification", "flock", flockId, {
      clear,
      liveCount: clear ? null : Math.floor(Number(body.liveCount)),
    });
    await maybeAutoArchiveFlock(flockId, { userId: req.authUser.id, role: req.authUser.role });
    const summary = await buildFlockPerformanceSummary(flockId);
    res.json({ ok: true, performance: summary });
  } catch (e) {
    console.error("[ERROR]", "[db] PATCH live-verification:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Unable to save verified head count." });
  }
});

app.get("/api/weigh-ins/:flockId/latest", requireAuth, requireFarmAccess, requirePageAccess("farm_flocks"), requireAction("flock.view"), async (req, res) => {
  const flockId = String(req.params.flockId ?? "").trim();
  try {
    if (hasDb()) await syncFlocksFromDbToMemory();
  } catch {
    /* ignore */
  }
  if (!(await getFlockByIdForUser(flockId, req.authUser, res))) return;
  if (!hasDb()) {
    res.json({ weighIn: null });
    return;
  }
  try {
    const wr = await dbQuery(
      `SELECT id,
              weigh_date::text AS "weighDate",
              avg_weight_kg AS "avgWeightKg",
              fcr,
              variance_pct AS "variancePct",
              total_feed_used_kg AS "totalFeedUsedKg"
         FROM weigh_ins
        WHERE flock_id = $1
        ORDER BY weigh_date DESC, created_at DESC
        LIMIT 1`,
      [flockId]
    );
    const row = wr.rows[0];
    res.json({ weighIn: row ? mapWeighInRow(row) : null });
  } catch (e) {
    console.error("[ERROR]", "[db] GET weigh-ins latest:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Unable to load weigh-in." });
  }
});

app.get("/api/weigh-ins/:flockId", requireAuth, requireFarmAccess, requirePageAccess("farm_flocks"), requireAction("flock.view"), async (req, res) => {
  const flockId = String(req.params.flockId ?? "").trim();
  try {
    if (hasDb()) await syncFlocksFromDbToMemory();
  } catch {
    /* ignore */
  }
  if (!(await getFlockByIdForUser(flockId, req.authUser, res))) return;
  if (!hasDb()) {
    res.json({ weighIns: [] });
    return;
  }
  try {
    const wr = await dbQuery(
      `SELECT id,
              weigh_date::text AS "weighDate",
              avg_weight_kg AS "avgWeightKg",
              fcr,
              variance_pct AS "variancePct",
              total_feed_used_kg AS "totalFeedUsedKg"
         FROM weigh_ins
        WHERE flock_id = $1
        ORDER BY weigh_date DESC, created_at DESC`,
      [flockId]
    );
    res.json({ weighIns: wr.rows.map((row) => mapWeighInRow(row)) });
  } catch (e) {
    console.error("[ERROR]", "[db] GET weigh-ins:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Unable to load weigh-ins." });
  }
});

app.post("/api/weigh-ins/:flockId", requireAuth, requireFarmAccess, requirePageAccess("farm_flocks"), requireAction("weighin.record"), async (req, res) => {
  const flockId = String(req.params.flockId ?? "").trim();
  try {
    if (hasDb()) await syncFlocksFromDbToMemory();
  } catch {
    /* ignore */
  }
  const wf = await getFlockByIdForUser(flockId, req.authUser, res);
  if (!wf) return;
  if (!assertFlockNotArchivedForMutation(wf, res)) return;
  if (!hasDb()) {
    res.status(503).json({ error: "Weigh-ins require database." });
    return;
  }
  const body = req.body ?? {};
  const weighDateRaw = String(body.weighDate ?? body.weigh_date ?? "").trim().slice(0, 10);
  const weighDate = /^\d{4}-\d{2}-\d{2}$/.test(weighDateRaw) ? weighDateRaw : "";
  const ageDays = Math.max(0, Math.floor(Number(body.ageDays ?? body.age_days)));
  const sampleSize = Math.max(1, Math.floor(Number(body.sampleSize ?? body.sample_size)));
  const avgWeightKg = Number(body.avgWeightKg ?? body.avg_weight_kg);
  const totalFeedUsedKg = Number(body.totalFeedUsedKg ?? body.total_feed_used_kg);
  const targetWeightKgRaw = body.targetWeightKg ?? body.target_weight_kg;
  const targetWeightKg =
    targetWeightKgRaw == null || targetWeightKgRaw === "" ? null : Number(targetWeightKgRaw);
  const cvPctRaw = body.cvPct ?? body.cv_pct;
  const cvPct = cvPctRaw == null || cvPctRaw === "" ? null : Number(cvPctRaw);
  const underweightPctRaw = body.underweightPct ?? body.underweight_pct;
  const underweightPct = underweightPctRaw == null || underweightPctRaw === "" ? null : Number(underweightPctRaw);
  const notes = body.notes == null ? null : String(body.notes).trim().slice(0, 4000) || null;

  if (!weighDate || !Number.isFinite(ageDays) || !Number.isFinite(sampleSize) || sampleSize < 1) {
    res.status(400).json({ error: "weighDate (YYYY-MM-DD), ageDays, and sampleSize (>=1) are required" });
    return;
  }
  if (!Number.isFinite(avgWeightKg) || avgWeightKg <= 0 || !Number.isFinite(totalFeedUsedKg) || totalFeedUsedKg < 0) {
    res.status(400).json({ error: "avgWeightKg (>0) and totalFeedUsedKg (>=0) are required" });
    return;
  }
  if (targetWeightKg != null && (!Number.isFinite(targetWeightKg) || targetWeightKg <= 0)) {
    res.status(400).json({ error: "targetWeightKg must be positive when provided" });
    return;
  }

  try {
    const ins = await dbQuery(
      `INSERT INTO weigh_ins
        (flock_id, weigh_date, age_days, sample_size, avg_weight_kg, total_feed_used_kg,
         target_weight_kg, cv_pct, underweight_pct, notes, recorded_by, source, updated_at)
       VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'standalone', now())
       RETURNING id,
                 weigh_date::text AS "weighDate",
                 avg_weight_kg AS "avgWeightKg",
                 fcr,
                 variance_pct AS "variancePct",
                 total_feed_used_kg AS "totalFeedUsedKg"`,
      [
        flockId,
        weighDate,
        ageDays,
        sampleSize,
        avgWeightKg,
        totalFeedUsedKg,
        targetWeightKg,
        cvPct,
        underweightPct,
        notes,
        String(req.authUser.id),
      ]
    );
    const row = ins.rows[0];
    appendAudit(req.authUser.id, req.authUser.role, "flock.weigh_in.create", "flock", flockId, {
      weighDate,
      avgWeightKg,
      sampleSize,
    });
    if (row?.id) clevaSync("farm_weigh_in", String(row.id));
    res.status(201).json({ weighIn: row ? mapWeighInRow(row) : null });
  } catch (e) {
    console.error("[ERROR]", "[db] POST weigh-ins:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Unable to save weigh-in." });
  }
});

app.get("/api/reports/flock-performance.csv", requireAuth, requireFarmAccess, async (req, res) => {
  const flockId = String(req.query.flock_id ?? "").trim();
  if (!flockId) {
    res.status(400).json({ error: "Valid flock_id is required" });
    return;
  }
  const flock = await requireFlockForReport(req, res, flockId);
  if (!flock) return;
  let summary = null;
  try {
    summary = await buildFlockPerformanceSummary(flockId, parseOptionalIsoDate(req.query.end_at));
  } catch {
    res.status(503).json({ error: "Database unavailable. Please retry shortly." });
    return;
  }
  appendAudit(req.authUser.id, req.authUser.role, "report.export", "report", "flock-performance.csv", {
    flockId,
    endAt: req.query.end_at ?? null,
  });
  const csv = csvFromRows(
    ["flock_id", "placement_date", "age_days", "feed_to_date_kg", "mortality_to_date", "birds_live_estimate", "fcr"],
    [summary]
  );
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="flock-performance-${flockId}.csv"`);
  res.send(csv);
});

app.get("/api/reports/treatments.csv", requireAuth, requireFarmAccess, async (req, res) => {
  const flockId = String(req.query.flock_id ?? "").trim();
  const startIso = parseOptionalIsoDate(req.query.start_at);
  const endIso = parseOptionalIsoDate(req.query.end_at);
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  let rows = [];
  try {
    if (flockId) {
      const flock = await requireFlockForReport(req, res, flockId);
      if (!flock) return;
      rows = await listTreatmentsForFlock(flockId, startIso, endIso);
    } else if (hasDb()) {
      let sql = `SELECT t.id, t.flock_id AS "flockId", t.at, t.disease_or_reason AS "diseaseOrReason", t.medicine_name AS "medicineName",
                  t.reason_code AS "reasonCode", t.dose, t.dose_unit AS "doseUnit", t.route, t.duration_days AS "durationDays", t.withdrawal_days AS "withdrawalDays", t.notes
             FROM flock_treatments t
             JOIN poultry_flocks f ON f.id::text = t.flock_id
            WHERE ($1::timestamptz IS NULL OR t.at >= $1::timestamptz)
              AND ($2::timestamptz IS NULL OR t.at <= $2::timestamptz)`;
      const params = [startIso, endIso];
      if (!isSuper) {
        sql = appendSqlFlockCompanyFilter(sql, params, scopedCompanyId, "f");
      }
      sql += ` ORDER BY t.at DESC`;
      rows = (await dbQuery(sql, params)).rows;
    } else {
      rows = flockTreatments
        .filter((t) => {
          if (!isSuper && !memoryFlockIdVisible(t.flockId, flocksById, req.authUser, scopedCompanyId)) return false;
          const ms = new Date(t.at).getTime();
          const start = startIso ? new Date(startIso).getTime() : Number.NEGATIVE_INFINITY;
          const end = endIso ? new Date(endIso).getTime() : Number.POSITIVE_INFINITY;
          return ms >= start && ms <= end;
        })
        .sort((a, b) => (a.at < b.at ? 1 : -1));
    }
  } catch {
    res.status(503).json({ error: "Database unavailable. Please retry shortly." });
    return;
  }
  const csv = csvFromRows(
    ["at", "flockId", "diseaseOrReason", "medicineName", "dose", "doseUnit", "route", "durationDays", "withdrawalDays", "notes"],
    rows
  );
  appendAudit(req.authUser.id, req.authUser.role, "report.export", "report", "treatments.csv", {
    flockId: flockId || null,
    startAt: req.query.start_at ?? null,
    endAt: req.query.end_at ?? null,
  });
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="treatments${flockId ? `-${flockId}` : ""}.csv"`);
  res.send(csv);
});

app.get("/api/reports/slaughter.csv", requireAuth, requireFarmAccess, async (req, res) => {
  const flockId = String(req.query.flock_id ?? "").trim();
  const startIso = parseOptionalIsoDate(req.query.start_at);
  const endIso = parseOptionalIsoDate(req.query.end_at);
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  let rows = [];
  try {
    if (flockId) {
      const flock = await requireFlockForReport(req, res, flockId);
      if (!flock) return;
      rows = await listSlaughterForFlock(flockId, startIso, endIso);
    } else if (hasDb()) {
      let sql = `SELECT s.id, s.flock_id AS "flockId", s.at, s.birds_slaughtered AS "birdsSlaughtered",
                  s.reason_code AS "reasonCode", s.avg_live_weight_kg AS "avgLiveWeightKg", s.avg_carcass_weight_kg AS "avgCarcassWeightKg", s.notes
             FROM flock_slaughter_events s
             JOIN poultry_flocks f ON f.id::text = s.flock_id
            WHERE ($1::timestamptz IS NULL OR s.at >= $1::timestamptz)
              AND ($2::timestamptz IS NULL OR s.at <= $2::timestamptz)`;
      const params = [startIso, endIso];
      if (!isSuper) {
        sql = appendSqlFlockCompanyFilter(sql, params, scopedCompanyId, "f");
      }
      sql += ` ORDER BY s.at DESC`;
      rows = (await dbQuery(sql, params)).rows;
    } else {
      rows = slaughterEvents
        .filter((s) => {
          if (!isSuper && !memoryFlockIdVisible(s.flockId, flocksById, req.authUser, scopedCompanyId)) return false;
          const ms = new Date(s.at).getTime();
          const start = startIso ? new Date(startIso).getTime() : Number.NEGATIVE_INFINITY;
          const end = endIso ? new Date(endIso).getTime() : Number.POSITIVE_INFINITY;
          return ms >= start && ms <= end;
        })
        .sort((a, b) => (a.at < b.at ? 1 : -1));
    }
  } catch {
    res.status(503).json({ error: "Database unavailable. Please retry shortly." });
    return;
  }
  const csv = csvFromRows(
    ["at", "flockId", "birdsSlaughtered", "avgLiveWeightKg", "avgCarcassWeightKg", "notes"],
    rows
  );
  appendAudit(req.authUser.id, req.authUser.role, "report.export", "report", "slaughter.csv", {
    flockId: flockId || null,
    startAt: req.query.start_at ?? null,
    endAt: req.query.end_at ?? null,
  });
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="slaughter${flockId ? `-${flockId}` : ""}.csv"`);
  res.send(csv);
});

function inventoryRowPayload(row) {
  const fid = row.flockId != null ? String(row.flockId) : null;
  return {
    ...row,
    flockLabel: fid ? (flocksById.get(fid)?.label ?? fid) : null,
  };
}

async function scopedInventoryRowsForRequest(req) {
  const scopedCompanyId = await userCompanyId(req);
  return filterInventoryForUser(inventoryTransactions, req.authUser, scopedCompanyId, usersById);
}

function resolveInventoryCompanyIdForWrite(flockId, actorUserId) {
  if (flockId) {
    const flock = flocksById.get(String(flockId));
    if (flock?.companyId) return String(flock.companyId);
  }
  const actor = usersById.get(String(actorUserId ?? ""));
  return String(actor?.companyId ?? DEFAULT_COMPANY_ID);
}

function computeInventoryBalances(flockId = null, sourceRows = inventoryTransactions) {
  const scoped = sourceRows.filter((r) => (flockId ? sameFlockId(r.flockId, flockId) : true));
  const byFlock = new Map();
  for (const row of scoped) {
    const fk = String(row.flockId ?? "");
    const prev = byFlock.get(fk) ?? 0;
    byFlock.set(fk, prev + Number(row.deltaKg || 0));
  }
  return [...byFlock.entries()].map(([id, balanceKg]) => ({
    flockId: id,
    flockLabel: flocksById.get(id)?.label ?? id,
    balanceKg: Number(balanceKg.toFixed(3)),
  }));
}

function computeInventoryStockSummary(feedTypeFilter = null, sourceRows = inventoryTransactions) {
  let rows = sourceRows;
  if (feedTypeFilter) rows = rows.filter((r) => r.feedType === feedTypeFilter);
  const byFeedType = new Map();
  for (const row of rows) {
    const ft = row.feedType ?? "unspecified";
    if (!byFeedType.has(ft)) {
      byFeedType.set(ft, { feedType: ft === "unspecified" ? null : ft, purchasedKg: 0, usedKg: 0, adjustmentsKg: 0 });
    }
    const bucket = byFeedType.get(ft);
    const delta = Number(row.deltaKg || 0);
    if (row.type === "procurement_receipt") bucket.purchasedKg += delta;
    else if (row.type === "feed_consumption") bucket.usedKg += Math.abs(delta);
    else if (row.type === "adjustment") bucket.adjustmentsKg += delta;
  }
  const summary = [...byFeedType.values()].map((b) => ({
    ...b,
    purchasedKg: Number(b.purchasedKg.toFixed(3)),
    usedKg: Number(b.usedKg.toFixed(3)),
    adjustmentsKg: Number(b.adjustmentsKg.toFixed(3)),
    balanceKg: Number((b.purchasedKg - b.usedKg + b.adjustmentsKg).toFixed(3)),
  }));
  summary.sort((a, b) => String(a.feedType ?? "").localeCompare(String(b.feedType ?? "")));
  return summary;
}

async function queryFeedStockSummaryFromDb(companyId, feedTypeFilter = null) {
  const params = [];
  let sql = `SELECT COALESCE(feed_type, 'unspecified') AS ft,
            SUM(CASE WHEN transaction_type = 'procurement_receipt' THEN COALESCE(delta_kg, 0) ELSE 0 END) AS purchased,
            SUM(CASE WHEN transaction_type = 'feed_consumption' THEN ABS(COALESCE(delta_kg, 0)) ELSE 0 END) AS used,
            SUM(CASE WHEN transaction_type = 'adjustment' THEN COALESCE(delta_kg, 0) ELSE 0 END) AS adjustments
       FROM farm_inventory_transactions
      WHERE 1=1`;
  if (companyId) {
    params.push(companyId);
    sql += ` AND company_id = $${params.length}::uuid`;
  }
  if (feedTypeFilter) {
    params.push(String(feedTypeFilter).trim());
    sql += ` AND feed_type = $${params.length}`;
  }
  sql += ` GROUP BY COALESCE(feed_type, 'unspecified')`;
  const r = await dbQuery(sql, params);
  return stockSummaryFromSqlAggregates(r.rows);
}

async function loadInventoryTransactionIntoMemory(txnId) {
  if (!hasDb() || !isPersistableUuid(String(txnId))) return;
  try {
    const r = await dbQuery(
      `SELECT id::text AS id,
              transaction_type AS type,
              flock_id::text AS "flockId",
              recorded_at AS "recordedAt",
              quantity_kg AS "quantityKg",
              delta_kg AS "deltaKg",
              unit_cost_rwf_per_kg AS "unitCostRwfPerKg",
              reason,
              reference,
              supplier_name AS "supplierName",
              actor_user_id::text AS "actorUserId",
              approved_by_user_id::text AS "approvedByUserId",
              approved_at AS "approvedAt",
              feed_type AS "feedType",
              feed_entry_id::text AS "feedEntryId",
              COALESCE(accounting_status, 'not_applicable') AS "accountingStatus",
              company_id::text AS "companyId"
         FROM farm_inventory_transactions
        WHERE id = $1::uuid`,
      [txnId]
    );
    const row = r.rows[0];
    if (!row) return;
    const mapped = mapInventoryRowFromDb(row);
    const idx = inventoryTransactions.findIndex((t) => String(t.id) === String(txnId));
    if (idx >= 0) inventoryTransactions[idx] = mapped;
    else inventoryTransactions.unshift(mapped);
  } catch (e) {
    console.error("[ERROR]", "[feed] loadInventoryTransactionIntoMemory:", e instanceof Error ? e.message : e);
  }
}

async function getAvailableFeedStockRows(companyId) {
  if (hasDb()) {
    try {
      return filterAvailableFeedStock(await queryFeedStockSummaryFromDb(companyId));
    } catch (e) {
      console.error("[ERROR]", "[feed] query stock summary:", e instanceof Error ? e.message : e);
    }
  }
  const scopedRows = companyId
    ? filterInventoryForUser(inventoryTransactions, { role: "manager", companyId }, companyId, usersById)
    : inventoryTransactions;
  return filterAvailableFeedStock(computeInventoryStockSummary(null, scopedRows));
}

/**
 * Idempotent stock deduction for an approved feed log entry.
 * @param {{ id: string, flockId?: string, feedKg?: number, feedType?: string | null }} entry
 * @param {string} actorUserId
 * @returns {Promise<string | null>} inventory transaction id when created or already linked
 */
async function deductFeedStockForEntry(entry, actorUserId) {
  if (!hasDb() || !entry?.id) return null;
  const entryId = String(entry.id);
  if (!isPersistableUuid(entryId) || !isPersistableUuid(actorUserId)) return null;
  const feedKg = Number(entry.feedKg ?? 0);
  if (feedKg <= 0) return null;

  const feedType = entry.feedType != null ? String(entry.feedType).trim() || null : null;
  const flockId =
    entry.flockId && isPersistableUuid(String(entry.flockId)) ? String(entry.flockId) : null;
  const companyId = resolveInventoryCompanyIdForWrite(flockId, actorUserId);

  try {
    const existing = await dbQuery(
      `SELECT id::text AS id FROM farm_inventory_transactions
        WHERE feed_entry_id = $1::uuid LIMIT 1`,
      [entryId]
    );
    if (existing.rows[0]?.id) {
      return String(existing.rows[0].id);
    }

    const ins = await dbQuery(
      `INSERT INTO farm_inventory_transactions (
         flock_id, transaction_type, recorded_at, quantity_kg, delta_kg,
         reason, reference, actor_user_id, approved_by_user_id, approved_at,
         feed_type, feed_entry_id, company_id
       )
       VALUES ($1::uuid, 'feed_consumption', now(), $2::numeric, $3::numeric,
               'approved_feed_log', $4, $5::uuid, $5::uuid, now(),
               $6, $7::uuid, $8::uuid)
       ON CONFLICT (feed_entry_id) WHERE feed_entry_id IS NOT NULL DO NOTHING
       RETURNING id::text AS id`,
      [flockId, feedKg, -feedKg, `feed_log:${entryId}`, actorUserId, feedType, entryId, companyId]
    );
    let txnId = ins.rows[0]?.id ? String(ins.rows[0].id) : null;
    if (!txnId) {
      const again = await dbQuery(
        `SELECT id::text AS id FROM farm_inventory_transactions
          WHERE feed_entry_id = $1::uuid LIMIT 1`,
        [entryId]
      );
      txnId = again.rows[0]?.id ? String(again.rows[0].id) : null;
    }
    if (txnId) {
      await loadInventoryTransactionIntoMemory(txnId);
      clevaSync("feed_inventory_transaction", txnId);
    }
    return txnId;
  } catch (e) {
    console.error("[ERROR]", "[feed] deductFeedStockForEntry:", e instanceof Error ? e.message : e);
    return null;
  }
}

app.get("/api/inventory/stock-summary", requireAuth, requireFarmAccess, requireAnyPageAccess(["farm_inventory", "farm_feed"]), async (req, res) => {
  if (hasDb()) {
    try {
      await syncInventoryTransactionsFromDb();
    } catch (e) {
      console.error("[ERROR]", "[db] GET /api/inventory/stock-summary sync:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Inventory stock summary unavailable. Please retry shortly." });
      return;
    }
  }
  const feedTypeFilter = String(req.query.feed_type ?? "").trim() || null;
  const scopedRows = await scopedInventoryRowsForRequest(req);
  res.json({ summary: computeInventoryStockSummary(feedTypeFilter, scopedRows) });
});

app.get("/api/inventory/ledger", requireAuth, requireFarmAccess, requirePageAccess("farm_inventory"), async (req, res) => {
  if (hasDb()) {
    try {
      await syncInventoryTransactionsFromDb();
    } catch (e) {
      console.error("[ERROR]", "[db] GET /api/inventory/ledger sync:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Inventory ledger unavailable. Please retry shortly." });
      return;
    }
  }
  const flockId = String(req.query.flock_id ?? "").trim();
  const feedType = String(req.query.feed_type ?? "").trim();
  const type = String(req.query.type ?? "").trim();
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 50));
  const scopedCompanyId = await userCompanyId(req);

  let list = await scopedInventoryRowsForRequest(req);
  if (flockId) {
    if (!authIsSuperuser(req) && !memoryFlockIdVisible(flockId, flocksById, req.authUser, scopedCompanyId)) {
      res.status(404).json({ error: "Flock not found" });
      return;
    }
    list = list.filter((r) => sameFlockId(r.flockId, flockId));
  }
  if (feedType) list = list.filter((r) => r.feedType === feedType);
  if (type) list = list.filter((r) => r.type === type);

  list = [...list].sort((a, b) => (a.at < b.at ? 1 : -1));
  const total = list.length;
  const start = (page - 1) * pageSize;
  const rows = list.slice(start, start + pageSize).map(inventoryRowPayload);
  res.json({ rows, total, page, pageSize });
});

app.get("/api/inventory/balance", requireAuth, requireFarmAccess, async (req, res) => {
  if (hasDb()) {
    try {
      await syncInventoryTransactionsFromDb();
    } catch (e) {
      console.error("[ERROR]", "[db] GET /api/inventory/balance sync:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Inventory balances unavailable. Please retry shortly." });
      return;
    }
  }
  const flockId = String(req.query.flock_id ?? "").trim() || null;
  const scopedRows = await scopedInventoryRowsForRequest(req);
  res.json({ balances: computeInventoryBalances(flockId, scopedRows) });
});

app.get("/api/suppliers", requireAuth, requireFarmAccess, requireAnyPageAccess(["farm_flocks", "farm_inventory"]), async (req, res) => {
  try {
    const scopedCompanyId = await userCompanyId(req);
    const suppliers = await listSuppliers(scopedCompanyId);
    res.json({ suppliers: suppliers.map((s) => ({ id: s.id, name: s.name })) });
  } catch (e) {
    console.error("[ERROR]", "[db] GET /api/suppliers:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Supplier list unavailable. Please retry shortly." });
  }
});

app.post("/api/suppliers", requireAuth, requireFarmAccess, requireAnyPageAccess(["farm_flocks", "farm_inventory"]), async (req, res) => {
  if (!actionAllowed(req.authUser, "flock.create") && !canCreateProcurement(req.authUser)) {
    res.status(403).json({ error: "Not allowed to create suppliers." });
    return;
  }
  const name = String(req.body?.name ?? "").trim();
  if (!name) {
    res.status(400).json({ error: "name is required." });
    return;
  }
  try {
    const scopedCompanyId = await userCompanyId(req);
    const supplier = await upsertSupplierByName(name, scopedCompanyId);
    if (!supplier) {
      res.status(400).json({ error: "Invalid supplier name." });
      return;
    }
    res.status(201).json({ supplier: { id: supplier.id, name: supplier.name } });
  } catch (e) {
    console.error("[ERROR]", "[db] POST /api/suppliers:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Could not create supplier." });
  }
});

app.get("/api/barn-names", requireAuth, requireFarmAccess, requireAnyPageAccess(["farm_flocks", "farm_checkin", "farm_feed"]), async (_req, res) => {
  try {
    const barns = await listBarnNames();
    res.json({ barnNames: barns.map((b) => ({ id: b.id, name: b.name })) });
  } catch (e) {
    console.error("[ERROR]", "[db] GET /api/barn-names:", e instanceof Error ? e.message : e);
    if (!hasDb()) {
      res.json({ barnNames: [...barnNamesByNormalized.values()].map((b) => ({ id: b.id, name: b.name })).sort((a, b) => a.name.localeCompare(b.name)) });
      return;
    }
    res.status(503).json({ error: "Barn name list unavailable. Please retry shortly." });
  }
});

app.post("/api/barn-names", requireAuth, requireFarmAccess, requirePageAccess("farm_flocks"), requireAction("flock.create"), async (req, res) => {
  const name = String(req.body?.name ?? "").trim();
  if (!name) {
    res.status(400).json({ error: "name is required." });
    return;
  }
  try {
    const barn = await upsertBarnByName(name);
    if (!barn) {
      res.status(400).json({ error: "Invalid barn name." });
      return;
    }
    res.status(201).json({ barnName: { id: barn.id, name: barn.name } });
  } catch (e) {
    console.error("[ERROR]", "[db] POST /api/barn-names:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Could not create barn name." });
  }
});

app.get("/api/inventory/suppliers", requireAuth, requireFarmAccess, requirePageAccess("farm_inventory"), async (req, res) => {
  try {
    const scopedCompanyId = await userCompanyId(req);
    const suppliers = await listSuppliers(scopedCompanyId);
    res.json({ suppliers: suppliers.map((s) => s.name) });
  } catch (e) {
    console.error("[ERROR]", "[db] GET /api/inventory/suppliers:", e instanceof Error ? e.message : e);
    if (!hasDb()) {
      res.json({ suppliers: [...suppliersByNormalized.values()].map((s) => s.name).sort((a, b) => a.localeCompare(b)) });
      return;
    }
    res.status(503).json({ error: "Supplier list unavailable. Please retry shortly." });
  }
});

app.post("/api/inventory/procurement", requireAuth, requireFarmAccess, requirePageAccess("farm_inventory"), async (req, res) => {
  if (!canCreateProcurement(req.authUser)) {
    res.status(403).json({ error: "Only procurement, manager, or superuser can receive stock" });
    return;
  }
  const body = req.body ?? {};
  // flockId is now optional — farm-wide stock when omitted
  const flockId = String(body.flockId ?? "").trim() || null;
  const feedType = String(body.feedType ?? "").trim() || null;
  const quantityKg = Number(body.quantityKg);
  const unitCostRwfPerKg =
    body.unitCostRwfPerKg == null || body.unitCostRwfPerKg === "" ? null : Number(body.unitCostRwfPerKg);
  const reasonCode = String(body.reasonCode ?? "").trim() || "supplier_delivery";
  if (!systemConfig.validateAgainstCategory("inventory_procurement_reason", reasonCode, INVENTORY_REASON_CODES.procurement)) {
    res.status(400).json({ error: "Invalid reasonCode for procurement" });
    return;
  }
  const reason = String(body.reason ?? reasonCode).slice(0, 400);
  const reference = String(body.reference ?? "").slice(0, 200);
  const supplierId = String(body.supplierId ?? "").trim() || null;
  const supplierNameInput = String(body.supplierName ?? "").trim() || null;
  const scopedCompanyId = await userCompanyId(req);
  if (flockId) {
    if (!(await getFlockByIdForUser(flockId, req.authUser, res))) return;
  }
  if (!Number.isFinite(quantityKg) || quantityKg <= 0) {
    res.status(400).json({ error: "quantityKg must be > 0" });
    return;
  }
  if (unitCostRwfPerKg != null && (!Number.isFinite(unitCostRwfPerKg) || unitCostRwfPerKg < 0)) {
    res.status(400).json({ error: "unitCostRwfPerKg must be >= 0" });
    return;
  }
  const inventoryCompanyId = resolveInventoryCompanyIdForWrite(flockId, req.authUser.id);
  let supplier = null;
  try {
    supplier = await resolveSupplierForWrite(supplierId, supplierNameInput, scopedCompanyId);
  } catch (e) {
    console.error("[ERROR]", "[db] resolve supplier for procurement:", e instanceof Error ? e.message : e);
  }
  const supplierName = supplier?.name ?? supplierNameInput;

  let row = {
    id: `inv_${crypto.randomBytes(6).toString("hex")}`,
    type: "procurement_receipt",
    flockId,
    feedType,
    feedEntryId: null,
    at: new Date().toISOString(),
    quantityKg,
    deltaKg: quantityKg,
    unitCostRwfPerKg: unitCostRwfPerKg != null ? unitCostRwfPerKg : null,
    reason,
    reference,
    supplierName,
    actorUserId: req.authUser.id,
    approvedByUserId: null,
    approvedAt: null,
    companyId: inventoryCompanyId,
  };
  let procurementSavedToDb = false;
  const canPersistActor = isPersistableUuid(req.authUser.id);
  if (hasDb() && canPersistActor) {
    try {
      const ins = await dbQuery(
        `INSERT INTO farm_inventory_transactions (
           flock_id, transaction_type, recorded_at, quantity_kg, delta_kg,
           unit_cost_rwf_per_kg, reason, reference, supplier_name, actor_user_id, approved_by_user_id, approved_at,
           feed_type, feed_entry_id, company_id
         )
         VALUES ($1::uuid, $2, $3::timestamptz, $4::numeric, $5::numeric, $6::numeric, $7, $8, $9, $10::uuid, NULL, NULL, $11, NULL, $12::uuid)
         RETURNING id::text AS id,
                   transaction_type AS type,
                   flock_id::text AS "flockId",
                   recorded_at AS "recordedAt",
                   quantity_kg AS "quantityKg",
                   delta_kg AS "deltaKg",
                   unit_cost_rwf_per_kg AS "unitCostRwfPerKg",
                   reason,
                   reference,
                   supplier_name AS "supplierName",
                   actor_user_id::text AS "actorUserId",
                   approved_by_user_id::text AS "approvedByUserId",
                   approved_at AS "approvedAt",
                   feed_type AS "feedType",
                   feed_entry_id::text AS "feedEntryId",
                   company_id::text AS "companyId"`,
        [
          flockId,
          "procurement_receipt",
          row.at,
          quantityKg,
          quantityKg,
          unitCostRwfPerKg,
          reason,
          reference,
          supplierName,
          req.authUser.id,
          feedType,
          inventoryCompanyId,
        ]
      );
      row = mapInventoryRowFromDb(ins.rows[0]);
      procurementSavedToDb = true;
    } catch (e) {
      console.error("[ERROR]", "[db] POST /api/inventory/procurement:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not save procurement row." });
      return;
    }
  }
  if (procurementSavedToDb) {
    try {
      await syncInventoryTransactionsFromDb();
    } catch (syncErr) {
      console.error("[ERROR]", "[db] syncInventoryTransactionsFromDb after procurement:", syncErr instanceof Error ? syncErr.message : syncErr);
    }
  } else {
    inventoryTransactions.unshift(row);
  }
  appendAudit(req.authUser.id, req.authUser.role, "inventory.procurement.create", "inventory", row.id, {
    flockId,
    feedType,
    quantityKg,
  });

  if (hasDb() && procurementSavedToDb && row.id) {
    row.accountingStatus = "not_applicable";
    try {
      await dbQuery(
        `UPDATE farm_inventory_transactions
            SET accounting_status = 'not_applicable'
          WHERE id::text = $1`,
        [row.id]
      );
    } catch (e) {
      console.error("[ERROR]", "[accounting] set feed proc accounting_status:", e instanceof Error ? e.message : e);
    }
  }

  if (procurementSavedToDb && row?.id) clevaSync("feed_inventory_transaction", row.id);

  res.status(201).json({
    row: inventoryRowPayload(row),
    summary: computeInventoryStockSummary(null, await scopedInventoryRowsForRequest(req)),
  });
});

app.post("/api/inventory/feed-consumption", requireAuth, requireFarmAccess, requirePageAccess("farm_inventory"), async (req, res) => {
  if (!canCreateFeedConsumption(req.authUser)) {
    res.status(403).json({ error: "Only laborer, dispatcher, manager, or superuser can log feed usage" });
    return;
  }
  const body = req.body ?? {};
  const flockId = String(body.flockId ?? "").trim();
  const feedType = String(body.feedType ?? "").trim();
  const quantityKg = Number(body.quantityKg);
  const reasonCode = String(body.reasonCode ?? "").trim() || "round_feed";
  if (!systemConfig.validateAgainstCategory("inventory_consumption_reason", reasonCode, INVENTORY_REASON_CODES.consumption)) {
    res.status(400).json({ error: "Invalid reasonCode for feed consumption" });
    return;
  }
  if (!systemConfig.validateAgainstCategory("feed_type", feedType, systemConfig.getStaticFallbackCodes("feed_type"))) {
    res.status(400).json({ error: "Valid feedType is required" });
    return;
  }
  const reason = String(body.reason ?? reasonCode).slice(0, 400);
  if (!flockId) {
    res.status(400).json({ error: "Valid flockId is required" });
    return;
  }
  if (!(await getFlockByIdForUser(flockId, req.authUser, res))) return;
  if (!Number.isFinite(quantityKg) || quantityKg <= 0) {
    res.status(400).json({ error: "quantityKg must be > 0" });
    return;
  }
  const scopedCompanyId = await userCompanyId(req);
  const inventoryCompanyId = resolveInventoryCompanyIdForWrite(flockId, req.authUser.id);
  if (hasDb()) {
    try {
      await syncInventoryTransactionsFromDb();
    } catch (e) {
      console.error("[ERROR]", "[db] POST /api/inventory/feed-consumption sync:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Inventory balances unavailable. Please retry shortly." });
      return;
    }
    const stockCheck = assertFeedStockAvailable(feedType, quantityKg, await getAvailableFeedStockRows(scopedCompanyId));
    if (!stockCheck.ok) {
      res.status(400).json({ error: stockCheck.error });
      return;
    }
  } else {
    const scopedRows = filterInventoryForUser(inventoryTransactions, req.authUser, scopedCompanyId, usersById);
    const currentBalance = computeInventoryBalances(flockId, scopedRows)[0]?.balanceKg ?? 0;
    if (currentBalance - quantityKg < 0 && !canCreateInventoryAdjustment(req.authUser)) {
      res.status(400).json({ error: "Insufficient stock for this flock" });
      return;
    }
  }
  let row = {
    id: `inv_${crypto.randomBytes(6).toString("hex")}`,
    type: "feed_consumption",
    flockId,
    feedType,
    at: new Date().toISOString(),
    quantityKg,
    deltaKg: -quantityKg,
    unitCostRwfPerKg: null,
    reason,
    reference: "",
    actorUserId: req.authUser.id,
    approvedByUserId: null,
    approvedAt: null,
    companyId: inventoryCompanyId,
  };
  let feedConsumptionSavedToDb = false;
  if (hasDb() && isPersistableUuid(flockId) && isPersistableUuid(req.authUser.id)) {
    try {
      const ins = await dbQuery(
        `INSERT INTO farm_inventory_transactions (
           flock_id, transaction_type, recorded_at, quantity_kg, delta_kg,
           unit_cost_rwf_per_kg, reason, reference, actor_user_id, approved_by_user_id, approved_at,
           feed_type, company_id
         )
         VALUES ($1::uuid, $2, $3::timestamptz, $4::numeric, $5::numeric, NULL, $6, '', $7::uuid, NULL, NULL, $8, $9::uuid)
         RETURNING id::text AS id,
                   transaction_type AS type,
                   flock_id::text AS "flockId",
                   recorded_at AS "recordedAt",
                   quantity_kg AS "quantityKg",
                   delta_kg AS "deltaKg",
                   unit_cost_rwf_per_kg AS "unitCostRwfPerKg",
                   reason,
                   reference,
                   actor_user_id::text AS "actorUserId",
                   approved_by_user_id::text AS "approvedByUserId",
                   approved_at AS "approvedAt",
                   feed_type AS "feedType",
                   company_id::text AS "companyId"`,
        [
          flockId,
          "feed_consumption",
          row.at,
          quantityKg,
          -quantityKg,
          reason,
          req.authUser.id,
          feedType,
          inventoryCompanyId,
        ]
      );
      row = mapInventoryRowFromDb(ins.rows[0]);
      feedConsumptionSavedToDb = true;
    } catch (e) {
      console.error("[ERROR]", "[db] POST /api/inventory/feed-consumption:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not save feed consumption row." });
      return;
    }
  }
  if (feedConsumptionSavedToDb) {
    try {
      await syncInventoryTransactionsFromDb();
    } catch (syncErr) {
      console.error("[ERROR]", "[db] syncInventoryTransactionsFromDb after feed consumption:", syncErr instanceof Error ? syncErr.message : syncErr);
    }
  } else {
    inventoryTransactions.unshift(row);
  }
  appendAudit(req.authUser.id, req.authUser.role, "inventory.feed.create", "inventory", row.id, {
    flockId,
    feedType,
    quantityKg,
  });
  if (feedConsumptionSavedToDb && row?.id) clevaSync("feed_inventory_transaction", row.id);
  res.status(201).json({
    row: inventoryRowPayload(row),
    balances: computeInventoryBalances(flockId, await scopedInventoryRowsForRequest(req)),
  });
});

app.post("/api/inventory/adjustments", requireAuth, requireFarmAccess, requirePageAccess("farm_inventory"), async (req, res) => {
  if (!canCreateInventoryAdjustment(req.authUser)) {
    res.status(403).json({ error: "Only manager or superuser can adjust stock" });
    return;
  }
  const body = req.body ?? {};
  // flockId is now optional — farm-wide adjustment when omitted
  const flockId = String(body.flockId ?? "").trim() || null;
  const feedType = String(body.feedType ?? "").trim() || null;
  const deltaKg = Number(body.deltaKg);
  const reasonCode = String(body.reasonCode ?? "").trim() || "stock_count_correction";
  if (!systemConfig.validateAgainstCategory("inventory_adjust_reason", reasonCode, INVENTORY_REASON_CODES.adjustment)) {
    res.status(400).json({ error: "Invalid reasonCode for adjustment" });
    return;
  }
  const reason = String(body.reason ?? reasonCode).slice(0, 400);
  if (flockId) {
    if (!(await getFlockByIdForUser(flockId, req.authUser, res))) return;
  }
  if (!Number.isFinite(deltaKg) || deltaKg === 0) {
    res.status(400).json({ error: "deltaKg must be a non-zero number" });
    return;
  }
  const inventoryCompanyId = resolveInventoryCompanyIdForWrite(flockId, req.authUser.id);
  let row = {
    id: `inv_${crypto.randomBytes(6).toString("hex")}`,
    type: "adjustment",
    flockId,
    feedType,
    feedEntryId: null,
    at: new Date().toISOString(),
    quantityKg: Math.abs(deltaKg),
    deltaKg,
    unitCostRwfPerKg: null,
    reason,
    reference: "",
    actorUserId: req.authUser.id,
    approvedByUserId: req.authUser.id,
    approvedAt: new Date().toISOString(),
    companyId: inventoryCompanyId,
  };
  let adjustmentSavedToDb = false;
  if (hasDb() && isPersistableUuid(req.authUser.id)) {
    try {
      const ins = await dbQuery(
        `INSERT INTO farm_inventory_transactions (
           flock_id, transaction_type, recorded_at, quantity_kg, delta_kg,
           unit_cost_rwf_per_kg, reason, reference, actor_user_id, approved_by_user_id, approved_at,
           feed_type, feed_entry_id, company_id
         )
         VALUES ($1::uuid, $2, $3::timestamptz, $4::numeric, $5::numeric, NULL, $6, '', $7::uuid, $8::uuid, $9::timestamptz, $10, NULL, $11::uuid)
         RETURNING id::text AS id,
                   transaction_type AS type,
                   flock_id::text AS "flockId",
                   recorded_at AS "recordedAt",
                   quantity_kg AS "quantityKg",
                   delta_kg AS "deltaKg",
                   unit_cost_rwf_per_kg AS "unitCostRwfPerKg",
                   reason,
                   reference,
                   actor_user_id::text AS "actorUserId",
                   approved_by_user_id::text AS "approvedByUserId",
                   approved_at AS "approvedAt",
                   feed_type AS "feedType",
                   feed_entry_id::text AS "feedEntryId",
                   company_id::text AS "companyId"`,
        [
          flockId,
          "adjustment",
          row.at,
          Math.abs(deltaKg),
          deltaKg,
          reason,
          req.authUser.id,
          req.authUser.id,
          row.approvedAt,
          feedType,
          inventoryCompanyId,
        ]
      );
      row = mapInventoryRowFromDb(ins.rows[0]);
      adjustmentSavedToDb = true;
    } catch (e) {
      console.error("[ERROR]", "[db] POST /api/inventory/adjustments:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not save inventory adjustment." });
      return;
    }
  }
  if (adjustmentSavedToDb) {
    try {
      await syncInventoryTransactionsFromDb();
    } catch (syncErr) {
      console.error("[ERROR]", "[db] syncInventoryTransactionsFromDb after adjustment:", syncErr instanceof Error ? syncErr.message : syncErr);
    }
  } else {
    inventoryTransactions.unshift(row);
  }
  appendAudit(req.authUser.id, req.authUser.role, "inventory.adjustment.create", "inventory", row.id, {
    flockId,
    feedType,
    deltaKg,
  });
  if (adjustmentSavedToDb && row?.id) clevaSync("feed_inventory_transaction", row.id);
  res.status(201).json({
    row: inventoryRowPayload(row),
    summary: computeInventoryStockSummary(null, await scopedInventoryRowsForRequest(req)),
  });
});

app.patch("/api/inventory/:id", requireAuth, requireFarmAccess, requirePageAccess("farm_inventory"), async (req, res) => {
  if (hasDb()) {
    try {
      await syncInventoryTransactionsFromDb();
    } catch (e) {
      console.error("[ERROR]", "[db] PATCH /api/inventory/:id sync:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Inventory ledger unavailable. Please retry shortly." });
      return;
    }
  }
  const scopedRows = await scopedInventoryRowsForRequest(req);
  const row = scopedRows.find((r) => r.id === req.params.id);
  if (!row) {
    res.status(404).json({ error: "Inventory row not found" });
    return;
  }
  if (!canEditInventoryRow(req.authUser, row)) {
    res.status(403).json({ error: "You do not have permission to edit this record" });
    return;
  }
  const body = req.body ?? {};
  const nextReason = body.reason !== undefined ? String(body.reason).slice(0, 400) : row.reason;
  const nextReference =
    row.type === "procurement_receipt" && body.reference !== undefined
      ? String(body.reference).slice(0, 200)
      : row.reference;

  if (hasDb() && isPersistableUuid(String(row.id))) {
    try {
      const upd = await dbQuery(
        `UPDATE farm_inventory_transactions
            SET reason = $2,
                reference = $3,
                updated_at = now()
          WHERE id = $1::uuid
          RETURNING id::text AS id,
                    transaction_type AS type,
                    flock_id::text AS "flockId",
                    recorded_at AS "recordedAt",
                    quantity_kg AS "quantityKg",
                    delta_kg AS "deltaKg",
                    unit_cost_rwf_per_kg AS "unitCostRwfPerKg",
                    reason,
                    reference,
                    actor_user_id::text AS "actorUserId",
                    approved_by_user_id::text AS "approvedByUserId",
                    approved_at AS "approvedAt"`,
        [row.id, nextReason, nextReference]
      );
      if ((upd.rowCount ?? 0) === 0) {
        res.status(404).json({ error: "Inventory row not found" });
        return;
      }
      Object.assign(row, mapInventoryRowFromDb(upd.rows[0]));
    } catch (e) {
      console.error("[ERROR]", "[db] PATCH /api/inventory/:id:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not update inventory row." });
      return;
    }
  } else {
    row.reason = nextReason;
    row.reference = nextReference;
  }
  appendAudit(req.authUser.id, req.authUser.role, "inventory.row.update", "inventory", row.id, {});
  if (hasDb() && isPersistableUuid(String(row.id))) {
    clevaSync("feed_inventory_transaction", String(row.id));
  }
  res.json({ row: inventoryRowPayload(row), balances: computeInventoryBalances(row.flockId) });
});

/** @type {Array<Record<string, unknown>>} */
const dailyLogs = [];

/** @type {Array<Record<string, unknown>>} */
const vetLogs = [];

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    service: "clevafarm-api",
    storedLogs: dailyLogs.length,
    users: usersById.size,
    // The Cleva installer reads this: without it, it restarts Farm after every signup.
    findsNewLogins: true,
  });
});

function computeValidation(payload) {
  const initial =
    systemConfig.getAppSettingNumber(
      "demo_initial_count",
      Number(process.env.DEMO_INITIAL_COUNT) || 1000,
    );
  const mortality = Number(payload.mortality) || 0;
  const pct = initial > 0 ? (mortality / initial) * 100 : 0;
  const warnings = [];
  if (pct >= 0.5) warnings.push(`Mortality is ${pct.toFixed(2)}% of initial flock (≥ 0.5%).`);
  if (pct >= 2) warnings.push("Very high single-day mortality — would require vet manager approval in production.");
  return { warnings, mortalityPct: pct };
}

app.post("/api/daily-logs/validate", requireAuth, requireFarmAccess, requirePageAccess("farm_daily_log"), requireAction("mortality.record"), (req, res) => {
  // PROD-FIX: prevents malformed data and injection
  const parsed = dailyLogSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid daily log payload" });
    return;
  }
  const payload = { ...(req.body ?? {}), ...parsed.data };
  const { warnings } = computeValidation(payload);
  res.json({ warnings });
});

app.post("/api/daily-logs", requireAuth, requireFarmAccess, requirePageAccess("farm_daily_log"), requireAction("mortality.record"), async (req, res) => {
  // PROD-FIX: prevents malformed data and injection
  const parsed = dailyLogSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid daily log payload" });
    return;
  }
  const payload = { ...(req.body ?? {}), ...parsed.data };
  if (!payload.flockId || !payload.logDate) {
    res.status(400).json({ error: "flockId and logDate are required" });
    return;
  }
  if (!(await getFlockByIdForUser(String(payload.flockId), req.authUser, res))) return;
  const validation = computeValidation(payload);
  const mortalityPct = Number(validation.mortalityPct) || 0;
  const flaggedHighMortality = mortalityPct >= 0.5;
  const validationStatus = mortalityPct >= 2 ? "vet_approval_required" : "draft";
  const mortalityN = Math.max(0, Number(payload.mortality) || 0);
  const feedIntakeKg = Number.isFinite(Number(payload.feedIntakeKg)) ? Math.max(0, Number(payload.feedIntakeKg)) : 0;
  const waterLiters = Number.isFinite(Number(payload.waterLiters)) ? Math.max(0, Number(payload.waterLiters)) : 0;
  const tempMinC =
    payload.tempMinC != null && payload.tempMinC !== "" ? Number(payload.tempMinC) : null;
  const tempMaxC =
    payload.tempMaxC != null && payload.tempMaxC !== "" ? Number(payload.tempMaxC) : null;
  const avgWeightSampleKg =
    payload.avgWeightSampleKg != null && payload.avgWeightSampleKg !== ""
      ? Number(payload.avgWeightSampleKg)
      : null;
  const notesRaw = String(payload.notes ?? "").slice(0, 4000);
  const notesDb = notesRaw.trim() ? notesRaw : null;
  const logDateStr = String(payload.logDate).slice(0, 10);
  let dlId = `dl_${crypto.randomBytes(6).toString("hex")}`;
  const receivedAt = new Date().toISOString();
  let dailySavedToDb = false;

  if (hasDb() && isPersistableUuid(String(payload.flockId)) && isPersistableUuid(req.authUser.id)) {
    try {
      const ins = await dbQuery(
        `INSERT INTO poultry_daily_logs (
           flock_id, laborer_id, log_date, mortality, feed_intake_kg, water_liters,
           temp_min_c, temp_max_c, avg_weight_sample_kg, notes,
           validation_status, mortality_pct_of_initial, flagged_high_mortality,
           submitted_at
         )
         VALUES (
           $1::uuid, $2::uuid, $3::date, $4, $5::numeric, $6::numeric,
           $7::numeric, $8::numeric, $9::numeric, $10,
           $11::poultry_daily_log_validation_status, $12::numeric, $13, $14::timestamptz
         )
         RETURNING id::text AS id`,
        [
          payload.flockId,
          req.authUser.id,
          logDateStr,
          mortalityN,
          feedIntakeKg,
          waterLiters,
          tempMinC != null && Number.isFinite(tempMinC) ? tempMinC : null,
          tempMaxC != null && Number.isFinite(tempMaxC) ? tempMaxC : null,
          avgWeightSampleKg != null && Number.isFinite(avgWeightSampleKg) ? avgWeightSampleKg : null,
          notesDb,
          validationStatus,
          mortalityPct,
          flaggedHighMortality,
          receivedAt,
        ]
      );
      const rid = ins.rows[0]?.id;
      if (!rid) {
        throw new Error("poultry_daily_logs INSERT returned no id");
      }
      dlId = String(rid);
      dailySavedToDb = true;
      clevaSync("daily_farm_log", dlId);
    } catch (e) {
      console.error("[ERROR]", "[db] POST daily-logs:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not save daily log." });
      return;
    }
  }

  let record = {
    id: dlId,
    ...payload,
    receivedAt,
    validation,
    enteredByUserId: req.authUser.id,
  };
  let indexForClient = 0;
  if (dailySavedToDb) {
    try {
      await syncDailyLogsFromDb();
    } catch (syncErr) {
      console.error("[ERROR]", "[db] syncDailyLogsFromDb after daily log:", syncErr instanceof Error ? syncErr.message : syncErr);
    }
    const synced = dailyLogs.find((d) => String(d.id) === String(dlId));
    if (synced) {
      record = { ...synced, validation };
    }
    const idx = dailyLogs.findIndex((d) => String(d.id) === String(dlId));
    indexForClient = idx >= 0 ? idx + 1 : dailyLogs.length;
  } else {
    dailyLogs.push(record);
    indexForClient = dailyLogs.length;
  }
  appendAudit(req.authUser.id, req.authUser.role, "farm.daily_log.create", "flock", String(payload.flockId), {
    logDate: payload.logDate,
  });
  res.json({ ok: true, record: { ...record, index: indexForClient }, payrollImpact: null });
});

app.get(
  "/api/business-model/paygo-defaults",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (_req, res) => {
    const ctl = defaultPaygoCtl();
    res.json({
      ctl,
      inputs: ctlToInputs(ctl),
      engineDefaults: defaultPaygoInputs(),
    });
  },
);

app.get(
  "/api/business-model/broiler-defaults",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (_req, res) => {
    res.json({ inputs: defaultBroilerInputs() });
  },
);

app.post(
  "/api/business-model/paygo-projection",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      let inp;
      let ctlOut = null;
      if (body.ctl && typeof body.ctl === "object") {
        ctlOut = mergePaygoCtl(body.ctl);
        inp = ctlToInputs(ctlOut);
      } else {
        inp = mergePaygoInputs(body.inputs);
      }
      const series = runProjection(inp);
      const summary = summarizeProjection(series, inp);
      const milestones = profitMilestones(series);
      const scenarios = leverScenarioRows(inp);
      const capCtl = ctlOut ?? body.ctl ?? {};
      const { investor_pct, creditor_pct } = capitalSplitFromCtl(capCtl);
      const capitalStack = capitalStackForReport(summary.peak_debt ?? 0, investor_pct, creditor_pct);
      const modelKpis = extractModelKpis(series, inp);
      res.json({
        ok: true,
        ctl: ctlOut,
        inputs: inp,
        series,
        summary,
        milestones,
        scenarios,
        capitalStack,
        modelKpis,
      });
    } catch (e) {
      console.error("[ERROR]", "[api] paygo-projection:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Projection failed" });
    }
  },
);

app.post(
  "/api/business-model/paygo-heatmaps",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const inp = body.ctl && typeof body.ctl === "object" ? ctlToInputs(mergePaygoCtl(body.ctl)) : mergePaygoInputs(body.inputs);
      const heatmaps = buildPaygoHeatmaps(inp);
      res.json({ ok: true, inputs: inp, heatmaps });
    } catch (e) {
      console.error("[ERROR]", "[api] paygo-heatmaps:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Heatmaps failed" });
    }
  },
);

app.post(
  "/api/business-model/paygo-compare",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const ctlA = mergePaygoCtl(body.ctlA ?? body.ctl);
      let ctlB = body.ctlB && typeof body.ctlB === "object" ? mergePaygoCtl(body.ctlB) : null;
      const inpA = ctlToInputs(ctlA);
      let inpB;
      if (ctlB) {
        inpB = ctlToInputs(ctlB);
      } else {
        inpB = replacePaygoInputs(inpA, { def_rate: Math.min(0.2, inpA.def_rate + 0.02) });
        ctlB = { ...ctlA, def_rate_pct: inpB.def_rate * 100 };
      }
      const seriesA = runProjection(inpA);
      const seriesB = runProjection(inpB);
      const summaryA = summarizeProjection(seriesA, inpA);
      const summaryB = summarizeProjection(seriesB, inpB);
      const milestonesA = profitMilestones(seriesA);
      const milestonesB = profitMilestones(seriesB);
      const deltaNi = summaryB.cum_ni - summaryA.cum_ni;
      const assumptionLabels = {
        proj_months: "Horizon (months)",
        volume_mode: "Volume path",
        def_rate_pct: "Default rate %",
        debt_rate_pct: "Cost of debt %",
        device_tier_label: "Device tier",
        custom_dev_cost_rwf: "Device cost (RWF)",
        customer_payback_multiple: "Full contract (× device price)",
        dep_pct: "Down payment %",
        disc3_pct: "3-mo discount %",
        disc6_pct: "6-mo discount %",
        disc12_pct: "12-mo discount %",
        mix_p3: "Mix 3-mo %",
        mix_p6: "Mix 6-mo %",
        mix_p12: "Mix 12-mo %",
        fixed_opex_per_device: "Fixed cost / device (RWF)",
        platform_cac_per_unit: "CAC / unit (RWF)",
        recovery_pct: "Recovery %",
        ltv_pct: "LTV %",
        grace_mos: "Grace (months)",
        amort_mos: "Amortization (months)",
        investor_capital_pct: "Investor (equity) target %",
        creditor_capital_pct: "Creditor (debt) target %",
      };
      const diffKeys = [...BUILD_KEYS, "investor_capital_pct", "creditor_capital_pct"];
      const diffRows = [];
      for (const k of diffKeys) {
        if (k === "custom_monthly") continue;
        const va = ctlA[k];
        const vb = ctlB[k];
        if (va !== vb) {
          diffRows.push({ assumption: assumptionLabels[k] ?? k, A: va, B: vb });
        }
      }
      res.json({
        ok: true,
        ctlA,
        ctlB,
        inputsA: inpA,
        inputsB: inpB,
        seriesA,
        seriesB,
        summaryA,
        summaryB,
        milestonesA,
        milestonesB,
        deltaCumulativeNetIncome: deltaNi,
        assumptionDiffs: diffRows,
      });
    } catch (e) {
      console.error("[ERROR]", "[api] paygo-compare:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Compare failed" });
    }
  },
);

app.post(
  "/api/business-model/budget-variance",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const inp = body.ctl && typeof body.ctl === "object" ? ctlToInputs(mergePaygoCtl(body.ctl)) : mergePaygoInputs(body.inputs);
      const series = runProjection(inp);
      let targets = Array.isArray(body.targets) ? body.targets : [];
      let actuals = Array.isArray(body.actuals) ? body.actuals : [];
      if (body.useStoredBudget) {
        const uid = req.authUser.id;
        targets = budgetDb.listTargetsLong(uid).map((r) => ({ month: r.month, kpi_key: r.kpi_key, value: r.value }));
        actuals = budgetDb.listActualsLong(uid).map((r) => ({ month: r.month, kpi_key: r.kpi_key, value: r.value }));
      }
      const variance = buildVarianceFrame(series, inp, targets, actuals);
      res.json({ ok: true, inputs: inp, variance });
    } catch (e) {
      console.error("[ERROR]", "[api] budget-variance:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Budget variance failed" });
    }
  },
);

app.get(
  "/api/business-model/budget/actuals",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const rows = budgetDb.listActualsLong(req.authUser.id);
      res.json({ ok: true, rows });
    } catch (e) {
      console.error("[ERROR]", "[api] budget actuals:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Could not load actuals" });
    }
  },
);

app.get(
  "/api/business-model/budget/targets",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const rows = budgetDb.listTargetsLong(req.authUser.id);
      res.json({ ok: true, rows });
    } catch (e) {
      console.error("[ERROR]", "[api] budget targets:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Could not load targets" });
    }
  },
);

app.post(
  "/api/business-model/budget/actual",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const month = Math.floor(Number(body.month));
      const kpi_key = String(body.kpi_key ?? "");
      const value = Number(body.value);
      const source = String(body.source ?? "manual");
      if (!Number.isFinite(month) || !Number.isFinite(value) || !kpi_key) {
        res.status(400).json({ error: "month, kpi_key, value required" });
        return;
      }
      budgetDb.upsertActual(req.authUser.id, month, kpi_key, value, source);
      res.json({ ok: true });
    } catch (e) {
      console.error("[ERROR]", "[api] budget actual upsert:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Upsert failed" });
    }
  },
);

app.post(
  "/api/business-model/budget/target",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const month = Math.floor(Number(body.month));
      const kpi_key = String(body.kpi_key ?? "");
      const value = Number(body.value);
      if (!Number.isFinite(month) || !Number.isFinite(value) || !kpi_key) {
        res.status(400).json({ error: "month, kpi_key, value required" });
        return;
      }
      budgetDb.upsertTarget(req.authUser.id, month, kpi_key, value);
      res.json({ ok: true });
    } catch (e) {
      console.error("[ERROR]", "[api] budget target upsert:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Upsert failed" });
    }
  },
);

app.post(
  "/api/business-model/budget/sync-targets-from-model",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const inp = body.ctl && typeof body.ctl === "object" ? ctlToInputs(mergePaygoCtl(body.ctl)) : mergePaygoInputs(body.inputs);
      const series = runProjection(inp);
      const long = extractModelKpis(series, inp);
      const n = budgetDb.replaceTargetsFromModelKpis(req.authUser.id, long);
      res.json({ ok: true, inputs: inp, rowsWritten: n });
    } catch (e) {
      console.error("[ERROR]", "[api] budget sync targets:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Sync failed" });
    }
  },
);

app.post(
  "/api/business-model/budget/import-actuals-csv",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const csv = String(body.csv ?? "");
      if (!csv.trim()) {
        res.status(400).json({ error: "csv text required" });
        return;
      }
      const rows = parseActualsCsv(csv);
      const n = budgetDb.bulkUpsertActuals(req.authUser.id, rows, "csv_import");
      res.json({ ok: true, imported: n });
    } catch (e) {
      console.error("[ERROR]", "[api] budget csv import:", e instanceof Error ? e.message : e);
      res.status(400).json({ error: e instanceof Error ? e.message : "Import failed" });
    }
  },
);

app.get(
  "/api/business-model/suggested-actuals",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (_req, res) => {
    const { source, rows, hint } = loadSuggestedActuals();
    res.json({ ok: true, source, rows, hint });
  },
);

app.post(
  "/api/business-model/budget/append-suggested-actuals",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (_req, res) => {
    try {
      const { rows } = loadSuggestedActuals();
      if (!rows.length) {
        res.json({ ok: true, appended: 0, message: "No suggested rows from environment." });
        return;
      }
      const n = budgetDb.bulkUpsertActuals(req.authUser.id, rows, "cleva_feed");
      res.json({ ok: true, appended: n });
    } catch (e) {
      console.error("[ERROR]", "[api] append suggested:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Append failed" });
    }
  },
);

app.post(
  "/api/business-model/investor-pdf",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  async (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const ctl = mergePaygoCtl(body.ctl ?? {});
      const inp = ctlToInputs(ctl);
      const series = runProjection(inp);
      const summary = summarizeProjection(series, inp);
      const milestones = profitMilestones(series);
      const stakeholderType = String(body.stakeholderType ?? "investor").toLowerCase() === "lender" ? "lender" : "investor";
      const scenarios = leverScenarioRows(inp);
      const buf = await buildInvestorPdfBuffer({
        series,
        summary,
        milestones,
        scenarios,
        ctl,
        stakeholderType,
        companyName: String(body.companyName ?? "ClevaCredit"),
        productName: String(body.productName ?? "PAYGO Credit"),
      });
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", 'attachment; filename="cleva-paygo-memorandum.pdf"');
      res.send(buf);
    } catch (e) {
      console.error("[ERROR]", "[api] investor-pdf:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "PDF generation failed" });
    }
  },
);

app.post(
  "/api/business-model/broiler-pdf",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  async (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const inp = mergeBroilerInputs(body.inputs);
      const summary = broilerSummary(inp);
      const trajectory = dailyTrajectory(inp);
      const insights = insightMessagesBroiler(inp, trajectory);
      const cycleId = String(body.cycleId ?? "default");
      const comp = broilerOpsDb.complianceScore(req.authUser.id, cycleId, inp.cycle_days);
      const health = broilerOpsDb.healthStatusFromVet(req.authUser.id, cycleId);
      const weeklyMortality = weeklyMortalityRates(trajectory);
      const buf = await buildBroilerPdfBuffer({
        summary,
        trajectory,
        insights,
        inputs: inp,
        weeklyMortality,
        farmName: String(body.farmName ?? "Broiler operation"),
        complianceScore: comp.score,
        healthStatus: health,
      });
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", 'attachment; filename="broiler-cycle-report.pdf"');
      res.send(buf);
    } catch (e) {
      console.error("[ERROR]", "[api] broiler-pdf:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "PDF generation failed" });
    }
  },
);

app.get(
  "/api/business-model/broiler-ops/checkins",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const cycleId = String(req.query.cycleId ?? "flock-1");
      const rows = broilerOpsDb.listCheckins(req.authUser.id, cycleId);
      res.json({ ok: true, rows });
    } catch (e) {
      console.error("[ERROR]", "[api] broiler-ops checkins:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Load failed" });
    }
  },
);

app.get(
  "/api/business-model/broiler-ops/mortality",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const cycleId = String(req.query.cycleId ?? "flock-1");
      const rows = broilerOpsDb.listMortality(req.authUser.id, cycleId);
      res.json({ ok: true, rows });
    } catch (e) {
      console.error("[ERROR]", "[api] broiler-ops mortality:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Load failed" });
    }
  },
);

app.get(
  "/api/business-model/broiler-ops/vet-reports",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const cycleId = String(req.query.cycleId ?? "flock-1");
      const rows = broilerOpsDb.listVetReports(req.authUser.id, cycleId);
      res.json({ ok: true, rows });
    } catch (e) {
      console.error("[ERROR]", "[api] broiler-ops vet:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Load failed" });
    }
  },
);

app.get(
  "/api/business-model/broiler-ops/compliance",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const cycleId = String(req.query.cycleId ?? "flock-1");
      const cycleDays = Math.floor(Number(req.query.cycleDays ?? 35));
      const out = broilerOpsDb.complianceScore(req.authUser.id, cycleId, cycleDays);
      const vet = broilerOpsDb.healthStatusFromVet(req.authUser.id, cycleId);
      res.json({ ok: true, ...out, vetStatus: vet });
    } catch (e) {
      console.error("[ERROR]", "[api] broiler-ops compliance:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Load failed" });
    }
  },
);

app.get(
  "/api/business-model/broiler-ops/snapshots",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const rows = broilerOpsDb.listSnapshots(req.authUser.id, 24);
      res.json({ ok: true, rows });
    } catch (e) {
      console.error("[ERROR]", "[api] broiler-ops snapshots:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Load failed" });
    }
  },
);

app.post(
  "/api/business-model/broiler-ops/checkin",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const cycleId = String(body.cycleId ?? "flock-1");
      const id = broilerOpsDb.addCheckin(req.authUser.id, cycleId, {
        feedOk: Boolean(body.feedOk ?? true),
        waterOk: Boolean(body.waterOk ?? true),
        photoOk: Boolean(body.photoOk),
        notes: String(body.notes ?? ""),
        onDate: body.onDate ? String(body.onDate) : null,
      });
      res.json({ ok: true, id: Number(id) });
    } catch (e) {
      console.error("[ERROR]", "[api] broiler-ops checkin:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Save failed" });
    }
  },
);

app.post(
  "/api/business-model/broiler-ops/mortality",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const cycleId = String(body.cycleId ?? "flock-1");
      const id = broilerOpsDb.addMortalityEvent(req.authUser.id, cycleId, Number(body.birdsLost ?? 0), String(body.notes ?? ""), body.onDate ? String(body.onDate) : null);
      res.json({ ok: true, id: Number(id) });
    } catch (e) {
      console.error("[ERROR]", "[api] broiler-ops mortality post:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Save failed" });
    }
  },
);

app.post(
  "/api/business-model/broiler-ops/vet-report",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const cycleId = String(body.cycleId ?? "flock-1");
      const id = broilerOpsDb.addVetReport(req.authUser.id, cycleId, String(body.summary ?? ""), String(body.status ?? "Moderate"), body.onDate ? String(body.onDate) : null);
      res.json({ ok: true, id: Number(id) });
    } catch (e) {
      console.error("[ERROR]", "[api] broiler-ops vet post:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Save failed" });
    }
  },
);

app.post(
  "/api/business-model/broiler-ops/snapshot",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const label = String(body.label ?? "Snapshot");
      const inputs = body.inputs && typeof body.inputs === "object" ? body.inputs : {};
      const id = broilerOpsDb.saveCycleSnapshot(req.authUser.id, label, JSON.stringify(inputs));
      res.json({ ok: true, id: Number(id) });
    } catch (e) {
      console.error("[ERROR]", "[api] broiler-ops snapshot:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Save failed" });
    }
  },
);

app.post(
  "/api/business-model/broiler-ops/seed-demo",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const cycleId = String(body.cycleId ?? "flock-1");
      const seeded = broilerOpsDb.seedDemoDataIfEmpty(req.authUser.id, cycleId);
      res.json({ ok: true, seeded });
    } catch (e) {
      console.error("[ERROR]", "[api] broiler-ops seed:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Seed failed" });
    }
  },
);

app.post(
  "/api/business-model/broiler",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const inp = mergeBroilerInputs(body.inputs);
      const summary = broilerSummary(inp);
      const trajectory = dailyTrajectory(inp);
      const insights = insightMessagesBroiler(inp, trajectory);
      const weeklyMortality = weeklyMortalityRates(trajectory);
      res.json({ ok: true, inputs: inp, summary, trajectory, insights, weeklyMortality });
    } catch (e) {
      console.error("[ERROR]", "[api] broiler:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Broiler model failed" });
    }
  },
);

// ─── LIVE DB ACTUALS ────────────────────────────────────────────────────────
app.get(
  "/api/business-model/live-actuals",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  async (req, res) => {
    if (!hasDb()) {
      res.json({ ok: true, rows: [], meta: { months_found: 0, pulled_at: new Date().toISOString(), note: "No database connected" } });
      return;
    }
    try {
      const refMonth = Math.max(1, Math.floor(Number(req.query.referenceMonth ?? 1)));
      const { rows, meta } = await extractLiveDbActuals(dbQuery, { referenceMonth: refMonth });
      res.json({ ok: true, rows, meta });
    } catch (e) {
      console.error("[ERROR]", "[api] live-actuals:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Failed to extract live actuals" });
    }
  }
);

// ─── CSV EXPORT ENDPOINTS ────────────────────────────────────────────────────
app.post(
  "/api/business-model/export-csv/projection",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const ctl = mergePaygoCtl(body.ctl ?? {});
      const inp = ctlToInputs(ctl);
      const series = runProjection(inp);
      const summary = summarizeProjection(series, inp);
      const milestones = profitMilestones(series);
      const runMeta = {
        timestamp: new Date().toISOString(),
        horizonMonths: ctl.proj_months,
        volumeMode: ctl.volume_mode,
        volMult: ctl.vol_mult,
        defRatePct: ctl.def_rate_pct,
        debtRatePct: ctl.debt_rate_pct,
        deviceTier: ctl.device_tier_label,
        deviceCostRwf: ctl.custom_dev_cost_rwf,
        investorPct: ctl.investor_capital_pct,
        creditorPct: ctl.creditor_capital_pct,
        hurdleAnnual: 15,
      };
      const csv = projectionToCsv(series, summary, milestones, runMeta);
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", 'attachment; filename="cleva-paygo-projection.csv"');
      res.send(csv);
    } catch (e) {
      console.error("[ERROR]", "[api] export-csv projection:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Export failed" });
    }
  }
);

app.post(
  "/api/business-model/export-csv/variance",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const inp = body.ctl && typeof body.ctl === "object" ? ctlToInputs(mergePaygoCtl(body.ctl)) : mergePaygoInputs(body.inputs);
      const series = runProjection(inp);
      const uid = req.authUser.id;
      const targets = budgetDb.listTargetsLong(uid).map((r) => ({ month: r.month, kpi_key: r.kpi_key, value: r.value }));
      const actuals = budgetDb.listActualsLong(uid).map((r) => ({ month: r.month, kpi_key: r.kpi_key, value: r.value }));
      const variance = buildVarianceFrame(series, inp, targets, actuals);
      const runMeta = { timestamp: new Date().toISOString() };
      const csv = varianceToCsv(variance, runMeta);
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", 'attachment; filename="cleva-budget-variance.csv"');
      res.send(csv);
    } catch (e) {
      console.error("[ERROR]", "[api] export-csv variance:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Export failed" });
    }
  }
);

app.post(
  "/api/business-model/export-csv/compare",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const ctlA = mergePaygoCtl(body.ctlA ?? body.ctl ?? {});
      const ctlB = body.ctlB && typeof body.ctlB === "object" ? mergePaygoCtl(body.ctlB) : { ...ctlA, def_rate_pct: Math.min(20, ctlA.def_rate_pct + 2) };
      const inpA = ctlToInputs(ctlA);
      const inpB = ctlToInputs(ctlB);
      const seriesA = runProjection(inpA);
      const seriesB = runProjection(inpB);
      const summaryA = summarizeProjection(seriesA, inpA);
      const summaryB = summarizeProjection(seriesB, inpB);
      const diffRows = [...BUILD_KEYS].filter(k => k !== "custom_monthly").reduce((acc, k) => {
        if (ctlA[k] !== ctlB[k]) acc.push({ assumption: k, A: ctlA[k], B: ctlB[k] });
        return acc;
      }, []);
      const compareResult = { seriesA, seriesB, summaryA, summaryB, assumptionDiffs: diffRows };
      const csv = compareToCsv(compareResult, { timestamp: new Date().toISOString() });
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", 'attachment; filename="cleva-scenario-compare.csv"');
      res.send(csv);
    } catch (e) {
      console.error("[ERROR]", "[api] export-csv compare:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Export failed" });
    }
  }
);

app.post(
  "/api/business-model/export-csv/heatmaps",
  requireAuth,
  requireClevaWorkspace,
  requirePageAccess("cleva_business_model"),
  (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const inp = body.ctl && typeof body.ctl === "object" ? ctlToInputs(mergePaygoCtl(body.ctl)) : mergePaygoInputs(body.inputs);
      const heatmaps = buildPaygoHeatmaps(inp);
      const csv = heatmapsToCsv(heatmaps, { timestamp: new Date().toISOString() });
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", 'attachment; filename="cleva-sensitivity-heatmaps.csv"');
      res.send(csv);
    } catch (e) {
      console.error("[ERROR]", "[api] export-csv heatmaps:", e instanceof Error ? e.message : e);
      res.status(500).json({ error: "Export failed" });
    }
  }
);

app.get("/api/server-time", requireAuth, (_req, res) => {
  const now = new Date();
  res.json({
    iso: now.toISOString(),
    kigali: now.toLocaleString("en-GB", { timeZone: "Africa/Kigali", dateStyle: "full", timeStyle: "medium" }),
  });
});

app.post("/api/log-schedule", requireAuth, requireFarmAccess, requirePageAccess("farm_schedule_settings"), requireLogScheduleEditor, async (req, res) => {
  const body = req.body ?? {};
  const flockId = String(body.flockId ?? "");
  const role = String(body.role ?? "laborer");
  const logType = String(body.logType ?? "check_in");
  const intervalHours = Number(body.intervalHours);
  const windowOpen = String(body.windowOpen ?? "06:00");
  const windowClose = String(body.windowClose ?? "18:00");
  if (!String(flockId).trim()) {
    res.status(400).json({ error: "Valid flockId required" });
    return;
  }
  const flockRef = await getFlockByIdForUser(flockId, req.authUser, res);
  if (!flockRef) return;
  if (!assertFlockNotArchivedForMutation(flockRef, res)) return;
  if (!Number.isFinite(intervalHours) || intervalHours <= 0) {
    res.status(400).json({ error: "intervalHours must be positive" });
    return;
  }
  if (!systemConfig.validateAgainstCategory("log_schedule_role", role, systemConfig.getStaticFallbackCodes("log_schedule_role"))) {
    res.status(400).json({ error: "Invalid role for log schedule" });
    return;
  }
  if (logType !== "check_in" && logType !== "vet_visit") {
    res.status(400).json({ error: "logType must be check_in or vet_visit" });
    return;
  }
  let id = `ls_${crypto.randomBytes(6).toString("hex")}`;
  const createdAtIso = new Date().toISOString();
  const row = {
    id,
    flockId,
    role,
    logType,
    intervalHours,
    windowOpen,
    windowClose,
    createdAt: createdAtIso,
  };
  if (hasDb() && isPersistableUuid(flockId)) {
    try {
      const ins = await dbQuery(
        `INSERT INTO log_schedule (flock_id, role, log_type, interval_hours, window_open, window_close)
         VALUES ($1::uuid, $2, $3, $4::numeric, $5::time, $6::time)
         RETURNING id::text AS id, created_at AS "createdAt"`,
        [flockId, role, logType, intervalHours, windowOpen, windowClose]
      );
      const r0 = ins.rows[0];
      if (r0?.id) {
        id = String(r0.id);
        row.id = id;
        const ca = r0.createdAt;
        if (ca) row.createdAt = ca instanceof Date ? ca.toISOString() : String(ca);
      }
    } catch (e) {
      console.error("[ERROR]", "[db] POST log-schedule:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not save log schedule." });
      return;
    }
  }
  logSchedules.push(row);
  appendAudit(req.authUser.id, req.authUser.role, "log_schedule.create", "flock", flockId, { scheduleId: id });
  clevaSync("farm_checkin_schedule", id);
  res.status(201).json({ schedule: row });
});

app.get("/api/log-schedule/:flockId", requireAuth, requireFarmAccess, requirePageAccess("farm_schedule_settings"), requireLogScheduleEditor, async (req, res) => {
  const flockId = req.params.flockId;
  if (!(await getFlockByIdForUser(flockId, req.authUser, res))) return;
  const list = logSchedules.filter((s) => sameFlockId(s.flockId, flockId));
  res.json({ schedules: list });
});

app.patch("/api/log-schedule/:id", requireAuth, requireFarmAccess, requirePageAccess("farm_schedule_settings"), requireLogScheduleEditor, async (req, res) => {
  const s = logSchedules.find((x) => x.id === req.params.id);
  if (!s) {
    res.status(404).json({ error: "Schedule not found" });
    return;
  }
  const flockForSched = await getFlockByIdForUser(s.flockId, req.authUser, res);
  if (!flockForSched) return;
  if (!assertFlockNotArchivedForMutation(flockForSched, res)) return;
  const body = req.body ?? {};
  if (body.intervalHours != null) {
    const n = Number(body.intervalHours);
    if (Number.isFinite(n) && n > 0) s.intervalHours = n;
  }
  if (body.windowOpen != null) s.windowOpen = String(body.windowOpen);
  if (body.windowClose != null) s.windowClose = String(body.windowClose);
  if (body.role != null) {
    const nextRole = String(body.role);
    if (!systemConfig.validateAgainstCategory("log_schedule_role", nextRole, systemConfig.getStaticFallbackCodes("log_schedule_role"))) {
      res.status(400).json({ error: "Invalid role for log schedule" });
      return;
    }
    s.role = nextRole;
  }
  if (body.logType != null) {
    const nextType = String(body.logType);
    if (nextType !== "check_in" && nextType !== "vet_visit") {
      res.status(400).json({ error: "logType must be check_in or vet_visit" });
      return;
    }
    s.logType = nextType;
  }
  if (hasDb() && isPersistableUuid(s.id)) {
    try {
      await dbQuery(
        `UPDATE log_schedule
            SET interval_hours = $2::numeric,
                window_open = $3::time,
                window_close = $4::time,
                role = $5,
                log_type = $6
          WHERE id = $1::uuid`,
        [s.id, s.intervalHours, s.windowOpen, s.windowClose, s.role, s.logType || "check_in"]
      );
    } catch (e) {
      console.error("[ERROR]", "[db] PATCH log-schedule:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not update log schedule." });
      return;
    }
  }
  appendAudit(req.authUser.id, req.authUser.role, "log_schedule.update", "flock", s.flockId, { scheduleId: s.id });
  clevaSync("farm_checkin_schedule", s.id);
  res.json({ schedule: s });
});

app.delete("/api/log-schedule/:id", requireAuth, requireFarmAccess, requirePageAccess("farm_schedule_settings"), requireLogScheduleEditor, async (req, res) => {
  const i = logSchedules.findIndex((x) => x.id === req.params.id);
  if (i < 0) {
    res.status(404).json({ error: "Schedule not found" });
    return;
  }
  const s0 = logSchedules[i];
  const flockForSched = await getFlockByIdForUser(s0.flockId, req.authUser, res);
  if (!flockForSched) return;
  if (!assertFlockNotArchivedForMutation(flockForSched, res)) return;
  const [removed] = logSchedules.splice(i, 1);
  if (hasDb() && isPersistableUuid(removed.id)) {
    try {
      await dbQuery(`DELETE FROM log_schedule WHERE id = $1::uuid`, [removed.id]);
    } catch (e) {
      console.error("[ERROR]", "[db] DELETE log-schedule:", e instanceof Error ? e.message : e);
      logSchedules.splice(i, 0, removed);
      res.status(503).json({ error: "Could not delete log schedule." });
      return;
    }
  }
  appendAudit(req.authUser.id, req.authUser.role, "log_schedule.delete", "flock", removed.flockId, {
    scheduleId: removed.id,
  });
  res.json({ ok: true });
});

app.post("/api/payroll-impact", requireAuth, requireFarmAccess, requirePageAccess("farm_payroll"), async (req, res) => {
  if (!canManageLogScheduleAndPayroll(req.authUser)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const body = req.body ?? {};
  const userId = String(body.user_id ?? "");
  const logType = String(body.log_type ?? "daily_log").trim() || "daily_log";
  const rwfDelta = Number(body.rwf_delta);
  const manualFlockId = body.flock_id != null && String(body.flock_id).trim() ? String(body.flock_id).trim() : null;
  if (!userId || !usersById.has(userId)) {
    res.status(400).json({ error: "user_id required" });
    return;
  }
  if (!authIsSuperuser(req)) {
    const scopedCompanyId = await userCompanyId(req);
    const targetUser = usersById.get(userId);
    if (!targetUser || String(targetUser.companyId) !== String(scopedCompanyId)) {
      res.status(404).json({ error: "user_id required" });
      return;
    }
    if (manualFlockId && !(await getFlockByIdForUser(manualFlockId, req.authUser, res))) return;
  }
  if (!Number.isFinite(rwfDelta)) {
    res.status(400).json({ error: "rwf_delta required" });
    return;
  }
  const periodStart = String(body.period_start ?? kigaliYmd(new Date()));
  const periodEnd = String(body.period_end ?? periodStart);
  const reason = String(body.reason ?? "Manual adjustment");
  const logId = String(body.log_id ?? `manual_${crypto.randomBytes(4).toString("hex")}`);
  const submittedAt = String(body.submitted_at ?? new Date().toISOString());
  let id = `pi_${crypto.randomBytes(6).toString("hex")}`;
  const createdAtIso = new Date().toISOString();
  const row = {
    id,
    userId,
    logId,
    logType,
    rwfDelta,
    reason,
    periodStart,
    periodEnd,
    approvedBy: null,
    approvedAt: null,
    createdAt: createdAtIso,
    submittedAt,
    onTime: null,
    flockId: manualFlockId && isPersistableUuid(manualFlockId) ? manualFlockId : null,
  };
  if (hasDb() && isPersistableUuid(userId)) {
    try {
      const fUuid = row.flockId;
      const ins = await dbQuery(
        `INSERT INTO payroll_impact (user_id, log_id, log_type, rwf_delta, reason, period_start, period_end, submitted_at, on_time, flock_id)
           VALUES ($1::uuid, $2, $3, $4::numeric, $5, $6::date, $7::date, $8::timestamptz, NULL, $9::uuid)
         RETURNING id::text AS id, created_at AS "createdAt"`,
        [userId, logId, logType, rwfDelta, reason, periodStart, periodEnd, submittedAt, fUuid]
      );
      const r0 = ins.rows[0];
      if (r0?.id) {
        row.id = String(r0.id);
        const ca = r0.createdAt;
        if (ca) row.createdAt = ca instanceof Date ? ca.toISOString() : String(ca);
      }
    } catch (e) {
      console.error("[ERROR]", "[db] payroll manual INSERT:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not save payroll impact." });
      return;
    }
  }
  payrollImpacts.unshift(row);
  appendAudit(req.authUser.id, req.authUser.role, "payroll.impact.manual", "payroll_impact", row.id, {
    userId,
    rwfDelta,
  });
  clevaSync("farm_payroll_impact", row.id);
  res.status(201).json({ entry: row });
});

app.get(
  "/api/payroll-impact",
  requireAuth,
  requireFarmAccess,
  requireAnyPageAccess(["farm_payroll", "laborer_earnings"]),
  async (req, res) => {
  const isField = isFieldPayrollViewer(req.authUser);
  const isPayrollManager = canManageLogScheduleAndPayroll(req.authUser);
  if (!isField && !isPayrollManager) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const userIdQ = String(req.query.user_id ?? "").trim();
  const periodStart = String(req.query.period_start ?? "").trim();
  const periodEnd = String(req.query.period_end ?? "").trim();
  const approvedQ = req.query.approved;
  if (isField && userIdQ && userIdQ !== req.authUser.id) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const shouldUseDbQuery = hasDb() && (isPayrollManager || isPersistableUuid(req.authUser.id));
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  if (shouldUseDbQuery) {
    try {
      const where = [];
      const params = [];
      if (isField) {
        params.push(req.authUser.id);
        where.push(`p.user_id::text = $${params.length}`);
      } else if (userIdQ) {
        params.push(userIdQ);
        where.push(`p.user_id::text = $${params.length}`);
      }
      if (isPayrollManager && !isSuper) {
        params.push(scopedCompanyId);
        where.push(`u.company_id = $${params.length}::uuid`);
      }
      if (periodStart) {
        params.push(periodStart);
        where.push(`p.period_end >= $${params.length}::date`);
      }
      if (periodEnd) {
        params.push(periodEnd);
        where.push(`p.period_start <= $${params.length}::date`);
      }
      if (approvedQ === "true") where.push(`p.approved_at IS NOT NULL`);
      if (approvedQ === "false") where.push(`p.approved_at IS NULL`);
      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

      const q = await dbQuery(
        `SELECT p.id::text AS id,
                p.user_id::text AS "userId",
                p.log_id AS "logId",
                p.log_type AS "logType",
                p.rwf_delta::float AS "rwfDelta",
                COALESCE(p.reason, '') AS reason,
                p.period_start::text AS "periodStart",
                p.period_end::text AS "periodEnd",
                p.approved_by::text AS "approvedBy",
                p.approved_at AS "approvedAt",
                p.created_at AS "createdAt",
                p.submitted_at AS "submittedAt",
                p.on_time AS "onTime",
                p.flock_id::text AS "flockId",
                COALESCE(p.accounting_status, 'not_applicable') AS "accountingStatus",
                COALESCE(u.full_name, u.email, p.user_id::text) AS "workerName",
                COALESCE(u.role, '') AS "workerRole"
           FROM payroll_impact p
           LEFT JOIN users u ON u.id = p.user_id
           ${whereSql}
          ORDER BY p.submitted_at DESC, p.created_at DESC
          LIMIT 1000`,
        params
      );
      const entries = q.rows.map((r) => ({
        id: String(r.id),
        userId: String(r.userId),
        logId: String(r.logId ?? ""),
        logType: String(r.logType ?? ""),
        rwfDelta: Number(r.rwfDelta) || 0,
        reason: String(r.reason ?? ""),
        periodStart: ymdFromPgDate(r.periodStart),
        periodEnd: ymdFromPgDate(r.periodEnd),
        approvedBy: r.approvedBy != null ? String(r.approvedBy) : null,
        approvedAt: r.approvedAt instanceof Date ? r.approvedAt.toISOString() : r.approvedAt != null ? String(r.approvedAt) : null,
        createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : r.createdAt != null ? String(r.createdAt) : null,
        submittedAt: r.submittedAt instanceof Date ? r.submittedAt.toISOString() : r.submittedAt != null ? String(r.submittedAt) : null,
        onTime: r.onTime == null ? null : Boolean(r.onTime),
        flockId: r.flockId != null ? String(r.flockId) : null,
        accountingStatus: String(r.accountingStatus ?? "not_applicable"),
        workerName: String(r.workerName ?? ""),
        workerRole: String(r.workerRole ?? ""),
      }));
      let mergedEntries = entries;
      if (isPayrollManager) {
        const memOnly = payrollImpacts.filter((p) => !isPersistableUuid(String(p.id ?? "")));
        const filteredMem = memOnly.filter((p) => {
          if (userIdQ && p.userId !== userIdQ) return false;
          if (periodStart && p.periodEnd < periodStart) return false;
          if (periodEnd && p.periodStart > periodEnd) return false;
          if (approvedQ === "true" && p.approvedAt == null) return false;
          if (approvedQ === "false" && p.approvedAt != null) return false;
          return true;
        }).map((p) => ({
          ...p,
          accountingStatus: p.accountingStatus ?? "not_applicable",
          workerName: usersById.get(p.userId)?.displayName ?? p.userId,
          workerRole: usersById.get(p.userId)?.role ?? "",
        }));
        mergedEntries = [...entries, ...filteredMem].sort((a, b) => (String(a.submittedAt) < String(b.submittedAt) ? 1 : -1));
      }
      let totals = null;
      if (isField) {
        let netAll = 0;
        let netApproved = 0;
        let netPending = 0;
        for (const p of mergedEntries) {
          const d = Number(p.rwfDelta) || 0;
          netAll += d;
          if (p.approvedAt != null) netApproved += d;
          else netPending += d;
        }
        totals = { netAll, netApproved, netPending };
      }
      res.json({ entries: mergedEntries, totals });
      return;
    } catch (e) {
      console.error("[ERROR]", "[db] GET /api/payroll-impact:", e instanceof Error ? e.message : e);
    }
  }
  let list = [...payrollImpacts];
  if (isField) list = list.filter((p) => p.userId === req.authUser.id);
  else if (userIdQ) list = list.filter((p) => p.userId === userIdQ);
  if (periodStart) list = list.filter((p) => p.periodEnd >= periodStart);
  if (periodEnd) list = list.filter((p) => p.periodStart <= periodEnd);
  if (approvedQ === "true") list = list.filter((p) => p.approvedAt != null);
  if (approvedQ === "false") list = list.filter((p) => p.approvedAt == null);
  const enriched = list.map((p) => {
    const u = usersById.get(p.userId);
    return {
      ...p,
      accountingStatus: p.accountingStatus ?? "not_applicable",
      workerName: u?.displayName ?? p.userId,
      workerRole: u?.role ?? "",
    };
  });

  let totals = null;
  if (isField) {
    let netAll = 0;
    let netApproved = 0;
    let netPending = 0;
    for (const p of enriched) {
      const d = Number(p.rwfDelta);
      netAll += d;
      if (p.approvedAt != null) netApproved += d;
      else netPending += d;
    }
    totals = { netAll, netApproved, netPending };
  }

  res.json({ entries: enriched, totals });
});

app.patch("/api/payroll-impact/:id/approve", requireAuth, requireFarmAccess, requirePageAccess("farm_payroll"), requirePayrollPaymentDecisionAccess, async (req, res) => {
  const id = String(req.params.id);
  if (!(await verifyPayrollImpactCompany(id, req, res))) return;
  if (hasDb() && isPersistableUuid(id) && isPersistableUuid(req.authUser.id)) {
    try {
      const r = await dbQuery(
        `UPDATE payroll_impact
            SET approved_by = $2::uuid, approved_at = now()
          WHERE id = $1::uuid
          RETURNING id::text AS id, approved_by::text AS "approvedBy", approved_at AS "approvedAt"`,
        [id, req.authUser.id]
      );
      if (r.rowCount === 0) {
        res.status(404).json({ error: "Not found" });
        return;
      }
      const mem = payrollImpacts.find((x) => x.id === id);
      if (mem) {
        mem.approvedBy = r.rows[0]?.approvedBy ? String(r.rows[0].approvedBy) : req.authUser.id;
        mem.approvedAt = r.rows[0]?.approvedAt instanceof Date ? r.rows[0].approvedAt.toISOString() : new Date().toISOString();
      }
      appendAudit(req.authUser.id, req.authUser.role, "payroll.impact.approve", "payroll_impact", id, {});
      res.json({ ok: true, id });
      return;
    } catch (e) {
      console.error("[ERROR]", "[db] PATCH /api/payroll-impact/:id/approve:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not approve payroll line." });
      return;
    }
  }
  const p = payrollImpacts.find((x) => x.id === id);
  if (!p) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  p.approvedBy = req.authUser.id;
  p.approvedAt = new Date().toISOString();
  await updatePayrollImpactApprovalDb(p);
  appendAudit(req.authUser.id, req.authUser.role, "payroll.impact.approve", "payroll_impact", p.id, {});
  res.json({ entry: p });
});

app.post("/api/payroll-impact/bulk-approve", requireAuth, requireFarmAccess, requirePageAccess("farm_payroll"), requirePayrollPaymentDecisionAccess, async (req, res) => {
  const body = req.body ?? {};
  const ids = Array.isArray(body.ids) ? body.ids.map(String) : null;
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  if (hasDb() && isPersistableUuid(req.authUser.id)) {
    try {
      let sql = `UPDATE payroll_impact p SET approved_by = $1::uuid, approved_at = now() FROM users u WHERE p.approved_at IS NULL AND p.user_id = u.id`;
      const params = [req.authUser.id];
      if (!isSuper) {
        params.push(scopedCompanyId);
        sql += ` AND u.company_id = $${params.length}::uuid`;
      }
      if (ids && ids.length > 0) {
        params.push(ids);
        sql += ` AND p.id::text = ANY($${params.length}::text[])`;
      }
      sql += ` RETURNING p.id::text AS id, p.approved_at AS "approvedAt"`;
      const r = await dbQuery(sql, params);
      for (const row of r.rows) {
        const id = String(row.id);
        const mem = payrollImpacts.find((p) => p.id === id);
        if (mem) {
          mem.approvedBy = req.authUser.id;
          mem.approvedAt = row.approvedAt instanceof Date ? row.approvedAt.toISOString() : new Date().toISOString();
        }
      }
      appendAudit(req.authUser.id, req.authUser.role, "payroll.impact.bulk_approve", "payroll_impact", null, { count: r.rowCount });
      res.json({ approved: r.rowCount });
      return;
    } catch (e) {
      console.error("[ERROR]", "[db] POST /api/payroll-impact/bulk-approve:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Could not bulk-approve payroll lines." });
      return;
    }
  }
  let n = 0;
  const at = new Date().toISOString();
  for (const p of payrollImpacts) {
    if (p.approvedAt != null) continue;
    if (ids && !ids.includes(p.id)) continue;
    if (!isSuper) {
      const targetUser = usersById.get(String(p.userId ?? ""));
      const userOk = targetUser && String(targetUser.companyId) === String(scopedCompanyId);
      const flockOk = p.flockId && memoryFlockIdVisible(p.flockId, flocksById, req.authUser, scopedCompanyId);
      if (!userOk && !flockOk) continue;
    }
    p.approvedBy = req.authUser.id;
    p.approvedAt = at;
    await updatePayrollImpactApprovalDb(p);
    n += 1;
  }
  appendAudit(req.authUser.id, req.authUser.role, "payroll.impact.bulk_approve", "payroll_impact", null, { count: n });
  res.json({ ok: true, approvedCount: n });
});

// -------------------------
// Medicine ops v2
// -------------------------

app.get("/api/medicine", requireAuth, requireFarmAccess, requireAnyPageAccess(["farm_treatments", "farm_vet_logs"]), requireAction("flock.view"), requireTreatmentLogger, async (_req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  try {
    const r = await dbQuery(
      `SELECT id, name, category, unit, quantity, withdrawal_days AS "withdrawalDays",
              supplier, expiry_date AS "expiryDate", low_stock_threshold AS "lowStockThreshold", created_at AS "createdAt"
         FROM medicine_inventory
        ORDER BY name ASC`
    );
    res.json({ medicines: r.rows });
  } catch (e) {
    console.error("[ERROR]", "[db] GET /api/medicine:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Medicine inventory unavailable. Run latest migrations." });
  }
});

app.post("/api/medicine", requireAuth, requireFarmAccess, requirePageAccess("farm_treatments"), requireAction("treatment.execute"), requireTreatmentLogger, async (req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  const body = req.body ?? {};
  const name = String(body.name ?? "").trim();
  const category = String(body.category ?? "").trim();
  const unit = String(body.unit ?? "").trim();
  const quantity = Number(body.quantity ?? 0);
  const withdrawalDays = Math.max(0, Number(body.withdrawalDays ?? 0) || 0);
  const supplier = body.supplier == null ? null : String(body.supplier).trim() || null;
  const expiryDate = body.expiryDate == null || body.expiryDate === "" ? null : String(body.expiryDate).slice(0, 10);
  const lowStockThreshold = body.lowStockThreshold == null || body.lowStockThreshold === "" ? 10 : Number(body.lowStockThreshold);
  if (!name || !category || !unit || !Number.isFinite(quantity) || quantity < 0) {
    res.status(400).json({ error: "name, category, unit and quantity>=0 are required" });
    return;
  }
  if (!systemConfig.validateAgainstCategory("medicine_category", category, systemConfig.getStaticFallbackCodes("medicine_category"))) {
    res.status(400).json({ error: "Invalid medicine category" });
    return;
  }
  if (!systemConfig.validateAgainstCategory("medicine_stock_unit", unit, systemConfig.getStaticFallbackCodes("medicine_stock_unit"))) {
    res.status(400).json({ error: "Invalid medicine stock unit" });
    return;
  }
  try {
    const r = await dbQuery(
      `INSERT INTO medicine_inventory
        (name, category, unit, quantity, withdrawal_days, supplier, expiry_date, low_stock_threshold)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id, name, category, unit, quantity, withdrawal_days AS "withdrawalDays",
                 supplier, expiry_date AS "expiryDate", low_stock_threshold AS "lowStockThreshold", created_at AS "createdAt"`,
      [name, category, unit, quantity, withdrawalDays, supplier, expiryDate, lowStockThreshold]
    );
    appendAudit(req.authUser.id, req.authUser.role, "medicine.create", "medicine_inventory", r.rows[0]?.id ?? null, {
      name,
      quantity,
    });
    if (r.rows[0]?.id) clevaSync("farm_medicine_item", String(r.rows[0].id));
    res.status(201).json({ medicine: r.rows[0] });
  } catch (e) {
    console.error("[ERROR]", "[db] POST /api/medicine:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Unable to save medicine item." });
  }
});

app.get("/api/medicine/lots", requireAuth, requireFarmAccess, requirePageAccess("farm_treatments"), requireAction("flock.view"), requireTreatmentLogger, async (req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  const medicineId = String(req.query.medicine_id ?? "").trim();
  try {
    const r = await dbQuery(
      `SELECT l.id, l.medicine_id AS "medicineId", m.name AS "medicineName",
              l.lot_number AS "lotNumber", l.received_at AS "receivedAt", l.expiry_date AS "expiryDate",
              l.quantity_received AS "quantityReceived", l.quantity_remaining AS "quantityRemaining",
              l.supplier, l.invoice_ref AS "invoiceRef", l.created_at AS "createdAt",
              l.unit_cost_rwf AS "unitCostRwf",
              l.accounting_status AS "accountingStatus"
         FROM medicine_lots l
         JOIN medicine_inventory m ON m.id = l.medicine_id
        WHERE ($1 = '' OR l.medicine_id::text = $1)
        ORDER BY l.expiry_date ASC NULLS LAST, l.received_at ASC`,
      [medicineId]
    );
    res.json({ lots: r.rows });
  } catch (e) {
    console.error("[ERROR]", "[db] GET /api/medicine/lots:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Unable to load medicine lots." });
  }
});

app.post("/api/medicine/lots", requireAuth, requireFarmAccess, requirePageAccess("farm_treatments"), requireAction("treatment.execute"), requireTreatmentLogger, async (req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  const body = req.body ?? {};
  const medicineId = String(body.medicineId ?? "").trim();
  const lotNumber = String(body.lotNumber ?? "").trim();
  const receivedAt = String(body.receivedAt ?? new Date().toISOString().slice(0, 10)).slice(0, 10);
  const expiryDate = body.expiryDate == null || body.expiryDate === "" ? null : String(body.expiryDate).slice(0, 10);
  const quantityReceived = Number(body.quantityReceived ?? 0);
  const supplier = body.supplier == null ? null : String(body.supplier).trim() || null;
  const invoiceRef = body.invoiceRef == null ? null : String(body.invoiceRef).trim() || null;
  if (!medicineId || !lotNumber || !Number.isFinite(quantityReceived) || quantityReceived <= 0) {
    res.status(400).json({ error: "medicineId, lotNumber and quantityReceived>0 are required" });
    return;
  }
  const client = await dbPool.connect();
  try {
    await client.query("BEGIN");
    const ins = await client.query(
      `INSERT INTO medicine_lots
        (medicine_id, lot_number, received_at, expiry_date, quantity_received, quantity_remaining, supplier, invoice_ref)
       VALUES ($1,$2,$3,$4,$5,$5,$6,$7)
       RETURNING id, medicine_id AS "medicineId", lot_number AS "lotNumber", received_at AS "receivedAt",
                 expiry_date AS "expiryDate", quantity_received AS "quantityReceived", quantity_remaining AS "quantityRemaining",
                 supplier, invoice_ref AS "invoiceRef", created_at AS "createdAt"`,
      [medicineId, lotNumber, receivedAt, expiryDate, quantityReceived, supplier, invoiceRef]
    );
    await client.query(`UPDATE medicine_inventory SET quantity = quantity + $2 WHERE id = $1`, [medicineId, quantityReceived]);
    await client.query("COMMIT");
    appendAudit(req.authUser.id, req.authUser.role, "medicine.lot.receive", "medicine_lot", ins.rows[0]?.id ?? null, {
      medicineId,
      quantityReceived,
    });

    // Persist unit cost when provided; ERPNext sync via clevaSync.
    const medLotId = ins.rows[0]?.id?.toString?.() ?? null;
    if (medLotId) {
      const unitCostRwf = body.unitCostRwf == null ? null : Number(body.unitCostRwf);
      try {
        await dbQuery(
          `UPDATE medicine_lots
              SET accounting_status = 'not_applicable',
                  unit_cost_rwf = $1,
                  updated_at = now()
            WHERE id::text = $2`,
          [unitCostRwf ?? null, medLotId]
        );
      } catch (e) {
        console.error("[ERROR]", "[accounting] set medicine lot accounting_status:", e instanceof Error ? e.message : e);
      }
    }

    if (medLotId) clevaSync("farm_medicine_lot", medLotId);
    res.status(201).json({ lot: ins.rows[0] });
  } catch (e) {
    try { await client.query("ROLLBACK"); } catch {}
    console.error("[ERROR]", "[db] POST /api/medicine/lots:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Unable to receive medicine lot." });
  } finally {
    client.release();
  }
});

app.get("/api/treatment-rounds", requireAuth, requireFarmAccess, requirePageAccess("farm_treatments"), requireAction("flock.view"), requireTreatmentLogger, async (req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  const flockId = String(req.query.flock_id ?? "").trim();
  const status = String(req.query.status ?? "").trim();
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  try {
    let sql = `SELECT r.id, r.flock_id AS "flockId", r.medicine_id AS "medicineId", m.name AS "medicineName",
              r.planned_for AS "plannedFor", r.window_start AS "windowStart", r.window_end AS "windowEnd",
              r.route, r.dose_per_litre AS "dosePerLitre", r.dose_per_kg_feed AS "dosePerKgFeed", r.dose_per_bird AS "dosePerBird",
              r.planned_quantity AS "plannedQuantity", r.status, r.assigned_to_user_id AS "assignedToUserId",
              r.checklist, r.notes, r.created_by_user_id AS "createdByUserId", r.created_at AS "createdAt"
         FROM treatment_rounds r
         JOIN medicine_inventory m ON m.id = r.medicine_id
         JOIN poultry_flocks f ON f.id::text = r.flock_id
        WHERE ($1 = '' OR r.flock_id = $1)
          AND ($2 = '' OR r.status = $2)`;
    const params = [flockId, status];
    if (!isSuper) {
      sql = appendSqlFlockCompanyFilter(sql, params, scopedCompanyId, "f");
    }
    sql += ` ORDER BY r.planned_for DESC`;
    const r = await dbQuery(sql, params);
    res.json({ rounds: r.rows });
  } catch (e) {
    console.error("[ERROR]", "[db] GET /api/treatment-rounds:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Unable to load treatment rounds." });
  }
});

app.get("/api/treatment-rounds/overdue", requireAuth, requireFarmAccess, requirePageAccess("farm_treatments"), requireAction("flock.view"), requireTreatmentLogger, async (req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  const flockId = String(req.query.flock_id ?? "").trim();
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  try {
    let sql = `SELECT r.id, r.flock_id AS "flockId", r.medicine_id AS "medicineId", m.name AS "medicineName",
              r.planned_for AS "plannedFor", r.status, r.planned_quantity AS "plannedQuantity"
         FROM treatment_rounds r
         JOIN medicine_inventory m ON m.id = r.medicine_id
         JOIN poultry_flocks f ON f.id::text = r.flock_id
        WHERE ($1 = '' OR r.flock_id = $1)
          AND r.status IN ('planned','in_progress')
          AND r.planned_for < now()`;
    const params = [flockId];
    if (!isSuper) {
      sql = appendSqlFlockCompanyFilter(sql, params, scopedCompanyId, "f");
    }
    sql += ` ORDER BY r.planned_for ASC`;
    const r = await dbQuery(sql, params);
    const rows = r.rows.map((x) => {
      const dueMs = new Date(x.plannedFor).getTime();
      const mins = Math.max(0, Math.floor((Date.now() - dueMs) / (60 * 1000)));
      return { ...x, overdueMinutes: mins };
    });
    res.json({ overdueRounds: rows });
  } catch (e) {
    console.error("[ERROR]", "[db] GET /api/treatment-rounds/overdue:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Unable to load overdue rounds." });
  }
});

app.get("/api/medicine/forecast", requireAuth, requireFarmAccess, requireAction("flock.view"), requireTreatmentLogger, async (req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  const lookbackDays = Math.max(7, Math.min(90, Number(req.query.lookback_days) || 30));
  try {
    const r = await dbQuery(
      `WITH daily_use AS (
         SELECT r.medicine_id,
                date_trunc('day', e.event_at)::date AS use_day,
                SUM(COALESCE(e.quantity_used, 0)) AS qty
           FROM treatment_round_events e
           JOIN treatment_rounds r ON r.id = e.round_id
          WHERE e.event_type = 'completed'
            AND e.event_at >= now() - ($1::text || ' days')::interval
          GROUP BY r.medicine_id, date_trunc('day', e.event_at)::date
       ),
       agg AS (
         SELECT medicine_id,
                COALESCE(SUM(qty), 0) AS total_used,
                COALESCE(AVG(qty), 0) AS avg_daily_used
           FROM daily_use
          GROUP BY medicine_id
       )
       SELECT m.id, m.name, m.unit, m.quantity,
              m.low_stock_threshold AS "lowStockThreshold",
              COALESCE(a.total_used, 0) AS "totalUsedInWindow",
              ROUND(COALESCE(a.avg_daily_used, 0)::numeric, 3) AS "avgDailyUse",
              CASE
                WHEN COALESCE(a.avg_daily_used, 0) > 0
                THEN ROUND((m.quantity / a.avg_daily_used)::numeric, 1)
                ELSE NULL
              END AS "daysOfCover",
              CASE
                WHEN COALESCE(a.avg_daily_used, 0) > 0
                  AND (m.quantity / a.avg_daily_used) <= 7
                THEN true
                ELSE false
              END AS "stockoutRisk7d"
         FROM medicine_inventory m
         LEFT JOIN agg a ON a.medicine_id = m.id
        ORDER BY "daysOfCover" ASC NULLS LAST, m.name ASC`,
      [String(lookbackDays)]
    );
    res.json({ lookbackDays, forecast: r.rows });
  } catch (e) {
    console.error("[ERROR]", "[db] GET /api/medicine/forecast:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Unable to compute stock forecast." });
  }
});

app.post("/api/treatment-rounds", requireAuth, requireFarmAccess, requirePageAccess("farm_treatments"), requireAction("treatment.execute"), requireTreatmentLogger, async (req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  const body = req.body ?? {};
  const flockId = String(body.flockId ?? "").trim();
  const medicineId = String(body.medicineId ?? "").trim();
  const plannedFor = String(body.plannedFor ?? "").trim();
  const windowStart = body.windowStart == null || body.windowStart === "" ? null : String(body.windowStart);
  const windowEnd = body.windowEnd == null || body.windowEnd === "" ? null : String(body.windowEnd);
  const route = String(body.route ?? "").trim();
  const dosePerLitre = body.dosePerLitre == null || body.dosePerLitre === "" ? null : Number(body.dosePerLitre);
  const dosePerKgFeed = body.dosePerKgFeed == null || body.dosePerKgFeed === "" ? null : Number(body.dosePerKgFeed);
  const dosePerBird = body.dosePerBird == null || body.dosePerBird === "" ? null : Number(body.dosePerBird);
  const plannedQuantity = Number(body.plannedQuantity ?? 0);
  const assignedToUserId = body.assignedToUserId == null || body.assignedToUserId === "" ? null : String(body.assignedToUserId);
  const checklist = Array.isArray(body.checklist) ? body.checklist : [];
  const notes = body.notes == null ? null : String(body.notes);
  if (!flockId || !medicineId || !plannedFor || !route || !Number.isFinite(plannedQuantity) || plannedQuantity <= 0) {
    res.status(400).json({ error: "flockId, medicineId, plannedFor, route and plannedQuantity>0 are required" });
    return;
  }
  if (!systemConfig.validateAgainstCategory("medicine_admin_route", route, systemConfig.getStaticFallbackCodes("medicine_admin_route"))) {
    res.status(400).json({ error: "Invalid route for treatment round" });
    return;
  }
  if (!(await getFlockByIdForUser(flockId, req.authUser, res))) return;
  try {
    const r = await dbQuery(
      `INSERT INTO treatment_rounds
        (flock_id, medicine_id, planned_for, window_start, window_end, route, dose_per_litre, dose_per_kg_feed, dose_per_bird,
         planned_quantity, assigned_to_user_id, checklist, notes, created_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14)
       RETURNING id, flock_id AS "flockId", medicine_id AS "medicineId", planned_for AS "plannedFor",
                 window_start AS "windowStart", window_end AS "windowEnd", route,
                 dose_per_litre AS "dosePerLitre", dose_per_kg_feed AS "dosePerKgFeed", dose_per_bird AS "dosePerBird",
                 planned_quantity AS "plannedQuantity", status, assigned_to_user_id AS "assignedToUserId",
                 checklist, notes, created_by_user_id AS "createdByUserId", created_at AS "createdAt"`,
      [flockId, medicineId, plannedFor, windowStart, windowEnd, route, dosePerLitre, dosePerKgFeed, dosePerBird, plannedQuantity, assignedToUserId, JSON.stringify(checklist), notes, req.authUser.id]
    );
    appendAudit(req.authUser.id, req.authUser.role, "treatment.round.create", "treatment_round", r.rows[0]?.id ?? null, {
      flockId,
      plannedFor,
    });
    if (r.rows[0]?.id) clevaSync("farm_treatment_round", String(r.rows[0].id));
    res.status(201).json({ round: r.rows[0] });
  } catch (e) {
    console.error("[ERROR]", "[db] POST /api/treatment-rounds:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Unable to create treatment round." });
  }
});

app.patch("/api/treatment-rounds/:id/status", requireAuth, requireFarmAccess, requirePageAccess("farm_treatments"), requireAction("treatment.execute"), requireTreatmentLogger, async (req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  const id = String(req.params.id ?? "").trim();
  const body = req.body ?? {};
  const status = String(body.status ?? "").trim();
  const quantityUsed = body.quantityUsed == null || body.quantityUsed === "" ? null : Number(body.quantityUsed);
  const note = body.note == null ? null : String(body.note);
  if (!["planned", "in_progress", "completed", "missed", "cancelled"].includes(status)) {
    res.status(400).json({ error: "Invalid status" });
    return;
  }
  if (!(await verifyResourceByFlockTable("treatment_rounds", id, req, res, { textFlockId: true }))) return;
  const client = await dbPool.connect();
  try {
    await client.query("BEGIN");
    const rr = await client.query(`SELECT id, medicine_id, planned_quantity AS "plannedQuantity" FROM treatment_rounds WHERE id = $1 FOR UPDATE`, [id]);
    if (!rr.rows.length) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Round not found" });
      return;
    }
    await client.query(`UPDATE treatment_rounds SET status = $2 WHERE id = $1`, [id, status]);
    if (status === "completed") {
      const q = quantityUsed != null && Number.isFinite(quantityUsed) && quantityUsed > 0
        ? quantityUsed
        : Number(rr.rows[0].plannedQuantity) || 0;
      if (q > 0) {
        // FEFO lot deduction
        const lots = await client.query(
          `SELECT id, quantity_remaining AS "quantityRemaining"
             FROM medicine_lots
            WHERE medicine_id = $1
              AND quantity_remaining > 0
            ORDER BY expiry_date ASC NULLS LAST, received_at ASC
            FOR UPDATE`,
          [rr.rows[0].medicine_id]
        );
        let remaining = q;
        for (const lot of lots.rows) {
          if (remaining <= 0) break;
          const lotQty = Number(lot.quantityRemaining) || 0;
          const take = Math.min(lotQty, remaining);
          if (take <= 0) continue;
          await client.query(`UPDATE medicine_lots SET quantity_remaining = quantity_remaining - $2 WHERE id = $1`, [lot.id, take]);
          remaining -= take;
        }
        await client.query(`UPDATE medicine_inventory SET quantity = GREATEST(quantity - $2, 0) WHERE id = $1`, [rr.rows[0].medicine_id, q]);
        await client.query(
          `INSERT INTO treatment_round_events (round_id, event_type, quantity_used, actor_user_id, note)
           VALUES ($1,'completed',$2,$3,$4)`,
          [id, q, req.authUser.id, note]
        );
      } else {
        await client.query(
          `INSERT INTO treatment_round_events (round_id, event_type, actor_user_id, note)
           VALUES ($1,'completed',$2,$3)`,
          [id, req.authUser.id, note]
        );
      }
    } else {
      await client.query(
        `INSERT INTO treatment_round_events (round_id, event_type, actor_user_id, note)
         VALUES ($1,$2,$3,$4)`,
        [id, status === "missed" ? "missed" : "note", req.authUser.id, note]
      );
    }
    await client.query("COMMIT");
    appendAudit(req.authUser.id, req.authUser.role, "treatment.round.status", "treatment_round", id, { status });
    clevaSync("farm_treatment_round", id);
    res.json({ ok: true });
  } catch (e) {
    try { await client.query("ROLLBACK"); } catch {}
    console.error("[ERROR]", "[db] PATCH /api/treatment-rounds/:id/status:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Unable to update treatment round status." });
  } finally {
    client.release();
  }
});

app.get("/api/flocks/:id/eligibility", requireAuth, requireFarmAccess, requirePageAccess("farm_flocks"), requireAction("flock.view"), async (req, res) => {
  if (!hasDb()) {
    res.json({ eligibleForSlaughter: true, blockers: [] });
    return;
  }
  const flockId = String(req.params.id ?? "").trim();
  if (!(await getFlockByIdForUser(flockId, req.authUser, res))) return;
  try {
    // Active withdrawal blockers from legacy flock_treatments
    const t = await dbQuery(
      `SELECT medicine_name AS "medicineName",
              at,
              withdrawal_days AS "withdrawalDays"
         FROM flock_treatments
        WHERE flock_id = $1
        ORDER BY at DESC`,
      [flockId]
    );
    const nowMs = Date.now();
    const treatmentBlockers = t.rows
      .map((x) => {
        const atMs = new Date(x.at).getTime();
        const wd = Math.max(0, Number(x.withdrawalDays) || 0);
        const safe = new Date(atMs + wd * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        return { medicineName: x.medicineName, safeAfter: safe, active: nowMs < atMs + wd * 24 * 60 * 60 * 1000 };
      })
      .filter((x) => x.active);
    // Missed rounds are operational blockers
    const rounds = await dbQuery(
      `SELECT id, planned_for AS "plannedFor", status
         FROM treatment_rounds
        WHERE flock_id = $1
          AND status IN ('missed')
        ORDER BY planned_for DESC
        LIMIT 5`,
      [flockId]
    ).catch(() => ({ rows: [] }));
    const missedRoundBlockers = rounds.rows.map((r) => ({
      type: "missed_round",
      roundId: r.id,
      plannedFor: r.plannedFor,
    }));
    const blockers = [
      ...treatmentBlockers.map((b) => ({ type: "withdrawal", ...b })),
      ...missedRoundBlockers,
    ];
    res.json({
      eligibleForSlaughter: blockers.length === 0,
      blockers,
    });
  } catch (e) {
    console.error("[ERROR]", "[db] GET /api/flocks/:id/eligibility:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Unable to compute eligibility." });
  }
});

function trendArrow(delta, epsilon = 0.0001) {
  if (delta > epsilon) return "↑ improving";
  if (delta < -epsilon) return "↓ worsening";
  return "→ stable";
}

function relativeTimeStatus(targetIso, nowMs = Date.now()) {
  if (!targetIso) return { label: "No check-in data", severity: "watch", overdueHours: 0 };
  const ms = new Date(targetIso).getTime() - nowMs;
  const absMin = Math.max(1, Math.floor(Math.abs(ms) / 60000));
  if (ms < 0) {
    const h = Math.max(1, Math.floor(absMin / 60));
    return { label: `Overdue by ${h}h`, severity: "critical", overdueHours: h };
  }
  if (absMin <= 90) return { label: `Due in ${absMin}m`, severity: "warning", overdueHours: 0 };
  return { label: `Due in ${Math.floor(absMin / 60)}h`, severity: "healthy", overdueHours: 0 };
}

app.get("/api/farm/ops-board", requireAuth, requireFarmAccess, requireAnyPageAccess(["dashboard_laborer", "dashboard_vet", "dashboard_management"]), requireAction("flock.view"), async (req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  const activeFlockIdsSql = isSuper
    ? `SELECT id FROM poultry_flocks WHERE status = 'active'`
    : `SELECT id FROM poultry_flocks WHERE status = 'active' AND company_id = $1::uuid`;
  const companyParams = isSuper ? [] : [scopedCompanyId];
  try {
    try {
      await syncFlocksFromDbToMemory();
    } catch {
      /* ignore */
    }

    const flocks = await dbQuery(
      `SELECT f.id,
              COALESCE(f.code, CONCAT('Flock ', LEFT(f.id::text, 8))) AS label,
              bn.name AS "barnName",
              f.placement_date AS "placementDate",
              f.initial_count AS "initialCount",
              f.initial_weight_kg AS "initialWeightKg",
              f.breed_code AS "breedCode",
              f.verified_live_count AS "verifiedLiveCount",
              f.target_weight_kg AS "targetWeightKg",
              f.status
         FROM poultry_flocks f
         LEFT JOIN poultry_barn_names bn ON bn.id = f.barn_name_id
        WHERE f.status = 'active'${isSuper ? "" : " AND f.company_id = $1::uuid"}
        ORDER BY f.placement_date DESC`,
      companyParams
    );

    const latestWeigh = await dbQuery(
      `WITH ranked AS (
         SELECT flock_id,
                weigh_date AS "latestWeighDate",
                age_days AS "latestAgeDays",
                avg_weight_kg AS "latestWeightKg",
                fcr AS "sampleFcrBiomass",
                LAG(avg_weight_kg) OVER (PARTITION BY flock_id ORDER BY weigh_date DESC) AS "prevWeightKg",
                LAG(weigh_date) OVER (PARTITION BY flock_id ORDER BY weigh_date DESC) AS "prevWeighDate"
           FROM weigh_ins
          WHERE flock_id IN (${activeFlockIdsSql})
       )
       SELECT DISTINCT ON (flock_id)
              flock_id AS "flockId",
              "latestWeighDate",
              "latestAgeDays",
              "latestWeightKg",
              "sampleFcrBiomass",
              "prevWeightKg",
              "prevWeighDate"
         FROM ranked
        ORDER BY flock_id, "latestWeighDate" DESC`,
      companyParams
    ).catch(() => ({ rows: [] }));

    const slaughterAgg = await dbQuery(
      `SELECT flock_id::text AS "flockId",
              COALESCE(SUM(birds_slaughtered), 0)::float AS "slaughterTotal"
         FROM flock_slaughter_events
        WHERE flock_id IN (${activeFlockIdsSql})
        GROUP BY flock_id`,
      companyParams
    ).catch(() => ({ rows: [] }));

    // Mortality: flock_mortality_events (field + check-in) + poultry_daily_logs (legacy daily form).
    // Same inclusion rules as buildFlockPerformanceSummary. If both channels record the same losses,
    // totals can double — prefer one operational path per flock.
    const mortalityAgg = await dbQuery(
      `WITH events AS (
         SELECT e.flock_id,
                e.count,
                (timezone('Africa/Kigali', e.at))::date AS d
           FROM flock_mortality_events e
          WHERE e.flock_id IN (${activeFlockIdsSql})
            AND e.submission_status IS DISTINCT FROM 'rejected'
            AND COALESCE(e.affects_live_count, true) = true
       ),
       daily AS (
         SELECT l.flock_id,
                GREATEST(COALESCE(l.mortality, 0), 0)::int AS count,
                l.log_date::date AS d
           FROM poultry_daily_logs l
          WHERE l.flock_id IN (${activeFlockIdsSql})
            AND l.validation_status::text NOT IN ('draft', 'rejected')
            AND COALESCE(l.mortality, 0) > 0
       ),
       combined AS (
         SELECT flock_id, count, d FROM events
         UNION ALL
         SELECT flock_id, count, d FROM daily
       )
       SELECT flock_id::text AS "flockId",
              COALESCE(SUM(count), 0)::float AS "mortalityTotal",
              COALESCE(SUM(CASE WHEN d >= (timezone('Africa/Kigali', now()))::date - 7 THEN count ELSE 0 END), 0)::float AS "mortality7d",
              COALESCE(SUM(CASE WHEN d >= (timezone('Africa/Kigali', now()))::date - 1 THEN count ELSE 0 END), 0)::float AS "mortality24h",
              COALESCE(SUM(CASE
                WHEN d >= (timezone('Africa/Kigali', now()))::date - 2
                 AND d < (timezone('Africa/Kigali', now()))::date - 1
                THEN count ELSE 0 END), 0)::float AS "mortalityPrev24h",
              MAX(d)::text AS "latestLogDate"
         FROM combined
        GROUP BY flock_id`,
      companyParams
    ).catch(() => ({ rows: [] }));

    const valuationAgg = await dbQuery(
      `SELECT DISTINCT ON (flock_id)
              flock_id::text AS "flockId",
              total_fair_value_rwf AS "totalFairValueRwf",
              snapshot_date::text AS "snapshotDate"
         FROM flock_valuation_snapshots
        WHERE flock_id IN (${activeFlockIdsSql})
          AND status IN ('approved', 'posted')
        ORDER BY flock_id, snapshot_date DESC`,
      companyParams
    ).catch(() => ({ rows: [] }));

    const referencePricing = systemConfig.getReferenceMarketPricing();

    const overdueAgg = await dbQuery(
      `SELECT flock_id::text AS "flockId",
              COUNT(*)::int AS "overdueRounds",
              MIN(planned_for) AS "oldestPlannedFor"
         FROM treatment_rounds
        WHERE status IN ('planned','in_progress')
          AND planned_for < now()
          AND flock_id IN (${activeFlockIdsSql})
        GROUP BY flock_id`,
      companyParams
    ).catch(() => ({ rows: [] }));

    const withdrawalAgg = await dbQuery(
      `SELECT flock_id::text AS "flockId",
              COUNT(*)::int AS "withdrawalBlockers",
              MIN((at + (withdrawal_days || ' days')::interval)) AS "safeAfterAt"
         FROM flock_treatments
        WHERE (at + (withdrawal_days || ' days')::interval) > now()
          AND flock_id IN (${activeFlockIdsSql})
        GROUP BY flock_id`,
      companyParams
    ).catch(() => ({ rows: [] }));

    const weighByFlock = new Map(latestWeigh.rows.map((r) => [String(r.flockId), r]));
    const mortalityByFlock = new Map(mortalityAgg.rows.map((r) => [String(r.flockId), r]));
    const slaughterByFlock = new Map(slaughterAgg.rows.map((r) => [String(r.flockId), r]));
    const overdueByFlock = new Map(overdueAgg.rows.map((r) => [String(r.flockId), r]));
    const withdrawalByFlock = new Map(withdrawalAgg.rows.map((r) => [String(r.flockId), r]));
    const valuationByFlock = new Map(valuationAgg.rows.map((r) => [String(r.flockId), r]));

    const rows = [];
    for (const f of flocks.rows) {
      const weigh = weighByFlock.get(String(f.id)) ?? {};
      const mortality = mortalityByFlock.get(String(f.id)) ?? {};
      const slaughter = slaughterByFlock.get(String(f.id)) ?? {};
      const overdue = overdueByFlock.get(String(f.id)) ?? {};
      const withdrawal = withdrawalByFlock.get(String(f.id)) ?? {};
      const label = String(f.label ?? "");
      const barnFromDb = f.barnName != null && String(f.barnName).trim() !== "" ? String(f.barnName).trim() : null;
      const barn = barnFromDb ?? (label.includes("-") ? label.split("-")[0].trim() : "Unassigned");
      const ageDays = Math.max(
        0,
        Math.floor((Date.now() - new Date(`${String(f.placementDate)}T00:00:00Z`).getTime()) / 86400000)
      );

      const expectedWeight = interpolateCurve(BENCHMARK_CACHE.expectedWeightByDay, ageDays);
      const expectedMortality = interpolateCurve(BENCHMARK_CACHE.expectedMortalityByDay, ageDays);
      const [expectedFcrMin, expectedFcrMax] = expectedFcrRangeForDay(ageDays);

      const latestWeightKg = weigh.latestWeightKg != null ? Number(weigh.latestWeightKg) : null;
      const fcrSampleBiomassRatio = weigh.sampleFcrBiomass != null ? Number(weigh.sampleFcrBiomass) : null;
      const prevWeightKg = weigh.prevWeightKg != null ? Number(weigh.prevWeightKg) : null;
      const initialCount = Math.max(1, Number(f.initialCount || 1));

      const mortalityTotal = Number(mortality.mortalityTotal ?? 0);
      const slaughterToDate = Number(slaughter.slaughterTotal ?? 0);
      const verifiedLive =
        f.verifiedLiveCount != null && f.verifiedLiveCount !== ""
          ? Math.max(0, Math.floor(Number(f.verifiedLiveCount)))
          : null;
      const computedBirdsLive = Math.max(0, initialCount - mortalityTotal - slaughterToDate);
      const birdsLiveEstimate = verifiedLive != null ? verifiedLive : computedBirdsLive;

      let mem = flocksById.get(String(f.id));
      if (!mem) {
        mem = {
          id: String(f.id),
          label,
          placementDate: String(f.placementDate),
          initialCount,
          initialWeightKg: f.initialWeightKg != null ? Number(f.initialWeightKg) : 0,
          breedCode: f.breedCode != null ? String(f.breedCode) : "generic_broiler",
          verifiedLiveCount: verifiedLive,
          checkinBands: null,
        };
      }

      const feedToDate = totalFeedKgForFlock(String(f.id));

      const broiler = computeBroilerFcrPack(mem, {
        feedToDate,
        birdsLiveEstimate,
        latestAvgWeightKg: latestWeightKg,
        latestWeighDate: weigh.latestWeighDate ?? null,
        ageDays,
      });
      const latestFcr = broiler.fcrCumulative;

      const mortality7dCount = Number(mortality.mortality7d ?? 0);
      const mortality24h = Number(mortality.mortality24h ?? 0);
      const mortalityPrev24h = Number(mortality.mortalityPrev24h ?? 0);
      const mortalityRatePct = (mortalityTotal / initialCount) * 100;
      const mortality24hDeltaPct = ((mortality24h - mortalityPrev24h) / initialCount) * 100;

      const weightDeviationPct = latestWeightKg != null && expectedWeight > 0
        ? ((latestWeightKg - expectedWeight) / expectedWeight) * 100
        : 0;
      const weightDeficitPct = Math.max(0, -weightDeviationPct);
      const mortalityDeviationPct = expectedMortality > 0
        ? Math.max(0, ((mortalityRatePct - expectedMortality) / expectedMortality) * 100)
        : 0;
      const fcrDeviationPct = latestFcr != null
        ? Math.max(0, ((latestFcr - expectedFcrMax) / Math.max(0.1, expectedFcrMax)) * 100)
        : 0;

      const statusRef = flocksById.get(String(f.id)) ?? {
        id: String(f.id),
        label,
        placementDate: String(f.placementDate),
        checkinBands: null,
      };
      const checkinStatus = checkinStatusPayload(statusRef);
      const timeStatus = relativeTimeStatus(checkinStatus.nextDueAt);
      const overdueCount = Number(overdue.overdueRounds ?? 0);
      const withdrawalCount = Number(withdrawal.withdrawalBlockers ?? 0);

      const latestLogMs = mortality.latestLogDate ? new Date(`${mortality.latestLogDate}T00:00:00Z`).getTime() : null;
      const latestWeighMs = weigh.latestWeighDate ? new Date(`${weigh.latestWeighDate}T00:00:00Z`).getTime() : null;
      const latestCheckinMs = checkinStatus.lastCheckinAt ? new Date(checkinStatus.lastCheckinAt).getTime() : null;
      const freshestMs = [latestLogMs, latestWeighMs, latestCheckinMs].filter((x) => x != null).reduce((m, x) => Math.max(m, x), 0);
      const freshnessHours = freshestMs ? (Date.now() - freshestMs) / 3600000 : 999;
      const dataFreshnessScore = freshnessHours <= 6 ? 100 : freshnessHours <= 24 ? 75 : freshnessHours <= 48 ? 45 : 15;

      const mortalitySpikePct = Math.max(0, mortality24hDeltaPct);
      const weightTrendDelta = latestWeightKg != null && prevWeightKg != null ? latestWeightKg - prevWeightKg : 0;
      const volatilityBase = mortalitySpikePct * 30 + Math.max(0, -weightTrendDelta) * 40;
      const volatilityScore = clamp(volatilityBase * (mortalitySpikePct > 0.5 ? 1.6 : 1), 0, 100);

      const mortalityComponent = clamp(mortalityDeviationPct * (mortalitySpikePct > 0.5 ? 1.4 : 1), 0, 100);
      const weightComponent = clamp(weightDeficitPct * 3, 0, 100);
      const fcrComponent = clamp(fcrDeviationPct * 2.5, 0, 100);
      const missedCheckinComponent = clamp((timeStatus.overdueHours * 8) + (overdueCount * 12) + (100 - dataFreshnessScore) * 0.4, 0, 100);

      let riskScore = Math.round(
        mortalityComponent * 0.30 +
        weightComponent * 0.25 +
        fcrComponent * 0.15 +
        missedCheckinComponent * 0.15 +
        volatilityScore * 0.15
      );
      if (withdrawalCount > 0) riskScore = Math.max(riskScore, 70);
      riskScore = clamp(riskScore, 0, 100);

      const riskClass = riskScore <= 30
        ? "healthy"
        : riskScore <= 60
          ? "watch"
          : riskScore <= 80
            ? "at_risk"
            : "critical";

      const alerts = [];
      if (mortality24hDeltaPct > 0.5) alerts.push(`Mortality increased by ${mortality24hDeltaPct.toFixed(2)}% in 24h (threshold 0.5%)`);
      if (weightDeficitPct >= 5) alerts.push(`Weight is ${weightDeficitPct.toFixed(1)}% below expected for day ${ageDays}`);
      if (timeStatus.overdueHours > 0) alerts.push(`Check-in overdue by ${timeStatus.overdueHours}h`);
      if (latestFcr != null && latestFcr > expectedFcrMax) alerts.push(`FCR ${latestFcr.toFixed(2)} is above target max ${expectedFcrMax.toFixed(2)}`);
      if (dataFreshnessScore < 50) alerts.push(`Data is stale (updated ${Math.max(1, Math.round(freshnessHours))}h ago)`);

      const trendMortality = trendArrow(-mortality24hDeltaPct, 0.05);
      const trendWeight = trendArrow(weightTrendDelta, 0.01);
      const trendFcr = trendArrow((expectedFcrMax - (latestFcr ?? expectedFcrMax)), 0.02);

      const gainPerDay = latestWeightKg != null && prevWeightKg != null && weigh.latestWeighDate && weigh.prevWeighDate
        ? (latestWeightKg - prevWeightKg) / Math.max(1, (new Date(weigh.latestWeighDate).getTime() - new Date(weigh.prevWeighDate).getTime()) / 86400000)
        : 0;
      const daysTo42 = Math.max(0, 42 - ageDays);
      const projectedHarvestWeightKg = latestWeightKg != null ? latestWeightKg + gainPerDay * daysTo42 : null;
      const projectedMortalityPct = mortalityRatePct + (Math.max(0, mortality24h / initialCount) * 100 * Math.max(0, 30 - ageDays));

      const topIssue = alerts[0] ?? "Stable";
      const needsRole = withdrawalCount > 0 || mortalitySpikePct > 0.5 ? "vet_manager" : riskScore > 45 ? "vet" : "laborer";
      const pendingSince = overdue.oldestPlannedFor ?? withdrawal.safeAfterAt ?? null;

      const biomassKg =
        latestWeightKg != null && birdsLiveEstimate > 0
          ? Number((birdsLiveEstimate * latestWeightKg).toFixed(2))
          : null;
      const estimatedFairValueRwf =
        biomassKg != null && referencePricing.netFairValuePerKg != null
          ? Math.round(biomassKg * referencePricing.netFairValuePerKg)
          : null;
      const valSnap = valuationByFlock.get(String(f.id));
      const lastValuationSnapshotRwf = valSnap?.totalFairValueRwf != null ? Number(valSnap.totalFairValueRwf) : null;
      const lastValuationDate = valSnap?.snapshotDate ?? null;

      const daysSinceWeighIn =
        weigh.latestWeighDate != null
          ? Math.max(
              0,
              Math.floor(
                (Date.now() - new Date(`${String(weigh.latestWeighDate).slice(0, 10)}T12:00:00Z`).getTime()) /
                  86400000
              )
            )
          : null;
      const adgGramsPerDay =
        gainPerDay != null && Number.isFinite(gainPerDay) && gainPerDay > 0
          ? Number((gainPerDay * 1000).toFixed(1))
          : null;
      const feedPerBirdKg =
        birdsLiveEstimate > 0 && broiler.feedToDateKg != null
          ? Number((broiler.feedToDateKg / birdsLiveEstimate).toFixed(3))
          : null;

      rows.push({
        flockId: f.id,
        label,
        barn,
        ageDays,
        latestFcr,
        latestWeightKg,
        latestWeighDate: weigh.latestWeighDate ?? null,
        birdsLiveEstimate,
        biomassKg,
        estimatedFairValueRwf,
        lastValuationSnapshotRwf,
        lastValuationDate,
        feedToDateKg: broiler.feedToDateKg,
        weightGainedKg: broiler.weightGainedKg,
        feedPerBirdKg,
        fcrStatus: broiler.status,
        daysSinceWeighIn,
        adgGramsPerDay,
        overdueRounds: overdueCount,
        withdrawalBlockers: withdrawalCount,
        mortality7d: mortality7dCount,
        mortality24hDeltaPct: Number(mortality24hDeltaPct.toFixed(2)),
        mortalityRatePct: Number(mortalityRatePct.toFixed(2)),
        expectedWeightKg: Number(expectedWeight.toFixed(3)),
        weightDeviationPct: Number(weightDeviationPct.toFixed(1)),
        expectedFcrRange: { min: expectedFcrMin, max: expectedFcrMax },
        fcrDeviation: latestFcr != null ? Number((latestFcr - expectedFcrMax).toFixed(2)) : null,
        dataFreshnessScore,
        timeStatus,
        trends: {
          mortality: trendMortality,
          weight: trendWeight,
          fcr: trendFcr,
        },
        alerts: alerts.slice(0, 2),
        projections: {
          projectedHarvestWeightKg: projectedHarvestWeightKg != null ? Number(projectedHarvestWeightKg.toFixed(2)) : null,
          projectedHarvestDeltaPct: projectedHarvestWeightKg != null && expectedWeight > 0
            ? Number((((projectedHarvestWeightKg - expectedWeight) / expectedWeight) * 100).toFixed(1))
            : null,
          projectedMortalityPct: Number(projectedMortalityPct.toFixed(2)),
        },
        riskScore,
        riskClass,
        topIssue,
        needsRole,
        pendingSince,
      });
    }

    const barns = new Map();
    for (const r of rows) {
      const prev = barns.get(r.barn) ?? {
        barn: r.barn,
        flockCount: 0,
        blockedFlocks: 0,
        overdueRounds: 0,
        mortality7d: 0,
        fcrVals: [],
      };
      prev.flockCount += 1;
      if (r.withdrawalBlockers > 0) prev.blockedFlocks += 1;
      prev.overdueRounds += r.overdueRounds;
      prev.mortality7d += r.mortality7d;
      if (r.latestFcr != null) prev.fcrVals.push(Number(r.latestFcr));
      barns.set(r.barn, prev);
    }

    const barnSummary = [...barns.values()].map((b) => ({
      barn: b.barn,
      flockCount: b.flockCount,
      blockedFlocks: b.blockedFlocks,
      overdueRounds: b.overdueRounds,
      mortality7d: b.mortality7d,
      avgFcr: b.fcrVals.length ? Number((b.fcrVals.reduce((s, x) => s + x, 0) / b.fcrVals.length).toFixed(2)) : null,
    }));
    const farmHealthScore = rows.length
      ? Math.round(100 - (rows.reduce((sum, r) => sum + Number(r.riskScore || 0), 0) / rows.length))
      : 100;
    const overdueCheckins = rows.filter((r) => Number(r.overdueRounds || 0) > 0).length;
    const highWeightVar = rows.filter((r) => Math.abs(Number(r.weightDeviationPct || 0)) >= 8).length;
    const noRecentVet = rows.filter((r) => {
      if (!r.latestWeighDate) return true;
      const ms = new Date(r.latestWeighDate).getTime();
      return !Number.isFinite(ms) || Date.now() - ms > 14 * 86400000;
    }).length;
    const elevatedMortalityPreview = rows.filter((r) => (r.mortality24hDeltaPct || 0) > 0.5).length;
    const healthScoreContributors = [
      overdueCheckins > 0 ? `Late check-ins (${overdueCheckins} flock${overdueCheckins === 1 ? "" : "s"})` : null,
      highWeightVar > 0 ? `Weight variance (${highWeightVar} flock${highWeightVar === 1 ? "" : "s"})` : null,
      noRecentVet > 0 ? `No recent weigh-in / vet visit (${noRecentVet})` : null,
      elevatedMortalityPreview > 0
        ? `Elevated mortality trend (${elevatedMortalityPreview})`
        : null,
    ]
      .filter(Boolean)
      .slice(0, 3);
    const worstDeclining = [...rows]
      .sort((a, b) => (b.mortality24hDeltaPct || 0) - (a.mortality24hDeltaPct || 0))[0] ?? null;
    const mostImproved = [...rows]
      .sort((a, b) => (Number(b.weightDeviationPct || 0) - Number(a.weightDeviationPct || 0)))[0] ?? null;

    const insights = [];
    const barnByWeight = new Map();
    for (const r of rows) {
      const prev = barnByWeight.get(r.barn) ?? { sum: 0, count: 0 };
      if (r.weightDeviationPct != null) {
        prev.sum += Number(r.weightDeviationPct);
        prev.count += 1;
      }
      barnByWeight.set(r.barn, prev);
    }
    const barnAvgs = [...barnByWeight.entries()]
      .map(([barn, v]) => ({ barn, avgWeightDev: v.count ? v.sum / v.count : 0 }))
      .sort((a, b) => b.avgWeightDev - a.avgWeightDev);
    if (barnAvgs.length >= 2) {
      const best = barnAvgs[0];
      const worst = barnAvgs[barnAvgs.length - 1];
      const gap = best.avgWeightDev - worst.avgWeightDev;
      if (gap >= 4) {
        insights.push(`Barn ${worst.barn} underperforming vs Barn ${best.barn} (${Math.abs(gap).toFixed(1)}% avg weight gap)`);
      }
    }
    const elevatedMortality = rows.filter((r) => (r.mortality24hDeltaPct || 0) > 0.5).length;
    if (elevatedMortality >= 2) insights.push("Multiple flocks showing elevated mortality");

    const staleWeighIns = rows.filter((r) => {
      if (!r.latestWeighDate) return true;
      const ms = new Date(r.latestWeighDate).getTime();
      return !Number.isFinite(ms) || Date.now() - ms > 14 * 86400000;
    }).length;
    if (staleWeighIns > 0) {
      insights.push(
        `${staleWeighIns} flock${staleWeighIns !== 1 ? "s have" : " has"} no weigh-in within 14 days — schedule a vet visit`
      );
    }
    const belowTarget = rows.filter((r) => (r.weightDeviationPct ?? 0) < -5).length;
    if (belowTarget >= 2) {
      insights.push(`${belowTarget} flocks are more than 5% below target weight for age`);
    }
    const fcrAboveTarget = rows.filter(
      (r) => r.latestFcr != null && r.latestFcr > (r.expectedFcrRange?.max ?? 999)
    ).length;
    if (fcrAboveTarget >= 2) {
      insights.push(`${fcrAboveTarget} flocks have FCR above the breed target band for age`);
    }

    const growthInsights = [];
    const insightSeverityRank = { critical: 3, warn: 2, info: 1 };
    for (const r of rows) {
      if (r.daysSinceWeighIn == null) {
        growthInsights.push({
          id: `stale-none-${r.flockId}`,
          severity: "critical",
          flockId: String(r.flockId),
          flockLabel: r.label,
          category: "weigh_in",
          message: `${r.label} has no weigh-in on record — schedule a weight sample`,
        });
      } else if (r.daysSinceWeighIn > 14) {
        growthInsights.push({
          id: `stale-${r.flockId}`,
          severity: "warn",
          flockId: String(r.flockId),
          flockLabel: r.label,
          category: "weigh_in",
          message: `${r.label} — last weigh-in ${r.daysSinceWeighIn} days ago`,
        });
      }
      if ((r.weightDeviationPct ?? 0) < -5) {
        growthInsights.push({
          id: `wt-${r.flockId}`,
          severity: (r.weightDeviationPct ?? 0) < -10 ? "critical" : "warn",
          flockId: String(r.flockId),
          flockLabel: r.label,
          category: "weigh_in",
          message: `${r.label} is ${Math.abs(Number(r.weightDeviationPct)).toFixed(1)}% below target weight (day ${r.ageDays})`,
        });
      }
      if (r.latestFcr != null && r.latestFcr > (r.expectedFcrRange?.max ?? 999)) {
        growthInsights.push({
          id: `fcr-${r.flockId}`,
          severity: r.fcrStatus === "warning" ? "critical" : "warn",
          flockId: String(r.flockId),
          flockLabel: r.label,
          category: "fcr",
          message: `${r.label} FCR ${Number(r.latestFcr).toFixed(2)} above target max ${Number(r.expectedFcrRange.max).toFixed(2)}`,
        });
      }
      if (r.fcrStatus === "warning" && (r.feedToDateKg ?? 0) > 0) {
        growthInsights.push({
          id: `feed-${r.flockId}`,
          severity: "warn",
          flockId: String(r.flockId),
          flockLabel: r.label,
          category: "feed",
          message: `${r.label} — ${Number(r.feedToDateKg).toLocaleString()} kg feed to date; review wastage and drinkers`,
        });
      }
      const projDelta = r.projections?.projectedHarvestDeltaPct;
      if (projDelta != null && projDelta < -5) {
        growthInsights.push({
          id: `proj-${r.flockId}`,
          severity: "warn",
          flockId: String(r.flockId),
          flockLabel: r.label,
          category: "projection",
          message: `${r.label} projected harvest weight ${projDelta}% below breed target at day 42`,
        });
      }
    }
    growthInsights.sort(
      (a, b) => (insightSeverityRank[b.severity] ?? 0) - (insightSeverityRank[a.severity] ?? 0)
    );

    let totalBiomassKg = 0;
    let estimatedFairValueSum = 0;
    let approvedValuationTotalRwf = 0;
    let totalFeedToDateKg = 0;
    let feedPerBirdSum = 0;
    let feedPerBirdCount = 0;
    let flocksAboveTargetFcr = 0;
    for (const r of rows) {
      if (r.biomassKg != null) totalBiomassKg += Number(r.biomassKg);
      if (r.estimatedFairValueRwf != null) estimatedFairValueSum += Number(r.estimatedFairValueRwf);
      if (r.lastValuationSnapshotRwf != null) approvedValuationTotalRwf += Number(r.lastValuationSnapshotRwf);
      if (r.feedToDateKg != null) totalFeedToDateKg += Number(r.feedToDateKg);
      if (r.feedPerBirdKg != null) {
        feedPerBirdSum += Number(r.feedPerBirdKg);
        feedPerBirdCount += 1;
      }
      if (r.latestFcr != null && r.latestFcr > (r.expectedFcrRange?.max ?? 999)) {
        flocksAboveTargetFcr += 1;
      }
    }

    res.json({
      flocks: rows.sort((a, b) => Number(b.riskScore || 0) - Number(a.riskScore || 0)),
      barns: barnSummary,
      insights,
      growthInsights: growthInsights.slice(0, 12),
      farmHealthScore,
      healthScoreContributors,
      mostImprovedFlockId: mostImproved?.flockId ?? null,
      worstDecliningFlockId: worstDeclining?.flockId ?? null,
      farmTotals: {
        totalBiomassKg: Number(totalBiomassKg.toFixed(1)),
        estimatedFairValueRwf:
          referencePricing.netFairValuePerKg != null && estimatedFairValueSum > 0
            ? Math.round(estimatedFairValueSum)
            : null,
        referenceMarketPriceRwfPerKg: referencePricing.marketPricePerKg,
        approvedValuationTotalRwf: approvedValuationTotalRwf > 0 ? Math.round(approvedValuationTotalRwf) : null,
        totalFeedToDateKg: Number(totalFeedToDateKg.toFixed(1)),
        avgFeedPerBirdKg:
          feedPerBirdCount > 0 ? Number((feedPerBirdSum / feedPerBirdCount).toFixed(3)) : null,
        flocksAboveTargetFcr,
      },
    });
  } catch (e) {
    console.error("[ERROR]", "[db] GET /api/farm/ops-board:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Unable to build operations board." });
  }
});

app.get(
  "/api/farm/insights",
  requireAuth,
  requireFarmAccess,
  requireAnyPageAccess(["dashboard_laborer", "dashboard_vet", "dashboard_management", "farm_inventory", "farm_feed"]),
  requireAction("flock.view"),
  async (req, res) => {
    try {
      // Prefer lightweight reuse: callers often already have ops-board; accept optional body? No — GET.
      // Build from DB the same way ops-board does is heavy; instead return rule insights from
      // a compact flock risk query when available, else empty.
      if (!hasDb()) {
        res.json({ insights: [] });
        return;
      }
      const companyId = req.authUser?.companyId;
      // Use recent ops-board computation via internal fetch pattern: query flock status cache if present.
      // Fallback: pull active flocks from memory/DB similarly to recovery overview.
      let flocks = [];
      try {
        const scopeSql = companyId
          ? `SELECT id::text, label, placement_date, status FROM poultry_flocks WHERE status <> 'archived' AND company_id = $1::uuid LIMIT 200`
          : `SELECT id::text, label, placement_date, status FROM poultry_flocks WHERE status <> 'archived' LIMIT 200`;
        const params = companyId ? [companyId] : [];
        const fr = await dbQuery(scopeSql, params);
        flocks = (fr.rows || []).map((r) => ({
          id: r.id,
          flockId: r.id,
          label: r.label,
          overdueRounds: 0,
        }));
      } catch {
        flocks = [];
      }

      let stock = [];
      try {
        const sr = await dbQuery(
          `SELECT feed_type AS "feedType",
                  COALESCE(SUM(CASE WHEN direction = 'in' THEN quantity_kg ELSE -quantity_kg END), 0)::float AS "balanceKg"
           FROM farm_inventory_transactions
           WHERE ($1::uuid IS NULL OR company_id = $1::uuid)
           GROUP BY feed_type
           HAVING COALESCE(SUM(CASE WHEN direction = 'in' THEN quantity_kg ELSE -quantity_kg END), 0) > 0`,
          [companyId || null]
        );
        stock = (sr.rows || []).map((r) => ({
          feedType: r.feedType,
          balanceKg: Number(r.balanceKg || 0),
          // Proxy daily use: 5% of balance / day floors poorly; use 14kg/day default when unknown
          avgDailyUseKg: Math.max(10, Number(r.balanceKg || 0) * 0.08),
        }));
      } catch {
        stock = [];
      }

      const insights = buildFarmInsights({ flocks, stock });
      res.json({ insights, generatedAt: new Date().toISOString() });
    } catch (e) {
      console.error("[ERROR]", "[db] GET /api/farm/insights:", e instanceof Error ? e.message : e);
      res.status(503).json({ error: "Unable to build insights." });
    }
  }
);

app.get("/api/farm/weigh-in-trends", requireAuth, requireFarmAccess, requireAnyPageAccess(["dashboard_laborer", "dashboard_vet", "dashboard_management"]), requireAction("flock.view"), async (req, res) => {
  if (!hasDb()) {
    res.status(503).json({ error: "Database unavailable. Configure DATABASE_URL." });
    return;
  }
  const scopedCompanyId = await userCompanyId(req);
  const isSuper = authIsSuperuser(req);
  const days = Math.min(365, Math.max(7, Number(req.query.days) || 90));
  const flockIdFilter = req.query.flockId != null && String(req.query.flockId).trim() !== ""
    ? String(req.query.flockId).trim()
    : null;

  const activeFlockIdsSql = isSuper
    ? `SELECT id::text FROM poultry_flocks WHERE status = 'active'`
    : `SELECT id::text FROM poultry_flocks WHERE status = 'active' AND company_id = $1::uuid`;
  const params = isSuper ? [days] : [scopedCompanyId, days];
  const daysParam = isSuper ? 1 : 2;
  let flockClause = "";
  if (flockIdFilter) {
    const flockParam = isSuper ? 2 : 3;
    flockClause = ` AND w.flock_id = $${flockParam}`;
    params.push(flockIdFilter);
  }

  const whereTail = ` AND w.weigh_date >= (CURRENT_DATE - $${daysParam}::int)${flockClause}`;
  const baseSelect = `SELECT w.flock_id::text AS "flockId",
              COALESCE(f.code, CONCAT('Flock ', LEFT(w.flock_id, 8))) AS label,
              w.weigh_date::text AS "weighDate",
              w.avg_weight_kg::float AS "avgWeightKg",
              w.age_days AS "ageDays",
              w.fcr::float AS "fcrAtSample"`;
  const baseFrom = ` FROM weigh_ins w
         LEFT JOIN poultry_flocks f ON f.id::text = w.flock_id
        WHERE w.flock_id IN (${activeFlockIdsSql})${whereTail}
        ORDER BY w.weigh_date ASC, w.flock_id`;

  try {
    let result;
    try {
      result = await dbQuery(
        `${baseSelect},
                CASE WHEN vl.id IS NOT NULL THEN 'vet_log' ELSE 'standalone' END AS source,
                vl.id::text AS "vetLogId"
           FROM weigh_ins w
           LEFT JOIN poultry_flocks f ON f.id::text = w.flock_id
           LEFT JOIN farm_vet_logs vl ON vl.weigh_in_id = w.id
          WHERE w.flock_id IN (${activeFlockIdsSql})${whereTail}
          ORDER BY w.weigh_date ASC, w.flock_id`,
        params
      );
    } catch (e) {
      if (!isPgMissingColumnError(e)) throw e;
      console.warn("[WARN]", "[db] weigh-in-trends vet-log join unavailable, using base query:", e instanceof Error ? e.message : e);
      result = await dbQuery(`${baseSelect}${baseFrom}`, params);
    }

    const points = result.rows.map((row) => {
      const ageDays = row.ageDays != null ? Number(row.ageDays) : null;
      const expectedWeightKg =
        ageDays != null && Number.isFinite(ageDays)
          ? Number(interpolateCurve(BENCHMARK_CACHE.expectedWeightByDay, ageDays).toFixed(3))
          : null;
      return {
        flockId: String(row.flockId),
        label: String(row.label ?? row.flockId),
        weighDate: String(row.weighDate),
        avgWeightKg: Number(row.avgWeightKg),
        expectedWeightKg,
        source: row.source != null ? String(row.source) : "standalone",
        vetLogId: row.vetLogId != null ? String(row.vetLogId) : null,
        ageDays,
        fcrAtSample: row.fcrAtSample != null ? Number(row.fcrAtSample) : null,
      };
    });

    res.json({ points, days });
  } catch (e) {
    console.error("[ERROR]", "[db] GET /api/farm/weigh-in-trends:", e instanceof Error ? e.message : e);
    res.status(503).json({ error: "Unable to load weigh-in trends." });
  }
});

app.use("/api/ias41", requireAuth, ias41Router);
app.use("/api/farm-sales", requireAuth, farmSalesRouter);
app.use("/api/pipeline", requireAuth, pipelineRouter);
app.use("/api/internal/erp-site-key", erpSiteKeysRouter);
app.use("/api/internal/crm", createCrmInternalRouter({ dbQuery, hasDb }));
app.use("/api/crm", requireAuth, createCrmStaffRouter({ dbQuery, hasDb }));
app.use(
  "/api/market/shop",
  createShopPublicRouter({
    dbQuery,
    hasDb,
    ipWindowRateLimitMiddleware: systemConfig.ipWindowRateLimitMiddleware,
    getAppSettingNumber: systemConfig.getAppSettingNumber,
  })
);
app.use(
  "/api/market",
  createPublicMarketRouter({
    dbQuery,
    hasDb,
    ipWindowRateLimitMiddleware: systemConfig.ipWindowRateLimitMiddleware,
    getAppSettingNumber: systemConfig.getAppSettingNumber,
    getAppSetting: systemConfig.getAppSetting,
  })
);
app.use("/api/farm-payroll", requireAuth, farmPayrollClosuresRouter);
app.use("/api/entities", clevafarmEntitiesRouter);
app.use("/api/webhooks/erpnext", erpnextWebhookRouter);
app.use("/api/webhooks/tenant-status", createTenantStatusRouter({ dbQuery, hasDb }));
app.use("/api/erpnext", requireAuth, erpnextRouter);
app.use(
  "/api/insights",
  requireAuth,
  createInsightsRouter({
    dbQuery,
    hasDb,
    appendAudit,
  })
);
app.use(
  "/api/super-admin/contracts",
  requireAuth,
  requireSuperuser,
  createSellerContractAdminRouter({ dbQuery, hasDb, appendAudit })
);
app.use("/api/shop/desk", requireAuth, createShopDeskRouter({ dbQuery, hasDb, appendAudit }));
app.use("/api/shop/butcher", requireAuth, createShopButcherRouter({ dbQuery, hasDb, appendAudit }));
app.use(
  "/api/public/contracts",
  requireAuth,
  createSellerContractPublicRouter({ dbQuery, hasDb })
);
app.use(
  "/api/analytics/recruitment",
  requireAuth,
  createRecruitmentAnalyticsRouter({
    dbQuery,
    hasDb,
    appendAudit,
    connect: () => {
      if (!dbPool) throw new Error("Database pool not configured");
      return dbPool.connect();
    },
  })
);

function scrubCompanyFromMemory(companyId) {
  const cid = String(companyId);
  const companyFlockIds = new Set(
    [...flocksById.values()]
      .filter((f) => String(f.companyId) === cid)
      .map((f) => String(f.id))
  );

  for (const [email, u] of usersByEmail.entries()) {
    if (String(u.companyId) === cid) usersByEmail.delete(email);
  }
  for (const [id, u] of usersById.entries()) {
    if (String(u.companyId) === cid) usersById.delete(id);
  }
  for (const flockId of companyFlockIds) {
    flocksById.delete(flockId);
  }

  const filterOutFlock = (row) => !companyFlockIds.has(String(row?.flockId ?? ""));
  for (const bucket of [
    roundCheckins,
    flockFeedEntries,
    mortalityEvents,
    logSchedules,
    payrollImpacts,
    flockTreatments,
    slaughterEvents,
    inventoryTransactions,
    dailyLogs,
    vetLogs,
  ]) {
    const keep = bucket.filter((row) => {
      if (row?.companyId != null) return String(row.companyId) !== cid;
      return filterOutFlock(row);
    });
    bucket.length = 0;
    bucket.push(...keep);
  }
}

app.use(
  "/api/auth/cleva",
  createClevaAuthRouter({
    hasDb,
    dbQuery,
    sessions,
    newSessionId,
    hashPassword,
    upsertUser,
    persistUserToDb,
    sanitizeUser,
    appendAudit,
    findUserByEmail,
    usersById,
    defaultCompanyId: DEFAULT_COMPANY_ID,
  })
);

app.use(
  "/api",
  createSaasRouter({
    dbQuery,
    hasDb,
    requireAuth,
    requireSuperuser,
    hashPassword,
    newSessionId,
    sessions,
    persistUserToDb,
    upsertUser,
    sanitizeUser,
    appendAudit,
    findUserByEmail,
    usersById,
    scrubCompanyFromMemory,
    dbPool,
  })
);

app.use(
  "/api/signups",
  createSignupsRouter({
    dbQuery,
    hasDb,
    requireAuth,
    appendAudit,
    usersById,
  })
);

// FIX: generic 404 handler
app.use((_req, res) => {
  res.status(404).json({ status: "error", message: "Not Found" });
});

// FIX: generic error handler
app.use((err, _req, res, _next) => {
  console.error("[ERROR]", err);
  res.status(err?.status || 500).json({
    status: "error",
    message: err?.message || "Internal Server Error",
  });
});

(async () => {
  try {
    const migration = await runMigrations({ maxAttempts: 5, baseDelayMs: 1000 });
    if (migration.ok) {
      console.log("[INFO]", `[startup] migrations complete (attempt ${migration.attempts ?? 1})`);
    } else {
      console.error("[ERROR]", `[startup] migrations complete with failures: ${migration.failedCount}`);
      if (process.env.NODE_ENV === "production") {
        console.error("[ERROR]", "[startup] refusing to continue in production with failed migrations");
        process.exit(1);
      }
    }
  } catch (e) {
    const transient = Boolean(e?.transient);
    const code = e?.code ? String(e.code) : "";
    console.error(
      "[ERROR]",
      `[startup] migration error${code ? ` (${code})` : ""}: ${e instanceof Error ? e.message : String(e)}`
    );
    if (process.env.NODE_ENV === "production") {
      console.error(
        "[ERROR]",
        `[startup] refusing to continue in production after ${transient ? "transient-retry-exhausted" : "non-transient"} migration failure`
      );
      process.exit(1);
    }
  }

  initIas41Service(dbQuery, hasDb);
  initFarmSalesRouter(dbQuery, hasDb);
  initPipelineRouter(dbQuery, hasDb, appendAudit, withDbTransaction);
  initCrmBridge(dbQuery);
  initFarmPayrollClosuresRouter(dbQuery, hasDb);
  const runAutoDraftLots = () => {
    if (!hasDb()) return;
    autoDraftReadyLots(dbQuery)
      .then((r) => {
        if (r.drafted.length) {
          console.log("[INFO]", `[market] auto-drafted ${r.drafted.length} ready lots`);
        }
      })
      .catch((e) => {
        console.error("[ERROR]", "[market] auto-draft lots:", e instanceof Error ? e.message : e);
      });
  };
  setInterval(() => {
    if (hasDb()) {
      processClevaFarmOutbox(25).catch((e) => {
        console.error("[ERROR]", "[clevafarm-worker] background run:", e instanceof Error ? e.message : e);
      });
      processCrmOutbox(20).catch((e) => {
        console.error("[ERROR]", "[crm] outbox:", e instanceof Error ? e.message : e);
      });
    }
  }, 45 * 1000);
  setInterval(runAutoDraftLots, 15 * 60 * 1000);
  setTimeout(runAutoDraftLots, 20 * 1000);

  if (hasDb()) {
    try {
      await systemConfig.refreshSystemConfigFromDatabase(dbQuery, hasDb);
    } catch (e) {
      console.error("[ERROR]", "[startup] system config load:", e instanceof Error ? e.message : e);
    }
    try {
      const loaded = await syncUsersFromDbToMemory();
      const ensuredSuperusers = await ensureRequiredProductionSuperusers();
      if (DEMO_USERS_ENABLED) {
        ensureDemoUsersForNonProd();
      }
      if (loaded === 0 && DEMO_USERS_ENABLED) {
        let seeded = 0;
        ensureDemoUsersForNonProd();
        for (const u of usersById.values()) {
          seeded += 1;
          if (isPersistableUuid(String(u.id))) {
            try {
              await persistUserToDb(u);
            } catch (e) {
              console.error("[ERROR]", "[startup] user seed persist:", e instanceof Error ? e.message : e);
            }
          }
        }
        console.log("[INFO]", `[startup] users seeded (demo fallback): ${seeded}`);
      }
      console.log(
        "[INFO]",
        `[startup] users loaded from db: ${loaded}, required superusers ensured: ${ensuredSuperusers}, in-memory total: ${usersById.size}`
      );
    } catch (e) {
      console.error("[ERROR]", "[startup] user sync load:", e instanceof Error ? e.message : e);
      if (DEMO_USERS_ENABLED && usersById.size === 0) {
        ensureDemoUsersForNonProd();
        console.log("[INFO]", `[startup] users seeded after sync error (demo mode): ${usersById.size}`);
      }
    }
    try {
      console.log("[INFO]", `[startup] sessions loaded from db: ${await sessions.load()}`);
    } catch (e) {
      console.error("[ERROR]", "[startup] session load, everyone has to sign in again:", e instanceof Error ? e.message : e);
    }
    try {
      const backfilled = await backfillAuditEventsToDb();
      if (backfilled > 0) {
        console.log("[INFO]", `[startup] audit backfill complete: ${backfilled}`);
      }
    } catch (e) {
      console.error("[ERROR]", "[startup] audit backfill:", e instanceof Error ? e.message : e);
    }
    try {
      await syncFlocksFromDbToMemory();
      console.log("[INFO]", `[startup] flocks loaded from db: ${flocksById.size}`);
    } catch (e) {
      console.error("[ERROR]", "[startup] initial flock sync failed:", e instanceof Error ? e.message : e);
    }
  }
  app.listen(PORT, () => {
    console.log("[INFO]", `Clevafarm API listening on port ${PORT}`);
  });
})().catch((e) => {
  console.error("[ERROR]", "[startup] fatal:", e instanceof Error ? e.message : e);
  process.exit(1);
});

// Keep-alive ping — prevents Render free tier from sleeping
if (process.env.NODE_ENV === "production" && process.env.RENDER_EXTERNAL_URL) {
  const PING_INTERVAL = 14 * 60 * 1000; // every 14 minutes
  setInterval(async () => {
    try {
      await fetch(`${process.env.RENDER_EXTERNAL_URL}/health`);
      // PROD-SAFE: sanitized logging
      console.log("[INFO]", "[keep-alive] ping sent");
    } catch (e) {
      // PROD-SAFE: sanitized logging
      console.error("[ERROR]", "[keep-alive] ping failed");
    }
  }, PING_INTERVAL);
}
