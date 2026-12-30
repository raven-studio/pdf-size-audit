import path from "node:path";

export const PORTAL_PROFILES = {
  uscis: {
    id: "uscis",
    name: "USCIS Online Filing",
    limitMB: 12,
    guideUrl: "https://pdf2gb.com/uscis-12mb-pdf",
  },
  gmail: {
    id: "gmail",
    name: "Gmail Attachment",
    limitMB: 25,
    guideUrl: "https://pdf2gb.com/gmail-25mb-pdf",
  },
  pacer: {
    id: "pacer",
    name: "PACER / CM-ECF Court Filing",
    limitMB: 50,
    guideUrl: "https://pdf2gb.com/pacer-50mb-pdf",
  },
};

/**
 * Safely quotes a file path for POSIX shell copy-paste execution.
 */
export function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function buildOutputPath(inputPath, suffix) {
  const dir = path.dirname(inputPath);
  const ext = path.extname(inputPath) || ".pdf";
  const base = path.basename(inputPath, ext);
  const joined = path.join(dir === "." ? "" : dir, `${base}-${suffix}.pdf`);
  return joined;
}

/**
 * Evaluates whether a PDF can meet a target MB cap via compression or needs lossless splitting.
 */
export function evaluatePortalFeasibility(metrics, target) {
  const limitMB = target.limitMB;
  const limitBytes = limitMB * 1024 * 1024;
  const currentMB = metrics.fileSizeBytes / (1024 * 1024);
  const safeTargetMB = Number((limitMB * 0.92).toFixed(2)); // 8% safety margin for upload overhead

  if (metrics.fileSizeBytes <= limitBytes) {
    return {
      ...target,
      status: "pass",
      ratioNeeded: 1,
      targetKbPerPage: metrics.kbPerPage,
      estimatedParts: 1,
      recommendedAction: "Already under limit; no compression required.",
    };
  }

  const ratioNeeded = Number((currentMB / safeTargetMB).toFixed(2));
  const pages = Math.max(1, metrics.pageCount);
  const targetKbPerPage = Number(((safeTargetMB * 1024) / pages).toFixed(1));
  const estimatedParts = Math.max(2, Math.ceil(currentMB / safeTargetMB));

  const hasShxBloat = metrics.annotations.shxSeverity !== "none";
  const hasHighResRaster =
    metrics.imageObjects > 0 &&
    (metrics.maxImageWidth >= 1800 || metrics.maxImageHeight >= 1800 || metrics.kbPerPage >= 300);

  let status;
  let recommendedAction;

  if (hasShxBloat && ratioNeeded <= 12) {
    status = "compress";
    recommendedAction =
      "Flatten AutoCAD SHX text annotations first (often cuts 50%–85% before raster downsampling).";
  } else if (ratioNeeded <= 3.5 && targetKbPerPage >= 45) {
    status = "compress";
    recommendedAction = hasHighResRaster
      ? `Compress via Ghostscript (${ratioNeeded}x reduction needed; high-res raster images offer strong headroom).`
      : `Compress via Ghostscript /ebook or /printer profile (${ratioNeeded}x reduction needed).`;
  } else if (ratioNeeded <= 8 && targetKbPerPage >= 25) {
    status = "split_or_compress";
    recommendedAction = `Aggressive compression (~${ratioNeeded}x, ${targetKbPerPage} KB/page) or lossless split into ${estimatedParts} parts <= ${safeTargetMB} MB.`;
  } else {
    status = "split_required";
    recommendedAction = `Compressing ${ratioNeeded}x down to ${targetKbPerPage} KB/page risks unreadable text/drawings; lossless split into ${estimatedParts} parts is recommended.`;
  }

  return {
    ...target,
    status,
    ratioNeeded,
    targetKbPerPage,
    estimatedParts,
    recommendedAction,
  };
}

/**
 * Generates copy-pasteable local Ghostscript (`gs`) and `qpdf` commands tailored to the audit findings.
 */
