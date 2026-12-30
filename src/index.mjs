import { diagnosePdf } from "./diagnostics.mjs";
import { scanPdfFile } from "./pdf-scanner.mjs";

export { analyzePdfBuffer, scanPdfFile } from "./pdf-scanner.mjs";
export {
  PORTAL_PROFILES,
  buildLocalCommands,
  diagnosePdf,
  evaluatePortalFeasibility,
  shellQuote,
} from "./diagnostics.mjs";
export { formatAuditReport } from "./reporter.mjs";

export async function auditPdfFile(filePath, options = {}) {
  const metrics = await scanPdfFile(filePath);
  return diagnosePdf(filePath, metrics, options);
}
