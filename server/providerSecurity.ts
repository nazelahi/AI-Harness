import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { appleIntelligenceStatus } from "./appleIntelligence.ts";
import { redactSecrets } from "./secrets.ts";

export type ProviderAvailabilityState =
  | "NOT_CONFIGURED"
  | "CONFIGURED"
  | "INITIALIZING"
  | "AVAILABLE"
  | "DEGRADED"
  | "UNAVAILABLE"
  | "PERMISSION_DENIED"
  | "ERROR"
  | "NOT_VERIFIED";

export type IpClass = "public" | "loopback" | "private" | "metadata" | "unspecified_or_reserved" | "invalid";

export interface DnsAddress {
  address: string;
  family: number;
}

export type DnsLookupFn = (hostname: string) => Promise<DnsAddress[]>;

export interface EndpointValidationOptions {
  allowLocalEndpoint?: boolean;
  resolveDns?: boolean;
  lookupFn?: DnsLookupFn;
}

export interface EndpointValidationResult {
  ok: boolean;
  url?: string;
  hostname?: string;
  port?: number;
  resolvedIps?: DnsAddress[];
  isLocalOrPrivate?: boolean;
  error?: string;
  code?: "INVALID_URL" | "CREDENTIALS_FORBIDDEN" | "SCHEME_FORBIDDEN" | "METADATA_BLOCKED" | "PRIVATE_NETWORK_BLOCKED" | "DNS_FAILED" | "RESERVED_IP_BLOCKED";
}

const BLOCKED_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "100.100.100.200",
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
  "metadata.azure.internal",
  "instance-data",
  "fd00:ec2::254",
  "[fd00:ec2::254]",
]);

function defaultLookupFn(hostname: string): Promise<DnsAddress[]> {
  return dns.lookup(hostname, { all: true, verbatim: true });
}

function parseIpv4Int(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let num = 0;
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    num = (num << 8) | n;
  }
  return num >>> 0;
}

function ipv4FromWords(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function expandIpv6Words(ipRaw: string): number[] | null {
  const low = ipRaw.toLowerCase();
  if (!low.includes(":")) return null;
  const halves = low.split("::");
  if (halves.length > 2) return null;

  const expandHalf = (part: string, allowIpv4Tail: boolean): number[] | null => {
    if (!part) return [];
    const tokens = part.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok) return null;
      if (tok.includes(".")) {
        if (!allowIpv4Tail || i !== tokens.length - 1) return null;
        const v4 = parseIpv4Int(tok);
        if (v4 == null) return null;
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };

  if (halves.length === 1) {
    const words = expandHalf(halves[0], true);
    return words && words.length === 8 ? words : null;
  }

  const left = expandHalf(halves[0], false);
  const right = expandHalf(halves[1], true);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function classifyIpAddress(ipRaw: string): IpClass {
  const clean = String(ipRaw || "").trim().replace(/^\[|\]$/g, "").split("%")[0];
  if (!clean) return "invalid";

  const kind = net.isIP(clean);
  if (kind === 4) {
    const n = parseIpv4Int(clean);
    if (n == null) return "invalid";
    const a = (n >>> 24) & 0xff;
    const b = (n >>> 16) & 0xff;
    // Cloud metadata & link-local 169.254.0.0/16 and Alibaba 100.100.100.200/32
    if (a === 169 && b === 254) return "metadata";
    if (clean === "100.100.100.200") return "metadata";
    // Unspecified 0.0.0.0/8, multicast 224.0.0.0/4, reserved/broadcast 240.0.0.0/4
    if (a === 0 || a >= 224) return "unspecified_or_reserved";
    // Loopback 127.0.0.0/8
    if (a === 127) return "loopback";
    // Private RFC1918 & CGNAT 100.64.0.0/10
    if (a === 10) return "private";
    if (a === 172 && b >= 16 && b <= 31) return "private";
    if (a === 192 && b === 168) return "private";
    if (a === 100 && b >= 64 && b <= 127) return "private";
    return "public";
  }

  if (kind === 6) {
    const w = expandIpv6Words(clean);
    if (!w) return "invalid";
    const isZeroPrefix5 = w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0;
    const isZeroPrefix6 = isZeroPrefix5 && w[5] === 0;

    // Unspecified ::
    if (isZeroPrefix6 && w[6] === 0 && w[7] === 0) return "unspecified_or_reserved";
    // Loopback ::1
    if (isZeroPrefix6 && w[6] === 0 && w[7] === 1) return "loopback";
    // IPv4-mapped ::ffff:a.b.c.d (including fully expanded leading-zero forms)
    if (isZeroPrefix5 && w[5] === 0xffff) {
      return classifyIpAddress(ipv4FromWords(w[6], w[7]));
    }
    // Deprecated IPv4-compatible ::a.b.c.d
    if (isZeroPrefix6 && (w[6] !== 0 || w[7] !== 0)) {
      return classifyIpAddress(ipv4FromWords(w[6], w[7]));
    }
    // NAT64 well-known prefix 64:ff9b::/96
    if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) {
      return classifyIpAddress(ipv4FromWords(w[6], w[7]));
    }
    // 6to4 2002::/16 embeds IPv4 in words 1..2
    if (w[0] === 0x2002) {
      return classifyIpAddress(ipv4FromWords(w[1], w[2]));
    }
    // Teredo 2001:0000::/32 embeds bitwise-inverted client IPv4 in words 6..7
    if (w[0] === 0x2001 && w[1] === 0x0000) {
      return classifyIpAddress(ipv4FromWords((~w[6]) & 0xffff, (~w[7]) & 0xffff));
    }
    // AWS EC2 IPv6 metadata fd00:ec2::/32
    if (w[0] === 0xfd00 && w[1] === 0x0ec2) return "metadata";
    // Link-local fe80::/10
    if ((w[0] & 0xffc0) === 0xfe80) return "metadata";
    // Multicast ff00::/8
    if ((w[0] & 0xff00) === 0xff00) return "unspecified_or_reserved";
    // Unique local fc00::/7
    if ((w[0] & 0xfe00) === 0xfc00) return "private";
    return "public";
  }

  return "invalid";
}

export function isLocalHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return false;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  if (net.isIP(h) !== 0) {
    const c = classifyIpAddress(h);
    return c === "loopback" || c === "private";
  }
  return false;
}

