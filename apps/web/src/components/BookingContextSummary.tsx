import { Calendar, Clock, IndianRupee, MapPin } from 'lucide-react';
import type { PendingBookingContext } from '../lib/bookingHandoff';
import { formatClinicDate, formatInr } from '../lib/time';

interface BookingContextSummaryProps {
  booking: PendingBookingContext;
}

/**
 * Compact selected appointment summary displayed on sign-in, registration, and recovery screens.
 */
export function BookingContextSummary({ booking }: BookingContextSummaryProps) {
  return (
    <section
      aria-label="Selected appointment summary"
      className="mt-4 rounded-xl bg-[#EEF9F8] border border-[#A4D8D6] p-3.5 space-y-2 text-xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[#10847E]">
            Continuing your booking
          </div>
          <div className="mt-0.5 text-sm font-semibold text-[#17212B]">{booking.doctorName}</div>
          {booking.specialtyName && (
            <div className="text-[#4F585E]">{booking.specialtyName}</div>
          )}
        </div>
        <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-white text-[#10847E] border border-[#A4D8D6] font-semibold shrink-0">
          <IndianRupee className="w-3 h-3" />
          <span>{formatInr(booking.feeInr).replace('₹', '')}</span>
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[#30363C] pt-1 border-t border-[#A4D8D6]/50">
        <span className="inline-flex items-center gap-1">
          <Calendar className="w-3.5 h-3.5 text-[#10847E]" />
          <span>{formatClinicDate(booking.selectedDate)}</span>
        </span>
        <span className="inline-flex items-center gap-1 font-medium">
          <Clock className="w-3.5 h-3.5 text-[#10847E]" />
          <span>{booking.slotLabel} IST</span>
        </span>
        {booking.consultationRoom && (
          <span className="inline-flex items-center gap-1">
            <MapPin className="w-3.5 h-3.5 text-[#10847E]" />
            <span>{booking.consultationRoom}</span>
          </span>
        )}
      </div>
    </section>
  );
}
