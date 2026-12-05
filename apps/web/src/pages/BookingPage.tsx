import { useMemo, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Calendar, Clock, MapPin } from 'lucide-react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Clinic3DRoomCard } from '../components/Clinic3DRoomCard';
import { Tilt3DCard } from '../components/Tilt3DCard';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiFetch } from '../lib/api';
import { addDaysToDateStr, formatClinicDate, getTodayClinicDate } from '../lib/time';

interface DoctorDetail {
  id: number;
  fullName: string;
  specialty: { id: number; name: string; slug: string };
  qualification: string;
  consultationRoom: string;
  bio: string | null;
  isBookable: boolean;
}

interface SlotItem {
  id: number;
  doctorId: number;
  startsAtUtc: string;
  endsAtUtc: string;
  localDate: string;
  localStartTime: string;
  localEndTime: string;
}

export function BookingPage() {
  const { doctorId } = useParams<{ doctorId: string }>();
  const [searchParams] = useSearchParams();
  const rescheduleAppointmentId = searchParams.get('reschedule');
  const isReschedule = Boolean(rescheduleAppointmentId);

  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const today = useMemo(() => getTodayClinicDate(), []);
  const [selectedDate, setSelectedDate] = useState<string>(today);
  const [selectedSlotId, setSelectedSlotId] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [slotTakenError, setSlotTakenError] = useState<string | null>(null);

  const slotsQuery = useQuery({
    queryKey: ['doctor-slots', doctorId, selectedDate],
    queryFn: () =>
      apiFetch<{ doctor: DoctorDetail; slots: SlotItem[] }>(
        `/doctors/${doctorId}/slots?date=${selectedDate}`,
      ),
    enabled: Boolean(doctorId),
    placeholderData: keepPreviousData,
  });

  const dateChoices = useMemo(() => {
    const days: string[] = [];
    for (let i = 0; i < 14; i++) {
      days.push(addDaysToDateStr(today, i));
    }
    return days;
  }, [today]);

  const selectedSlot = useMemo(
    () => slotsQuery.data?.slots.find((s) => s.id === selectedSlotId) ?? null,
    [slotsQuery.data?.slots, selectedSlotId],
  );

  const bookingMutation = useMutation({
    mutationFn: async () => {
      if (!selectedSlotId) throw new Error('Select a time slot first');
      if (isReschedule && rescheduleAppointmentId) {
        return apiFetch<{ appointment: { id: number } }>(
          `/appointments/${rescheduleAppointmentId}/reschedule`,
          {
            method: 'POST',
            headers: { 'Idempotency-Key': idempotencyKey },
            body: JSON.stringify({
              newSlotId: selectedSlotId,
              reason: reason.trim() || undefined,
            }),
          },
        );
      }
      return apiFetch<{ appointment: { id: number } }>('/appointments', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({
          slotId: selectedSlotId,
          reason: reason.trim(),
        }),
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['my-appointments'] });
      await queryClient.invalidateQueries({ queryKey: ['doctor-slots', doctorId] });
      navigate('/patient', {
        state: {
          banner: isReschedule
            ? 'Appointment rescheduled and saved. A confirmation email has been queued for delivery.'
            : 'Appointment confirmed and saved. A confirmation email has been queued for delivery.',
        },
      });
    },
    onError: async (err) => {
      if (err instanceof ApiError && err.code === 'SLOT_UNAVAILABLE') {
        setSlotTakenError(
          'That slot was just booked by another patient. Availability has been refreshed—please choose another time.',
        );
        setSelectedSlotId(null);
        setIdempotencyKey(crypto.randomUUID());
        await queryClient.invalidateQueries({ queryKey: ['doctor-slots', doctorId, selectedDate] });
      }
    },
  });

  const handleSlotSelect = (slotId: number) => {
    setSlotTakenError(null);
    setSelectedSlotId(slotId);
    setIdempotencyKey(crypto.randomUUID());
  };

  const handleDateChange = (dateStr: string) => {
    setSelectedDate(dateStr);
    setSelectedSlotId(null);
    setSlotTakenError(null);
    setIdempotencyKey(crypto.randomUUID());
  };

  if (slotsQuery.isLoading) {
    return (
      <div className="bg-white border border-[#E2E8F0] rounded-lg p-8 text-center text-sm text-[#52606D]">
        Loading doctor availability...
      </div>
    );
  }

  if (slotsQuery.isError || !slotsQuery.data) {
    return (
      <div className="bg-white border border-[#FECACA] rounded-lg p-6 text-sm text-[#991B1B]">
        Unable to load doctor schedule.{' '}
        <Link to="/" className="underline font-medium">
          Return to directory
        </Link>
      </div>
    );
  }

  const { doctor, slots } = slotsQuery.data;

  return (
    <div className="space-y-5 pb-24 sm:pb-6">
      <div>
        <Link
          to={isReschedule ? '/patient' : '/'}
          className="inline-flex items-center gap-1.5 text-sm text-[#52606D] hover:text-[#17212B]"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>{isReschedule ? 'Back to my appointments' : 'Back to doctor directory'}</span>
        </Link>
        <h1 className="mt-2 text-xl font-semibold text-[#17212B]">
          {isReschedule ? 'Reschedule Appointment' : 'Book Appointment'}
        </h1>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {/* Doctor Summary */}
        <Tilt3DCard className="surface-3d-elevated p-5">
          <aside className="space-y-4">
            <div>
              <span className="text-xs px-2 py-0.5 rounded bg-[#E6F4F2] text-[#0F766E] border border-[#0F766E]/20 font-medium badge-3d">
                {doctor.specialty.name}
              </span>
              <h2 className="mt-2 text-base font-semibold text-[#17212B]">{doctor.fullName}</h2>
              {doctor.qualification && (
                <p className="text-xs text-[#52606D] mt-0.5">{doctor.qualification}</p>
              )}
            </div>

            {doctor.bio && <p className="text-sm text-[#52606D] leading-relaxed">{doctor.bio}</p>}

            <Clinic3DRoomCard
              room={doctor.consultationRoom}
              doctorName={doctor.fullName}
              specialty={doctor.specialty.name}
              slotLabel={
                selectedSlot
                  ? `${selectedSlot.localStartTime} – ${selectedSlot.localEndTime}`
                  : undefined
              }
            />

            <div className="pt-3 border-t border-[#E2E8F0] space-y-2 text-xs text-[#52606D]">
              {doctor.consultationRoom && (
                <div className="flex items-center gap-2">
                  <MapPin className="w-4 h-4 text-[#0F766E]" />
                  <span>In-person · {doctor.consultationRoom}</span>
                </div>
              )}
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#0F766E]" />
                <span>30-minute consultation (Asia/Kolkata)</span>
              </div>
            </div>
          </aside>
        </Tilt3DCard>

        {/* Date & Time Picker */}
        <section className="lg:col-span-2 surface-3d rounded-xl p-5 space-y-5">
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <label htmlFor="date-picker" className="text-sm font-medium text-[#17212B]">
                1. Choose a date
              </label>
              <input
                id="date-picker"
                type="date"
                min={today}
                max={addDaysToDateStr(today, 29)}
                value={selectedDate}
                onChange={(e) => handleDateChange(e.target.value)}
                className="px-2.5 py-1 text-xs border border-[#CBD5E1] rounded bg-white"
              />
            </div>

            <div className="flex gap-2 overflow-x-auto pb-1">
              {dateChoices.map((d) => {
                const active = d === selectedDate;
                return (
                  <button
                    key={d}
                    type="button"
                    onClick={() => handleDateChange(d)}
                    className={`shrink-0 px-3 py-2 rounded-md text-xs font-medium cursor-pointer ${
                      active
                        ? 'btn-3d-primary'
                        : 'btn-3d-secondary'
                    }`}
                  >
                    {formatClinicDate(d)}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <h3 className="text-sm font-medium text-[#17212B]">
                2. Select an available 30-minute slot
              </h3>
              {slotsQuery.isFetching && (
                <span className="text-xs text-[#52606D]">Updating times...</span>
              )}
            </div>

            {slotTakenError && (
              <div
                role="alert"
                className="mb-3 p-3 rounded-md bg-[#FFFBEB] border border-[#FDE68A] text-sm text-[#92400E]"
              >
                {slotTakenError}
              </div>
            )}

            {!doctor.isBookable ? (
              <p className="text-sm text-[#52606D] py-4">
                This doctor is currently not accepting new online bookings.
              </p>
            ) : slots.length === 0 ? (
              <div className="p-6 rounded-md bg-[#F7F8FA] border border-[#E2E8F0] text-center text-sm text-[#52606D]">
                No available slots on {formatClinicDate(selectedDate)}. Please pick another date.
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                {slots.map((slot) => {
                  const selected = slot.id === selectedSlotId;
                  return (
                    <button
                      key={slot.id}
                      type="button"
                      onClick={() => handleSlotSelect(slot.id)}
                      aria-pressed={selected}
                      className={`px-3 py-2 rounded-md text-sm font-medium cursor-pointer ${
                        selected
                          ? 'btn-3d-primary'
                          : 'btn-3d-secondary hover:border-[#0F766E]'
                      }`}
                    >
                      {slot.localStartTime} – {slot.localEndTime}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {selectedSlot && (
            <div className="pt-4 border-t border-[#E2E8F0] space-y-4">
              <div>
                <label htmlFor="visit-reason" className="block text-sm font-medium text-[#17212B]">
                  3. Reason for visit (optional)
                </label>
                <input
                  id="visit-reason"
                  type="text"
                  maxLength={500}
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                    setIdempotencyKey(crypto.randomUUID());
                  }}
                  placeholder="e.g., Follow-up consultation, fever, routine checkup"
                  className="mt-1 w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md"
                />
              </div>

              {bookingMutation.isError &&
                !(bookingMutation.error instanceof ApiError && bookingMutation.error.code === 'SLOT_UNAVAILABLE') && (
                  <div
                    role="alert"
                    className="p-3 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]"
                  >
                    {bookingMutation.error instanceof ApiError
                      ? bookingMutation.error.message
                      : 'Booking failed. Please try again.'}
                  </div>
                )}

              {/* Desktop confirmation bar */}
              <div className="hidden sm:flex items-center justify-between gap-4 bg-[#F7F8FA] border border-[#E2E8F0] rounded-md p-3">
                <div className="text-sm">
                  <span className="text-[#52606D]">Selected: </span>
                  <span className="font-medium text-[#17212B]">
                    {formatClinicDate(selectedSlot.localDate)} · {selectedSlot.localStartTime} –{' '}
                    {selectedSlot.localEndTime} IST
                  </span>
                </div>
                {user?.role === 'PATIENT' ? (
                  <button
                    type="button"
                    disabled={bookingMutation.isPending}
                    onClick={() => bookingMutation.mutate()}
                    className="px-4 py-2 text-sm font-medium btn-3d-primary disabled:opacity-60 rounded-md cursor-pointer"
                  >
                    {bookingMutation.isPending
                      ? 'Confirming...'
                      : isReschedule
                        ? 'Confirm Reschedule'
                        : 'Confirm Booking'}
                  </button>
                ) : user ? (
                  <span className="text-xs text-[#52606D]">
                    Sign in with a patient account to book.
                  </span>
                ) : (
                  <Link
                    to="/login"
                    state={{ from: `/doctors/${doctorId}/book` }}
                    className="px-4 py-2 text-sm font-medium bg-[#0F766E] text-white hover:bg-[#0D645D] rounded-md"
                  >
                    Sign in to confirm
                  </Link>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Mobile sticky confirmation bar */}
      {selectedSlot && (
        <div className="sm:hidden fixed bottom-0 inset-x-0 bg-white border-t border-[#E2E8F0] p-3 flex items-center justify-between gap-3 z-30">
          <div className="text-xs">
            <div className="flex items-center gap-1 text-[#52606D]">
              <Calendar className="w-3.5 h-3.5" />
              <span>{formatClinicDate(selectedSlot.localDate)}</span>
            </div>
            <div className="font-semibold text-[#17212B]">
              {selectedSlot.localStartTime} – {selectedSlot.localEndTime} IST
            </div>
          </div>
          {user?.role === 'PATIENT' ? (
            <button
              type="button"
              disabled={bookingMutation.isPending}
              onClick={() => bookingMutation.mutate()}
              className="px-4 py-2 text-sm font-medium bg-[#0F766E] text-white hover:bg-[#0D645D] disabled:opacity-60 rounded-md cursor-pointer"
            >
              {bookingMutation.isPending
                ? 'Confirming...'
                : isReschedule
                  ? 'Confirm Reschedule'
                  : 'Confirm Booking'}
            </button>
          ) : (
            <Link
              to="/login"
              state={{ from: `/doctors/${doctorId}/book` }}
              className="px-4 py-2 text-sm font-medium bg-[#0F766E] text-white hover:bg-[#0D645D] rounded-md"
            >
              Sign in to book
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
