import React, { useState } from 'react';
import { Film, Music } from 'lucide-react';
import VideoEditor from './VideoEditor';
import AudioDownloader from '../audio/AudioDownloader';

/**
 * Glowny powloka aplikacji: zakladki "Wideo Studio" i "MP3 z linku".
 * Ciemny, minimalistyczny uklad studyjny; latwy interface.
 */
export default function StudioShell() {
  const [tab, setTab] = useState<'video' | 'audio'>('video');

  return (
    <div className="flex h-screen flex-col bg-[#0B0E14] text-slate-100">
      {/* Pasek zakladek (chowany na malym ekranie nieznacznie) */}
      <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.06] bg-[#0E121A] px-3 py-2">
        <span className="mr-1 select-none font-display text-xs font-semibold tracking-tight text-slate-300">
          Studio
        </span>
        <TabButton active={tab === 'video'} onClick={() => setTab('video')}>
          <Film className="h-3.5 w-3.5" /> Wideo Studio
        </TabButton>
        <TabButton active={tab === 'audio'} onClick={() => setTab('audio')}>
          <Music className="h-3.5 w-3.5" /> MP3 z linku
        </TabButton>
      </div>

      <div className="min-h-0 flex-1">
        {tab === 'video' ? (
          <VideoEditor />
        ) : (
          <div className="h-full overflow-y-auto bg-[#0B0E14]">
            <AudioDownloader />
          </div>
        )}
      </div>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[11px] font-medium transition-colors ${
        active
          ? 'bg-sky-500 text-slate-950'
          : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
      }`}
    >
      {children}
    </button>
  );
}