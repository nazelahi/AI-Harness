import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { NextFunction, Request, Response } from "express";
import { readKvFromDb, writeKvToDb, resolveDataDir } from "./db.ts";
import { redactSecrets } from "./secrets.ts";

export type PasscodeKind = "pin4" | "passphrase";

export interface AuthFileData {
  version: 1;
  salt: string;
  hash: string;
  claimed_at: number;
  kind?: PasscodeKind;
  generation?: number;
}

export interface AuthStatus {
  local: boolean;
  authenticated: boolean;
  requires_auth: boolean;
  mode: "env_token" | "claimed" | "unclaimed";
  claimed: boolean;
  passcode_kind: PasscodeKind | "token" | null;
  require_passphrase: boolean;
}

export interface SessionPayload {
  sub: string;
  jti: string;
  iat: number;
  exp: number;
  gen?: number;
}

const TOKEN_TTL_SEC = 12 * 3600;

export function isLoopbackAddress(addr: string | undefined | null): boolean {
  if (!addr) return false;
  const raw = addr.trim().toLowerCase();
  return raw === "127.0.0.1" || raw === "::1" || raw === "::ffff:127.0.0.1";
}

function isLoopbackHostHeader(host: string | undefined | null): boolean {
  if (!host) return false;
  const h = host.trim().toLowerCase().replace(/:\d+$/, "");
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]" || h === "::1";
}

/**
 * Only treats a connection as local direct localhost access if the TCP peer
 * is loopback AND there are no reverse-proxy forwarding headers AND Host is loopback.
 * That guarantees proxied external traffic (even hitting 127.0.0.1 locally via nginx)
 * is still treated as remote and requires authentication.
 */
export function isLocalDirectRequest(req: {
  socket?: { remoteAddress?: string | null };
  headers?: Record<string, string | string[] | undefined>;
}): boolean {
  const ip = req.socket?.remoteAddress;
  if (!isLoopbackAddress(ip)) return false;
  const h = req.headers || {};
  if (
    h["x-forwarded-for"] ||
    h["x-forwarded-host"] ||
    h["x-forwarded-proto"] ||
    h["forwarded"] ||
    h["x-real-ip"] ||
    h["cf-connecting-ip"]
  ) {
    return false;
  }
  const host = Array.isArray(h.host) ? h.host[0] : h.host;
  return isLoopbackHostHeader(host);
}

function isTrustedProxyPeer(addr: string | undefined | null): boolean {
  // X-Forwarded-For is only honoured when a proxy is explicitly declared, so a
  // peer on the LAN cannot choose its own rate-limit / lockout key.
  const trustProxy = (process.env.CALIBRAIN_TRUST_PROXY || process.env.TRUST_PROXY || "").trim();
  if (trustProxy !== "1") return false;
  if (!addr) return false;
  const raw = addr.trim().toLowerCase().replace(/^::ffff:/, "");
  if (raw === "127.0.0.1" || raw === "::1" || raw === "localhost") return true;
  if (raw.startsWith("10.") || raw.startsWith("192.168.")) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(raw)) return true;
  if (raw.startsWith("fc") || raw.startsWith("fd")) return true;
  return false;
}

export function clientIpOf(req: Request): string {
  const remoteAddr = req.socket?.remoteAddress || "unknown";
  if (isTrustedProxyPeer(remoteAddr)) {
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.trim()) {
      return xff.split(",")[0].trim();
    }
  }
  return remoteAddr;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export class RateLimiter {
  private hits = new Map<string, number[]>();
  private windowMs: number;
  private maxHits: number;

  constructor(windowMs: number, maxHits: number) {
    this.windowMs = windowMs;
    this.maxHits = maxHits;
  }

  check(key: string, nowMs = Date.now()): { allowed: boolean; remaining: number; retryAfterSec: number } {
    const cutoff = nowMs - this.windowMs;
    const arr = (this.hits.get(key) || []).filter((t) => t > cutoff);
    if (arr.length >= this.maxHits) {
      const oldest = arr[0] || nowMs;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      this.hits.set(key, arr);
      return { allowed: false, remaining: 0, retryAfterSec };
    }
    arr.push(nowMs);
    this.hits.set(key, arr);
    if (this.hits.size > 2000) {
      for (const [k, tsList] of this.hits.entries()) {
        if (!tsList.length || tsList[tsList.length - 1] <= cutoff) {
          this.hits.delete(k);
        }
      }
    }
    return { allowed: true, remaining: Math.max(0, this.maxHits - arr.length), retryAfterSec: 0 };
  }
}

