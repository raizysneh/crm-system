"use client";

import { useEffect } from "react";

// Shown instead of Next.js's technical error screen when a page crashes.
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <div dir="rtl" className="min-h-[60vh] flex items-center justify-center p-6">
      <div className="max-w-sm text-center space-y-4">
        <h2 className="text-lg font-bold text-[#24302A]">משהו השתבש בטעינת המסך</h2>
        <p className="text-sm text-[#6B7268]">נסו שוב. אם הבעיה חוזרת, פנו למנהל המערכת.</p>
        <button onClick={reset} className="bg-[#4F7A5F] text-white rounded-lg px-5 py-2 text-sm font-medium hover:bg-[#3E6350]">
          נסו שוב
        </button>
      </div>
    </div>
  );
}
