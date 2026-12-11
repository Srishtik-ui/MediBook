import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Calendar, Clock, MapPin, Phone, Search } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { Clinic3DRoomCard } from '../components/Clinic3DRoomCard';
import { StatusBadge } from '../components/StatusBadge';
import { Tilt3DCard } from '../components/Tilt3DCard';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiFetch } from '../lib/api';
import { formatClinicDate } from '../lib/time';

interface Appointment {
  id: number;
  doctorId: number;
  doctorName: string;
  specialtyName: string;
  consultationRoom: string;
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

  const { nextAppointment, upcoming, history } = useMemo(() => {
    const all = apptsQuery.data?.appointments ?? [];
    const nowMs = Date.now();

    const activeUpcoming = all
      .filter((a) => a.status === 'CONFIRMED' && new Date(a.endsAtUtc).getTime() >= nowMs)
      .sort((a, b) => new Date(a.startsAtUtc).getTime() - new Date(b.startsAtUtc).getTime());

    const pastOrClosed = all.filter(
      (a) => a.status !== 'CONFIRMED' || new Date(a.endsAtUtc).getTime() < nowMs,
    );

    return {
      nextAppointment: activeUpcoming[0] ?? null,
      upcoming: activeUpcoming.slice(1),
      history: pastOrClosed,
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

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[#17212B]">My Appointments</h1>
          <p className="mt-0.5 text-sm text-[#52606D]">
            Manage upcoming clinic visits and view your previous appointment history.
          </p>
          {user && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[#52606D]">
              <span className="px-2 py-0.5 rounded bg-[#E6F4F2] text-[#0F766E] border border-[#0F766E]/20 font-medium">
                Patient ID #{user.id}
              </span>
              {user.phone && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#F1F5F9] text-[#17212B] border border-[#DCE3EB]">
                  <Phone className="w-3 h-3 text-[#0F766E]" />
                  {user.phone}
                </span>
              )}
              <span className="text-[#52606D]">{user.email}</span>
            </div>
          )}
        </div>
        <Link
          to="/"
          className="inline-flex items-center justify-center px-3.5 py-2 text-sm font-medium rounded-md btn-3d-primary"
        >
          Book new appointment
        </Link>
      </div>

      {banner && (
        <div className="p-3 rounded-md bg-[#ECFDF5] border border-[#A7F3D0] text-sm text-[#065F46] flex items-center justify-between">
          <span>{banner}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-xs underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="p-3 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]"
        >
          {actionError}
        </div>
      )}

      {apptsQuery.isLoading ? (
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-8 text-center text-sm text-[#52606D]">
          Loading your appointments...
        </div>
      ) : (
        <>
          {/* Next Appointment */}
          <section aria-labelledby="next-appt-heading">
            <h2 id="next-appt-heading" className="text-sm font-semibold text-[#17212B] mb-2">
              Next Appointment
            </h2>
            {nextAppointment ? (
              <Tilt3DCard className="surface-3d-elevated p-5">
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-center">
                  <div className="lg:col-span-2 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-base font-semibold text-[#17212B]">
                          {nextAppointment.doctorName}
                        </span>
                        <StatusBadge status={nextAppointment.status} />
                        <span className="text-xs px-2 py-0.5 rounded bg-[#F1F5F9] text-[#52606D] border border-[#DCE3EB]">
                          Booking #{nextAppointment.id}
                        </span>
                      </div>
                      <p className="text-sm text-[#52606D]">{nextAppointment.specialtyName}</p>
                      <div className="flex flex-wrap items-center gap-4 text-xs text-[#52606D] pt-1">
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="w-3.5 h-3.5 text-[#0F766E]" />
                          {formatClinicDate(nextAppointment.localDate)}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5 text-[#0F766E]" />
                          {nextAppointment.localStartTime} – {nextAppointment.localEndTime} IST
                        </span>
                        {nextAppointment.consultationRoom && (
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="w-3.5 h-3.5 text-[#0F766E]" />
                            {nextAppointment.consultationRoom}
                          </span>
                        )}
                      </div>
                      {nextAppointment.reason && (
                        <p className="text-xs text-[#52606D]">Reason: {nextAppointment.reason}</p>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <Link
                        to={`/doctors/${nextAppointment.doctorId}/book?reschedule=${nextAppointment.id}`}
                        className="px-3 py-1.5 text-sm font-medium rounded-md btn-3d-secondary"
                      >
                        Reschedule
                      </Link>
                      <button
                        type="button"
                        disabled={cancelMutation.isPending}
                        onClick={() => cancelMutation.mutate(nextAppointment.id)}
                        className="px-3 py-1.5 text-sm font-medium border border-[#FECACA] bg-white hover:bg-[#FEF2F2] text-[#991B1B] rounded-md shadow-[0_2px_0_#FECACA] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>

                  <Clinic3DRoomCard
                    room={nextAppointment.consultationRoom}
                    doctorName={nextAppointment.doctorName}
                    specialty={nextAppointment.specialtyName}
                    slotLabel={`${nextAppointment.localStartTime} IST`}
                  />
                </div>
              </Tilt3DCard>
            ) : (
              <div className="surface-3d rounded-xl p-6 text-sm text-[#52606D]">
                You have no upcoming appointments.{' '}
                <Link to="/" className="text-[#0F766E] font-medium hover:underline">
                  Find a doctor
                </Link>{' '}
                to schedule a visit.
              </div>
            )}
          </section>

          {/* Other Upcoming */}
          {upcoming.length > 0 && (
            <section aria-labelledby="upcoming-heading">
              <h2 id="upcoming-heading" className="text-sm font-semibold text-[#17212B] mb-2">
                Upcoming Appointments
              </h2>
              <div className="space-y-2.5">
                {upcoming.map((a) => (
                  <div
                    key={a.id}
                    className="surface-3d-row rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-[#17212B]">{a.doctorName}</span>
                        <StatusBadge status={a.status} />
                        <span className="text-xs px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#52606D] border border-[#DCE3EB]">
                          Booking #{a.id}
                        </span>
                      </div>
                      <p className="text-xs text-[#52606D] mt-0.5">
                        {a.specialtyName} · {formatClinicDate(a.localDate)} · {a.localStartTime} –{' '}
                        {a.localEndTime} IST
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Link
                        to={`/doctors/${a.doctorId}/book?reschedule=${a.id}`}
                        className="px-2.5 py-1 text-xs font-medium rounded btn-3d-secondary"
                      >
                        Reschedule
                      </Link>
                      <button
                        type="button"
                        disabled={cancelMutation.isPending}
                        onClick={() => cancelMutation.mutate(a.id)}
                        className="px-2.5 py-1 text-xs font-medium border border-[#FECACA] text-[#991B1B] rounded bg-white hover:bg-[#FEF2F2] shadow-[0_2px_0_#FECACA] cursor-pointer"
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
              <h2 id="history-heading" className="text-sm font-semibold text-[#17212B]">
                Previous Appointments ({history.length})
              </h2>
              {history.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[#52606D] absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      aria-label="Search previous appointments by Booking ID or doctor"
                      placeholder="Search #ID or doctor..."
                      value={historySearch}
                      onChange={(e) => setHistorySearch(e.target.value)}
                      className="pl-8 pr-2.5 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md w-48"
                    />
                  </div>
                  <select
                    aria-label="Filter previous appointments by status"
                    value={historyStatusFilter}
                    onChange={(e) => setHistoryStatusFilter(e.target.value)}
                    className="px-2.5 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md"
                  >
                    <option value="">All statuses</option>
                    <option value="COMPLETED">Completed</option>
                    <option value="CANCELLED">Cancelled</option>
                    <option value="RESCHEDULED">Rescheduled</option>
                    <option value="NO_SHOW">No-show</option>
                    <option value="CONFIRMED">Past Confirmed</option>
                  </select>
                </div>
              )}
            </div>
            {history.length === 0 ? (
              <div className="surface-3d rounded-xl p-6 text-sm text-[#52606D]">
                No past appointments yet.
              </div>
            ) : filteredHistory.length === 0 ? (
              <div className="surface-3d rounded-xl p-6 text-sm text-[#52606D]">
                No previous appointments match your search.
              </div>
            ) : (
              <div className="surface-3d rounded-xl divide-y divide-[#E2E8F0]">
                {filteredHistory.map((a) => (
                  <div key={a.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-[#17212B]">{a.doctorName}</span>
                        <StatusBadge status={a.status} />
                        <span className="text-xs px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#52606D] border border-[#DCE3EB]">
                          Booking #{a.id}
                        </span>
                      </div>
                      <p className="text-xs text-[#52606D]">
                        {a.specialtyName}
                        {a.consultationRoom ? ` · ${a.consultationRoom}` : ''} ·{' '}
                        {formatClinicDate(a.localDate)} · {a.localStartTime} – {a.localEndTime} IST
                      </p>
                      {a.reason && <p className="text-xs text-[#52606D]">Reason: {a.reason}</p>}
                      {a.cancellationReason && (
                        <p className="text-xs text-[#991B1B]">Note: {a.cancellationReason}</p>
                      )}
                      {a.rescheduledToAppointmentId && (
                        <p className="text-xs text-[#0F766E]">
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
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