const MAX_FAILS_BEFORE_LOCKOUT = 5;
const MAX_LOCKOUT_SEC = 900;

export class AuthLockoutError extends Error {
  retryAfterSec: number;
  constructor(retryAfterSec: number) {
    super(`Too many failed passcode attempts; retry in ${retryAfterSec}s`);
    this.name = "AuthLockoutError";
    this.retryAfterSec = retryAfterSec;
  }
}

export function validatePasscodeFormat(passcode: string): { ok: true; clean: string; kind: PasscodeKind } | { ok: false; error: string } {
  const clean = (passcode || "").trim();
  const requirePassphrase = (process.env.CALIBRAIN_REQUIRE_PASSPHRASE || "").trim() === "1";
  if (!requirePassphrase && /^\d{4}$/.test(clean)) return { ok: true, clean, kind: "pin4" };
  if (clean.length >= 8) return { ok: true, clean, kind: "passphrase" };
  return {
    ok: false,
    error: requirePassphrase
      ? "Enter a passcode of at least 8 characters"
      : "Enter a 4-digit PIN or a passcode of at least 8 characters",
  };
}

export class AuthManager {
  private authFilePath: string;
  private revokedPath: string;
  private lockoutsPath: string;
  private signingSecret: string;
  private revokedJtis = new Map<string, number>();
  private claimedRecord: AuthFileData | null = null;
  private authFileCorrupt = false;
  private credentialGeneration = 0;
  private failByIp = new Map<string, { count: number; lockoutUntilMs: number; lastFailMs?: number }>();

  constructor(opts: { authFilePath?: string; signingSecret?: string } = {}) {
    const defaultDir = resolveDataDir();
    this.authFilePath = opts.authFilePath || path.join(defaultDir, "auth.json");
    this.revokedPath = `${this.authFilePath}.revoked.json`;
    this.lockoutsPath = `${this.authFilePath}.lockouts.json`;
    let secret = (opts.signingSecret || process.env.CALIBRAIN_SESSION_SECRET?.trim() || "").trim();
    if (secret.length < 32) {
      const persisted = readKvFromDb("session_signing_secret")?.trim();
      if (persisted && persisted.length >= 32) {
        secret = persisted;
      } else {
        secret = crypto.randomBytes(32).toString("hex");
        writeKvToDb("session_signing_secret", secret);
      }
    }
    this.signingSecret = secret;
    this.loadClaimed();
    this.loadRevoked();
    this.loadLockouts();
  }

  private get envAccessToken(): string {
    return (process.env.CALIBRAIN_ACCESS_TOKEN || "").trim();
  }

  private loadClaimed(): void {
    this.authFileCorrupt = false;
    try {
      if (!fs.existsSync(this.authFilePath)) {
        this.claimedRecord = null;
        return;
      }
      const parsed = JSON.parse(fs.readFileSync(this.authFilePath, "utf8")) as AuthFileData;
      if (parsed && parsed.salt && parsed.hash) {
        this.claimedRecord = parsed;
        this.credentialGeneration = Number(parsed.generation || 1);
      } else {
        this.authFileCorrupt = true;
        this.claimedRecord = null;
      }
    } catch (err: any) {
      if (err?.code !== "ENOENT") this.authFileCorrupt = true;
      this.claimedRecord = null;
    }
  }

