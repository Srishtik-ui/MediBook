import { useState } from 'react';
import { Rotate3D } from 'lucide-react';

interface Clinic3DRoomCardProps {
  room: string;
  doctorName: string;
  specialty: string;
  slotLabel?: string;
}

/**
 * Interactive 3D isometric clinic consultation room & pass preview.
 * Lets users orbit between isometric and top-down architectural views.
 */
export function Clinic3DRoomCard({
  room,
  doctorName,
  specialty,
  slotLabel,
}: Clinic3DRoomCardProps) {
  const [isTopView, setIsTopView] = useState(false);

  return (
    <div className="bg-[#F7F8FA] border border-[#DCE3EB] rounded-lg p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#52606D]">
          3D Clinic Room Preview
        </span>
        <button
          type="button"
          onClick={() => setIsTopView((v) => !v)}
          className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-[#0F766E] bg-white border border-[#CBD5E1] rounded hover:bg-[#E6F4F2] cursor-pointer"
        >
          <Rotate3D className="w-3 h-3" />
          <span>{isTopView ? '3D View' : 'Floor View'}</span>
        </button>
      </div>

      <div className="iso-stage h-36 flex items-center justify-center overflow-hidden rounded-md bg-white border border-[#E2E8F0]">
        <div
          className="iso-plane relative w-44 h-28 rounded-lg border-2 border-[#0F766E]/40 bg-[#F7F8FA]"
          style={{
            transform: isTopView
              ? 'rotateX(0deg) rotateZ(0deg) scale(0.98)'
              : 'rotateX(52deg) rotateZ(-32deg) scale(0.92)',
            boxShadow: isTopView
              ? '0 4px 12px rgba(23,33,43,0.08)'
              : '10px 14px 0 #DCE6EC, 16px 24px 26px rgba(23,33,43,0.14)',
          }}
        >
          {/* 3D Clinic Desk */}
          <div
            className="absolute top-3 left-3 w-16 h-8 rounded bg-[#0F766E]/15 border border-[#0F766E]/50 flex items-center justify-center text-[9px] font-semibold text-[#0F766E]"
            style={{ transform: 'translateZ(10px)' }}
          >
            Desk
          </div>

          {/* 3D Exam Chair */}
          <div
            className="absolute bottom-3 right-3 w-12 h-10 rounded bg-white border border-[#CBD5E1] flex items-center justify-center text-[9px] font-medium text-[#52606D]"
            style={{
              transform: 'translateZ(14px)',
              boxShadow: '3px 4px 0 #E2E8F0',
            }}
          >
            Exam
          </div>

          {/* Room Label Plaque */}
          <div
            className="absolute bottom-2.5 left-3 px-2 py-0.5 rounded bg-[#0F766E] text-white text-[10px] font-semibold"
            style={{
              transform: 'translateZ(18px)',
              boxShadow: '2px 3px 0 #094E48',
            }}
          >
            {room || 'Clinic Suite'}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="min-w-0">
          <span className="font-medium text-[#17212B]">{doctorName}</span>
          <span className="text-[#52606D]"> · {specialty}</span>
        </div>
        {slotLabel && (
          <span className="shrink-0 px-2 py-0.5 rounded bg-[#E6F4F2] text-[#0F766E] font-medium text-[11px]">
            {slotLabel}
          </span>
        )}
      </div>
    </div>
  );
}
