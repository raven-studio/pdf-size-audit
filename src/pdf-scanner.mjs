import fs from "node:fs";

const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MiB streaming window for 200MB-2GB files
const OVERLAP_SIZE = 4096;
const BYTES_PER_MB = 1024 * 1024;

function createMetrics(fileSizeBytes) {
  return {
    fileSizeBytes,
    fileSizeMB: Number((fileSizeBytes / BYTES_PER_MB).toFixed(2)),
    pdfVersion: null,
    encrypted: false,
    linearized: false,
    eofCount: 0,
    pageLeafCount: 0,
    maxPagesTreeCount: 0,
    pageCount: 0,
    imageObjects: 0,
    imageEstimatedBytes: 0,
    maxImageWidth: 0,
    maxImageHeight: 0,
    filters: {
      dctDecode: 0,
      jpxDecode: 0,
      flateDecode: 0,
      ccittFaxDecode: 0,
      jbig2Decode: 0,
    },
    embeddedFonts: 0,
    annotations: {
      textAnnots: 0,
      popupAnnots: 0,
      shxMarkers: 0,
      cadCreatorDetected: false,
    },
  };
}

function countMatches(text, regex) {
  let count = 0;
  regex.lastIndex = 0;
  while (regex.exec(text) !== null) {
    count += 1;
  }
  return count;
}

function inspectWindow(text, metrics, isFirstChunk) {
  if (isFirstChunk) {
    const header = /%PDF-(\d+\.\d+)/.exec(text.slice(0, 1024));
    if (header) {
      metrics.pdfVersion = header[1];
    }
    if (/\/Linearized\s+\d/.test(text.slice(0, 4096))) {
      metrics.linearized = true;
    }
  }

  if (!metrics.encrypted && /\/Encrypt\b/.test(text)) {
    metrics.encrypted = true;
  }

  metrics.eofCount += countMatches(text, /%%EOF\b/g);

  // Count individual /Type /Page dictionaries (excluding /Type /Pages)
  metrics.pageLeafCount += countMatches(text, /\/Type\s*\/Page(?![A-Za-z0-9_])/g);

  // Also capture /Type /Pages ... /Count N (reliable for compressed object streams or standard trees)
  const pagesTreeRegex = /\/Type\s*\/Pages\b[\s\S]{0,240}?\/Count\s+(\d+)/g;
  let pagesMatch;
  while ((pagesMatch = pagesTreeRegex.exec(text)) !== null) {
    const n = Number(pagesMatch[1]);
    if (Number.isFinite(n) && n > metrics.maxPagesTreeCount) {
      metrics.maxPagesTreeCount = n;
    }
  }

  // Fallback reverse order: /Count N ... /Type /Pages
  const pagesTreeRevRegex = /\/Count\s+(\d+)[\s\S]{0,160}?\/Type\s*\/Pages\b/g;
  while ((pagesMatch = pagesTreeRevRegex.exec(text)) !== null) {
    const n = Number(pagesMatch[1]);
    if (Number.isFinite(n) && n > metrics.maxPagesTreeCount) {
      metrics.maxPagesTreeCount = n;
    }
  }

  // Inspect raster /Subtype /Image dictionaries
  const imageRegex = /\/Subtype\s*\/Image\b/g;
  let imgMatch;
  while ((imgMatch = imageRegex.exec(text)) !== null) {
    metrics.imageObjects += 1;
    const start = Math.max(0, imgMatch.index - 260);
    const end = Math.min(text.length, imgMatch.index + 420);
    const dictSlice = text.slice(start, end);

    const wMatch = /\/Width\s+(\d+)/.exec(dictSlice);
    const hMatch = /\/Height\s+(\d+)/.exec(dictSlice);
    if (wMatch) metrics.maxImageWidth = Math.max(metrics.maxImageWidth, Number(wMatch[1]));
    if (hMatch) metrics.maxImageHeight = Math.max(metrics.maxImageHeight, Number(hMatch[1]));

    const lenMatch = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dictSlice);
    if (lenMatch) {
      metrics.imageEstimatedBytes += Number(lenMatch[1]);
    }

    if (/\/DCTDecode\b/.test(dictSlice)) metrics.filters.dctDecode += 1;
    if (/\/JPXDecode\b/.test(dictSlice)) metrics.filters.jpxDecode += 1;
    if (/\/FlateDecode\b/.test(dictSlice)) metrics.filters.flateDecode += 1;
    if (/\/CCITTFaxDecode\b/.test(dictSlice)) metrics.filters.ccittFaxDecode += 1;
    if (/\/JBIG2Decode\b/.test(dictSlice)) metrics.filters.jbig2Decode += 1;
  }

  metrics.embeddedFonts += countMatches(text, /\/FontFile(?:2|3)?\b/g);

  // AutoCAD SHX text comment / annotation bloat signals
  metrics.annotations.textAnnots += countMatches(text, /\/Subtype\s*\/Text\b/g);
  metrics.annotations.popupAnnots += countMatches(text, /\/Subtype\s*\/Popup\b/g);
  metrics.annotations.shxMarkers += countMatches(
    text,
    /AutoCAD\s+SHX\s+Text|\/Subj\s*\([^)]*SHX[^)]*\)|\/T\s*\([^)]*SHX[^)]*\)/gi,
  );
  if (
    !metrics.annotations.cadCreatorDetected &&
    /(?:AutoCAD|DWG\s+To\s+PDF|Autodesk|Bluebeam|Revit|MicroStation)/i.test(text)
  ) {
    metrics.annotations.cadCreatorDetected = true;
  }
}