export function buildLocalCommands(filePath, metrics, targetMB) {
  const commands = [];
  const quotedIn = shellQuote(filePath);
  const safeTargetMB = Number((targetMB * 0.92).toFixed(2));
  const ratioNeeded = metrics.fileSizeMB > targetMB ? metrics.fileSizeMB / safeTargetMB : 1;

  // 1. AutoCAD SHX annotation flattening command
  if (metrics.annotations.shxSeverity !== "none") {
    const outShx = shellQuote(buildOutputPath(filePath, "shx-flat"));
    commands.push({
      id: "gs-flatten-shx",
      tool: "gs",
      label: "Strip & flatten AutoCAD SHX text comments (Ghostscript)",
      command: [
        "gs -sDEVICE=pdfwrite -dCompatibilityLevel=1.6",
        "-dPreserveAnnots=false -dNOPAUSE -dQUIET -dBATCH",
        "-dPDFSETTINGS=/ebook",
        `-sOutputFile=${outShx} ${quotedIn}`,
      ].join(" \\\n  "),
    });
  }

  // 2. Lossless structural compaction if repeated %%EOF incremental updates detected
  if (metrics.incrementalBloat) {
    const outCompact = shellQuote(buildOutputPath(filePath, "compacted"));
    commands.push({
      id: "qpdf-compact",
      tool: "qpdf",
      label: `Lossless structural rewrite (${metrics.eofCount} incremental %%EOF revisions found)`,
      command: `qpdf --linearize --object-streams=generate --recompress-flate ${quotedIn} ${outCompact}`,
    });
  }

  // 3. Target-MB Ghostscript compression command when file exceeds targetMB
  if (metrics.fileSizeMB > targetMB) {
    let preset = "/printer";
    let dpi = 200;
    if (ratioNeeded > 4.5) {
      preset = "/screen";
      dpi = 110;
    } else if (ratioNeeded > 2.0) {
      preset = "/ebook";
      dpi = 150;
    }

    const outCompressed = shellQuote(buildOutputPath(filePath, `under-${Math.round(targetMB)}mb`));
    commands.push({
      id: "gs-compress",
      tool: "gs",
      label: `Compress toward <= ${targetMB} MB (Ghostscript ${preset}, ${dpi} DPI downsample)`,
      command: [
        "gs -sDEVICE=pdfwrite -dCompatibilityLevel=1.5",
        `-dPDFSETTINGS=${preset}`,
        "-dDownsampleColorImages=true -dColorImageDownsampleType=/Bicubic",
        `-dColorImageResolution=${dpi}`,
        "-dDownsampleGrayImages=true -dGrayImageDownsampleType=/Bicubic",
        `-dGrayImageResolution=${dpi}`,
        "-dDownsampleMonoImages=true -dMonoImageResolution=300",
        "-dNOPAUSE -dQUIET -dBATCH",
        `-sOutputFile=${outCompressed} ${quotedIn}`,
      ].join(" \\\n  "),
    });

    // 4. Lossless page-range split commands via qpdf
    const pages = Math.max(1, metrics.pageCount);
    const parts = Math.max(2, Math.ceil(metrics.fileSizeMB / safeTargetMB));
    if (pages >= 2) {
      const pagesPerPart = Math.max(1, Math.floor(pages / parts));
      const ranges = [];
      for (let start = 1; start <= pages; start += pagesPerPart) {
        const end = Math.min(pages, start + pagesPerPart - 1);
        ranges.push([start, end]);
      }

      if (ranges.length <= 6) {
        const lines = ranges.map(([start, end], idx) => {
          const outPart = shellQuote(
            buildOutputPath(filePath, `part-${String(idx + 1).padStart(2, "0")}`),
          );
          return `qpdf --empty --pages ${quotedIn} ${start}-${end} -- ${outPart}`;
        });
        commands.push({
          id: "qpdf-split",
          tool: "qpdf",
          label: `Lossless split into ${ranges.length} parts (~<= ${safeTargetMB} MB each, ${pagesPerPart} pages/part)`,
          command: lines.join("\n"),
        });
      } else {
        const dir = path.dirname(filePath);
        const ext = path.extname(filePath) || ".pdf";
        const base = path.basename(filePath, ext);
        const prefix = path.join(dir === "." ? "" : dir, `${base}-part`);
        commands.push({
          id: "qpdf-split-loop",
          tool: "qpdf",
          label: `Lossless split into ~${ranges.length} parts (${pagesPerPart} pages/part via bash loop)`,
          command: [
            `TOTAL=${pages}; STEP=${pagesPerPart}; PART=1`,
            `for ((S=1; S<=TOTAL; S+=STEP)); do`,
            `  E=$((S + STEP - 1)); [ "$E" -gt "$TOTAL" ] && E=$TOTAL`,
            `  qpdf --empty --pages ${quotedIn} "$S-$E" -- ${shellQuote(prefix)}-$(printf "%02d" "$PART").pdf`,
            `  PART=$((PART + 1))`,
            `done`,
          ].join("\n"),
        });
      }
    }
  }

  return commands;
}

