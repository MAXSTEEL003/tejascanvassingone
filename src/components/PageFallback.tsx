import React from 'react';

interface PageFallbackProps {
  fullScreen?: boolean;
  label?: string;
}

export default function PageFallback({ fullScreen = true, label = 'Loading...' }: PageFallbackProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={`w-full ${fullScreen ? 'min-h-screen bg-[#FAFBFA] dark:bg-[#0A0A0A]' : 'min-h-[40vh] bg-transparent'} flex flex-col items-center justify-center p-8 text-center select-none text-slate-700 dark:text-slate-200`}
    >
      <div className="relative flex items-center justify-center w-16 h-16 rounded-2xl bg-amber-500/10 border border-amber-500/30">
        <img
          src="/logo.png"
          alt="Tejas Canvassing"
          className="w-10 h-10 object-contain drop-shadow"
        />
        <div className="absolute -inset-1 rounded-2xl border border-amber-500/40 animate-[spin_2.5s_linear_infinite] pointer-events-none" />
      </div>

      <div className="mt-5 flex items-center gap-2 text-xs font-medium tracking-wide text-slate-500 dark:text-slate-400">
        <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
        <span>{label}</span>
      </div>
    </div>
  );
}
