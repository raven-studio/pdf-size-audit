# `pdf-size-audit`

Zero-dependency Node.js CLI that locally scans large PDFs (including **200MB–2GB+** files in constant ~4 MiB streaming memory) with **zero uploads**.

Built by [Raven Studio](https://github.com/raven-studio) alongside [PDF2GB](https://pdf2gb.com).

## What It Audits

- **File size, page count & average KB/page** — streams arbitrary PDF sizes without loading the full file into RAM.
- **Raster image payload** — counts `/Subtype /Image` streams, compression filters (`DCTDecode`, `JPXDecode`, `FlateDecode`, `CCITTFaxDecode`, `JBIG2Decode`), maximum pixel dimensions, and estimated byte share.
- **AutoCAD SHX text annotation bloat** — detects CAD creators (`AutoCAD`, `DWG To PDF`, `Revit`, `Bluebeam`) and excessive `/Subtype /Text` / `AutoCAD SHX Text` comment objects that frequently bloat engineering drawings by 5x–20x.
- **Incremental update waste** — flags repeated `%%EOF` revisions that keep obsolete objects inside the PDF.
- **Portal upload feasibility** — evaluates whether compression is realistic or lossless splitting is required for:
  - **USCIS Online Filing (12 MB)** — [guide](https://pdf2gb.com/uscis-12mb-pdf)
  - **Gmail Attachments (25 MB)** — [guide](https://pdf2gb.com/gmail-25mb-pdf)
  - **PACER / CM-ECF Court Filing (50 MB)** — [guide](https://pdf2gb.com/pacer-50mb-pdf)
- **Ready-to-run local commands** — outputs copy-pasteable, shell-escaped `gs` (Ghostscript) compression/SHX-flattening commands and `qpdf` lossless split/compaction commands tailored to the scanned file.

## Quick Start

Requires Node.js >= 20 (zero external dependencies).

```bash
# Audit against USCIS (12MB), Gmail (25MB), and PACER (50MB)
node bin/pdf-size-audit.mjs ./exhibit-bundle.pdf

# Target a single portal preset or custom MB cap
node bin/pdf-size-audit.mjs --portal uscis ./filing.pdf
node bin/pdf-size-audit.mjs --target-mb 10 ./blueprint.pdf

# Machine-readable JSON output for scripts or CI
node bin/pdf-size-audit.mjs --json ./drawing.pdf

# Fail with exit code 1 if a PDF exceeds 25 MB (useful in build/release pipelines)
node bin/pdf-size-audit.mjs --fail-over 25 ./manual.pdf
```

### Example Output

```text
=== PDF Size Audit: Site Plan Rev 4.pdf ===
  Size: 85.00 MB (85 MB) | Pages: 12 | Avg/page: 7253.3 KB | PDF v1.7
  Images: 0 (est. 0% of file, max 0x0px) | Fonts: 0 | %%EOF revisions: 1
  AutoCAD SHX / Text Annotations: severity=severe (shxMarkers=500, textAnnots=250, cadCreator=yes)
  Bloat Signals:
    - [SEVERE] AUTOCAD_SHX_ANNOTATIONS: Detected AutoCAD SHX / CAD text annotation bloat (shxMarkers=500, textAnnots=250, popupAnnots=0).
  Portal Upload Feasibility:
    - Gmail Attachment (25 MB): [COMPRESS] Flatten AutoCAD SHX text annotations first (often cuts 50%–85% before raster downsampling).
  Ready-to-Run Local Commands:
    # Strip & flatten AutoCAD SHX text comments (Ghostscript)
    gs -sDEVICE=pdfwrite -dCompatibilityLevel=1.6 \
      -dPreserveAnnots=false -dNOPAUSE -dQUIET -dBATCH \
      -dPDFSETTINGS=/ebook \
      -sOutputFile='Site Plan Rev 4-shx-flat.pdf' 'Site Plan Rev 4.pdf'
```

## Locked-Down Laptop or 200MB–2GB PDF?

If you are on a managed corporate laptop where installing Ghostscript (`gs`) or `qpdf` is restricted—or you need exact-MB binary-search compression, exact-MB lossless splitting, or AutoCAD SHX flattening on **200MB–2GB** PDFs—you can use **[PDF2GB](https://pdf2gb.com)**:

- **Free tier up to 200 MB** (no account required)
- **$3.99 one-time 24-hour pass** for **200 MB – 2 GB** files (no recurring subscription)
- **Air-gapped German sandbox** with a deterministic **15-minute deletion receipt**
- Specialized workflows for [AutoCAD Blueprints](https://pdf2gb.com/cad-blueprint-pdf-compress), [USCIS 12 MB](https://pdf2gb.com/uscis-12mb-pdf), [Gmail 25 MB](https://pdf2gb.com/gmail-25mb-pdf), and [PACER 50 MB](https://pdf2gb.com/pacer-50mb-pdf)

## Programmatic API

```js
import { auditPdfFile } from "@raven-studio/pdf-size-audit";

const audit = await auditPdfFile("./exhibit-bundle.pdf", { portal: "uscis" });
console.log(audit.portals[0].status, audit.commands);
```

## License

MIT © 2026 Raven Studio