/**
 * Combines scanned PDF metrics with portal feasibility and ready-to-run local commands.
 */
export function diagnosePdf(filePath, metrics, options = {}) {
  const portalFilter = options.portal || "all";
  let targets;

  if (options.targetMB !== undefined && options.targetMB !== null) {
    targets = [
      {
        id: "custom",
        name: `Custom Target (${options.targetMB} MB)`,
        limitMB: Number(options.targetMB),
        guideUrl: "https://pdf2gb.com",
      },
    ];
  } else if (portalFilter !== "all" && PORTAL_PROFILES[portalFilter]) {
    targets = [PORTAL_PROFILES[portalFilter]];
  } else {
    targets = [PORTAL_PROFILES.uscis, PORTAL_PROFILES.gmail, PORTAL_PROFILES.pacer];
  }

  const portals = targets.map((target) => evaluatePortalFeasibility(metrics, target));

  // Choose primary command target: custom targetMB, or tightest failing portal (fallback 25MB)
  const failingPortal = portals.find((p) => p.status !== "pass");
  const primaryTargetMB =
    options.targetMB !== undefined && options.targetMB !== null
      ? Number(options.targetMB)
      : failingPortal
        ? failingPortal.limitMB
        : targets[0].limitMB;

  const bloatSignals = [];
  if (metrics.annotations.shxSeverity !== "none") {
    bloatSignals.push({
      code: "AUTOCAD_SHX_ANNOTATIONS",
      severity: metrics.annotations.shxSeverity,
      message: `Detected AutoCAD SHX / CAD text annotation bloat (shxMarkers=${metrics.annotations.shxMarkers}, textAnnots=${metrics.annotations.textAnnots}, popupAnnots=${metrics.annotations.popupAnnots}).`,
    });
  }
  if (metrics.imageObjects > 0 && (metrics.rasterSharePct >= 40 || metrics.maxImageWidth >= 2000)) {
    bloatSignals.push({
      code: "HIGH_RASTER_PAYLOAD",
      severity: metrics.fileSizeMB > 25 ? "severe" : "moderate",
      message: `Detected ${metrics.imageObjects} raster image objects (~${metrics.rasterSharePct}% estimated stream share, max ${metrics.maxImageWidth}x${metrics.maxImageHeight}px).`,
    });
  }
  if (metrics.incrementalBloat) {
    bloatSignals.push({
      code: "INCREMENTAL_UPDATES",
      severity: "moderate",
      message: `Detected ${metrics.eofCount} %%EOF markers (repeated incremental saves can retain obsolete objects).`,
    });
  }
  if (metrics.encrypted) {
    bloatSignals.push({
      code: "PDF_ENCRYPTED",
      severity: "warning",
      message: "PDF contains an /Encrypt dictionary; decrypt before running Ghostscript or qpdf.",
    });
  }

  const commands = buildLocalCommands(filePath, metrics, primaryTargetMB);

  return {
    file: filePath,
    metrics,
    bloatSignals,
    portals,
    primaryTargetMB,
    commands,
    cloudFallback:
      metrics.fileSizeMB >= 100
        ? "For 200MB–2GB files or locked-down work laptops without gs/qpdf, use https://pdf2gb.com (free up to 200MB, $3.99 24h pass for 200MB–2GB, air-gapped German sandbox with 15-minute deletion receipt)."
        : null,
  };
}
