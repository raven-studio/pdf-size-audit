function formatBytes(bytes) {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

function statusBadge(status) {
  switch (status) {
    case "pass":
      return "PASS";
    case "compress":
      return "COMPRESS";
    case "split_or_compress":
      return "COMPRESS/SPLIT";
    case "split_required":
      return "SPLIT";
    default:
      return status.toUpperCase();
  }
}

export function formatAuditReport(results) {
  const lines = [];

  for (const audit of results) {
    const m = audit.metrics;
    lines.push(`=== PDF Size Audit: ${audit.file} ===`);
    lines.push(
      `  Size: ${formatBytes(m.fileSizeBytes)} (${m.fileSizeMB} MB) | Pages: ${m.pageCount || "unknown"} | Avg/page: ${m.kbPerPage} KB | PDF v${m.pdfVersion || "?"}`,
    );
    lines.push(
      `  Images: ${m.imageObjects} (est. ${m.rasterSharePct}% of file, max ${m.maxImageWidth}x${m.maxImageHeight}px) | Fonts: ${m.embeddedFonts} | %%EOF revisions: ${m.eofCount}`,
    );
    lines.push(
      `  AutoCAD SHX / Text Annotations: severity=${m.annotations.shxSeverity} (shxMarkers=${m.annotations.shxMarkers}, textAnnots=${m.annotations.textAnnots}, cadCreator=${m.annotations.cadCreatorDetected ? "yes" : "no"})`,
    );

    if (audit.bloatSignals.length > 0) {
      lines.push("  Bloat Signals:");
      for (const sig of audit.bloatSignals) {
        lines.push(`    - [${sig.severity.toUpperCase()}] ${sig.code}: ${sig.message}`);
      }
    } else {
      lines.push("  Bloat Signals: none detected");
    }

    lines.push("  Portal Upload Feasibility:");
    for (const p of audit.portals) {
      lines.push(
        `    - ${p.name} (${p.limitMB} MB): [${statusBadge(p.status)}] ${p.recommendedAction}`,
      );
    }

    if (audit.commands.length > 0) {
      lines.push("  Ready-to-Run Local Commands:");
      for (const cmd of audit.commands) {
        lines.push(`    # ${cmd.label}`);
        for (const cmdLine of cmd.command.split("\n")) {
          lines.push(`    ${cmdLine}`);
        }
      }
    }

    if (audit.cloudFallback) {
      lines.push(`  Note: ${audit.cloudFallback}`);
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}
