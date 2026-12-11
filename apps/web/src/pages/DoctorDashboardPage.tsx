import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { StatusBadge } from '../components/StatusBadge';
import { Tilt3DCard } from '../components/Tilt3DCard';
import { ApiError, apiFetch } from '../lib/api';
import { addDaysToDateStr, formatClinicDate, formatInr, getTodayClinicDate } from '../lib/time';

interface AgendaAppointment {
  id: number;
  patientName: string;
  patientPhone: string | null;
  startsAtUtc: string;
  endsAtUtc: string;
  localDate: string;
  localStartTime: string;
  localEndTime: string;
  status: string;
  reason: string;
  consultationRoom: string;
  consultationFeeInr?: number;
}

export function DoctorDashboardPage() {
  const queryClient = useQueryClient();
  const today = getTodayClinicDate();
  const [selectedDate, setSelectedDate] = useState(today);
  const [selectedApptId, setSelectedApptId] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const agendaQuery = useQuery({
    queryKey: ['doctor-agenda', selectedDate],
    queryFn: () =>
      apiFetch<{ date: string; appointments: AgendaAppointment[] }>(
        `/appointments/doctor/agenda?date=${selectedDate}`,
      ),
  });

  const outcomeMutation = useMutation({
    mutationFn: ({ id, outcome }: { id: number; outcome: 'COMPLETED' | 'NO_SHOW' }) =>
      apiFetch<{ appointment: AgendaAppointment }>(`/appointments/${id}/outcome`, {
        method: 'POST',
        body: JSON.stringify({ outcome }),
      }),
    onSuccess: async () => {
      setActionError(null);
      await queryClient.invalidateQueries({ queryKey: ['doctor-agenda', selectedDate] });
    },
    onError: (err) => {
      setActionError(err instanceof ApiError ? err.message : 'Unable to update visit status');
    },
  });

  const appointments = agendaQuery.data?.appointments ?? [];
  const selectedAppt =
    appointments.find((a) => a.id === selectedApptId) ?? appointments[0] ?? null;
  const mobileDrawerAppt = appointments.find((a) => a.id === selectedApptId) ?? null;

  const canMarkOutcome = (appt: AgendaAppointment) =>
    appt.status === 'CONFIRMED' && new Date(appt.endsAtUtc).getTime() <= Date.now();

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[#17212B]">Doctor Agenda</h1>
          <p className="mt-0.5 text-sm text-[#52606D]">
            Schedule shown in clinic time (Asia/Kolkata).
          </p>
        </div>
        <Link
          to="/doctor/schedule"
          className="inline-flex items-center justify-center px-3.5 py-2 text-sm font-medium rounded-md btn-3d-secondary"
        >
          Configure hours &amp; time off
        </Link>
      </div>

      {/* Date Navigation */}
      <div className="surface-3d rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label="Previous day"
            onClick={() => {
              setSelectedDate(addDaysToDateStr(selectedDate, -1));
              setSelectedApptId(null);
            }}
            className="p-1.5 rounded btn-3d-secondary cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-sm font-semibold text-[#17212B] min-w-[160px] text-center">
            {formatClinicDate(selectedDate)}
          </span>
          <button
            type="button"
            aria-label="Next day"
            onClick={() => {
              setSelectedDate(addDaysToDateStr(selectedDate, 1));
              setSelectedApptId(null);
            }}
            className="p-1.5 rounded btn-3d-secondary cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          {selectedDate !== today && (
            <button
              type="button"
              onClick={() => {
                setSelectedDate(today);
                setSelectedApptId(null);
              }}
              className="px-2.5 py-1 text-xs font-medium text-[#0F766E] border border-[#0F766E] rounded hover:bg-[#E6F4F2] cursor-pointer"
            >
              Today
            </button>
          )}
        </div>

        <input
          type="date"
          aria-label="Jump to date"
          value={selectedDate}
          onChange={(e) => {
            if (e.target.value) {
              setSelectedDate(e.target.value);
              setSelectedApptId(null);
            }
          }}
          className="px-2.5 py-1 text-sm border border-[#CBD5E1] rounded bg-white"
        />
      </div>

      {actionError && (
        <div
          role="alert"
          className="p-3 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]"
        >
          {actionError}
        </div>
      )}

      {agendaQuery.isLoading ? (
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-8 text-center text-sm text-[#52606D]">
          Loading agenda...
        </div>
      ) : appointments.length === 0 ? (
        <div className="surface-3d rounded-xl p-8 text-center">
          <p className="text-sm font-medium text-[#17212B]">No appointments scheduled</p>
          <p className="mt-1 text-sm text-[#52606D]">
            There are no visits booked for {formatClinicDate(selectedDate)}.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
          {/* Agenda list */}
          <div className="lg:col-span-2 space-y-2.5">
            {appointments.map((appt) => {
              const active = selectedAppt?.id === appt.id;
              return (
                <button
                  key={appt.id}
                  type="button"
                  onClick={() => setSelectedApptId(appt.id)}
                  className={`w-full text-left p-4 rounded-xl flex items-center justify-between gap-3 cursor-pointer surface-3d-row ${
                    active ? 'ring-2 ring-[#0F766E]/40 bg-[#E6F4F2]/40' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-[#17212B]">
                        {appt.localStartTime} – {appt.localEndTime}
                      </span>
                      <StatusBadge status={appt.status} />
                    </div>
                    <p className="text-sm text-[#17212B] mt-1">{appt.patientName}</p>
                    {appt.reason && (
                      <p className="text-xs text-[#52606D] truncate mt-0.5">{appt.reason}</p>
                    )}
                  </div>
                  <span className="text-xs text-[#52606D] shrink-0">#{appt.id}</span>
                </button>
              );
            })}
          </div>

          {/* Desktop details pane */}
          {selectedAppt && (
            <div className="hidden lg:block">
              <Tilt3DCard className="surface-3d-elevated p-5">
                <aside className="space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[#52606D]">
                      Appointment #{selectedAppt.id}
                    </span>
                    <StatusBadge status={selectedAppt.status} />
                  </div>

                  <div>
                    <h2 className="text-base font-semibold text-[#17212B]">
                      {selectedAppt.patientName}
                    </h2>
                    {selectedAppt.patientPhone && (
                      <p className="text-xs text-[#52606D] mt-0.5">{selectedAppt.patientPhone}</p>
                    )}
                  </div>

                  <div className="text-xs text-[#52606D] space-y-1 pt-2 border-t border-[#E2E8F0]">
                    <div>
                      <span className="font-medium text-[#17212B]">Time:</span>{' '}
                      {selectedAppt.localStartTime} – {selectedAppt.localEndTime} IST
                    </div>
                    {selectedAppt.consultationRoom && (
                      <div>
                        <span className="font-medium text-[#17212B]">Room:</span>{' '}
                        {selectedAppt.consultationRoom}
                      </div>
                    )}
                    <div>
                      <span className="font-medium text-[#17212B]">Fee:</span>{' '}
                      <span className="font-semibold text-[#10847E]">
                        {formatInr(selectedAppt.consultationFeeInr ?? 500)}
                      </span>
                    </div>
                    <div>
                      <span className="font-medium text-[#17212B]">Reason:</span>{' '}
                      {selectedAppt.reason || 'Not specified'}
                    </div>
                  </div>

                  {selectedAppt.status === 'CONFIRMED' && (
                    <div className="pt-3 border-t border-[#E2E8F0] space-y-2">
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={!canMarkOutcome(selectedAppt) || outcomeMutation.isPending}
                          onClick={() =>
                            outcomeMutation.mutate({ id: selectedAppt.id, outcome: 'COMPLETED' })
                          }
                          className="flex-1 py-1.5 px-3 text-xs font-medium btn-3d-primary disabled:opacity-40 rounded cursor-pointer"
                        >
                          Mark Completed
                        </button>
                        <button
                          type="button"
                          disabled={!canMarkOutcome(selectedAppt) || outcomeMutation.isPending}
                          onClick={() =>
                            outcomeMutation.mutate({ id: selectedAppt.id, outcome: 'NO_SHOW' })
                          }
                          className="flex-1 py-1.5 px-3 text-xs font-medium btn-3d-secondary disabled:opacity-40 rounded cursor-pointer"
                        >
                          Mark No-Show
                        </button>
                      </div>
                      {!canMarkOutcome(selectedAppt) && (
                        <p className="text-[11px] text-[#52606D]">
                          Outcome actions unlock after {selectedAppt.localEndTime} IST.
                        </p>
                      )}
                    </div>
                  )}
                </aside>
              </Tilt3DCard>
            </div>
          )}
        </div>
      )}

      {/* Mobile details drawer */}
      {mobileDrawerAppt && (
        <div
          className="lg:hidden fixed inset-0 bg-black/30 z-40 flex items-end"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white w-full rounded-t-xl border-t border-[#E2E8F0] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-[#17212B]">
                  {mobileDrawerAppt.patientName}
                </span>
                <StatusBadge status={mobileDrawerAppt.status} />
              </div>
              <button
                type="button"
                aria-label="Close details"
                onClick={() => setSelectedApptId(null)}
                className="p-1 text-[#52606D]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="text-xs text-[#52606D] space-y-1">
              <div>
                Time: {mobileDrawerAppt.localStartTime} – {mobileDrawerAppt.localEndTime} IST
              </div>
              {mobileDrawerAppt.patientPhone && <div>Phone: {mobileDrawerAppt.patientPhone}</div>}
              <div>Reason: {mobileDrawerAppt.reason || 'Not specified'}</div>
            </div>

            {mobileDrawerAppt.status === 'CONFIRMED' && (
              <div className="space-y-2">
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={!canMarkOutcome(mobileDrawerAppt) || outcomeMutation.isPending}
                    onClick={() =>
                      outcomeMutation.mutate({ id: mobileDrawerAppt.id, outcome: 'COMPLETED' })
                    }
                    className="flex-1 py-2 text-xs font-medium bg-[#0F766E] text-white disabled:opacity-40 rounded"
                  >
                    Mark Completed
                  </button>
                  <button
                    type="button"
                    disabled={!canMarkOutcome(mobileDrawerAppt) || outcomeMutation.isPending}
                    onClick={() =>
                      outcomeMutation.mutate({ id: mobileDrawerAppt.id, outcome: 'NO_SHOW' })
                    }
                    className="flex-1 py-2 text-xs font-medium border border-[#CBD5E1] bg-white disabled:opacity-40 rounded"
                  >
                    Mark No-Show
                  </button>
                </div>
                {!canMarkOutcome(mobileDrawerAppt) && (
                  <p className="text-[11px] text-[#52606D]">
                    Available after {mobileDrawerAppt.localEndTime} IST.
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
