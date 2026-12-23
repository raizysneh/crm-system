"use client";

import { useEffect, useState } from "react";
import { FileText, Download } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { authHeader } from "@/lib/supabase/client";
import { formatDurationSeconds } from "@/lib/utils";
import { openMonthlyReport } from "@/components/reports/MonthlyReportsPanel";

const MONTHS_HE = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];
const monthLabel = (m: string) => { const [y, mm] = m.split("-").map(Number); return `${MONTHS_HE[mm - 1]} ${y}`; };

/** Client portal: monthly hours reports the admin approved and chose to share. */
export default function PortalMonthlyReports() {
  const [rows, setRows] = useState<{ id: string; month: string; total_seconds: number }[]>([]);

  useEffect(() => {
    authHeader()
      .then(h => fetch("/api/reports/monthly", { headers: h }))
      .then(r => (r.ok ? r.json() : { data: [] }))
      .then(j => setRows(j.data || []))
      .catch(() => setRows([]));
  }, []);

  if (!rows.length) return null;

  return (
    <div>
      <h3 className="font-bold text-[#24302A] mb-2 flex items-center gap-2">
        <FileText className="h-4 w-4 text-[#4F7A5F]" /> דוחות שעות חודשיים
      </h3>
      <Card>
        <CardContent className="p-0 divide-y divide-[#EFECE4]">
          {rows.map(r => (
            <button key={r.id} onClick={() => openMonthlyReport(r.id)}
              className="w-full flex items-center gap-3 px-4 py-3 hover:bg-[#F5F5F0] transition-colors text-right">
              <FileText className="h-5 w-5 text-red-500 shrink-0" />
              <span className="flex-1 font-medium text-[#24302A]">דוח שעות {monthLabel(r.month)}</span>
              <span className="font-mono text-sm text-[#4F7A5F]" dir="ltr">{formatDurationSeconds(r.total_seconds)}</span>
              <Download className="h-4 w-4 text-[#9A9F94]" />
            </button>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
