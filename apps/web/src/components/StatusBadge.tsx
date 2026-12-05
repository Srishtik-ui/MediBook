const STATUS_STYLES: Record<string, string> = {
  CONFIRMED: 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0]',
  COMPLETED: 'bg-[#F0F9FF] text-[#075985] border-[#BAE6FD]',
  CANCELLED: 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]',
  RESCHEDULED: 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]',
  NO_SHOW: 'bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]',
};

const STATUS_LABELS: Record<string, string> = {
  CONFIRMED: 'Confirmed',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  RESCHEDULED: 'Rescheduled',
  NO_SHOW: 'No-show',
};

export function StatusBadge({ status }: { status: string }) {
  const style = STATUS_STYLES[status] ?? 'bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]';
  const label = STATUS_LABELS[status] ?? status;
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border badge-3d ${style}`}
    >
      {label}
    </span>
  );
}