export function isBlockedMetadataHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return false;
  if (BLOCKED_METADATA_HOSTS.has(h)) return true;
  if (h.endsWith(".metadata.google.internal") || h.endsWith(".internal") && h.includes("metadata")) return true;
  return false;
}

export function validateEndpointSyntax(
  rawUrl: string,
  opts: { allowLocalEndpoint?: boolean } = {}
): EndpointValidationResult {
  const raw = String(rawUrl || "").trim();
  if (!raw) return { ok: false, error: "Endpoint URL is required", code: "INVALID_URL" };
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: "Invalid URL format", code: "INVALID_URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Endpoint URL must use http:// or https://", code: "SCHEME_FORBIDDEN" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Endpoint URL must not embed credentials", code: "CREDENTIALS_FORBIDDEN" };
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!hostname) {
    return { ok: false, error: "Endpoint hostname is required", code: "INVALID_URL" };
  }
  if (isBlockedMetadataHostname(hostname)) {
    return { ok: false, error: `Blocked cloud metadata endpoint (${hostname})`, code: "METADATA_BLOCKED" };
  }

  let isLocalOrPrivate = false;
  if (net.isIP(hostname) !== 0) {
    const ipClass = classifyIpAddress(hostname);
    if (ipClass === "metadata") {
      return { ok: false, error: `Blocked cloud/link-local metadata IP (${hostname})`, code: "METADATA_BLOCKED" };
    }
    if (ipClass === "unspecified_or_reserved" || ipClass === "invalid") {
      return { ok: false, error: `Blocked reserved or invalid IP (${hostname})`, code: "RESERVED_IP_BLOCKED" };
    }
    if (ipClass === "loopback" || ipClass === "private") {
      isLocalOrPrivate = true;
      if (!opts.allowLocalEndpoint) {
        return {
          ok: false,
          error: `Loopback/private endpoint (${hostname}) blocked unless local inference endpoint access is explicitly permitted`,
          code: "PRIVATE_NETWORK_BLOCKED",
        };
      }
    }
  } else if (isLocalHostname(hostname)) {
    isLocalOrPrivate = true;
    if (!opts.allowLocalEndpoint) {
      return {
        ok: false,
        error: `Local hostname (${hostname}) blocked unless local inference endpoint access is explicitly permitted`,
        code: "PRIVATE_NETWORK_BLOCKED",
      };
    }
  }

  const normalized = parsed.toString().replace(/\/+$/, "");
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  return {
    ok: true,
    url: normalized,
    hostname,
    port,
    isLocalOrPrivate,
  };
}

