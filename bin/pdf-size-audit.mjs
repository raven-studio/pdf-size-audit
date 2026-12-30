#!/usr/bin/env node
import { auditPdfFile, formatAuditReport } from "../src/index.mjs";

const VERSION = "1.0.0";

const HELP_TEXT = `pdf-size-audit v${VERSION}
Local, zero-upload PDF size & bloat auditor for large PDFs (200MB–2GB+).
Inspects page count, raster & AutoCAD SHX annotation bloat, USCIS 12MB / Gmail 25MB /
PACER 50MB feasibility, and generates ready-to-run local gs / qpdf commands.

Usage:
  pdf-size-audit [options] <file.pdf> [...]

Options:
  --portal <name>      Portal preset: all (default) | uscis | gmail | pacer
  --target-mb <mb>     Custom target limit in MB (overrides --portal presets)
  --fail-over <mb>     Exit with code 1 if any audited PDF exceeds <mb> MB
  --json               Output machine-readable JSON
  -h, --help           Show this help message
  -v, --version        Print version

Exit codes:
  0  Audit completed (and within --fail-over if set)
  1  One or more files exceeded --fail-over limit
  2  CLI usage or invalid/unreadable PDF file error
`;

function parseArgs(argv) {
  const opts = {
    portal: "all",
    targetMB: undefined,
    failOverMB: undefined,
    json: false,
    help: false,
    version: false,
    files: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "-v" || arg === "--version") {
      opts.version = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--portal") {
      opts.portal = (argv[++i] || "").toLowerCase();
    } else if (arg === "--target-mb") {
      opts.targetMB = Number(argv[++i]);
    } else if (arg === "--fail-over") {
      opts.failOverMB = Number(argv[++i]);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      opts.files.push(arg);
    }
  }

  if (!["all", "uscis", "gmail", "pacer"].includes(opts.portal)) {
    throw new Error(`Invalid --portal "${opts.portal}". Expected all, uscis, gmail, or pacer.`);
  }
  if (opts.targetMB !== undefined && (!Number.isFinite(opts.targetMB) || opts.targetMB <= 0)) {
    throw new Error("--target-mb must be a positive number.");
  }
  if (opts.failOverMB !== undefined && (!Number.isFinite(opts.failOverMB) || opts.failOverMB <= 0)) {
    throw new Error("--fail-over must be a positive number.");
  }

  return opts;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err.message}\nRun with --help for usage.`);
    process.exit(2);
  }

  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    process.exit(0);
  }

  if (opts.version) {
    process.stdout.write(`${VERSION}\n`);
    process.exit(0);
  }

  if (opts.files.length === 0) {
    console.error("Error: No PDF file specified.\nRun with --help for usage.");
    process.exit(2);
  }

  const results = [];
  for (const file of opts.files) {
    try {
      const audit = await auditPdfFile(file, {
        portal: opts.portal,
        targetMB: opts.targetMB,
      });
      results.push(audit);
    } catch (err) {
      console.error(`Error auditing ${file}: ${err.message}`);
      process.exit(2);
    }
  }

  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ results }, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatAuditReport(results)}\n`);
  }

  if (opts.failOverMB !== undefined) {
    const limitBytes = opts.failOverMB * 1024 * 1024;
    const exceeded = results.some((r) => r.metrics.fileSizeBytes > limitBytes);
    if (exceeded) process.exit(1);
  }
  process.exit(0);
}

main();
