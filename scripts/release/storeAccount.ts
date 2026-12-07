#!/usr/bin/env npx tsx
/**
 * Drives the Obsidian community store's account dashboard for Windrose with
 * the owner's signed-in session: reads the scan results, presses "Check for
 * new releases", and starts a "Review branch" preview scan. The account page
 * shows a scan as soon as it starts, while the public scorecard (storeWatch.ts)
 * lags it.
 *
 * Session: the obs_token cookie, from OBSIDIAN_STORE_TOKEN or, failing that,
 * from a copy of the Firefox cookie database (any profile signed in to
 * community.obsidian.md). The token is never printed.
 *
 * Usage (npx tsx directly: PowerShell drops the "--" after npm run):
 *   npx tsx scripts/release/storeAccount.ts status          # newest scans and their findings
 *   npx tsx scripts/release/storeAccount.ts check [--wait]  # "Check for new releases"
 *   npx tsx scripts/release/storeAccount.ts review <ref> [--wait]
 *                                   # "Review branch": scan a pushed branch, tag or SHA
 *   --wait polls the dashboard each minute (up to 40) until the scan this run
 *   started finishes, then prints it. When `check` starts no scan (already
 *   scanned, or the store's few-minute cooldown), it says so and follows the
 *   newest release scan instead.
 *
 * Exit codes:
 *   0  the scan finished (Completed) with no errors or warnings,
 *      or the action was accepted (check, review without --wait)
 *   1  the scan Failed, or finished with errors or warnings
 *   2  the scan is still pending
 *   3  the session, request or page could not be used (signed out, layout
 *      changed, unknown scan state, or the new scan never appeared)
 */

import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";

const ORIGIN = "https://community.obsidian.md";
const DASHBOARD = `${ORIGIN}/account/plugins/windrose-md`;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0";
const STATE_RE = /\b(Pending|Running|Scanning|Queued|Failed|Completed|Passed|Error)\b/;
const RUNNING_STATES = new Set(["Pending", "Running", "Scanning", "Queued"]);
const POLL_MS = 60_000;
const MAX_POLLS = 40;
/** Polls to wait for a just-started scan to show up before giving up. */
const NEW_SCAN_GRACE = 5;

class UsageError extends Error {}
class SessionError extends UsageError {}

/** node:sqlite, loaded without its ExperimentalWarning (PowerShell shows stderr output as an error). */
async function loadSqlite(): Promise<typeof import("node:sqlite")> {
  const emit = process.emitWarning;
  process.emitWarning = () => {};
  try {
    return await import("node:sqlite");
  } finally {
    process.emitWarning = emit;
  }
}