export async function validateEndpointSecurity(
  rawUrl: string,
  opts: EndpointValidationOptions = {}
): Promise<EndpointValidationResult> {
  const allowLocalEndpoint = Boolean(opts.allowLocalEndpoint);
  const syntax = validateEndpointSyntax(rawUrl, { allowLocalEndpoint });
  if (!syntax.ok || !syntax.hostname || !syntax.url) return syntax;

  if (net.isIP(syntax.hostname) !== 0) {
    const family = net.isIPv6(syntax.hostname) ? 6 : 4;
    return {
      ...syntax,
      resolvedIps: [{ address: syntax.hostname, family }],
    };
  }

  if (opts.resolveDns === false) {
    return syntax;
  }

  const lookup = opts.lookupFn || defaultLookupFn;
  let addrs: DnsAddress[];
  try {
    addrs = await lookup(syntax.hostname);
  } catch (err: any) {
    return {
      ok: false,
      error: `DNS resolution failed for ${syntax.hostname}: ${redactSecrets(String(err?.message || err))}`,
      code: "DNS_FAILED",
    };
  }

  if (!Array.isArray(addrs) || addrs.length === 0) {
    return {
      ok: false,
      error: `DNS returned no addresses for ${syntax.hostname}`,
      code: "DNS_FAILED",
    };
  }

  let anyLocal = Boolean(syntax.isLocalOrPrivate);
  for (const entry of addrs) {
    const ip = String(entry?.address || "").trim();
    const cls = classifyIpAddress(ip);
    if (cls === "metadata") {
      return {
        ok: false,
        error: `DNS resolved ${syntax.hostname} to blocked metadata/link-local address (${ip})`,
        code: "METADATA_BLOCKED",
      };
    }
    if (cls === "unspecified_or_reserved" || cls === "invalid") {
      return {
        ok: false,
        error: `DNS resolved ${syntax.hostname} to blocked reserved/invalid address (${ip})`,
        code: "RESERVED_IP_BLOCKED",
      };
    }
    if (cls === "loopback" || cls === "private") {
      anyLocal = true;
      if (!allowLocalEndpoint) {
        return {
          ok: false,
          error: `DNS resolved ${syntax.hostname} to blocked loopback/private address (${ip})`,
          code: "PRIVATE_NETWORK_BLOCKED",
        };
      }
    }
  }

  return {
    ...syntax,
    resolvedIps: addrs,
    isLocalOrPrivate: anyLocal,
  };
}

export interface SecureFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  allowLocalEndpoint?: boolean;
  enforceSsrf?: boolean;
  lookupFn?: DnsLookupFn;
  fetchImpl?: typeof fetch;
  extraSecrets?: string[];
  maxResponseBytes?: number;
}