  private saveClaimed(record: AuthFileData): void {
    const dir = path.dirname(this.authFilePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.authFilePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.authFilePath);
    try {
      fs.chmodSync(this.authFilePath, 0o600);
    } catch {
      // ignore chmod failures on unsupported filesystems
    }
    this.claimedRecord = record;
  }

  private loadRevoked(): void {
    try {
      if (!fs.existsSync(this.revokedPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.revokedPath, "utf8"));
      if (!Array.isArray(parsed)) return;
      const nowSec = Math.floor(Date.now() / 1000);
      for (const entry of parsed) {
        if (entry && typeof entry.jti === "string" && typeof entry.exp === "number" && entry.exp > nowSec) {
          this.revokedJtis.set(entry.jti, entry.exp);
        }
      }
      this.pruneRevoked();
    } catch {
      // Ignore corrupt revocation file; do not block startup.
    }
  }

  private saveRevoked(): void {
    try {
      const dir = path.dirname(this.revokedPath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.revokedPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Array.from(this.revokedJtis.entries()).map(([jti, exp]) => ({ jti, exp })), null, 2), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, this.revokedPath);
    } catch {
      // Best-effort persistence; in-memory revocation still applies this process.
    }
  }

  private pruneRevoked(): void {
    const nowSec = Math.floor(Date.now() / 1000);
    for (const [jti, exp] of this.revokedJtis.entries()) {
      if (exp <= nowSec) this.revokedJtis.delete(jti);
    }
    if (this.revokedJtis.size > 2000) {
      const entries = Array.from(this.revokedJtis.entries()).sort((a, b) => a[1] - b[1]);
      for (let i = 0; i + 2000 < entries.length; i++) {
        this.revokedJtis.delete(entries[i][0]);
      }
    }
  }

  private loadLockouts(): void {
    try {
      if (!fs.existsSync(this.lockoutsPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.lockoutsPath, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      const now = Date.now();
      for (const [k, v] of Object.entries(parsed)) {
        const rec = v as { count?: number; lockoutUntilMs?: number; lastFailMs?: number };
        if (!rec || typeof rec.count !== "number" || typeof rec.lockoutUntilMs !== "number") continue;
        const activeLockout = rec.lockoutUntilMs > now;
        const freshFail = typeof rec.lastFailMs === "number" && now - rec.lastFailMs <= MAX_LOCKOUT_SEC * 1000;
        if (activeLockout || freshFail) {
          this.failByIp.set(k, {
            count: rec.count,
            lockoutUntilMs: rec.lockoutUntilMs,
            lastFailMs: rec.lastFailMs,
          });
        }
      }
    } catch {
      // Ignore corrupt lockout file; do not block startup.
    }
  }

  private saveLockouts(): void {
    try {
      const now = Date.now();
      const obj: Record<string, { count: number; lockoutUntilMs: number; lastFailMs?: number }> = {};
      for (const [k, v] of this.failByIp.entries()) {
        const activeLockout = v.lockoutUntilMs > now;
        const freshFail = typeof v.lastFailMs === "number" && now - v.lastFailMs <= MAX_LOCKOUT_SEC * 1000;
        if (activeLockout || freshFail) {
          obj[k] = v;
        }
      }
      if (Object.keys(obj).length === 0) {
        if (fs.existsSync(this.lockoutsPath)) fs.unlinkSync(this.lockoutsPath);
        return;
      }
      const dir = path.dirname(this.lockoutsPath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.lockoutsPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(obj), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, this.lockoutsPath);
    } catch {
      // Best-effort persistence; in-memory lockout still applies this process.
    }
  }

  private hashPasscode(passcode: string, saltHex: string): string {
    return crypto.scryptSync(passcode, Buffer.from(saltHex, "hex"), 64).toString("hex");
  }

  private hashPasscodeAsync(passcode: string, saltHex: string): Promise<string> {
    return new Promise((resolve, reject) => {
      crypto.scrypt(passcode, Buffer.from(saltHex, "hex"), 64, (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey.toString("hex"));
      });
    });
  }

  getMode(): "env_token" | "claimed" | "unclaimed" {
    if (this.envAccessToken) return "env_token";
    if (this.claimedRecord) return "claimed";
    return "unclaimed";
  }

  getPasscodeKind(): PasscodeKind | "token" | null {
    if (this.envAccessToken) return "token";
    if (this.claimedRecord) {
      return this.claimedRecord.kind === "pin4" ? "pin4" : "passphrase";
    }
    return null;
  }

  issueSessionToken(sub = "operator", gen = this.credentialGeneration): { token: string; expiresAt: number } {
    const now = Math.floor(Date.now() / 1000);
    const payload: SessionPayload = {
      sub,
      jti: crypto.randomBytes(16).toString("hex"),
      iat: now,
      exp: now + TOKEN_TTL_SEC,
      gen,
    };
    const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sig = crypto.createHmac("sha256", this.signingSecret).update(body).digest("base64url");
    return { token: `cb1.${body}.${sig}`, expiresAt: payload.exp };
  }

  verifyToken(rawToken: string | undefined | null): SessionPayload | null {
    const token = (rawToken || "").trim();
    if (!token) return null;

    if (this.envAccessToken && timingSafeEqualStr(token, this.envAccessToken)) {
      const now = Math.floor(Date.now() / 1000);
      return { sub: "env_operator", jti: "env", iat: now, exp: now + TOKEN_TTL_SEC };
    }

    const parts = token.split(".");
    if (parts.length !== 3 || parts[0] !== "cb1") return null;
    const [, body, sig] = parts;
    const expectedSig = crypto.createHmac("sha256", this.signingSecret).update(body).digest("base64url");
    if (!timingSafeEqualStr(sig, expectedSig)) return null;

    try {
      const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionPayload;
      if (!payload || !payload.jti || typeof payload.exp !== "number") return null;
      if (payload.exp <= Math.floor(Date.now() / 1000)) return null;
      if (this.revokedJtis.has(payload.jti)) return null;
      if (this.claimedRecord && payload.gen !== this.credentialGeneration) return null;
      return payload;
    } catch {
      return null;
    }
  }

  revokeToken(rawToken: string | undefined | null): boolean {
    const payload = this.verifyToken(rawToken);
    if (payload?.jti && payload.jti !== "env") {
      this.revokedJtis.set(payload.jti, payload.exp);
      this.pruneRevoked();
      this.saveRevoked();
      return true;
    }
    return false;
  }

  extractBearer(req: { headers?: Record<string, string | string[] | undefined>; url?: string }): string | null {
    const auth = req.headers?.authorization;
    const headerVal = Array.isArray(auth) ? auth[0] : auth;
    if (headerVal && /^Bearer\s+/i.test(headerVal)) {
      return headerVal.replace(/^Bearer\s+/i, "").trim();
    }
    const xTok = req.headers?.["x-calibrain-token"];
    if (typeof xTok === "string" && xTok.trim()) return xTok.trim();
    const wsProto = req.headers?.["sec-websocket-protocol"];
    const wsProtoStr = Array.isArray(wsProto) ? wsProto.join(",") : wsProto;
    if (wsProtoStr) {
      for (const part of wsProtoStr.split(",")) {
        const p = part.trim();
        if (p.startsWith("cbauth.")) {
          try {
            const decoded = Buffer.from(p.slice("cbauth.".length), "base64url").toString("utf8").trim();
            if (decoded) return decoded;
          } catch {
            // ignore malformed subprotocol token
          }
        }
      }
    }
    // Intentionally no ?token= query-string auth: tokens in URLs leak into
    // browser history, proxy/access logs and Referer headers. Bearer header,
    // X-Calibrain-Token header and the WS cbauth.* subprotocol are the only
    // accepted transports.
    return null;
  }

  isAuthenticatedRequest(req: {
    socket?: { remoteAddress?: string | null };
    headers?: Record<string, string | string[] | undefined>;
    url?: string;
  }): boolean {
    if (isLocalDirectRequest(req)) return true;
    const tok = this.extractBearer(req);
    return this.verifyToken(tok) !== null;
  }

  getStatus(req: {
    socket?: { remoteAddress?: string | null };
    headers?: Record<string, string | string[] | undefined>;
    url?: string;
  }): AuthStatus {
    const local = isLocalDirectRequest(req);
    const mode = this.getMode();
    const authenticated = local ? true : this.verifyToken(this.extractBearer(req)) !== null;
    return {
      local,
      authenticated,
      requires_auth: !local,
      mode,
      claimed: mode !== "unclaimed",
      passcode_kind: this.getPasscodeKind(),
      require_passphrase: (process.env.CALIBRAIN_REQUIRE_PASSPHRASE || "").trim() === "1",
    };
  }

  private assertNotLockedOut(clientKey = "global", now = Date.now()): void {
    const rec = this.failByIp.get(clientKey);
    if (rec && rec.lockoutUntilMs > now) {
      throw new AuthLockoutError(Math.max(1, Math.ceil((rec.lockoutUntilMs - now) / 1000)));
    }
  }

  private recordFailure(clientKey = "global", now = Date.now(), label = "Invalid passcode"): never {
    if (this.failByIp.size > 2000) {
      for (const [k, v] of this.failByIp.entries()) {
        const lastFailMs = (v as { lastFailMs?: number }).lastFailMs ?? 0;
        if (v.lockoutUntilMs <= now && (!lastFailMs || now - lastFailMs > MAX_LOCKOUT_SEC * 1000)) {
          this.failByIp.delete(k);
        }
        if (this.failByIp.size <= 1500) break;
      }
    }
    const prev = this.failByIp.get(clientKey) as { count: number; lockoutUntilMs: number; lastFailMs?: number } | undefined;
    const expiredLockout = Boolean(prev && prev.lockoutUntilMs > 0 && prev.lockoutUntilMs <= now);
    const staleFailures = Boolean(prev?.lastFailMs && now - prev.lastFailMs > MAX_LOCKOUT_SEC * 1000);
    const cur = !prev || expiredLockout || staleFailures
      ? { count: 0, lockoutUntilMs: 0, lastFailMs: now }
      : { count: prev.count, lockoutUntilMs: prev.lockoutUntilMs, lastFailMs: now };
    cur.count += 1;
    if (cur.count >= MAX_FAILS_BEFORE_LOCKOUT) {
      const retrySec = Math.min(MAX_LOCKOUT_SEC, 60 * Math.pow(2, cur.count - MAX_FAILS_BEFORE_LOCKOUT));
      cur.lockoutUntilMs = now + retrySec * 1000;
      this.failByIp.set(clientKey, cur as { count: number; lockoutUntilMs: number; lastFailMs?: number });
      this.saveLockouts();
      throw new AuthLockoutError(retrySec);
    }
    this.failByIp.set(clientKey, cur as { count: number; lockoutUntilMs: number; lastFailMs?: number });
    this.saveLockouts();
    const left = MAX_FAILS_BEFORE_LOCKOUT - cur.count;
    throw new Error(cur.count >= 2 ? `${label} (${left} attempt${left === 1 ? "" : "s"} left)` : label);
  }

  private clearFailures(clientKey?: string): void {
    if (clientKey) this.failByIp.delete(clientKey);
    else this.failByIp.clear();
    this.saveLockouts();
  }

  claim(passcode: string): { token: string; expiresAt: number } {
    if (this.authFileCorrupt) throw new Error("Authentication store is corrupt; refusing to claim");
    if (this.envAccessToken) {
      throw new Error("Operator passcode is already managed by CALIBRAIN_ACCESS_TOKEN");
    }
    if (this.claimedRecord) {
      throw new Error("Operator access is already claimed; sign in with your passcode");
    }
    const parsed = validatePasscodeFormat(passcode);
    if (!parsed.ok) {
      throw new Error(parsed.error);
    }
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = this.hashPasscode(parsed.clean, salt);
    const generation = (this.credentialGeneration || 0) + 1;
    this.credentialGeneration = generation;
    this.saveClaimed({ version: 1, salt, hash, claimed_at: Date.now() / 1000, kind: parsed.kind, generation });
    this.clearFailures();
    return this.issueSessionToken("operator", generation);
  }

  login(passcode: string, clientKey = "global"): { token: string; expiresAt: number } {
    if (this.authFileCorrupt) throw new Error("Authentication store is corrupt; refusing to log in");
    const now = Date.now();
    this.assertNotLockedOut(clientKey, now);
    const clean = (passcode || "").trim();
    if (!clean) throw new Error("Passcode is required");
    if (this.envAccessToken) {
      if (!timingSafeEqualStr(clean, this.envAccessToken)) {
        this.recordFailure(clientKey, now, "Invalid operator access token");
      }
      this.clearFailures(clientKey);
      return this.issueSessionToken("env_operator");
    }
    if (!this.claimedRecord) {
      throw new Error("Operator passcode has not been configured yet");
    }
    const computed = this.hashPasscode(clean, this.claimedRecord.salt);
    if (!timingSafeEqualStr(computed, this.claimedRecord.hash)) {
      this.recordFailure(clientKey, now, "Invalid passcode");
    }
    this.clearFailures(clientKey);
    return this.issueSessionToken("operator");
  }

  changePasscode(
    currentPasscode: string | null,
    newPasscode: string,
    bypassCurrentCheck = false,
    clientKey = "global",
  ): { token: string; expiresAt: number } {
    if (this.authFileCorrupt) throw new Error("Authentication store is corrupt; refusing to change passcode");
    if (this.envAccessToken) {
      throw new Error("Operator passcode is managed by CALIBRAIN_ACCESS_TOKEN");
    }
    const now = Date.now();
    if (this.claimedRecord && !bypassCurrentCheck) {
      this.assertNotLockedOut(clientKey, now);
      const cur = (currentPasscode || "").trim();
      if (!cur) throw new Error("Current passcode is required");
      const computed = this.hashPasscode(cur, this.claimedRecord.salt);
      if (!timingSafeEqualStr(computed, this.claimedRecord.hash)) {
        this.recordFailure(clientKey, now, "Current passcode is incorrect");
      }
      this.clearFailures(clientKey);
    }
    const parsed = validatePasscodeFormat(newPasscode);
    if (!parsed.ok) {
      throw new Error(parsed.error);
    }
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = this.hashPasscode(parsed.clean, salt);
    const generation = (this.credentialGeneration || 0) + 1;
    this.credentialGeneration = generation;
    this.saveClaimed({ version: 1, salt, hash, claimed_at: Date.now() / 1000, kind: parsed.kind, generation });
    this.clearFailures();
    return this.issueSessionToken("operator", generation);
  }

  async claimAsync(passcode: string): Promise<{ token: string; expiresAt: number }> {
    if (this.authFileCorrupt) throw new Error("Authentication store is corrupt; refusing to claim");
    if (this.envAccessToken) {
      throw new Error("Operator passcode is already managed by CALIBRAIN_ACCESS_TOKEN");
    }
    if (this.claimedRecord) {
      throw new Error("Operator access is already claimed; sign in with your passcode");
    }
    const parsed = validatePasscodeFormat(passcode);
    if (!parsed.ok) {
      throw new Error(parsed.error);
    }
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = await this.hashPasscodeAsync(parsed.clean, salt);
    // Re-check after async hashing so concurrent claim requests cannot overwrite the first passcode.
    if (this.authFileCorrupt) throw new Error("Authentication store is corrupt; refusing to claim");
    if (this.envAccessToken) {
      throw new Error("Operator passcode is already managed by CALIBRAIN_ACCESS_TOKEN");
    }
    if (this.claimedRecord) {
      throw new Error("Operator access is already claimed; sign in with your passcode");
    }
    const generation = (this.credentialGeneration || 0) + 1;
    this.credentialGeneration = generation;
    this.saveClaimed({ version: 1, salt, hash, claimed_at: Date.now() / 1000, kind: parsed.kind, generation });
    this.clearFailures();
    return this.issueSessionToken("operator", generation);
  }

  async loginAsync(passcode: string, clientKey = "global"): Promise<{ token: string; expiresAt: number }> {
    if (this.authFileCorrupt) throw new Error("Authentication store is corrupt; refusing to log in");
    const now = Date.now();
    this.assertNotLockedOut(clientKey, now);
    const clean = (passcode || "").trim();
    if (!clean) throw new Error("Passcode is required");
    if (this.envAccessToken) {
      if (!timingSafeEqualStr(clean, this.envAccessToken)) {
        this.recordFailure(clientKey, now, "Invalid operator access token");
      }
      this.clearFailures(clientKey);
      return this.issueSessionToken("env_operator");
    }
    if (!this.claimedRecord) {
      throw new Error("Operator passcode has not been configured yet");
    }
    const expectedGen = this.credentialGeneration;
    const record = this.claimedRecord;
    const computed = await this.hashPasscodeAsync(clean, record.salt);
    if (
      this.authFileCorrupt ||
      this.envAccessToken ||
      !this.claimedRecord ||
      this.credentialGeneration !== expectedGen ||
      this.claimedRecord.claimed_at !== record.claimed_at
    ) {
      throw new Error("Operator passcode state changed concurrently; please retry");
    }
    if (!timingSafeEqualStr(computed, record.hash)) {
      this.recordFailure(clientKey, now, "Invalid passcode");
    }
    this.clearFailures(clientKey);
    return this.issueSessionToken("operator", expectedGen);
  }

  async changePasscodeAsync(
    currentPasscode: string | null,
    newPasscode: string,
    bypassCurrentCheck = false,
    clientKey = "global",
  ): Promise<{ token: string; expiresAt: number }> {
    if (this.authFileCorrupt) throw new Error("Authentication store is corrupt; refusing to change passcode");
    if (this.envAccessToken) {
      throw new Error("Operator passcode is managed by CALIBRAIN_ACCESS_TOKEN");
    }
    const expectedGen = this.credentialGeneration;
    const expectedClaimedAt = this.claimedRecord?.claimed_at ?? null;
    const now = Date.now();
    if (this.claimedRecord && !bypassCurrentCheck) {
      this.assertNotLockedOut(clientKey, now);
      const cur = (currentPasscode || "").trim();
      if (!cur) throw new Error("Current passcode is required");
      const computed = await this.hashPasscodeAsync(cur, this.claimedRecord.salt);
      if (this.credentialGeneration !== expectedGen || (this.claimedRecord?.claimed_at ?? null) !== expectedClaimedAt) {
        throw new Error("Operator passcode state changed concurrently; please retry");
      }
      if (!timingSafeEqualStr(computed, this.claimedRecord.hash)) {
        this.recordFailure(clientKey, now, "Current passcode is incorrect");
      }
      this.clearFailures(clientKey);
    }
    const parsed = validatePasscodeFormat(newPasscode);
    if (!parsed.ok) {
      throw new Error(parsed.error);
    }
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = await this.hashPasscodeAsync(parsed.clean, salt);
    if (this.credentialGeneration !== expectedGen || (this.claimedRecord?.claimed_at ?? null) !== expectedClaimedAt) {
      throw new Error("Operator passcode state changed concurrently; please retry");
    }
    const generation = (this.credentialGeneration || 0) + 1;
    this.credentialGeneration = generation;
    this.saveClaimed({ version: 1, salt, hash, claimed_at: Date.now() / 1000, kind: parsed.kind, generation });
    this.clearFailures();
    return this.issueSessionToken("operator", generation);
  }
}

