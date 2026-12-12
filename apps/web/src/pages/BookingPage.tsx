import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  CreditCard,
  IndianRupee,
  MapPin,
  ShieldCheck,
  Smartphone,
  Sparkles,
  UserPlus,
  Wallet,
} from 'lucide-react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Clinic3DRoomCard } from '../components/Clinic3DRoomCard';
import { Tilt3DCard } from '../components/Tilt3DCard';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiFetch } from '../lib/api';
import {
  buildBookingReturnPath,
  clearPendingBooking,
  readPendingBooking,
  savePendingBooking,
  type PendingBookingContext,
} from '../lib/bookingHandoff';
import {
  addDaysToDateStr,
  formatClinicDate,
  formatInr,
  getTodayClinicDate,
  isValidClinicDateInRange,
} from '../lib/time';

interface DoctorDetail {
  id: number;
  fullName: string;
  specialty: { id: number; name: string; slug: string };
  qualification: string;
  consultationRoom: string;
  consultationFeeInr?: number;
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

type PaymentMethod = 'UPI' | 'CARD' | 'NETBANKING' | 'PAY_AT_CLINIC';

interface BookedAppointmentResult {
  appointment: {
    id: number;
    consultationFeeInr: number;
    paymentStatus: string;
    paymentMethod: PaymentMethod;
    paymentReference: string | null;
  };
}

function getInitials(name: string): string {
  const cleaned = name.replace(/^Dr\.?\s+/i, '').trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'MD';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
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
  const maxDate = useMemo(() => addDaysToDateStr(today, 29), [today]);

  const pendingBooking = useMemo(() => {
    const numericDocId = Number(doctorId);
    const stored = readPendingBooking();
    if (stored && stored.doctorId === numericDocId) return stored;
    return null;
  }, [doctorId]);

  const initialDate = useMemo(() => {
    const dateParam = searchParams.get('date');
    if (isValidClinicDateInRange(dateParam, today, maxDate)) {
      return dateParam;
    }
    if (pendingBooking && isValidClinicDateInRange(pendingBooking.selectedDate, today, maxDate)) {
      return pendingBooking.selectedDate;
    }
    return today;
  }, [searchParams, pendingBooking, today, maxDate]);

  const initialRestoredSlotId = useMemo(() => {
    const slotParam = searchParams.get('slot');
    const parsed = slotParam ? Number(slotParam) : NaN;
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
    if (pendingBooking && pendingBooking.selectedDate === initialDate) {
      return pendingBooking.slotId;
    }
    return null;
  }, [searchParams, pendingBooking, initialDate]);

  const [selectedDate, setSelectedDate] = useState<string>(initialDate);
  const [selectedSlotId, setSelectedSlotId] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [slotTakenError, setSlotTakenError] = useState<string | null>(null);
  const [restoredNotice, setRestoredNotice] = useState<string | null>(null);
  const [freshRestoreKey, setFreshRestoreKey] = useState<string | null>(null);
  const restoredHandledRef = useRef(false);
  const routeKey = `${doctorId ?? ''}|${searchParams.get('date') ?? ''}|${searchParams.get('slot') ?? ''}`;
  const lastRouteKeyRef = useRef(routeKey);
  const slotButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const restoreKey =
    initialRestoredSlotId !== null
      ? `${doctorId ?? ''}:${initialDate}:${initialRestoredSlotId}`
      : null;

  // Payment gateway checkout state
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('UPI');
  const [upiId, setUpiId] = useState('patient@okaxis');
  const [cardLast4Name, setCardLast4Name] = useState('');
  const [cardNumber, setCardNumber] = useState('');
  const [cardExpiry, setCardExpiry] = useState('');
  const [cardCvv, setCardCvv] = useState('');
  const [bankName, setBankName] = useState('HDFC Bank');
  const [paymentFormError, setPaymentFormError] = useState<string | null>(null);
  const [authorizingGateway, setAuthorizingGateway] = useState(false);

  const slotsQuery = useQuery({
    queryKey: ['doctor-slots', doctorId, selectedDate],
    queryFn: () =>
      apiFetch<{ doctor: DoctorDetail; slots: SlotItem[] }>(
        `/doctors/${doctorId}/slots?date=${selectedDate}`,
      ),
    enabled: Boolean(doctorId),
    staleTime: restoreKey ? 0 : undefined,
    refetchOnMount: restoreKey ? 'always' : true,
  });
  const { refetch: refetchSlots } = slotsQuery;

  useEffect(() => {
    if (lastRouteKeyRef.current === routeKey) return;
    lastRouteKeyRef.current = routeKey;
    restoredHandledRef.current = false;
    setSelectedDate(initialDate);
    setSelectedSlotId(null);
    setSlotTakenError(null);
    setRestoredNotice(null);
    setPaymentFormError(null);
    setFreshRestoreKey(null);
    setIdempotencyKey(crypto.randomUUID());
  }, [routeKey, initialDate]);

  useEffect(() => {
    if (!restoreKey) return;
    let active = true;
    void refetchSlots().finally(() => {
      if (active) setFreshRestoreKey(restoreKey);
    });
    return () => {
      active = false;
    };
  }, [restoreKey, refetchSlots]);

  useEffect(() => {
    if (
      !restoreKey ||
      initialRestoredSlotId === null ||
      freshRestoreKey !== restoreKey ||
      restoredHandledRef.current ||
      slotsQuery.isPending ||
      slotsQuery.isFetching ||
      !slotsQuery.data
    ) {
      return;
    }
    restoredHandledRef.current = true;
    const matched = slotsQuery.data.slots.find((s) => s.id === initialRestoredSlotId);
    if (matched) {
      setSelectedSlotId(matched.id);
      if (user?.role === 'PATIENT') {
        setRestoredNotice(
          `Your selected slot (${matched.localStartTime} – ${matched.localEndTime} IST) is available — complete your booking below.`,
        );
      }
    } else {
      setSelectedSlotId(null);
      setSlotTakenError(
        'Your previously selected slot is no longer available. Please choose another available time below.',
      );
    }
    clearPendingBooking();
  }, [
    restoreKey,
    freshRestoreKey,
    initialRestoredSlotId,
    slotsQuery.isPending,
    slotsQuery.isFetching,
    slotsQuery.data,
    user?.role,
  ]);

  const dateChoices = useMemo(() => {
    const days: string[] = [];
    for (let i = 0; i < 14; i++) {
      days.push(addDaysToDateStr(today, i));
    }
    if (!days.includes(selectedDate)) {
      days.push(selectedDate);
      days.sort();
    }
    return days;
  }, [today, selectedDate]);

  const selectedSlot = useMemo(
    () => slotsQuery.data?.slots.find((s) => s.id === selectedSlotId) ?? null,
    [slotsQuery.data?.slots, selectedSlotId],
  );

  const doctorFee = slotsQuery.data?.doctor.consultationFeeInr ?? 500;

  const bookingMutation = useMutation({
    mutationFn: async () => {
      if (!selectedSlotId) throw new Error('Select a time slot first');
      if (isReschedule && rescheduleAppointmentId) {
        return apiFetch<BookedAppointmentResult>(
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

      if (paymentMethod !== 'PAY_AT_CLINIC') {
        setAuthorizingGateway(true);
        await new Promise((resolve) => setTimeout(resolve, 650));
      }

      return apiFetch<BookedAppointmentResult>('/appointments', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({
          slotId: selectedSlotId,
          reason: reason.trim(),
          paymentMethod,
        }),
      });
    },
    onSuccess: async () => {
      setAuthorizingGateway(false);
      await queryClient.invalidateQueries({ queryKey: ['my-appointments'] });
      await queryClient.invalidateQueries({ queryKey: ['doctor-slots', doctorId] });
      navigate('/patient');
    },
    onError: async (err) => {
      setAuthorizingGateway(false);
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

  const handlePayAndConfirm = () => {
    setPaymentFormError(null);
    if (!isReschedule) {
      if (paymentMethod === 'UPI' && !/^[a-zA-Z0-9._-]+@[a-zA-Z0-9]+$/.test(upiId.trim())) {
        setPaymentFormError('Enter a valid UPI ID (e.g., name@okaxis or 98xxxxxx@ybl).');
        return;
      }
      if (paymentMethod === 'CARD') {
        const digits = cardNumber.replace(/\s+/g, '');
        if (digits.length < 12 || !/^\d{2}\/\d{2}$/.test(cardExpiry.trim()) || cardCvv.trim().length < 3) {
          setPaymentFormError('Enter valid test card number (12-16 digits), MM/YY expiry, and 3-digit CVV.');
          return;
        }
      }
    }
    bookingMutation.mutate();
  };

  const handleSlotSelect = (slotId: number) => {
    setSlotTakenError(null);
    setRestoredNotice(null);
    setPaymentFormError(null);
    setSelectedSlotId(slotId);
    setIdempotencyKey(crypto.randomUUID());
  };

  const handleSlotKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
    slotList: SlotItem[],
  ) => {
    if (slotList.length === 0) return;
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % slotList.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + slotList.length) % slotList.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = slotList.length - 1;
    }
    if (nextIndex !== null) {
      event.preventDefault();
      const targetSlot = slotList[nextIndex];
      if (targetSlot) {
        handleSlotSelect(targetSlot.id);
        slotButtonRefs.current[nextIndex]?.focus();
      }
    }
  };

  const handleDateChange = (dateStr: string) => {
    setSelectedDate(dateStr);
    setSelectedSlotId(null);
    setSlotTakenError(null);
    setRestoredNotice(null);
    setPaymentFormError(null);
    setIdempotencyKey(crypto.randomUUID());
  };

  if (slotsQuery.isLoading) {
    return (
      <div className="surface-3d rounded-2xl p-8 text-center text-sm text-[#52606D]">
        Loading doctor availability...
      </div>
    );
  }

  if (slotsQuery.isError || !slotsQuery.data) {
    return (
      <div className="bg-white border border-[#FECACA] rounded-2xl p-6 text-sm text-[#991B1B]">
        Unable to load doctor schedule.{' '}
        <Link to="/" className="underline font-medium">
          Return to directory
        </Link>
      </div>
    );
  }

  const { doctor, slots } = slotsQuery.data;
  const isSubmitting = authorizingGateway || bookingMutation.isPending;

  return (
    <div className="space-y-5 pb-28 sm:pb-6">
      <div>
        <Link
          to={isReschedule ? '/patient' : '/'}
          className="inline-flex items-center gap-1.5 text-sm text-[#4F585E] hover:text-[#30363C]"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>{isReschedule ? 'Back to my appointments' : 'Back to doctor directory'}</span>
        </Link>
        <h1 className="mt-2 text-xl font-semibold text-[#30363C]">
          {isReschedule ? 'Reschedule Appointment' : 'Book Appointment & Checkout'}
        </h1>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {/* Asklepios v3 Inspired Doctor Card Sidebar */}
        <Tilt3DCard className="surface-3d-elevated rounded-2xl p-5">
          <aside className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="relative shrink-0">
                  <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#EEF9F8] to-[#D6F1EE] text-[#10847E] border border-[#A4D8D6] flex items-center justify-center font-semibold text-sm">
                    {getInitials(doctor.fullName)}
                  </div>
                  <span
                    className={`absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full ring-2 ring-white ${
                      doctor.isBookable ? 'bg-[#10B981]' : 'bg-[#CBD5E1]'
                    }`}
                  />
                </div>
                <div>
                  <span className="inline-block text-[11px] px-2 py-0.5 rounded-full bg-[#EEF9F8] text-[#10847E] border border-[#A4D8D6] font-medium">
                    {doctor.specialty.name}
                  </span>
                  <h2 className="mt-1 text-base font-semibold text-[#30363C]">{doctor.fullName}</h2>
                  {doctor.qualification && (
                    <p className="text-xs text-[#4F585E] mt-0.5">{doctor.qualification}</p>
                  )}
                </div>
              </div>
            </div>

            {doctor.bio && <p className="text-xs text-[#4F585E] leading-relaxed">{doctor.bio}</p>}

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

            <div className="pt-3 border-t border-[#E2E8F0] space-y-2 text-xs text-[#4F585E]">
              {doctor.consultationRoom && (
                <div className="flex items-center gap-2">
                  <MapPin className="w-4 h-4 text-[#10847E]" />
                  <span>In-person · {doctor.consultationRoom}</span>
                </div>
              )}
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#10847E]" />
                <span>30-minute consultation (Asia/Kolkata)</span>
              </div>
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#E2E8F0]">
                <span className="inline-flex items-center gap-1.5 font-medium text-[#30363C]">
                  <IndianRupee className="w-4 h-4 text-[#10847E]" />
                  Consultation Fee
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-[#FFF4ED] text-[#C2410C] border border-[#FED7AA] font-semibold">
                  {formatInr(doctorFee)} / visit
                </span>
              </div>
            </div>
          </aside>
        </Tilt3DCard>

        {/* Slot Selection & Payment Gateway */}
        <section className="lg:col-span-2 surface-3d rounded-2xl p-5 space-y-5">
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <label htmlFor="date-picker" className="text-sm font-medium text-[#30363C]">
                1. Choose a date
              </label>
              <input
                id="date-picker"
                type="date"
                min={today}
                max={addDaysToDateStr(today, 29)}
                value={selectedDate}
                onChange={(e) => handleDateChange(e.target.value)}
                className="px-2.5 py-1 text-xs border border-[#CBD5E1] rounded-lg bg-white"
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
                    className={`shrink-0 px-3 py-2 rounded-xl text-xs font-medium cursor-pointer ${
                      active ? 'btn-3d-primary' : 'btn-3d-secondary'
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
              <h3 id="slot-picker-heading" className="text-sm font-medium text-[#30363C]">
                2. Select an available 30-minute slot
              </h3>
              {slotsQuery.isFetching && !slotsQuery.isPending && (
                <span className="text-xs text-[#4F585E]">Refreshing availability...</span>
              )}
            </div>

            {restoredNotice && (
              <div
                role="status"
                className="mb-3 p-3 rounded-xl bg-[#EEF9F8] border border-[#A4D8D6] text-xs sm:text-sm text-[#0E746F] flex items-center gap-2"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{restoredNotice}</span>
              </div>
            )}

            {slotTakenError && (
              <div
                role="alert"
                className="mb-3 p-3 rounded-xl bg-[#FFFBEB] border border-[#FDE68A] text-sm text-[#92400E]"
              >
                {slotTakenError}
              </div>
            )}

            {slotsQuery.isPending ? (
              <div className="p-6 rounded-xl bg-[#F4F7FB] border border-[#DCE3EB] text-center text-sm text-[#4F585E]">
                Loading available times for {formatClinicDate(selectedDate)}...
              </div>
            ) : !doctor.isBookable ? (
              <p className="text-sm text-[#4F585E] py-4">
                This doctor is currently not accepting new online bookings.
              </p>
            ) : slots.length === 0 ? (
              <div className="p-6 rounded-xl bg-[#F4F7FB] border border-[#DCE3EB] text-center text-sm text-[#4F585E]">
                No available slots on {formatClinicDate(selectedDate)}. Please pick another date.
              </div>
            ) : (
              <div
                role="radiogroup"
                aria-labelledby="slot-picker-heading"
                className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2"
              >
                {slots.map((slot, index) => {
                  const selected = slot.id === selectedSlotId;
                  return (
                    <button
                      key={slot.id}
                      ref={(el) => {
                        slotButtonRefs.current[index] = el;
                      }}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      tabIndex={selected || (selectedSlotId === null && index === 0) ? 0 : -1}
                      onClick={() => handleSlotSelect(slot.id)}
                      onKeyDown={(e) => handleSlotKeyDown(e, index, slots)}
                      className={`px-3 py-2 rounded-xl text-sm font-medium cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#10847E] ${
                        selected
                          ? 'btn-3d-primary'
                          : 'btn-3d-secondary hover:border-[#10847E]'
                      }`}
                    >
                      {slot.localStartTime} – {slot.localEndTime}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {selectedSlot &&
            (() => {
              const pendingContext: PendingBookingContext = {
                doctorId: doctor.id,
                doctorName: doctor.fullName,
                specialtyName: doctor.specialty.name,
                consultationRoom: doctor.consultationRoom,
                feeInr: doctorFee,
                selectedDate: selectedSlot.localDate,
                slotId: selectedSlot.id,
                slotLabel: `${selectedSlot.localStartTime} – ${selectedSlot.localEndTime}`,
              };
              const returnPath = buildBookingReturnPath(pendingContext);

              if (user?.role !== 'PATIENT') {
                return (
                  <div className="pt-4 border-t border-[#E2E8F0] space-y-4">
                    <div className="rounded-2xl border border-[#A4D8D6] bg-[#EEF9F8]/70 p-4 sm:p-5 space-y-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <p className="text-xs font-semibold uppercase tracking-wide text-[#10847E]">
                            3. Review &amp; Sign In to Complete Booking
                          </p>
                          <h3 className="mt-1 text-base font-bold text-[#1E293B]">
                            {doctor.fullName} · {doctor.specialty.name}
                          </h3>
                          <p className="text-xs sm:text-sm text-[#4F585E] mt-0.5">
                            {formatClinicDate(selectedSlot.localDate)} ·{' '}
                            {selectedSlot.localStartTime} – {selectedSlot.localEndTime} IST ·{' '}
                            {doctor.consultationRoom}
                          </p>
                        </div>
                        <div className="text-right">
                          <div className="text-2xl font-extrabold text-[#1E293B]">
                            {formatInr(doctorFee)}
                          </div>
                          <div className="text-[11px] font-semibold text-[#007F56]">
                            ₹0 CONVENIENCE FEE
                          </div>
                        </div>
                      </div>

                      {!user ? (
                        <>
                          <p className="text-xs text-[#4F585E] leading-relaxed">
                            Sign in or create a patient account to enter your optional visit reason
                            and complete checkout. Your selected doctor, date, and slot will stay
                            preserved.
                          </p>
                          <div className="flex flex-wrap items-center gap-3">
                            <Link
                              to="/login"
                              state={{ from: returnPath, bookingContext: pendingContext }}
                              onClick={() => savePendingBooking(pendingContext)}
                              className="inline-flex items-center justify-center px-5 py-2.5 text-sm font-semibold rounded-xl text-white bg-gradient-to-b from-[#333B44] via-[#262C33] to-[#171B20] hover:from-[#262C33] hover:to-[#0F1216] shadow-sm"
                            >
                              Sign in to book
                            </Link>
                            <Link
                              to="/register"
                              state={{ from: returnPath, bookingContext: pendingContext }}
                              onClick={() => savePendingBooking(pendingContext)}
                              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-sm font-semibold rounded-xl bg-white text-[#10847E] border border-[#A4D8D6] hover:bg-[#F8FAFC]"
                            >
                              <UserPlus className="w-4 h-4" />
                              <span>Create patient account</span>
                            </Link>
                          </div>
                        </>
                      ) : (
                        <p className="text-xs text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded-xl p-3">
                          You are currently signed in with a {user.role.toLowerCase()} account.
                          Sign in with a patient account to complete this booking.
                        </p>
                      )}
                    </div>
                  </div>
                );
              }

              return (
                <div className="pt-4 border-t border-[#E2E8F0] space-y-5">
                  <div>
                    <label htmlFor="visit-reason" className="block text-sm font-medium text-[#30363C]">
                      3. Reason for visit (optional)
                    </label>
                    <input
                      id="visit-reason"
                      type="text"
                      maxLength={500}
                      aria-describedby="visit-reason-privacy"
                      value={reason}
                      onChange={(e) => {
                        setReason(e.target.value);
                        setIdempotencyKey(crypto.randomUUID());
                      }}
                      placeholder="e.g., Follow-up consultation, fever, routine checkup"
                      className="mt-1 w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-xl"
                    />
                    <p id="visit-reason-privacy" className="mt-1.5 text-xs text-[#4F585E]">
                      Visible only to your consulting doctor and authorized clinic staff to prepare
                      for your visit.
                    </p>
                  </div>

              {/* Step 4: Payment Gateway Card (Clean Reference Layout) */}
              <div className="space-y-2.5">
                <div>
                  <p className="text-xs font-semibold text-[#10847E]">
                    {isReschedule ? '4. Reschedule Summary' : '4. MediBook Checkout'}
                  </p>
                  <h3 className="text-base sm:text-lg font-bold text-[#1E293B]">
                    {isReschedule
                      ? 'Confirm your new consultation time'
                      : 'Confirm your slot in one step'}
                  </h3>
                </div>

                <div className="rounded-[22px] bg-gradient-to-r from-[#0C6E69] via-[#10847E] to-[#0D9488] p-[2px] shadow-[0_10px_28px_rgba(16,132,126,0.14)]">
                  <div className="px-4 py-2 flex items-center justify-center gap-1.5 text-[11px] font-bold tracking-wider uppercase text-white">
                    <ShieldCheck className="w-3.5 h-3.5 text-white/90" />
                    <span>
                      {isReschedule
                        ? 'FREE RESCHEDULE · NO EXTRA FEE'
                        : 'INSTANT CONFIRMATION · ZERO GATEWAY FEE'}
                    </span>
                  </div>

                  <div className="rounded-[20px] bg-white px-4 sm:px-5 py-4 space-y-4">
                    {/* Consultation Headline & Compact Preview */}
                    <div className="flex items-start justify-between gap-4 pb-4 border-b border-[#E2E8F0]">
                      <div>
                        <h4 className="text-base sm:text-lg font-bold text-[#1E293B]">
                          {isReschedule ? 'Rescheduled Consultation' : 'In-person Consultation'}
                        </h4>
                        <p className="text-xs sm:text-sm text-[#4F585E] mt-0.5">
                          30 min clinic session · {formatClinicDate(selectedSlot.localDate)} ·{' '}
                          {selectedSlot.localStartTime} – {selectedSlot.localEndTime} IST
                        </p>
                      </div>
                      <div className="w-16 h-14 rounded-xl bg-gradient-to-br from-[#EEF9F8] to-[#D6F1EE] border border-[#A4D8D6] flex flex-col items-center justify-center shrink-0">
                        <span className="text-xs font-bold text-[#10847E]">
                          {getInitials(doctor.fullName)}
                        </span>
                        <span className="text-[10px] font-medium text-[#4F585E]">
                          {doctor.consultationRoom}
                        </span>
                      </div>
                    </div>

                    {/* Payment Method Selector + Conditional Inputs */}
                    {!isReschedule && (
                      <div className="space-y-3 pb-4 border-b border-[#E2E8F0]">
                        <div
                          className="grid grid-cols-2 sm:grid-cols-4 gap-2"
                          role="radiogroup"
                          aria-label="Payment method"
                        >
                          {(
                            [
                              { id: 'UPI', label: 'UPI', sub: 'GPay / PhonePe', icon: Smartphone },
                              { id: 'CARD', label: 'Card', sub: 'Debit / Credit', icon: CreditCard },
                              { id: 'NETBANKING', label: 'NetBanking', sub: 'Indian Banks', icon: Building2 },
                              { id: 'PAY_AT_CLINIC', label: 'Pay at Clinic', sub: 'Reception Desk', icon: Wallet },
                            ] as const
                          ).map((m) => {
                            const Icon = m.icon;
                            const active = paymentMethod === m.id;
                            return (
                              <button
                                key={m.id}
                                type="button"
                                role="radio"
                                aria-checked={active}
                                onClick={() => {
                                  setPaymentMethod(m.id);
                                  setPaymentFormError(null);
                                  setIdempotencyKey(crypto.randomUUID());
                                }}
                                className={`p-2.5 rounded-xl border text-left cursor-pointer transition-colors ${
                                  active
                                    ? 'bg-[#EEF9F8]/60 border-[#10847E] ring-1 ring-[#10847E]/30'
                                    : 'bg-[#F8FAFC] border-[#DCE3EB] hover:border-[#A4D8D6]'
                                }`}
                              >
                                <div className="flex items-center gap-1.5">
                                  <Icon
                                    className={`w-4 h-4 ${
                                      active ? 'text-[#10847E]' : 'text-[#4F585E]'
                                    }`}
                                  />
                                  <span className="text-xs font-semibold text-[#1E293B]">{m.label}</span>
                                </div>
                                <div className="text-[11px] text-[#4F585E] mt-0.5">{m.sub}</div>
                              </button>
                            );
                          })}
                        </div>

                        {paymentMethod === 'UPI' && (
                          <div className="bg-[#F8FAFC] rounded-xl border border-[#DCE3EB] p-3 space-y-2.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {['@okaxis', '@ybl', '@okicici', '@paytm'].map((suffix) => (
                                <button
                                  key={suffix}
                                  type="button"
                                  onClick={() =>
                                    setUpiId((prev) => `${(prev.split('@')[0] || 'patient')}${suffix}`)
                                  }
                                  className="px-2 py-0.5 text-[11px] rounded-full bg-[#EEF9F8] text-[#10847E] border border-[#A4D8D6] cursor-pointer"
                                >
                                  {suffix}
                                </button>
                              ))}
                            </div>
                            <div>
                              <label htmlFor="upi-id" className="block text-xs font-medium text-[#30363C]">
                                UPI ID / VPA
                              </label>
                              <input
                                id="upi-id"
                                type="text"
                                value={upiId}
                                onChange={(e) => setUpiId(e.target.value)}
                                placeholder="yourname@okaxis"
                                className="mt-1 w-full px-3 py-1.5 text-sm bg-white border border-[#CBD5E1] rounded-lg"
                              />
                            </div>
                          </div>
                        )}

                        {paymentMethod === 'CARD' && (
                          <div className="bg-[#F8FAFC] rounded-xl border border-[#DCE3EB] p-3 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <div className="sm:col-span-3">
                              <label htmlFor="card-name" className="block text-xs font-medium text-[#30363C]">
                                Cardholder Name
                              </label>
                              <input
                                id="card-name"
                                type="text"
                                value={cardLast4Name}
                                onChange={(e) => setCardLast4Name(e.target.value)}
                                placeholder={user?.fullName || 'Name on card'}
                                className="mt-1 w-full px-3 py-1.5 text-sm bg-white border border-[#CBD5E1] rounded-lg"
                              />
                            </div>
                            <div className="sm:col-span-2">
                              <label htmlFor="card-number" className="block text-xs font-medium text-[#30363C]">
                                Test Card Number
                              </label>
                              <input
                                id="card-number"
                                type="text"
                                inputMode="numeric"
                                maxLength={19}
                                value={cardNumber}
                                onChange={(e) => setCardNumber(e.target.value)}
                                placeholder="4242 4242 4242 4242"
                                className="mt-1 w-full px-3 py-1.5 text-sm bg-white border border-[#CBD5E1] rounded-lg"
                              />
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <div>
                                <label htmlFor="card-exp" className="block text-xs font-medium text-[#30363C]">
                                  Expiry
                                </label>
                                <input
                                  id="card-exp"
                                  type="text"
                                  maxLength={5}
                                  value={cardExpiry}
                                  onChange={(e) => setCardExpiry(e.target.value)}
                                  placeholder="12/29"
                                  className="mt-1 w-full px-2.5 py-1.5 text-sm bg-white border border-[#CBD5E1] rounded-lg"
                                />
                              </div>
                              <div>
                                <label htmlFor="card-cvv" className="block text-xs font-medium text-[#30363C]">
                                  CVV
                                </label>
                                <input
                                  id="card-cvv"
                                  type="password"
                                  maxLength={4}
                                  value={cardCvv}
                                  onChange={(e) => setCardCvv(e.target.value)}
                                  placeholder="123"
                                  className="mt-1 w-full px-2.5 py-1.5 text-sm bg-white border border-[#CBD5E1] rounded-lg"
                                />
                              </div>
                            </div>
                          </div>
                        )}

                        {paymentMethod === 'NETBANKING' && (
                          <div className="bg-[#F8FAFC] rounded-xl border border-[#DCE3EB] p-3">
                            <label htmlFor="netbank-select" className="block text-xs font-medium text-[#30363C]">
                              Select Bank
                            </label>
                            <select
                              id="netbank-select"
                              value={bankName}
                              onChange={(e) => setBankName(e.target.value)}
                              className="mt-1 w-full px-3 py-1.5 text-sm border border-[#CBD5E1] rounded-lg bg-white"
                            >
                              <option value="HDFC Bank">HDFC Bank</option>
                              <option value="ICICI Bank">ICICI Bank</option>
                              <option value="State Bank of India">State Bank of India (SBI)</option>
                              <option value="Axis Bank">Axis Bank</option>
                              <option value="Kotak Mahindra Bank">Kotak Mahindra Bank</option>
                            </select>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Price + Glossy Dark CTA Row */}
                    <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#E2E8F0]">
                      <div>
                        <div className="flex items-baseline gap-2">
                          <span className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#1E293B]">
                            {isReschedule ? '₹0' : formatInr(doctorFee)}
                          </span>
                          <span className="text-xs font-semibold text-[#007F56]">
                            {isReschedule ? '₹500 PAID' : '₹0 CONVENIENCE FEE'}
                          </span>
                        </div>
                        <div className="text-[11px] font-bold tracking-wide uppercase text-[#10847E] mt-0.5">
                          {isReschedule
                            ? 'ORIGINAL FEE CARRIED FORWARD'
                            : paymentMethod === 'PAY_AT_CLINIC'
                              ? 'PAY AT CLINIC RECEPTION'
                              : `STANDARD CONSULTATION FEE · ${paymentMethod}`}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={handlePayAndConfirm}
                        className="px-6 py-3 rounded-xl text-sm font-semibold text-white bg-gradient-to-b from-[#333B44] via-[#262C33] to-[#171B20] hover:from-[#262C33] hover:to-[#0F1216] shadow-[0_6px_14px_rgba(23,27,32,0.22),inset_0_1px_0_rgba(255,255,255,0.2)] disabled:opacity-60 cursor-pointer shrink-0"
                      >
                        {authorizingGateway
                          ? 'Processing Payment...'
                          : bookingMutation.isPending
                            ? 'Confirming Booking...'
                            : isReschedule
                              ? 'Confirm Reschedule'
                              : paymentMethod === 'PAY_AT_CLINIC'
                                ? 'Book now'
                                : `Pay ${formatInr(doctorFee)} Now`}
                      </button>
                    </div>

                    {/* Sparkle Feature Line & Footnote */}
                    <div className="space-y-2">
                      <div className="flex items-start gap-2 text-xs sm:text-sm text-[#30363C]">
                        <Sparkles className="w-4 h-4 text-[#1E293B] shrink-0 mt-0.5" />
                        <span>
                          1-on-1 in-person consultation with{' '}
                          <strong className="font-semibold">{doctor.fullName}</strong> in{' '}
                          <strong className="font-semibold">{doctor.consultationRoom}</strong>
                        </span>
                      </div>
                      <p className="text-[11px] text-[#64748B]">
                        {isReschedule
                          ? '*No additional consultation charges apply for rescheduling'
                          : '*Instant digital receipt & priority clinic check-in included'}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {paymentFormError && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]"
                >
                  {paymentFormError}
                </div>
              )}

              {bookingMutation.isError &&
                !(bookingMutation.error instanceof ApiError && bookingMutation.error.code === 'SLOT_UNAVAILABLE') && (
                  <div
                    role="alert"
                    className="p-3 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]"
                  >
                    {bookingMutation.error instanceof ApiError
                      ? bookingMutation.error.message
                      : 'Booking failed. Please try again.'}
                  </div>
                )}
            </div>
              );
            })()}
        </section>
      </div>

      {/* Mobile sticky Pay Now bar */}
      {selectedSlot &&
        (() => {
          const pendingContext: PendingBookingContext = {
            doctorId: doctor.id,
            doctorName: doctor.fullName,
            specialtyName: doctor.specialty.name,
            consultationRoom: doctor.consultationRoom,
            feeInr: doctorFee,
            selectedDate: selectedSlot.localDate,
            slotId: selectedSlot.id,
            slotLabel: `${selectedSlot.localStartTime} – ${selectedSlot.localEndTime}`,
          };
          const returnPath = buildBookingReturnPath(pendingContext);

          return (
            <div className="sm:hidden fixed bottom-0 inset-x-0 bg-white border-t border-[#DCE3EB] p-3 flex items-center justify-between gap-3 z-30 shadow-[0_-4px_16px_rgba(23,33,43,0.08)]">
              <div className="text-xs">
                <div className="flex items-center gap-1 text-[#4F585E]">
                  <Calendar className="w-3.5 h-3.5 text-[#10847E]" />
                  <span>{formatClinicDate(selectedSlot.localDate)}</span>
                </div>
                <div className="font-semibold text-[#30363C]">
                  {selectedSlot.localStartTime} – {selectedSlot.localEndTime} IST ·{' '}
                  {isReschedule ? 'Covered' : formatInr(doctorFee)}
                </div>
              </div>
              {user?.role === 'PATIENT' ? (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handlePayAndConfirm}
                  className="px-4 py-2 text-sm font-semibold disabled:opacity-60 rounded-xl cursor-pointer text-white bg-gradient-to-b from-[#333B44] via-[#262C33] to-[#171B20]"
                >
                  {authorizingGateway
                    ? 'Paying...'
                    : bookingMutation.isPending
                      ? 'Confirming...'
                      : isReschedule
                        ? 'Reschedule'
                        : paymentMethod === 'PAY_AT_CLINIC'
                          ? 'Book now'
                          : `Pay ${formatInr(doctorFee)} Now`}
                </button>
              ) : (
                <Link
                  to="/login"
                  state={{ from: returnPath, bookingContext: pendingContext }}
                  onClick={() => savePendingBooking(pendingContext)}
                  className="px-4 py-2 text-sm font-semibold btn-3d-primary rounded-xl"
                >
                  {user ? 'Switch to patient' : 'Sign in to book'}
                </Link>
              )}
            </div>
          );
        })()}
    </div>
  );
}