const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function pinnedHttpRequest(
  targetUrl: string,
  pinned: DnsAddress,
  opts: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    timeoutMs: number;
    maxResponseBytes: number;
  }
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const isHttps = u.protocol === "https:";
    const mod = isHttps ? https : http;
    let settled = false;

    const cleanup = () => {
      if (opts.signal && onAbort) {
        opts.signal.removeEventListener("abort", onAbort);
      }
    };

    const cleanHostname = u.hostname.replace(/^\[|\]$/g, "");
    const reqHeaders: http.OutgoingHttpHeaders = { ...(opts.headers || {}) };
    if (opts.body !== undefined) {
      const hasLen = Object.keys(reqHeaders).some((k) => k.toLowerCase() === "content-length" || k.toLowerCase() === "transfer-encoding");
      if (!hasLen) {
        reqHeaders["Content-Length"] = String(Buffer.byteLength(opts.body));
      }
    }
    const req = mod.request(
      {
        protocol: u.protocol,
        hostname: cleanHostname,
        port: u.port ? Number(u.port) : isHttps ? 443 : 80,
        path: `${u.pathname}${u.search}`,
        method: opts.method,
        headers: reqHeaders,
        timeout: opts.timeoutMs,
        ...(isHttps ? { servername: net.isIP(cleanHostname) ? undefined : cleanHostname } : {}),
        // Pin DNS to the exact pre-validated address to eliminate TOCTOU DNS rebinding.
        lookup: (_hostname, lookupOptsOrCb, maybeCb) => {
          const cb = typeof lookupOptsOrCb === "function" ? lookupOptsOrCb : maybeCb;
          if (!cb) return;
          if (typeof lookupOptsOrCb === "object" && lookupOptsOrCb?.all) {
            cb(null, [{ address: pinned.address, family: pinned.family }]);
          } else {
            cb(null, pinned.address, pinned.family);
          }
        },
      },
      (res) => {
        const status = res.statusCode || 500;
        if (status >= 300 && status < 400 && status !== 304) {
          res.resume();
          if (!settled) {
            settled = true;
            cleanup();
            reject(new Error(`HTTP redirect (${status}) blocked by SSRF policy`));
          }
          return;
        }
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on("data", (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > opts.maxResponseBytes) {
            res.destroy();
            if (!settled) {
              settled = true;
              cleanup();
              reject(new Error(`Response exceeded max size (${opts.maxResponseBytes} bytes)`));
            }
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          if (settled) return;
          settled = true;
          cleanup();
          const buf = Buffer.concat(chunks);
          const hdrs = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) {
              for (const item of v) hdrs.append(k, item);
            } else if (v != null) {
              hdrs.set(k, String(v));
            }
          }
          const responseBody = status === 204 || status === 205 || status === 304 ? null : buf;
          resolve(new Response(responseBody, { status, statusText: res.statusMessage || "", headers: hdrs }));
        });
        res.on("error", (err) => {
          if (!settled) {
            settled = true;
            cleanup();
            reject(err);
          }
        });
      }
    );

    const onAbort = () => {
      req.destroy(new Error("Request aborted"));
    };

    req.on("timeout", () => {
      req.destroy(new Error(`Request timed out after ${opts.timeoutMs}ms`));
    });
    req.on("error", (err) => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    });

    if (opts.signal) {
      if (opts.signal.aborted) {
        req.destroy(new Error("Request aborted"));
        return;
      }
      opts.signal.addEventListener("abort", onAbort, { once: true });
    }

    if (opts.body !== undefined) {
      req.write(opts.body);
    }
    req.end();
  });
}