export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-XSS-Protection", "0");
  const isApi = req.path.startsWith("/api/");
  const envCsp = process.env.CSP_HEADER_VALUE?.trim();
  if (envCsp) {
    // Explicit opt-in for custom frame ancestors (e.g. embedding in a trusted host).
    res.setHeader("Content-Security-Policy", envCsp);
  } else if (process.env.DENY_IFRAME_EMBEDDING === "1") {
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
  } else {
    res.setHeader(
      "Content-Security-Policy",
      "frame-ancestors 'self' https://aistudio.google.com https://*.aistudio.google.com https://*.googleusercontent.com https://*.run.app"
    );
  }
  if (isApi) {
    res.setHeader("Cache-Control", "no-store");
  }
  next();
}

function getAllowedHostsForRequest(req: { headers?: Record<string, string | string[] | undefined> }): Set<string> {
  const h = req.headers || {};
  const rawHost = Array.isArray(h.host) ? h.host[0] : h.host;
  const hostHeader = String(rawHost || "").split(",")[0].trim().toLowerCase();
  const trustProxy = process.env.CALIBRAIN_TRUST_PROXY === "1";
  const rawFwd = trustProxy ? h["x-forwarded-host"] : undefined;
  const fwdHost = (Array.isArray(rawFwd) ? rawFwd[0] : rawFwd || "").split(",")[0].trim().toLowerCase();
  let appUrlHost = "";
  if (process.env.APP_URL) {
    try {
      appUrlHost = new URL(process.env.APP_URL).host.toLowerCase();
    } catch {
      appUrlHost = "";
    }
  }
  return new Set([fwdHost, hostHeader, appUrlHost].filter(Boolean));
}

