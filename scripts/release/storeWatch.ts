#!/usr/bin/env npx tsx
/**
 * Reads the Obsidian community store's scorecard for Windrose and reports
 * whether the store has scanned a given version, its Health and Review ratings
 * (bars out of 4), and each scan finding. Plain HTTP: the store page is
 * server-rendered, so no browser is needed.
 *
 * The store picks up a GitHub release on its own and rescans it later (from
 * under an hour to about 10 hours); run this on a schedule after a release
 * until it reports the version.
 *
 * Usage:
 *   bun run store:watch                    # the version in manifest.json
 *   bun run store:watch -- --version 2.6.1
 *   bun run store:watch -- --json          # machine-readable report
 *
 * Exit codes:
 *   0  the store shows the version and Review has 4 of 4 bars
 *   1  the store shows the version and Review has fewer than 4 bars
 *   2  the store still shows another version (scan pending)
 *   3  the page could not be read or parsed (the scorecard layout may have changed)
 */

import { readFileSync } from "fs";
import * as path from "path";

const DEV_ROOT = path.resolve(import.meta.dirname, "../..");
const PLUGIN_ID = "windrose-md";
const SCORECARD_URL = `https://community.obsidian.md/plugins/${PLUGIN_ID}?tab=scorecard`;

interface Rating { label: string; bars: number; of: number }
interface Finding { group: string; title: string; count: number }
interface StoreReport {
  url: string;
  storeVersion: string;
  targetVersion: string;
  scanned: boolean;
  health: Rating;
  review: Rating;
  summary: string;
  /** Section counts as shown: Passed, Disclosures, Warnings, Other */
  sections: Record<string, number>;
  /** Warnings and disclosures; "medium" = Warnings section, "info" = Disclosures */
  findings: Finding[];
}

/** Unescapes the React Server Components payload, where the findings live. */
function payloadText(html: string): string {
  return html.replace(/\\"/g, '"').replace(/\\u003e/g, ">").replace(/\\u003c/g, "<").replace(/\\\\/g, "\\");
}

function parseRating(html: string, name: string): Rating {
  // <span>Review</span><span class="text-orange-400">Caution</span></div><div class="flex gap-1"> 4 bar divs
  const re = new RegExp(`>${name}</span><span[^>]*>([^<]+)</span></div><div class="flex gap-1">((?:<div class="[^"]*"></div>)+)`);
  const m = re.exec(html);
  if (m == null) throw new Error(`Could not find the ${name} rating on the store page.`);
  const bars = [...m[2].matchAll(/<div class="([^"]*)"><\/div>/g)].map(b => b[1]);
  return { label: m[1], bars: bars.filter(c => !c.includes("opacity-20")).length, of: bars.length };
}

function parseReport(html: string, targetVersion: string): StoreReport {
  const version = /Current version<\/[^>]+>\s*<[^>]+>([^<]+)</.exec(html)?.[1]?.trim()
    ?? /Current version[^0-9]{0,200}?(\d+\.\d+\.\d+[^<"\s]*)/.exec(html)?.[1];
  if (version == null) throw new Error("Could not find the current version on the store page.");

  const text = payloadText(html);
  const sections: Record<string, number> = {};
  for (const m of text.matchAll(/"h3",null,\{[^}]*"children":\["([A-Za-z ]+)",\["\$","span",null,\{[^}]*"children":(\d+)/g)) {
    sections[m[1]] = Number(m[2]);
  }
  const findings: Finding[] = [];
  for (const m of text.matchAll(/\["\$","details","([a-z]+):\d+:(.+?)",\{"className"/g)) {
    if (m[1] === "pass") continue;
    // The count badge follows the title span, when the finding has more than one hit
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 4000);
    const count = /"children":(\d+)\}\]/.exec(after.slice(0, after.indexOf("lucide-chevron-right")))?.[1];
    findings.push({ group: m[1], title: m[2].replace(/\\+"/g, '"'), count: count != null ? Number(count) : 1 });
  }
  const summary = /(\d+ issues? found by automated scans[^"<]*)/.exec(text)?.[1] ?? "";

  return {
    url: SCORECARD_URL,
    storeVersion: version,
    targetVersion,
    scanned: version === targetVersion,
    health: parseRating(html, "Health"),
    review: parseRating(html, "Review"),
    summary,
    sections,
    findings,
  };
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const vIdx = args.indexOf("--version");
  const target = vIdx >= 0
    ? args[vIdx + 1]
    : JSON.parse(readFileSync(path.join(DEV_ROOT, "manifest.json"), "utf-8")).version as string;

  let report: StoreReport;
  try {
    const res = await fetch(SCORECARD_URL, { headers: { "cache-control": "no-cache" } });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${SCORECARD_URL}`);
    report = parseReport(await res.text(), target);
  } catch (err) {
    console.error(`store-watch: ${err instanceof Error ? err.message : String(err)}`);
    return 3;
  }

  if (args.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Store scorecard: ${report.url}`);
    console.log(`  Store version: ${report.storeVersion}${report.scanned ? "" : ` (waiting for ${target})`}`);
    console.log(`  Health: ${report.health.label} (${report.health.bars}/${report.health.of})`);
    console.log(`  Review: ${report.review.label} (${report.review.bars}/${report.review.of})`);
    if (report.summary) console.log(`  ${report.summary}`);
    for (const f of report.findings) {
      console.log(`  - [${f.group === "medium" ? "warning" : f.group}] ${f.title}${f.count > 1 ? ` x${f.count}` : ""}`);
    }
  }
  if (!report.scanned) return 2;
  return report.review.bars >= report.review.of ? 0 : 1;
}

main().then(code => process.exit(code));
