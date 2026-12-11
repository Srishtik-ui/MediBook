import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpRight,
  Calendar,
  CalendarCheck2,
  CheckCircle2,
  Clock,
  History,
  MapPin,
  Phone,
  Plus,
  Search,
  Sparkles,
  Stethoscope,
} from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { Clinic3DRoomCard } from '../components/Clinic3DRoomCard';
import { StatusBadge } from '../components/StatusBadge';
import { Tilt3DCard } from '../components/Tilt3DCard';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiFetch } from '../lib/api';
import { formatClinicDate, formatInr } from '../lib/time';

interface Appointment {
  id: number;
  doctorId: number;
  doctorName: string;
  specialtyName: string;
  consultationRoom: string;
  consultationFeeInr?: number;
  paymentStatus?: 'PAID' | 'PAY_AT_CLINIC' | 'REFUNDED';
  paymentMethod?: string;
  paymentReference?: string | null;
  startsAtUtc: string;
  endsAtUtc: string;
  localDate: string;
  localStartTime: string;
  localEndTime: string;
  status: string;
  reason: string;
  cancellationReason: string | null;
  rescheduledToAppointmentId: number | null;
  rescheduledFromAppointmentId: number | null;
}

interface Specialty {
  id: number;
  name: string;
  slug: string;
}

function getInitials(name: string): string {
  const cleaned = name.replace(/^Dr\.?\s+/i, '').trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'MD';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}

const HISTORY_STATUS_TABS = [
  { key: '', label: 'All' },
  { key: 'COMPLETED', label: 'Completed' },
  { key: 'CANCELLED', label: 'Cancelled' },
  { key: 'RESCHEDULED', label: 'Rescheduled' },
  { key: 'NO_SHOW', label: 'No-show' },
  { key: 'CONFIRMED', label: 'Past Confirmed' },
] as const;

