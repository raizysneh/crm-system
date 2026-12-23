/**
 * Monthly hours report as a PDF (server side): one client, one month.
 * The numbers come from the same query as the reports screen, so the total in
 * the PDF is the total on screen.
 */
import { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";
import { HEEBO_REGULAR, HEEBO_BOLD } from "@/lib/pdf/heeboFont";
import { toVisual, wrapLogical } from "@/lib/pdf/bidi";
import { formatDurationSeconds, israelDateString, israelDayStartISO, israelDayEndISO } from "@/lib/utils";

const MONTHS_HE = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];

export interface ReportEntry {
  start_time: string;
  duration: number | null;
  notes: string | null;
  task_title: string | null;
  user_name: string | null;
}

export interface ReportData {
  businessName: string;
  customerName: string;
  month: string;           // YYYY-MM
  entries: ReportEntry[];
  generatedAt: Date;
}

export function isMonthString(s: unknown): s is string {
  return typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
}

export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${MONTHS_HE[m - 1]} ${y}`;
}

/** First and last Israel calendar day of the month (YYYY-MM-DD). */
export function monthBounds(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

/** The month before `date` (an Israel calendar date), as YYYY-MM. */
export function previousMonth(date: string): string {
  const [y, m] = date.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

/** The same range the reports screen uses: Israel day start of the 1st to day end of the last. */
export function monthRangeISO(month: string): { fromISO: string; toISO: string } {
  const { from, to } = monthBounds(month);
  return { fromISO: israelDayStartISO(from), toISO: israelDayEndISO(to) };
}

export function totalSeconds(entries: ReportEntry[]): number {
  return entries.reduce((s, e) => s + (e.duration || 0), 0);
}

function ddmmyyyy(date: string): string {
  const [y, m, d] = date.split("-");
  return `${d}/${m}/${y}`;
}

/** Hours as "12.5" for the summary line. */
function decimalHours(secs: number): string {
  return (Math.round((secs / 3600) * 100) / 100).toString();
}

export function buildMonthlyPdf(data: ReportData): Uint8Array {
  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait", compress: true });
  doc.addFileToVFS("Heebo-Regular.ttf", HEEBO_REGULAR);
  doc.addFont("Heebo-Regular.ttf", "Heebo", "normal");
  doc.addFileToVFS("Heebo-Bold.ttf", HEEBO_BOLD);
  doc.addFont("Heebo-Bold.ttf", "Heebo", "bold");
  // jsPDF reorders right-to-left text on its own, and gets mixed Hebrew/English
  // wrong. We hand it text already in display order (toVisual) and tell it so.
  const drawText = doc.text.bind(doc) as (...a: unknown[]) => jsPDF;
  (doc as unknown as { text: (...a: unknown[]) => jsPDF }).text = (text: unknown, x: unknown, y: unknown, opts?: Record<string, unknown>, ...rest: unknown[]) =>
    drawText(text, x, y, { ...(opts || {}), isInputVisual: true, isOutputVisual: true }, ...rest);
  doc.setFont("Heebo", "normal");
  doc.setProperties({ title: `דוח שעות - ${data.customerName} - ${monthLabel(data.month)}`, creator: data.businessName });

  const pageW = doc.internal.pageSize.getWidth();
  const right = pageW - 15, left = 15;
  const ink: [number, number, number] = [36, 48, 42];
  const muted: [number, number, number] = [107, 114, 104];
  const brand: [number, number, number] = [79, 122, 95];
  const rtl = (s: string, x: number, y: number, opts: { align?: "right" | "left" | "center" } = {}) =>
    doc.text(toVisual(s), x, y, { align: opts.align ?? "right" });

  // ── Header ──
  doc.setFont("Heebo", "bold"); doc.setFontSize(18); doc.setTextColor(...ink);
  rtl(data.businessName || "דוח שעות", right, 22);
  doc.setFontSize(13); doc.setTextColor(...brand);
  rtl("דוח שעות חודשי", right, 30);

  doc.setFont("Heebo", "normal"); doc.setFontSize(11); doc.setTextColor(...ink);
  rtl(`לקוח: ${data.customerName}`, right, 40);
  rtl(`חודש: ${monthLabel(data.month)}`, right, 46);
  doc.setTextColor(...muted); doc.setFontSize(9);
  rtl(`הופק בתאריך ${ddmmyyyy(israelDateString(data.generatedAt))}`, right, 52);

  const total = totalSeconds(data.entries);
  // Summary box, on the left.
  doc.setDrawColor(230, 225, 214); doc.setFillColor(245, 245, 240);
  doc.roundedRect(left, 34, 60, 20, 2, 2, "FD");
  doc.setTextColor(...muted); doc.setFontSize(9);
  rtl('סה"כ שעות בחודש', left + 56, 41);
  doc.setFont("Heebo", "bold"); doc.setFontSize(15); doc.setTextColor(...brand);
  doc.text(formatDurationSeconds(total), left + 56, 50, { align: "right" });
  doc.setFont("Heebo", "normal"); doc.setFontSize(9); doc.setTextColor(...muted);
  rtl(`(${decimalHours(total)} שעות)`, left + 26, 50);

  // ── Table: visually left to right = duration | employee | task | date ──
  const COL = { dur: 26, user: 36, task: 0, date: 26 };
  COL.task = right - left - COL.dur - COL.user - COL.date;
  doc.setFontSize(10);
  const fit = (s: string, w: number) =>
    wrapLogical(s, w - 4, t => doc.getTextWidth(t)).map(toVisual).join("\n");

  const rows = [...data.entries]
    .sort((a, b) => a.start_time.localeCompare(b.start_time))
    .map(e => [
      formatDurationSeconds(e.duration || 0),
      fit(e.user_name || "", COL.user),
      fit(e.task_title || e.notes || "ללא תיאור", COL.task),
      ddmmyyyy(israelDateString(new Date(e.start_time))),
    ]);

  autoTable(doc, {
    startY: 62,
    margin: { left, right: pageW - right, top: 20, bottom: 18 },
    head: [["משך", "עובד", "משימה", "תאריך"].map(toVisual)],
    body: rows.length ? rows : [["", "", toVisual("אין רישומי שעות בחודש הזה"), ""]],
    foot: [[formatDurationSeconds(total), "", "", toVisual('סה"כ')]],
    showFoot: "lastPage",
    theme: "grid",
    styles: { font: "Heebo", fontSize: 10, textColor: ink, cellPadding: 2.2, lineColor: [230, 225, 214], lineWidth: 0.2, halign: "right", valign: "middle", overflow: "visible" },
    headStyles: { font: "Heebo", fontStyle: "bold", fillColor: brand, textColor: [255, 255, 255], halign: "right" },
    footStyles: { font: "Heebo", fontStyle: "bold", fillColor: [238, 243, 239], textColor: ink, halign: "right" },
    alternateRowStyles: { fillColor: [250, 250, 247] },
    columnStyles: {
      0: { cellWidth: COL.dur, halign: "center" },
      1: { cellWidth: COL.user },
      2: { cellWidth: COL.task },
      3: { cellWidth: COL.date, halign: "center" },
    },
    didParseCell: d => { if (d.section !== "body" && d.column.index === 0) d.cell.styles.halign = "center"; },
  });

  // ── Page numbers ──
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont("Heebo", "normal"); doc.setFontSize(8); doc.setTextColor(...muted);
    rtl(`עמוד ${i} מתוך ${pages}`, pageW / 2, doc.internal.pageSize.getHeight() - 8, { align: "center" });
  }

  return new Uint8Array(doc.output("arraybuffer"));
}
