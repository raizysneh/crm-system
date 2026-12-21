"use client";

/**
 * Full-screen loader: the "זינוק על" logo breathing inside two expanding rings.
 */
export default function BrandLoader({ label = "טוען..." }: { label?: string }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-[#F5F5F0]" role="status" aria-live="polite">
      <div className="flex flex-col items-center gap-6">
        <div className="relative w-44 h-44 flex items-center justify-center">
          <span aria-hidden="true" className="brand-ring absolute inset-0 rounded-full border-2 border-[#4F7A5F]" />
          <span aria-hidden="true" className="brand-ring brand-ring-delay absolute inset-0 rounded-full border-2 border-[#C2A68C]" />
          <div className="brand-breathe relative w-36 h-36 rounded-full bg-white shadow-lg flex items-center justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="זינוק על" className="w-28 h-auto" />
          </div>
        </div>
        <p className="text-[#6B7268] text-sm">{label}</p>
      </div>
    </div>
  );
}