export function PatientDashboardPage() {
  const { user } = useAuth();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [banner, setBanner] = useState<string | null>(
    (location.state as { banner?: string } | null)?.banner ?? null,
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [historySearch, setHistorySearch] = useState('');
  const [historyStatusFilter, setHistoryStatusFilter] = useState('');

  const apptsQuery = useQuery({
    queryKey: ['my-appointments'],
    queryFn: () => apiFetch<{ appointments: Appointment[] }>('/appointments/mine'),
  });

  const specialtiesQuery = useQuery({
    queryKey: ['specialties'],
    queryFn: () => apiFetch<{ specialties: Specialty[] }>('/doctors/specialties'),
  });

  const cancelMutation = useMutation({
    mutationFn: (appointmentId: number) =>
      apiFetch<{ appointment: Appointment }>(`/appointments/${appointmentId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Cancelled by patient' }),
      }),
    onSuccess: async () => {
      setBanner('Appointment cancelled.');
      setActionError(null);
      await queryClient.invalidateQueries({ queryKey: ['my-appointments'] });
    },
    onError: (err) => {
      setActionError(err instanceof ApiError ? err.message : 'Unable to cancel appointment');
    },
  });

  const { allCount, nextAppointment, upcoming, history, completedCount } = useMemo(() => {
    const all = apptsQuery.data?.appointments ?? [];
    const nowMs = Date.now();

    const activeUpcoming = all
      .filter((a) => a.status === 'CONFIRMED' && new Date(a.endsAtUtc).getTime() >= nowMs)
      .sort((a, b) => new Date(a.startsAtUtc).getTime() - new Date(b.startsAtUtc).getTime());

    const pastOrClosed = all.filter(
      (a) => a.status !== 'CONFIRMED' || new Date(a.endsAtUtc).getTime() < nowMs,
    );

    const completed = all.filter((a) => a.status === 'COMPLETED').length;

    return {
      allCount: all.length,
      nextAppointment: activeUpcoming[0] ?? null,
      upcoming: activeUpcoming.slice(1),
      history: pastOrClosed,
      completedCount: completed,
    };
  }, [apptsQuery.data?.appointments]);

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase().replace(/^#/, '');
    return history.filter((a) => {
      if (historyStatusFilter && a.status !== historyStatusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        String(a.id).includes(q) ||
        a.doctorName.toLowerCase().includes(q) ||
        a.specialtyName.toLowerCase().includes(q) ||
        a.reason.toLowerCase().includes(q)
      );
    });
  }, [history, historySearch, historyStatusFilter]);

  const upcomingCount = (nextAppointment ? 1 : 0) + upcoming.length;
  const specialties = specialtiesQuery.data?.specialties ?? [];

  return (
    <div className="space-y-6">
      {/* PharmEasy-inspired Welcome Hero & Patient Pass Header */}
      <section className="rounded-2xl bg-gradient-to-br from-[#10847E] via-[#0E746F] to-[#0A5955] text-white p-5 sm:p-6 shadow-[0_14px_32px_-12px_rgba(16,132,126,0.45)] border border-[#095551]">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#A4D8D6]/20 border border-[#A4D8D6]/35 text-xs font-medium text-[#E8F8F7] backdrop-blur-sm">
              <Sparkles className="w-3.5 h-3.5 text-[#A4D8D6]" />
              <span>Patient Care Portal · Asia/Kolkata (IST)</span>
            </div>
            <h1 className="text-2xl font-semibold tracking-tight">
              {user ? `Welcome back, ${user.fullName}` : 'My Appointments'}
            </h1>
            <p className="text-sm text-[#E2F4F3] max-w-xl">
              Manage your upcoming in-person visits, track consultation rooms, and search your
              previous booking history by Booking #ID.
            </p>

            {user && (
              <div className="pt-1 flex flex-wrap items-center gap-2 text-xs">
                <span className="px-2.5 py-1 rounded-full bg-white text-[#10847E] font-semibold">
                  Patient ID #{user.id}
                </span>
                {user.phone && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#A4D8D6]/20 text-white border border-[#A4D8D6]/35">
                    <Phone className="w-3 h-3" />
                    {user.phone}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <Link
              to="/"
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-sm font-semibold rounded-xl bg-[#F47748] text-white hover:bg-[#E26536] border border-[#D4592B] shadow-[0_4px_0_#B74820]"
            >
              <Plus className="w-4 h-4" />
              <span>Book Appointment</span>
            </Link>
          </div>
        </div>
      </section>

      {/* Bento KPI Summary Strip */}
      <section aria-label="Appointment summary" className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="surface-3d rounded-2xl p-4 flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-[#EEF9F8] text-[#10847E] border border-[#A4D8D6]/60 flex items-center justify-center shrink-0">
            <Calendar className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs font-medium text-[#4F585E]">Total Bookings</div>
            <div className="text-xl font-semibold text-[#30363C]">{allCount}</div>
          </div>
        </div>

        <div className="surface-3d rounded-2xl p-4 flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-[#E7F6F5] text-[#0E746F] border border-[#A4D8D6]/60 flex items-center justify-center shrink-0">
            <CalendarCheck2 className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs font-medium text-[#4F585E]">Upcoming Visits</div>
            <div className="text-xl font-semibold text-[#30363C]">{upcomingCount}</div>
          </div>
        </div>

        <div className="surface-3d rounded-2xl p-4 flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-[#ECFDF5] text-[#007F56] border border-[#A7F3D0] flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs font-medium text-[#4F585E]">Completed</div>
            <div className="text-xl font-semibold text-[#30363C]">{completedCount}</div>
          </div>
        </div>

        <div className="surface-3d rounded-2xl p-4 flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-[#FFF4ED] text-[#F47748] border border-[#FED7AA] flex items-center justify-center shrink-0">
            <Clock className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-medium text-[#4F585E]">Next Visit</div>
            <div className="text-sm font-semibold text-[#30363C] truncate">
              {nextAppointment
                ? `${formatClinicDate(nextAppointment.localDate)} · ${nextAppointment.localStartTime}`
                : 'No upcoming visit'}
            </div>
          </div>
        </div>
      </section>

      {banner && (
        <div className="p-3.5 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] text-sm text-[#065F46] flex items-center justify-between">
          <span>{banner}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-xs font-medium underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]"
        >
          {actionError}
        </div>
      )}

      {apptsQuery.isLoading ? (
        <div className="surface-3d rounded-2xl p-10 text-center text-sm text-[#52606D]">
          Loading your appointments...
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          {/* Primary Left Workspace (2 columns on desktop) */}
          <div className="lg:col-span-2 space-y-6">
            {/* Next Appointment Spotlight */}
            <section aria-labelledby="next-appt-heading">
              <div className="flex items-center justify-between mb-2.5">
                <h2 id="next-appt-heading" className="text-sm font-semibold text-[#17212B]">
                  Next Appointment
                </h2>
                {nextAppointment && (
                  <span className="text-xs font-medium text-[#10847E]">
                    Booking #{nextAppointment.id}
                  </span>
                )}
              </div>

              {nextAppointment ? (
                <Tilt3DCard className="surface-3d-elevated rounded-2xl p-5">
                  <div className="grid grid-cols-1 md:grid-cols-5 gap-5 items-center">
                    <div className="md:col-span-3 space-y-3">
                      <div className="flex items-start gap-3">
                        <div className="w-11 h-11 rounded-xl bg-[#EEF9F8] text-[#10847E] border border-[#A4D8D6] flex items-center justify-center font-semibold text-sm shrink-0">
                          {getInitials(nextAppointment.doctorName)}
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-base font-semibold text-[#30363C]">
                              {nextAppointment.doctorName}
                            </span>
                            <StatusBadge status={nextAppointment.status} />
                          </div>
                          <p className="text-sm text-[#4F585E]">{nextAppointment.specialtyName}</p>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-xs text-[#4F585E]">
                        <div className="flex items-center gap-1.5 bg-[#F4F7FB] border border-[#DCE3EB] rounded-lg px-2.5 py-2">
                          <Calendar className="w-3.5 h-3.5 text-[#10847E] shrink-0" />
                          <span className="font-medium text-[#30363C]">
                            {formatClinicDate(nextAppointment.localDate)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 bg-[#F4F7FB] border border-[#DCE3EB] rounded-lg px-2.5 py-2">
                          <Clock className="w-3.5 h-3.5 text-[#10847E] shrink-0" />
                          <span className="font-medium text-[#30363C]">
                            {nextAppointment.localStartTime} – {nextAppointment.localEndTime} IST
                          </span>
                        </div>
                      </div>

                      {nextAppointment.consultationRoom && (
                        <div className="flex flex-wrap items-center gap-2 text-xs text-[#4F585E]">
                          <span className="inline-flex items-center gap-1.5">
                            <MapPin className="w-3.5 h-3.5 text-[#10847E]" />
                            <span>Consultation Room: {nextAppointment.consultationRoom}</span>
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-[#ECFDF5] text-[#007F56] border border-[#A7F3D0] font-semibold">
                            {nextAppointment.paymentStatus === 'PAY_AT_CLINIC'
                              ? `Pay at Clinic · ${formatInr(nextAppointment.consultationFeeInr ?? 500)}`
                              : `Paid ${formatInr(nextAppointment.consultationFeeInr ?? 500)} · ${nextAppointment.paymentMethod ?? 'UPI'}`}
                          </span>
                          {nextAppointment.paymentReference && (
                            <span className="text-[11px] text-[#4F585E]">
                              Ref: {nextAppointment.paymentReference}
                            </span>
                          )}
                        </div>
                      )}

                      {nextAppointment.reason && (
                        <p className="text-xs text-[#52606D] bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg px-3 py-2">
                          <span className="font-medium text-[#17212B]">Visit reason:</span>{' '}
                          {nextAppointment.reason}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <Link
                          to={`/doctors/${nextAppointment.doctorId}/book?reschedule=${nextAppointment.id}`}
                          className="px-3.5 py-1.5 text-xs sm:text-sm font-medium rounded-lg btn-3d-secondary"
                        >
                          Reschedule
                        </Link>
                        <button
                          type="button"
                          disabled={cancelMutation.isPending}
                          onClick={() => cancelMutation.mutate(nextAppointment.id)}
                          className="px-3.5 py-1.5 text-xs sm:text-sm font-medium border border-[#FECACA] bg-white hover:bg-[#FEF2F2] text-[#991B1B] rounded-lg shadow-[0_2px_0_#FECACA] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>

                    <div className="md:col-span-2">
                      <Clinic3DRoomCard
                        room={nextAppointment.consultationRoom}
                        doctorName={nextAppointment.doctorName}
                        specialty={nextAppointment.specialtyName}
                        slotLabel={`${nextAppointment.localStartTime} IST`}
                      />
                    </div>
                  </div>
                </Tilt3DCard>
              ) : (
                <div className="surface-3d rounded-2xl p-6 text-sm text-[#52606D] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <p className="font-medium text-[#17212B]">No upcoming appointments scheduled</p>
                    <p className="text-xs text-[#52606D] mt-0.5">
                      Choose a specialist from the directory to reserve a 30-minute clinic slot.
                    </p>
                  </div>
                  <Link
                    to="/"
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg btn-3d-primary shrink-0"
                  >
                    <span>Find a doctor</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
              )}
            </section>

            {/* Other Upcoming Appointments */}
            {upcoming.length > 0 && (
              <section aria-labelledby="upcoming-heading" className="space-y-2.5">
                <h2 id="upcoming-heading" className="text-sm font-semibold text-[#17212B]">
                  Upcoming Appointments ({upcoming.length})
                </h2>
                <div className="space-y-2.5">
                  {upcoming.map((a) => (
                    <div
                      key={a.id}
                      className="surface-3d-row rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="flex items-start gap-3">
                        <div className="w-9 h-9 rounded-lg bg-[#EEF9F8] text-[#10847E] flex items-center justify-center font-semibold text-xs shrink-0 mt-0.5">
                          {getInitials(a.doctorName)}
                        </div>
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-[#17212B]">
                              {a.doctorName}
                            </span>
                            <StatusBadge status={a.status} />
                            <span className="text-xs px-2 py-0.5 rounded-full bg-[#F1F5F9] text-[#52606D] border border-[#DCE3EB]">
                              Booking #{a.id}
                            </span>
                          </div>
                          <p className="text-xs text-[#52606D] mt-1">
                            {a.specialtyName}
                            {a.consultationRoom ? ` · ${a.consultationRoom}` : ''} ·{' '}
                            {formatClinicDate(a.localDate)} · {a.localStartTime} – {a.localEndTime}{' '}
                            IST ·{' '}
                            <span className="font-semibold text-[#10847E]">
                              {formatInr(a.consultationFeeInr ?? 500)}
                            </span>
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <Link
                          to={`/doctors/${a.doctorId}/book?reschedule=${a.id}`}
                          className="px-3 py-1.5 text-xs font-medium rounded-lg btn-3d-secondary"
                        >
                          Reschedule
                        </Link>
                        <button
                          type="button"
                          disabled={cancelMutation.isPending}
                          onClick={() => cancelMutation.mutate(a.id)}
                          className="px-3 py-1.5 text-xs font-medium border border-[#FECACA] text-[#991B1B] rounded-lg bg-white hover:bg-[#FEF2F2] shadow-[0_2px_0_#FECACA] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Previous Appointments / History */}
            <section aria-labelledby="history-heading" className="space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <History className="w-4 h-4 text-[#10847E]" />
                  <h2 id="history-heading" className="text-sm font-semibold text-[#30363C]">
                    Previous Appointments ({history.length})
                  </h2>
                </div>

                {history.length > 0 && (
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[#52606D] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      aria-label="Search previous appointments by Booking ID or doctor"
                      placeholder="Search #ID or doctor..."
                      value={historySearch}
                      onChange={(e) => setHistorySearch(e.target.value)}
                      className="pl-8 pr-3 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-lg w-56"
                    />
                  </div>
                )}
              </div>

              {history.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {HISTORY_STATUS_TABS.map((tab) => {
                    const active = historyStatusFilter === tab.key;
                    return (
                      <button
                        key={tab.key || 'ALL'}
                        type="button"
                        onClick={() => setHistoryStatusFilter(tab.key)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-full border cursor-pointer ${
                          active
                            ? 'bg-[#10847E] text-white border-[#10847E]'
                            : 'bg-white text-[#4F585E] border-[#DCE3EB] hover:text-[#30363C] hover:border-[#A4D8D6]'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
              )}

              {history.length === 0 ? (
                <div className="surface-3d rounded-2xl p-6 text-sm text-[#52606D]">
                  No past appointments yet. Any completed, cancelled, or rescheduled bookings will
                  appear here with their Booking #ID.
                </div>
              ) : filteredHistory.length === 0 ? (
                <div className="surface-3d rounded-2xl p-6 text-sm text-[#52606D]">
                  No previous appointments match your search or status filter.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredHistory.map((a) => (
                    <div
                      key={a.id}
                      className="surface-3d-row rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="flex items-start gap-3">
                        <div className="w-9 h-9 rounded-lg bg-[#F1F5F9] text-[#52606D] flex items-center justify-center font-semibold text-xs shrink-0 mt-0.5">
                          {getInitials(a.doctorName)}
                        </div>
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-[#17212B]">
                              {a.doctorName}
                            </span>
                            <StatusBadge status={a.status} />
                            <span className="text-xs px-2 py-0.5 rounded-full bg-[#F1F5F9] text-[#52606D] border border-[#DCE3EB]">
                              Booking #{a.id}
                            </span>
                          </div>
                          <p className="text-xs text-[#52606D]">
                            {a.specialtyName}
                            {a.consultationRoom ? ` · ${a.consultationRoom}` : ''} ·{' '}
                            {formatClinicDate(a.localDate)} · {a.localStartTime} – {a.localEndTime}{' '}
                            IST ·{' '}
                            <span className="font-semibold text-[#10847E]">
                              {formatInr(a.consultationFeeInr ?? 500)}
                            </span>
                            {a.paymentStatus && ` (${a.paymentStatus})`}
                            {a.paymentReference ? ` · Ref: ${a.paymentReference}` : ''}
                          </p>
                          {a.reason && (
                            <p className="text-xs text-[#52606D]">Reason: {a.reason}</p>
                          )}
                          {a.cancellationReason && (
                            <p className="text-xs text-[#991B1B]">Note: {a.cancellationReason}</p>
                          )}
                          {a.rescheduledToAppointmentId && (
                            <p className="text-xs text-[#10847E]">
                              Rescheduled to Booking #{a.rescheduledToAppointmentId}
                            </p>
                          )}
                          {a.rescheduledFromAppointmentId && (
                            <p className="text-xs text-[#52606D]">
                              Rescheduled from Booking #{a.rescheduledFromAppointmentId}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="shrink-0">
                        <Link
                          to={`/doctors/${a.doctorId}/book`}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg btn-3d-secondary"
                        >
                          <span>Book again</span>
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </Link>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Right Bento Rail */}
          <aside className="space-y-4">
            {/* Quick Care by Specialty */}
            <div className="surface-3d rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Stethoscope className="w-4 h-4 text-[#10847E]" />
                  <h2 className="text-sm font-semibold text-[#30363C]">Quick Book by Specialty</h2>
                </div>
                <Link to="/" className="text-xs font-medium text-[#10847E] hover:underline">
                  View all
                </Link>
              </div>
              <p className="text-xs text-[#4F585E]">
                Jump straight to open 30-minute consultation slots by department.
              </p>
              <div className="flex flex-wrap gap-2">
                {specialties.map((s) => (
                  <Link
                    key={s.id}
                    to={`/?specialty=${encodeURIComponent(s.slug)}`}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-xl bg-[#EEF9F8]/60 hover:bg-[#EEF9F8] text-[#30363C] hover:text-[#10847E] border border-[#DCE3EB] hover:border-[#A4D8D6]"
                  >
                    <span>{s.name}</span>
                    <ArrowUpRight className="w-3 h-3 opacity-70" />
                  </Link>
                ))}
              </div>
            </div>

            {/* Patient Account & Visit Info */}
            <div className="surface-3d rounded-2xl p-4 space-y-3">
              <h2 className="text-sm font-semibold text-[#17212B]">Clinic Visit Details</h2>
              <dl className="space-y-2 text-xs">
                {user && (
                  <>
                    <div className="flex items-center justify-between gap-2 py-1 border-b border-[#F1F5F9]">
                      <dt className="text-[#52606D]">Patient ID</dt>
                      <dd className="font-semibold text-[#17212B]">#{user.id}</dd>
                    </div>
                    <div className="flex items-center justify-between gap-2 py-1 border-b border-[#F1F5F9]">
                      <dt className="text-[#52606D]">Registered Phone</dt>
                      <dd className="font-medium text-[#17212B]">
                        {user.phone || 'Not provided'}
                      </dd>
                    </div>
                  </>
                )}
                <div className="flex items-center justify-between gap-2 py-1 border-b border-[#F1F5F9]">
                  <dt className="text-[#52606D]">Consultation Fee</dt>
                  <dd className="font-semibold text-[#10847E]">₹500 / consultation</dd>
                </div>
                <div className="flex items-center justify-between gap-2 py-1 border-b border-[#F1F5F9]">
                  <dt className="text-[#52606D]">Consultation Length</dt>
                  <dd className="font-medium text-[#17212B]">30 minutes (In-person)</dd>
                </div>
                <div className="flex items-center justify-between gap-2 py-1">
                  <dt className="text-[#52606D]">Clinic Timezone</dt>
                  <dd className="font-medium text-[#17212B]">Asia/Kolkata (IST)</dd>
                </div>
              </dl>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