export async function secureProviderFetch(url: string, opts: SecureFetchOptions = {}): Promise<Response> {
  const secrets = opts.extraSecrets || [];
  const timeoutMs = Math.max(250, Math.min(opts.timeoutMs ?? 15_000, 120_000));
  const useCustomFetch = Boolean(opts.fetchImpl);
  const enforceSsrf = opts.enforceSsrf ?? !useCustomFetch;

  // Always check syntax and metadata endpoints; resolve DNS when enforcing SSRF or lookupFn supplied.
  const validation = await validateEndpointSecurity(url, {
    allowLocalEndpoint: opts.allowLocalEndpoint ?? (useCustomFetch && !opts.enforceSsrf ? true : false),
    resolveDns: enforceSsrf || Boolean(opts.lookupFn),
    lookupFn: opts.lookupFn,
  });
  if (!validation.ok) {
    throw new Error(redactSecrets(validation.error || "Endpoint rejected by security policy", secrets));
  }

  // Re-check DNS resolution on domain names if lookupFn supplied to guard against rebinding across rapid calls
  if (enforceSsrf && opts.lookupFn && validation.hostname && net.isIP(validation.hostname) === 0) {
    const secondCheck = await validateEndpointSecurity(url, {
      allowLocalEndpoint: Boolean(opts.allowLocalEndpoint),
      resolveDns: true,
      lookupFn: opts.lookupFn,
    });
    if (!secondCheck.ok) {
      throw new Error(redactSecrets(secondCheck.error || "DNS rebinding protection rejected endpoint", secrets));
    }
    const firstSet = new Set((validation.resolvedIps || []).map((a) => a.address));
    const rebindChangedToBlocked = (secondCheck.resolvedIps || []).some((a) => {
      const cls = classifyIpAddress(a.address);
      return !firstSet.has(a.address) && (cls === "metadata" || cls === "unspecified_or_reserved" || ((cls === "loopback" || cls === "private") && !opts.allowLocalEndpoint));
    });
    if (rebindChangedToBlocked) {
      throw new Error("DNS rebinding detected: hostname resolved to restricted address");
    }
  }

  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  const onParentAbort = () => ac.abort(opts.signal?.reason || new Error("Aborted"));
  if (opts.signal) {
    if (opts.signal.aborted) {
      clearTimeout(timer);
      throw new Error("Request aborted");
    }
    opts.signal.addEventListener("abort", onParentAbort, { once: true });
  }

  try {
    if (opts.fetchImpl) {
      const res = await opts.fetchImpl(url, {
        method: opts.method || "GET",
        headers: opts.headers,
        body: opts.body,
        redirect: "error",
        signal: ac.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        throw new Error(`HTTP redirect (${res.status}) blocked by SSRF policy`);
      }
      return res;
    }

    const resolvedIps = (validation.resolvedIps || []).filter(Boolean);
    if (resolvedIps.length === 0) {
      throw new Error("No validated IP address available for outbound connection");
    }
    let lastErr: any = null;
    for (let i = 0; i < resolvedIps.length; i++) {
      try {
        return await pinnedHttpRequest(url, resolvedIps[i], {
          method: opts.method || "GET",
          headers: opts.headers || {},
          body: opts.body,
          signal: ac.signal,
          timeoutMs,
          maxResponseBytes: opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
        });
      } catch (err: any) {
        lastErr = err;
        if (timedOut || ac.signal.aborted || i === resolvedIps.length - 1) throw err;
      }
    }
    throw lastErr;
  } catch (err: any) {
    if (timedOut) {
      throw new Error(`Provider request timed out after ${timeoutMs}ms`);
    }
    throw new Error(redactSecrets(String(err?.message || err), secrets));
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onParentAbort);
  }
}

export interface PlatformCapabilities {
  platform: NodeJS.Platform | "browser";
  isMacOs: boolean;
  isWindows: boolean;
  isLinux: boolean;
  isBrowserOnly: boolean;
  supportsNativeAppleIntelligence: boolean;
  appleNativeReason: string | null;
  supportsAppleBridge: boolean;
  supportsOpenAiCompatible: boolean;
  supportsGemini: boolean;
}

export function detectPlatformCapabilities(opts: {
  platform?: NodeJS.Platform;
  isBrowserOnly?: boolean;
  appleStatusOverride?: { available: boolean; reason: string | null };
} = {}): PlatformCapabilities {
  const isBrowserOnly = Boolean(opts.isBrowserOnly);
  const plat: NodeJS.Platform | "browser" = isBrowserOnly ? "browser" : (opts.platform || process.platform);
  const isMacOs = !isBrowserOnly && plat === "darwin";
  const isWindows = !isBrowserOnly && plat === "win32";
  const isLinux = !isBrowserOnly && plat === "linux";

  let supportsNativeAppleIntelligence = false;
  let appleNativeReason: string | null = null;
  if (isBrowserOnly) {
    appleNativeReason = "Native Apple Intelligence runtime is unavailable in browser-only deployment";
  } else if (!isMacOs) {
    appleNativeReason = `Apple Intelligence native runtime requires macOS (current platform: ${plat})`;
  } else if (opts.appleStatusOverride) {
    supportsNativeAppleIntelligence = opts.appleStatusOverride.available;
    appleNativeReason = opts.appleStatusOverride.reason;
  } else {
    const st = appleIntelligenceStatus();
    supportsNativeAppleIntelligence = Boolean(st.available);
    appleNativeReason = st.available ? null : (st.reason || "Apple Intelligence native runtime unavailable");
  }

  return {
    platform: plat,
    isMacOs,
    isWindows,
    isLinux,
    isBrowserOnly,
    supportsNativeAppleIntelligence,
    appleNativeReason,
    supportsAppleBridge: !isBrowserOnly,
    supportsOpenAiCompatible: !isBrowserOnly,
    supportsGemini: !isBrowserOnly,
  };
}
