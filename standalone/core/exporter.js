import {
  EXCEL_CELL_CHAR_LIMIT,
  EXCEL_SAFE_PREVIEW_LIMIT,
  REPORT_SHEETS,
  UNAVAILABLE,
} from "./constants.js";

/**
 * Pure JavaScript CSV + Genuine 10-Sheet OOXML (.xlsx) Exporter (FR-11).
 * Zero external runtime dependencies; generates standard ZIP STORE archives with:
 * - All 10 required sheets
 * - Frozen header rows & auto-filters
 * - Hyperlinked URLs
 * - Wrapped text & ISO 8601 dates
 * - Conditional formatting color scales on relevance score columns
 * - Duplicate-free canonical job rows
 * - Companion full-text export for descriptions exceeding Excel's 32,767 char limit
 */

export function sanitizeSpreadsheetText(val) {
  const s = val === null || val === undefined ? "" : String(val);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

export function escapeCsvCell(val) {
  const s = sanitizeSpreadsheetText(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function rowsToCsv(headers, rows) {
  const lines = [headers.map(escapeCsvCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(","));
  }
  return lines.join("\r\n");
}

function xmlEscape(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    // Strip illegal XML 1.0 control characters
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
}

function colLetter(indexZeroBased) {
  let n = indexZeroBased + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/**
 * Prepares the structured datasets for all 10 FR-11 workbook sheets + any companion overflow files.
 */
export function buildReportDataset(data) {
  const allJobs = Object.values(data.jobs || {});
  const canonicalJobs = allJobs.filter((j) => !j.canonical_job_id);
  const descriptions = data.descriptions || {};
  const classifications = data.classifications || {};
  const scores = data.scores || {};
  const contacts = Object.values(data.contacts || {});
  const social = Object.values(data.socialOpportunities || {});
  const applications = Object.values(data.applications || {});
  const runs = data.sourceRuns || [];

  const companionFiles = [];
  const archiveRows = [];

  const buildJobRow = (job) => {
    const desc = descriptions[job.id] || {};
    const cls = classifications[job.id] || {};
    const sc = scores[job.id] || {};
    const archiveRefId = `ARC_${job.id}`;
    const rawDesc = desc.original_text || UNAVAILABLE;
    const preview = rawDesc.length > 400 ? `${rawDesc.slice(0, 400)}... [See ${archiveRefId}]` : rawDesc;
    const dupCount = Array.isArray(job.duplicate_sources) ? job.duplicate_sources.length : 0;
    const skills = [
      ...(desc.technical_requirements?.languages || []),
      ...(desc.technical_requirements?.frameworks || []),
      ...(desc.technical_requirements?.cloud || []),
      ...(desc.technical_requirements?.databases || []),
    ].join(", ") || UNAVAILABLE;

    return [
      job.id,
      job.title,
      job.company?.name || UNAVAILABLE,
      cls.primary || UNAVAILABLE,
      job.employment_types?.join(", ") || UNAVAILABLE,
      job.location?.remote_status || UNAVAILABLE,
      [job.location?.city, job.location?.country].filter((x) => x && x !== UNAVAILABLE).join(", ") || UNAVAILABLE,
      job.experience?.min_years !== null ? String(job.experience.min_years) : UNAVAILABLE,
      job.experience?.max_years !== null ? String(job.experience.max_years) : UNAVAILABLE,
      sc.overall_relevance ?? 0,
      sc.fresher_compatibility ?? 0,
      sc.technical_skills_match ?? 0,
      sc.remote_compatibility ?? 0,
      sc.experience_compatibility ?? 0,
      skills,
      job.compensation?.min !== null
        ? `${job.compensation.currency} ${job.compensation.min}${job.compensation.max ? `-${job.compensation.max}` : ""} (${job.compensation.period})`
        : job.compensation?.paid_status || UNAVAILABLE,
      job.source_id || UNAVAILABLE,
      job.source_url || UNAVAILABLE,
      job.application?.url || UNAVAILABLE,
      job.published_at || UNAVAILABLE,
      job.discovered_at || UNAVAILABLE,
      job.status || "active",
      dupCount,
      archiveRefId,
      preview,
    ];
  };

  const jobHeaders = [
    "Job ID", "Title", "Company", "Primary Classification", "Employment Type",
    "Remote Status", "Location", "Min Exp (Yrs)", "Max Exp (Yrs)",
    "Overall Relevance", "Fresher Score", "Skills Score", "Remote Score", "Experience Score",
    "Extracted Skills", "Compensation", "Source ID", "Source URL", "Apply URL",
    "Published At (ISO 8601)", "Discovered At (ISO 8601)", "Status",
    "Linked Duplicates", "Description Archive Ref", "Description Preview",
  ];

  const allJobRows = canonicalJobs.map(buildJobRow);
  const fresherRows = canonicalJobs
    .filter((j) => {
      const p = classifications[j.id]?.primary || "";
      return p !== "Experienced candidates only";
    })
    .map(buildJobRow);
  const remoteRows = canonicalJobs
    .filter((j) => j.location?.remote_status === "remote" || j.location?.remote_status === "hybrid")
    .map(buildJobRow);
  const experiencedRows = canonicalJobs
    .filter((j) => classifications[j.id]?.primary === "Experienced candidates only")
    .map(buildJobRow);

  // Contacts sheets
  const contactHeaders = [
    "Contact ID", "Full Name", "Designation", "Company", "Verification Status",
    "Verification Basis", "Public Email", "Recruitment Email", "Profile URL",
    "Official Contact Page", "Source URL", "Discovered At (ISO 8601)", "Confidence",
  ];
  const mapContactRow = (c) => [
    c.id, c.full_name, c.designation, c.company_name, c.verification_status,
    c.verification_basis, c.public_email, c.recruitment_email, c.profile_url,
    c.official_contact_page, c.source_url, c.discovered_at, c.confidence,
  ];
  const recruiterRows = contacts.filter((c) => !c.is_leadership).map(mapContactRow);
  const leadershipRows = contacts.filter((c) => c.is_leadership).map(mapContactRow);

  // Social Opportunities sheet
  const socialHeaders = [
    "Social ID", "Platform", "Account Handle", "Display Name", "Company",
    "Extracted Role", "Contact Info", "Verification Status", "Post URL",
    "Published At (ISO 8601)", "Captured At (ISO 8601)", "Caption",
  ];
  const socialRows = social.map((s) => [
    s.id, s.platform, s.account_handle, s.display_name, s.company,
    s.extracted_role, s.contact_info, s.verification_status, s.post_url,
    s.published_at, s.captured_at, s.caption,
  ]);

  // Application Tracker sheet
  const appHeaders = [
    "Application ID", "Job ID", "Company", "Position", "Status",
    "Application Date (ISO 8601)", "Follow-Up Date", "Interview Date",
    "Recruiter Reference", "Application URL", "Notes", "Updated At (ISO 8601)",
  ];
  const appRows = applications.map((a) => [
    a.id, a.job_id || UNAVAILABLE, a.company, a.position, a.status,
    a.application_date, a.follow_up_date, a.interview_date,
    a.recruiter_reference, a.application_url, a.notes, a.updated_at,
  ]);

  // Search Summary sheet
  const summaryHeaders = ["Metric", "Value", "Notes"];
  const summaryRows = [
    ["Generated At (ISO 8601)", new Date().toISOString(), "Standalone Chrome Extension Report"],
    ["Canonical Jobs", canonicalJobs.length, `${allJobs.length - canonicalJobs.length} duplicate link(s) consolidated`],
    ["Fresher-Eligible Opportunities", fresherRows.length, "Excludes Experienced-only unless explicitly flagged"],
    ["Remote / Hybrid Opportunities", remoteRows.length, "Based on deterministic & feed metadata"],
    ["Recruiter Contacts", recruiterRows.length, "With strict VERIFIED / UNVERIFIED / NOT_AVAILABLE provenance"],
    ["Founders & Leadership Contacts", leadershipRows.length, "Publicly listed leadership records"],
    ["Social Opportunities", socialRows.length, "User-initiated capture only"],
    ["Tracked Applications", appRows.length, "Active lifecycle tracking"],
    ["Recent Discovery Runs", runs.length, runs[0] ? `Last run: ${runs[0].timestamp}` : "No automated feed runs recorded"],
  ];

  // Job Description Archive sheet + >32,767 char overflow companion file handling
  const archiveHeaders = [
    "Archive Ref ID", "Job ID", "Title", "Company", "Source URL",
    "Character Length", "Overflow Companion File", "Full Original Description",
  ];

  for (const job of canonicalJobs) {
    const desc = descriptions[job.id] || {};
    const fullText = desc.original_text || UNAVAILABLE;
    const archiveRefId = `ARC_${job.id}`;
    let companionName = UNAVAILABLE;
    let cellText = fullText;

    if (fullText.length > EXCEL_CELL_CHAR_LIMIT) {
      companionName = `vritthi_${archiveRefId}_full_description.txt`;
      companionFiles.push({
        filename: companionName,
        mimeType: "text/plain;charset=utf-8",
        content: `Job ID: ${job.id}\nTitle: ${job.title}\nCompany: ${job.company?.name}\nSource URL: ${job.source_url}\n\n${fullText}`,
      });
      cellText = `${fullText.slice(0, EXCEL_SAFE_PREVIEW_LIMIT)}\n\n[TRUNCATED AT EXCEL 32,767-CHAR CELL LIMIT — FULL TEXT IN COMPANION FILE: ${companionName}]`;
    }

    archiveRows.push([
      archiveRefId,
      job.id,
      job.title,
      job.company?.name || UNAVAILABLE,
      job.source_url || UNAVAILABLE,
      fullText.length,
      companionName,
      cellText,
    ]);
  }

  const sheets = [
    { name: REPORT_SHEETS[0], headers: jobHeaders, rows: allJobRows, scoreCols: [9, 10, 11, 12, 13], urlCols: [17, 18], statusCol: null },
    { name: REPORT_SHEETS[1], headers: jobHeaders, rows: fresherRows, scoreCols: [9, 10, 11, 12, 13], urlCols: [17, 18], statusCol: null },
    { name: REPORT_SHEETS[2], headers: jobHeaders, rows: remoteRows, scoreCols: [9, 10, 11, 12, 13], urlCols: [17, 18], statusCol: null },
    { name: REPORT_SHEETS[3], headers: jobHeaders, rows: experiencedRows, scoreCols: [9, 10, 11, 12, 13], urlCols: [17, 18], statusCol: null },
    { name: REPORT_SHEETS[4], headers: contactHeaders, rows: recruiterRows, scoreCols: [], urlCols: [8, 9, 10], statusCol: 4 },
    { name: REPORT_SHEETS[5], headers: contactHeaders, rows: leadershipRows, scoreCols: [], urlCols: [8, 9, 10], statusCol: 4 },
    { name: REPORT_SHEETS[6], headers: socialHeaders, rows: socialRows, scoreCols: [], urlCols: [8], statusCol: 7 },
    { name: REPORT_SHEETS[7], headers: appHeaders, rows: appRows, scoreCols: [], urlCols: [9], statusCol: null },
    { name: REPORT_SHEETS[8], headers: summaryHeaders, rows: summaryRows, scoreCols: [], urlCols: [], statusCol: null },
    { name: REPORT_SHEETS[9], headers: archiveHeaders, rows: archiveRows, scoreCols: [], urlCols: [4], statusCol: null },
  ];

  return { sheets, companionFiles };
}

/**
 * Generates a CSV string for a single named report sheet.
 */
export function generateCsvForSheet(data, sheetName = REPORT_SHEETS[0]) {
  const { sheets } = buildReportDataset(data);
  const sheet = sheets.find((s) => s.name === sheetName) || sheets[0];
  return {
    filename: `vritthi_${sheet.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}.csv`,
    content: rowsToCsv(sheet.headers, sheet.rows),
  };
}

// --- Minimal Deterministic CRC32 + Standard ZIP (STORE) Archive Builder ---

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipStore(entries) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const dataBytes = typeof entry.content === "string" ? encoder.encode(entry.content) : entry.content;
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // STORE
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5421, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + size;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of localParts) {
    out.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    out.set(part, pos);
    pos += part.length;
  }
  out.set(eocd, pos);
  return out;
}

/**
 * Generates a complete 10-sheet OOXML (.xlsx) workbook buffer + any companion overflow files.
 */
export function generateXlsxWorkbook(data) {
  const { sheets, companionFiles } = buildReportDataset(data);
  const entries = [];

  // 1. [Content_Types].xml
  const sheetContentTypes = sheets
    .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join("");
  entries.push({
    name: "[Content_Types].xml",
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.workbook+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheetContentTypes}
</Types>`,
  });

  // 2. _rels/.rels
  entries.push({
    name: "_rels/.rels",
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
  });

  // 3. xl/styles.xml (0=wrapped default, 1=header, 2=hyperlink, 3=VERIFIED green, 4=UNVERIFIED amber, 5=NOT_AVAILABLE muted)
  entries.push({
    name: "xl/styles.xml",
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="6">
    <font><sz val="10"/><name val="Calibri"/><color rgb="FF18181B"/></font>
    <font><b/><sz val="10"/><name val="Calibri"/><color rgb="FFFFFFFF"/></font>
    <font><u/><sz val="10"/><name val="Calibri"/><color rgb="FF1E3A5F"/></font>
    <font><b/><sz val="10"/><name val="Calibri"/><color rgb="FF15803D"/></font>
    <font><b/><sz val="10"/><name val="Calibri"/><color rgb="FFB45309"/></font>
    <font><sz val="10"/><name val="Calibri"/><color rgb="FF71717A"/></font>
  </fonts>
  <fills count="6">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1E3A5F"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFDCFCE7"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF4F4F5"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left style="thin"><color rgb="FFE5E3DC"/></left><right style="thin"><color rgb="FFE5E3DC"/></right><top style="thin"><color rgb="FFE5E3DC"/></top><bottom style="thin"><color rgb="FFE5E3DC"/></bottom><diagonal/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="6">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyAlignment="1" applyBorder="1"><alignment wrapText="1" vertical="top"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyAlignment="1" applyBorder="1"><alignment wrapText="1" vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="1" applyFont="1" applyAlignment="1" applyBorder="1"><alignment wrapText="1" vertical="top"/></xf>
    <xf numFmtId="0" fontId="3" fillId="3" borderId="1" applyFont="1" applyFill="1" applyAlignment="1" applyBorder="1"><alignment wrapText="1" vertical="top"/></xf>
    <xf numFmtId="0" fontId="4" fillId="4" borderId="1" applyFont="1" applyFill="1" applyAlignment="1" applyBorder="1"><alignment wrapText="1" vertical="top"/></xf>
    <xf numFmtId="0" fontId="5" fillId="5" borderId="1" applyFont="1" applyFill="1" applyAlignment="1" applyBorder="1"><alignment wrapText="1" vertical="top"/></xf>
  </cellXfs>
</styleSheet>`,
  });

  // 4. xl/workbook.xml & xl/_rels/workbook.xml.rels
  const sheetXmlRefs = sheets
    .map((s, i) => `<sheet name="${xmlEscape(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join("");
  entries.push({
    name: "xl/workbook.xml",
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${sheetXmlRefs}</sheets>
</workbook>`,
  });

  const wbRels = sheets
    .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
    .join("");
  entries.push({
    name: "xl/_rels/workbook.xml.rels",
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${wbRels}
  <Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  });

  // 5. Worksheets + hyperlink relationships
  sheets.forEach((sheet, idx) => {
    const sheetNum = idx + 1;
    const totalCols = sheet.headers.length;
    const lastCol = colLetter(totalCols - 1);
    const totalRows = Math.max(1, sheet.rows.length + 1);

    const colsXml = sheet.headers
      .map((h, ci) => {
        const w = /Description|Caption|Notes/.test(h) ? 48 : /URL|Email|Skills/.test(h) ? 32 : 18;
        return `<col min="${ci + 1}" max="${ci + 1}" width="${w}" customWidth="1"/>`;
      })
      .join("");

    const hyperlinks = [];
    const rels = [];
    let relCounter = 1;

    const headerCells = sheet.headers
      .map((h, ci) => `<c r="${colLetter(ci)}1" t="inlineStr" s="1"><is><t>${xmlEscape(h)}</t></is></c>`)
      .join("");
    const rowsXml = [`<row r="1" ht="24" customHeight="1">${headerCells}</row>`];

    sheet.rows.forEach((rowVals, ri) => {
      const rowNum = ri + 2;
      const cells = rowVals.map((val, ci) => {
        const ref = `${colLetter(ci)}${rowNum}`;
        const isUrlCol = sheet.urlCols.includes(ci) && typeof val === "string" && /^https?:\/\//i.test(val);
        let styleIdx = 0;

        if (isUrlCol) {
          styleIdx = 2;
          const rId = `rId${relCounter++}`;
          hyperlinks.push(`<hyperlink ref="${ref}" r:id="${rId}"/>`);
          rels.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xmlEscape(val)}" TargetMode="External"/>`);
        } else if (sheet.statusCol === ci) {
          if (val === "VERIFIED") styleIdx = 3;
          else if (val === "UNVERIFIED") styleIdx = 4;
          else if (val === "NOT_AVAILABLE") styleIdx = 5;
        }

        if (typeof val === "number" && Number.isFinite(val)) {
          return `<c r="${ref}" s="${styleIdx}"><v>${val}</v></c>`;
        }
        const textVal = sanitizeSpreadsheetText(val ?? UNAVAILABLE).slice(0, EXCEL_CELL_CHAR_LIMIT);
        return `<c r="${ref}" t="inlineStr" s="${styleIdx}"><is><t xml:space="preserve">${xmlEscape(textVal)}</t></is></c>`;
      }).join("");

      rowsXml.push(`<row r="${rowNum}">${cells}</row>`);
    });

    const cfRules = sheet.rows.length > 0 && sheet.scoreCols.length > 0
      ? sheet.scoreCols.map((ci) => {
          const col = colLetter(ci);
          return `<conditionalFormatting sqref="${col}2:${col}${totalRows}">
            <cfRule type="colorScale" priority="1">
              <colorScale>
                <cfvo type="num" val="0"/><cfvo type="num" val="50"/><cfvo type="num" val="100"/>
                <color rgb="FFFECACA"/><color rgb="FFFEF08A"/><color rgb="FFBBF7D0"/>
              </colorScale>
            </cfRule>
          </conditionalFormatting>`;
        }).join("")
      : "";

    const hyperlinksXml = hyperlinks.length > 0 ? `<hyperlinks>${hyperlinks.join("")}</hyperlinks>` : "";

    entries.push({
      name: `xl/worksheets/sheet${sheetNum}.xml`,
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheetViews>
    <sheetView workbookViewId="0">
      <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>
    </sheetView>
  </sheetViews>
  <cols>${colsXml}</cols>
  <sheetData>${rowsXml.join("")}</sheetData>
  <autoFilter ref="A1:${lastCol}${totalRows}"/>
  ${cfRules}
  ${hyperlinksXml}
</worksheet>`,
    });

    if (rels.length > 0) {
      entries.push({
        name: `xl/worksheets/_rels/sheet${sheetNum}.xml.rels`,
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`,
      });
    }
  });

  const buffer = buildZipStore(entries);
  const stamp = new Date().toISOString().slice(0, 10);
  return {
    filename: `vritthi_career_report_${stamp}.xlsx`,
    bytes: buffer,
    sheetNames: sheets.map((s) => s.name),
    companionFiles,
  };
}