export function isOriginAllowedForRequest(
  originRaw: string | undefined | null,
  req: { headers?: Record<string, string | string[] | undefined> }
): { ok: true } | { ok: false; reason: string } {
  if (!originRaw || !originRaw.trim()) return { ok: true };
  if (originRaw === "null") return { ok: false, reason: "Origin 'null' is not allowed" };
  let originHost: string;
  try {
    originHost = new URL(originRaw).host.toLowerCase();
  } catch {
    return { ok: false, reason: "Invalid Origin header" };
  }
  const allowedHosts = getAllowedHostsForRequest(req);
  if (allowedHosts.size > 0 && !allowedHosts.has(originHost)) {
    return { ok: false, reason: `CSRF origin mismatch (${redactSecrets(originHost)})` };
  }
  return { ok: true };
}

export function csrfProtectionMiddleware(req: Request, res: Response, next: NextFunction) {
  const m = req.method.toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return next();

  const secFetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if (secFetchSite === "cross-site") {
    return res.status(403).json({ error: "Cross-site state-changing requests are blocked" });
  }

  const hasCustomHeader = Boolean(req.headers["x-calibrain-request"]);
  const hasAuthHeader = Boolean(req.headers.authorization || req.headers["x-calibrain-token"]);

  const origin = req.headers.origin;
  if (typeof origin === "string" && origin.trim()) {
    if (origin === "null") {
      if (!hasCustomHeader && !hasAuthHeader) {
        return res.status(403).json({ error: "Opaque origin state-changing requests require X-Calibrain-Request" });
      }
    } else {
      const check = isOriginAllowedForRequest(origin, req);
      if (!check.ok) {
        return res.status(403).json({ error: check.reason });
      }
    }
  } else {
    const referer = req.headers.referer;
    if (typeof referer === "string" && referer.trim()) {
      const check = isOriginAllowedForRequest(referer, req);
      if (!check.ok) {
        return res.status(403).json({ error: check.reason.replace("Origin", "Referer") });
      }
    }
  }

  // Block simple cross-site HTML form/text POSTs lacking custom request intent.
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  const isSimpleFormType =
    contentType.startsWith("application/x-www-form-urlencoded") ||
    contentType.startsWith("multipart/form-data") ||
    contentType.startsWith("text/plain");
  if (isSimpleFormType && !hasCustomHeader && !hasAuthHeader) {
    return res.status(403).json({ error: "Form-encoded state-changing requests require X-Calibrain-Request" });
  }

  next();
}
