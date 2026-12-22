"use client";

// Last-resort screen if even the root layout fails.
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="he" dir="rtl">
      <body style={{ fontFamily: "Arial, sans-serif", background: "#F5F5F0", display: "flex", minHeight: "100vh", alignItems: "center", justifyContent: "center", margin: 0 }}>
        <div style={{ textAlign: "center", maxWidth: 360, padding: 24 }}>
          <h2 style={{ color: "#24302A" }}>המערכת נתקלה בתקלה</h2>
          <p style={{ color: "#6B7268", fontSize: 14 }}>נסו לרענן את הדף. אם הבעיה חוזרת, פנו למנהל המערכת.</p>
          <button onClick={reset} style={{ background: "#4F7A5F", color: "white", border: 0, borderRadius: 8, padding: "8px 20px", cursor: "pointer" }}>
            נסו שוב
          </button>
        </div>
      </body>
    </html>
  );
}