/** The newest unexpired obs_token across Firefox profiles; read from a copy, since Firefox locks the database. */
async function firefoxToken(): Promise<string | undefined> {
  const profiles = path.join(process.env.APPDATA ?? "", "Mozilla", "Firefox", "Profiles");
  if (!existsSync(profiles)) return undefined;
  const { DatabaseSync } = await loadSqlite();
  const now = Math.floor(Date.now() / 1000);
  let best: { value: string; lastAccessed: number } | undefined;
  for (const name of readdirSync(profiles)) {
    const db = path.join(profiles, name, "cookies.sqlite");
    if (!existsSync(db)) continue;
    const tmp = mkdtempSync(path.join(tmpdir(), "obs-cookies-"));
    let conn: InstanceType<typeof DatabaseSync> | undefined;
    try {
      copyFileSync(db, path.join(tmp, "cookies.sqlite"));
      if (existsSync(`${db}-wal`)) copyFileSync(`${db}-wal`, path.join(tmp, "cookies.sqlite-wal"));
      conn = new DatabaseSync(path.join(tmp, "cookies.sqlite"));
      // expiry is in seconds (milliseconds in some Firefox versions, which also passes).
      const row = conn.prepare(
        "select value, lastAccessed from moz_cookies where host = 'community.obsidian.md' and name = 'obs_token' and expiry > ? order by lastAccessed desc limit 1"
      ).get(now) as { value: string; lastAccessed: number } | undefined;
      if (row != null && (best == null || row.lastAccessed > best.lastAccessed)) best = row;
    } catch {
      // An unreadable profile is skipped; another may hold the session.
    } finally {
      conn?.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  return best?.value;
}

let cachedToken: string | undefined;

async function sessionToken(): Promise<string> {
  const token = (cachedToken ?? process.env.OBSIDIAN_STORE_TOKEN ?? await firefoxToken())?.trim();
  if (token == null || token === "") {
    throw new UsageError("No store session: sign in at community.obsidian.md in Firefox, or set OBSIDIAN_STORE_TOKEN.");
  }
  cachedToken = token;
  return token;
}

async function request(url: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(url, {
    ...init,
    redirect: "manual",
    headers: { Cookie: `obs_token=${await sessionToken()}`, "User-Agent": UA, Origin: ORIGIN, Referer: DASHBOARD, ...init.headers },
  });
  if (res.status >= 300 && res.status < 400) {
    throw new SessionError(`${url} redirected to ${res.headers.get("location") ?? "?"}: the session has expired. Sign in again in Firefox.`);
  }
  return res;
}

async function getPage(url: string): Promise<string> {
  const res = await request(url);
  if (!res.ok) throw new UsageError(`${url} returned ${res.status}.`);
  return res.text();
}

function textOf(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

interface Scan {
  /** The scan's header line: date, version or ref, commit, state. */
  summary: string;
  state: string;
  preview: boolean;
  ref?: string;
  /** Error and Warning items, each starting with its severity. */
  findings: string[];
  text: string;
}

/** The scans in the dashboard's Reviews list, in page order (newest first). */
function parseScans(html: string): Scan[] {
  const scans: Scan[] = [];
  for (const part of html.split(/<details\b/).slice(1)) {
    const block = part.split("</details>")[0];
    const summary = textOf(/<summary\b[\s\S]*?<\/summary>/.exec(block)?.[0] ?? "");
    if (!/\bCommit\b/.test(summary)) continue;
    scans.push({
      summary,
      state: STATE_RE.exec(summary)?.[1] ?? "unknown",
      preview: /^Preview\b/.test(summary),
      ref: /\bRef : (\S+)/.exec(summary)?.[1],
      findings: [...block.matchAll(/<li\b[\s\S]*?<\/li>/g)].map(m => textOf(m[0])).filter(t => /^(Error|Warning)\b/.test(t)),
      text: textOf(block),
    });
  }
  if (scans.length === 0) throw new UsageError("Found no scans on the dashboard (signed out, or the layout changed).");
  return scans;
}

function exitFor(scan: Scan): number {
  if (RUNNING_STATES.has(scan.state)) return 2;
  if (scan.state === "Failed" || scan.state === "Error" || scan.findings.length > 0) return 1;
  if (scan.state === "Completed" || scan.state === "Passed") return 0;
  console.log(`  Unknown scan state "${scan.state}": the dashboard layout may have changed.`);
  return 3;
}

function printScan(scan: Scan): void {
  console.log(`  ${scan.summary}`);
  for (const f of scan.findings) console.log(`    ${f}`);
  if ((scan.state === "Failed" || scan.state === "Error") && scan.findings.length === 0) {
    console.log(`    ${scan.text.slice(0, 600)}`);
  }
}

const newestRelease = (scans: Scan[]): Scan | undefined => scans.find(s => !s.preview);
const newestPreview = (ref: string) => (scans: Scan[]): Scan | undefined =>
  scans.find(s => s.preview && (ref === "" || s.ref === ref));

async function status(count: number): Promise<number> {
  const html = await getPage(DASHBOARD);
  const scans = parseScans(html);
  if (textOf(html).includes("failed one or more automated checks")) console.log("Dashboard: the latest release failed one or more automated checks.");
  for (const scan of scans.slice(0, count)) printScan(scan);
  return exitFor(scans[0]);
}

/**
 * Polls until the scan `pick` selects is a different one from `before` (or
 * newly running), then until it finishes. Without `before`, follows whatever
 * `pick` selects now.
 */
async function waitFor(pick: (scans: Scan[]) => Scan | undefined, before: Scan | undefined): Promise<number> {
  let seenNew = false;
  let failures = 0;
  for (let i = 0; i < MAX_POLLS; i++) {
    if (i > 0) await new Promise(r => setTimeout(r, POLL_MS));
    const time = new Date().toLocaleTimeString();
    let target: Scan | undefined;
    try {
      target = pick(parseScans(await getPage(DASHBOARD)));
      failures = 0;
    } catch (err) {
      if (err instanceof SessionError || ++failures >= 3) throw err;
      console.log(`${time}  dashboard unreadable, retrying`);
      continue;
    }
    seenNew ||= target != null && (
      before == null ||
      target.summary !== before.summary ||
      (RUNNING_STATES.has(target.state) && !RUNNING_STATES.has(before.state))
    );
    console.log(`${time}  ${target == null ? "not listed yet" : target.state}`);
    if (!seenNew || target == null) {
      if (i + 1 >= NEW_SCAN_GRACE) throw new UsageError("The new scan has not appeared on the dashboard.");
      continue;
    }
    if (!RUNNING_STATES.has(target.state)) {
      printScan(target);
      return exitFor(target);
    }
  }
  console.log(`Still pending after ${MAX_POLLS} minutes.`);
  return 2;
}

async function checkReleases(wait: boolean): Promise<number> {
  const before = newestRelease(parseScans(await getPage(DASHBOARD)));
  // The check runs on the server while it renders this page, so loading it IS
  // the button press. The store refuses a second check within a few minutes
  // ("This entry was refreshed in the last few minutes").
  const html = await getPage(`${DASHBOARD}/check-release`);
  const messages = [...html.matchAll(/<p class="text-lg[^"]*">([\s\S]*?)<\/p>/g)]
    .map(m => textOf(m[1]))
    .filter(t => t !== "" && t !== "Checking for releases...");
  if (messages.length === 0) throw new UsageError("The check page showed no message (the layout may have changed).");
  const message = messages.join("\n");
  console.log(message);
  if (/already been run|refreshed in the last few minutes/i.test(message)) {
    console.log("No new scan was started.");
    if (!wait) return 0;
    console.log("Following the newest release scan:");
    return waitFor(newestRelease, undefined);
  }
  return wait ? waitFor(newestRelease, before) : 0;
}

async function reviewRef(ref: string, wait: boolean): Promise<number> {
  const form = await getPage(`${DASHBOARD}/review-branch`);
  const ids = new Set([...form.matchAll(/\\?"entryId\\?":(\d+)/g)].map(m => m[1]));
  if (ids.size !== 1) throw new UsageError(`Expected one entry id on the Review branch page, found ${ids.size}.`);
  const [entryId] = ids;
  const before = newestPreview(ref)(parseScans(await getPage(DASHBOARD)));
  const res = await request(`${ORIGIN}/api/entries/${entryId}/ref-scan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ref }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: string };
    throw new UsageError(`Review of "${ref}" was refused (${res.status}): ${body.error ?? "no reason given"}`);
  }
  console.log(`Preview scan of "${ref === "" ? "the default branch" : ref}" started.`);
  return wait ? waitFor(newestPreview(ref), before) : 0;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const flags = args.filter(a => a.startsWith("-"));
  const unknown = flags.filter(f => f !== "--wait");
  if (unknown.length > 0) throw new UsageError(`Unknown option ${unknown.join(", ")}. The only option is --wait.`);
  const wait = flags.includes("--wait");
  const [command, ref] = args.filter(a => !a.startsWith("-"));
  switch (command) {
    case undefined:
    case "status": return status(3);
    case "check": return checkReleases(wait);
    case "review":
      if (ref == null) throw new UsageError("review needs a pushed branch, tag or commit SHA.");
      return reviewRef(ref, wait);
    default: throw new UsageError(`Unknown command "${command}". Use status, check or review <ref>.`);
  }
}

main().then(code => { process.exitCode = code; }, (err: unknown) => {
  console.error(err instanceof UsageError ? err.message : err);
  process.exitCode = 3;
});