function finalizeMetrics(metrics) {
  metrics.pageCount = Math.max(metrics.maxPagesTreeCount, metrics.pageLeafCount);
  metrics.bytesPerPage =
    metrics.pageCount > 0 ? Math.round(metrics.fileSizeBytes / metrics.pageCount) : metrics.fileSizeBytes;
  metrics.kbPerPage = Number((metrics.bytesPerPage / 1024).toFixed(1));
  metrics.imageEstimatedBytes = Math.min(metrics.imageEstimatedBytes, metrics.fileSizeBytes);
  metrics.rasterSharePct =
    metrics.fileSizeBytes > 0
      ? Number(((metrics.imageEstimatedBytes / metrics.fileSizeBytes) * 100).toFixed(1))
      : 0;

  // Classify SHX bloat severity
  const { shxMarkers, textAnnots, cadCreatorDetected } = metrics.annotations;
  let shxSeverity = "none";
  if (shxMarkers >= 200 || (cadCreatorDetected && textAnnots >= 500)) {
    shxSeverity = "severe";
  } else if (shxMarkers >= 10 || (cadCreatorDetected && textAnnots >= 50)) {
    shxSeverity = "moderate";
  }
  metrics.annotations.shxSeverity = shxSeverity;

  // Incremental updates (> 2 %%EOF markers often means repeated appends / uncompacted edits)
  metrics.incrementalBloat = metrics.eofCount > 2;

  return metrics;
}

/**
 * Analyzes an in-memory PDF Buffer (zero external dependencies).
 * Accepts optional `declaredSizeBytes` for testing large-file diagnostics without allocating 200MB buffers.
 */
export function analyzePdfBuffer(buffer, options = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) {
    throw new Error("Input is not a valid PDF buffer (too small).");
  }
  const head = buffer.subarray(0, Math.min(buffer.length, 1024)).toString("latin1");
  if (!/%PDF-\d+\.\d+/.test(head)) {
    throw new Error("Missing %PDF-x.y header; file is not a valid PDF.");
  }

  const totalBytes = options.declaredSizeBytes ?? buffer.length;
  const metrics = createMetrics(totalBytes);

  let offset = 0;
  let isFirst = true;
  while (offset < buffer.length) {
    const end = Math.min(buffer.length, offset + CHUNK_SIZE);
    const sliceStart = isFirst ? 0 : Math.max(0, offset - OVERLAP_SIZE);
    const chunkText = buffer.subarray(sliceStart, end).toString("latin1");
    // For chunks after the first, avoid double-counting matches fully inside the overlap zone
    const effectiveText = isFirst ? chunkText : chunkText.slice(OVERLAP_SIZE - 320);
    inspectWindow(effectiveText, metrics, isFirst);
    isFirst = false;
    offset = end;
  }

  return finalizeMetrics(metrics);
}

/**
 * Streams a PDF file from disk in constant memory (~4 MiB buffer) to support 200MB–2GB+ files safely.
 */
export async function scanPdfFile(filePath) {
  const stat = await fs.promises.stat(filePath);
  if (!stat.isFile()) {
    throw new Error(`Not a regular file: ${filePath}`);
  }
  if (stat.size < 8) {
    throw new Error(`File is too small to be a PDF (${stat.size} bytes): ${filePath}`);
  }

  const fh = await fs.promises.open(filePath, "r");
  const metrics = createMetrics(stat.size);
  const readBuf = Buffer.allocUnsafe(CHUNK_SIZE);

  try {
    let position = 0;
    let tailOverlap = "";
    let isFirst = true;

    while (position < stat.size) {
      const toRead = Math.min(CHUNK_SIZE, stat.size - position);
      const { bytesRead } = await fh.read(readBuf, 0, toRead, position);
      if (bytesRead <= 0) break;

      const chunkStr = readBuf.subarray(0, bytesRead).toString("latin1");
      if (isFirst && !/%PDF-\d+\.\d+/.test(chunkStr.slice(0, 1024))) {
        throw new Error(`Missing %PDF-x.y header; not a valid PDF: ${filePath}`);
      }

      const windowStr = isFirst ? chunkStr : tailOverlap + chunkStr;
      inspectWindow(windowStr, metrics, isFirst);

      tailOverlap = chunkStr.slice(Math.max(0, chunkStr.length - 320));
      isFirst = false;
      position += bytesRead;
    }
  } finally {
    await fh.close();
  }

  return finalizeMetrics(metrics);
}
