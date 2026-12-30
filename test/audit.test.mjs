import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  analyzePdfBuffer,
  diagnosePdf,
  formatAuditReport,
  shellQuote,
} from "../src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "..", "bin", "pdf-size-audit.mjs");

function buildSyntheticPdf({
  version = "1.7",
  pages = 4,
  images = [],
  shxAnnotations = 0,
  creator = "LibreOffice",
  eofCount = 1,
} = {}) {
  const parts = [`%PDF-${version}\n`];
  parts.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  parts.push(`2 0 obj\n<< /Type /Pages /Count ${pages} /Kids [] >>\nendobj\n`);
  parts.push(`3 0 obj\n<< /Creator (${creator}) /Producer (${creator}) >>\nendobj\n`);

  let objId = 4;
  for (let i = 0; i < pages; i += 1) {
    parts.push(`${objId++} 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\n`);
  }
  for (const img of images) {
    parts.push(
      `${objId++} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /Filter /${img.filter || "DCTDecode"} /Length ${img.length} >>\nstream\n...\nendstream\nendobj\n`,
    );
  }
  for (let i = 0; i < shxAnnotations; i += 1) {
    parts.push(
      `${objId++} 0 obj\n<< /Type /Annot /Subtype /Text /Subj (AutoCAD SHX Text) /T (AutoCAD SHX Text) /Contents (DIM-${i}) >>\nendobj\n`,
    );
  }
  for (let e = 0; e < eofCount; e += 1) {
    parts.push(`%%EOF\n`);
  }
  return Buffer.from(parts.join(""), "latin1");
}

test("analyzes a clean small PDF buffer and passes all portals", () => {
  const buf = buildSyntheticPdf({ pages: 5, creator: "Standard PDF Writer" });
  const metrics = analyzePdfBuffer(buf);

  assert.equal(metrics.pdfVersion, "1.7");
  assert.equal(metrics.pageCount, 5);
  assert.equal(metrics.annotations.shxSeverity, "none");
  assert.equal(metrics.incrementalBloat, false);

  const audit = diagnosePdf("clean.pdf", metrics);
  assert.equal(audit.portals.length, 3);
  assert.ok(audit.portals.every((p) => p.status === "pass"));
  assert.equal(audit.commands.length, 0);
});

test("detects severe AutoCAD SHX annotation bloat and generates gs flatten command", () => {
  const buf = buildSyntheticPdf({
    pages: 12,
    shxAnnotations: 250,
    creator: "AutoCAD 2026 DWG To PDF.pc3",
  });
  const metrics = analyzePdfBuffer(buf, { declaredSizeBytes: 85 * 1024 * 1024 });

  assert.equal(metrics.annotations.cadCreatorDetected, true);
  assert.equal(metrics.annotations.shxMarkers >= 250, true);
  assert.equal(metrics.annotations.shxSeverity, "severe");

  const audit = diagnosePdf("Site Plan Rev 4.pdf", metrics, { portal: "gmail" });
  assert.ok(audit.bloatSignals.some((s) => s.code === "AUTOCAD_SHX_ANNOTATIONS"));
  assert.equal(audit.portals[0].id, "gmail");
  assert.equal(audit.portals[0].status, "compress");

  const shxCmd = audit.commands.find((c) => c.id === "gs-flatten-shx");
  assert.ok(shxCmd, "expected gs-flatten-shx command");
  assert.match(shxCmd.command, /-dPreserveAnnots=false/);
  assert.match(shxCmd.command, /'Site Plan Rev 4\.pdf'/);
});

test("diagnoses huge raster PDF against USCIS 12MB, Gmail 25MB, and PACER 50MB with gs and qpdf split commands", () => {
  const buf = buildSyntheticPdf({
    pages: 120,
    images: [
      { width: 3500, height: 4800, filter: "DCTDecode", length: 180 * 1024 * 1024 },
      { width: 2400, height: 3200, filter: "FlateDecode", length: 40 * 1024 * 1024 },
    ],
    eofCount: 4,
  });

  const metrics = analyzePdfBuffer(buf, { declaredSizeBytes: 240 * 1024 * 1024 });
  assert.equal(metrics.pageCount, 120);
  assert.equal(metrics.imageObjects, 2);
  assert.equal(metrics.maxImageWidth, 3500);
  assert.equal(metrics.incrementalBloat, true);

  const audit = diagnosePdf("exhibit-bundle.pdf", metrics);
  const uscis = audit.portals.find((p) => p.id === "uscis");
  const gmail = audit.portals.find((p) => p.id === "gmail");
  const pacer = audit.portals.find((p) => p.id === "pacer");

  assert.equal(uscis.status, "split_required");
  assert.equal(gmail.status, "split_required");
  assert.equal(pacer.status, "split_or_compress");
  assert.ok(audit.commands.some((c) => c.id === "qpdf-compact"));
  assert.ok(audit.commands.some((c) => c.id === "gs-compress"));
  assert.ok(audit.commands.some((c) => c.id === "qpdf-split" || c.id === "qpdf-split-loop"));
  assert.match(audit.cloudFallback, /https:\/\/pdf2gb\.com/);

  const report = formatAuditReport([audit]);
  assert.match(report, /USCIS Online Filing \(12 MB\)/);
  assert.match(report, /Gmail Attachment \(25 MB\)/);
  assert.match(report, /PACER \/ CM-ECF Court Filing \(50 MB\)/);
});

test("rejects non-PDF buffers cleanly", () => {
  assert.throws(
    () => analyzePdfBuffer(Buffer.from("<html>not a pdf</html>", "utf8")),
    /not a valid PDF/i,
  );
});

test("shellQuote escapes single quotes safely", () => {
  assert.equal(shellQuote("O'Connor's File.pdf"), "'O'\\''Connor'\\''s File.pdf'");
});

test("CLI audits a synthetic PDF on disk in text and JSON modes and respects --fail-over", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-size-audit-"));
  const pdfPath = path.join(tmpDir, "blueprint sample.pdf");

  try {
    const buf = buildSyntheticPdf({
      pages: 6,
      shxAnnotations: 25,
      creator: "AutoCAD 2025",
    });
    fs.writeFileSync(pdfPath, buf);

    const textOut = execFileSync(process.execPath, [CLI_PATH, pdfPath], { encoding: "utf8" });
    assert.match(textOut, /PDF Size Audit:/);
    assert.match(textOut, /AUTOCAD_SHX_ANNOTATIONS/);
    assert.match(textOut, /gs -sDEVICE=pdfwrite/);

    const jsonOut = execFileSync(process.execPath, [CLI_PATH, "--json", "--target-mb", "12", pdfPath], {
      encoding: "utf8",
    });
    const parsed = JSON.parse(jsonOut);
    assert.equal(parsed.results.length, 1);
    assert.equal(parsed.results[0].metrics.pageCount, 6);
    assert.equal(parsed.results[0].primaryTargetMB, 12);

    // --fail-over 0.0001 should exit with code 1
    assert.throws(
      () => execFileSync(process.execPath, [CLI_PATH, "--fail-over", "0.0001", pdfPath], { encoding: "utf8" }),
      (err) => err.status === 1,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
