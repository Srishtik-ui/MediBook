import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Plus, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { ApiError, apiFetch } from '../lib/api';
import { formatClinicDateTime, getTodayClinicDate } from '../lib/time';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

interface WeeklyWindow {
  dayOfWeek: number;
  startLocalTime: string;
  endLocalTime: string;
}

interface AvailabilityException {
  id: number;
  exceptionDate: string;
  isAvailable: boolean;
  startLocalTime: string | null;
  endLocalTime: string | null;
  reason: string;
}

interface AffectedBooking {
  appointmentId: number;
  startsAtUtc: string;
  patientName: string;
}

export function DoctorSchedulePage() {
  const queryClient = useQueryClient();
  const [windows, setWindows] = useState<WeeklyWindow[]>([]);
  const [exceptionDate, setExceptionDate] = useState(getTodayClinicDate());
  const [exceptionReason, setExceptionReason] = useState('Leave');
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<AffectedBooking[]>([]);

  const scheduleQuery = useQuery({
    queryKey: ['doctor-schedule'],
    queryFn: () =>
      apiFetch<{ weeklyHours: WeeklyWindow[]; exceptions: AvailabilityException[] }>(
        '/availability/me',
      ),
  });

  useEffect(() => {
    if (scheduleQuery.data) {
      setWindows(
        scheduleQuery.data.weeklyHours.map((w) => ({
          dayOfWeek: w.dayOfWeek,
          startLocalTime: w.startLocalTime,
          endLocalTime: w.endLocalTime,
        })),
      );
    }
  }, [scheduleQuery.data]);

  const handleScheduleError = (err: unknown) => {
    setBanner(null);
    if (err instanceof ApiError) {
      setError(err.message);
      const details = err.details as { affectedBookings?: AffectedBooking[] } | undefined;
      setConflicts(details?.affectedBookings ?? []);
    } else {
      setError('Failed to update schedule');
      setConflicts([]);
    }
  };

  const saveWeeklyMutation = useMutation({
    mutationFn: () =>
      apiFetch('/availability/me/weekly', {
        method: 'PUT',
        body: JSON.stringify({ windows }),
      }),
    onSuccess: async () => {
      setError(null);
      setConflicts([]);
      setBanner('Weekly hours updated and 30-day slots regenerated.');
      await queryClient.invalidateQueries({ queryKey: ['doctor-schedule'] });
    },
    onError: handleScheduleError,
  });

  const addLeaveMutation = useMutation({
    mutationFn: (e: React.FormEvent) => {
      e.preventDefault();
      return apiFetch('/availability/me/exceptions', {
        method: 'POST',
        body: JSON.stringify({
          exceptionDate,
          isAvailable: false,
          reason: exceptionReason,
        }),
      });
    },
    onSuccess: async () => {
      setError(null);
      setConflicts([]);
      setBanner('Time off saved and slots updated.');
      await queryClient.invalidateQueries({ queryKey: ['doctor-schedule'] });
    },
    onError: handleScheduleError,
  });

  const deleteExceptionMutation = useMutation({
    mutationFn: (id: number) =>
      apiFetch(`/availability/me/exceptions/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      setError(null);
      setConflicts([]);
      setBanner('Exception removed.');
      await queryClient.invalidateQueries({ queryKey: ['doctor-schedule'] });
    },
    onError: handleScheduleError,
  });

  const addWindow = () => {
    setWindows((prev) => [
      ...prev,
      { dayOfWeek: 1, startLocalTime: '09:00', endLocalTime: '13:00' },
    ]);
  };

  const removeWindow = (idx: number) => {
    setWindows((prev) => prev.filter((_, i) => i !== idx));
  };

  const updateWindow = (idx: number, patch: Partial<WeeklyWindow>) => {
    setWindows((prev) => prev.map((w, i) => (i === idx ? { ...w, ...patch } : w)));
  };

  return (
    <div className="space-y-6">
      <div>
        <Link
          to="/doctor"
          className="inline-flex items-center gap-1.5 text-sm text-[#52606D] hover:text-[#17212B]"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to agenda</span>
        </Link>
        <h1 className="mt-2 text-xl font-semibold text-[#17212B]">Hours &amp; Time Off</h1>
        <p className="mt-0.5 text-sm text-[#52606D]">
          Clinic local times (Asia/Kolkata) in 30-minute increments.
        </p>
      </div>

      {banner && (
        <div className="p-3 rounded-md bg-[#ECFDF5] border border-[#A7F3D0] text-sm text-[#065F46]">
          {banner}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="p-4 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B] space-y-2"
        >
          <div className="font-medium">{error}</div>
          {conflicts.length > 0 && (
            <ul className="list-disc pl-5 text-xs space-y-1">
              {conflicts.map((c) => (
                <li key={c.appointmentId}>
                  #{c.appointmentId} · {c.patientName} · {formatClinicDateTime(c.startsAtUtc)} IST
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Weekly Hours */}
        <section className="surface-3d rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-[#17212B]">Weekly Clinic Hours</h2>
            <button
              type="button"
              onClick={addWindow}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded btn-3d-secondary cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Add block
            </button>
          </div>

          <div className="space-y-2">
            {windows.map((w, idx) => (
              <div key={idx} className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Day of week"
                  value={w.dayOfWeek}
                  onChange={(e) => updateWindow(idx, { dayOfWeek: Number(e.target.value) })}
                  className="w-28 px-2 py-1.5 text-xs border border-[#CBD5E1] rounded bg-white"
                >
                  {DAY_NAMES.map((name, dow) => (
                    <option key={dow} value={dow}>
                      {name}
                    </option>
                  ))}
                </select>
                <input
                  type="time"
                  step={1800}
                  value={w.startLocalTime}
                  onChange={(e) => updateWindow(idx, { startLocalTime: e.target.value })}
                  className="px-2 py-1.5 text-xs border border-[#CBD5E1] rounded bg-white"
                />
                <span className="text-xs text-[#52606D]">to</span>
                <input
                  type="time"
                  step={1800}
                  value={w.endLocalTime}
                  onChange={(e) => updateWindow(idx, { endLocalTime: e.target.value })}
                  className="px-2 py-1.5 text-xs border border-[#CBD5E1] rounded bg-white"
                />
                <button
                  type="button"
                  aria-label="Remove block"
                  onClick={() => removeWindow(idx)}
                  className="p-1.5 text-[#52606D] hover:text-[#991B1B] cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
            {windows.length === 0 && (
              <p className="text-xs text-[#52606D]">No weekly hours configured yet.</p>
            )}
          </div>

          <button
            type="button"
            disabled={saveWeeklyMutation.isPending}
            onClick={() => saveWeeklyMutation.mutate()}
            className="px-4 py-2 text-sm font-medium btn-3d-primary disabled:opacity-60 rounded-md cursor-pointer"
          >
            {saveWeeklyMutation.isPending ? 'Saving...' : 'Save Weekly Hours'}
          </button>
        </section>

        {/* Time Off / Exceptions */}
        <section className="surface-3d rounded-xl p-5 space-y-4">
          <h2 className="text-base font-semibold text-[#17212B]">Time Off</h2>

          <form onSubmit={(e) => addLeaveMutation.mutate(e)} className="flex flex-wrap gap-2">
            <input
              type="date"
              required
              min={getTodayClinicDate()}
              value={exceptionDate}
              onChange={(e) => setExceptionDate(e.target.value)}
              className="px-2.5 py-1.5 text-sm border border-[#CBD5E1] rounded bg-white"
            />
            <input
              type="text"
              value={exceptionReason}
              onChange={(e) => setExceptionReason(e.target.value)}
              placeholder="Reason (e.g., Leave)"
              className="flex-1 min-w-[140px] px-2.5 py-1.5 text-sm border border-[#CBD5E1] rounded bg-white"
            />
            <button
              type="submit"
              disabled={addLeaveMutation.isPending}
              className="px-3 py-1.5 text-sm font-medium btn-3d-primary rounded cursor-pointer"
            >
              Mark Day Off
            </button>
          </form>

          <div className="divide-y divide-[#E2E8F0] border-t border-[#E2E8F0]">
            {scheduleQuery.data?.exceptions.map((ex) => (
              <div key={ex.id} className="py-2.5 flex items-center justify-between text-sm">
                <div>
                  <span className="font-medium text-[#17212B]">{ex.exceptionDate}</span>
                  <span className="text-xs text-[#52606D] ml-2">
                    {ex.isAvailable ? 'Custom hours' : 'Unavailable'} · {ex.reason || 'Time off'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => deleteExceptionMutation.mutate(ex.id)}
                  className="text-xs text-[#991B1B] hover:underline cursor-pointer"
                >
                  Remove
                </button>
              </div>
            ))}
            {scheduleQuery.data?.exceptions.length === 0 && (
              <p className="py-3 text-xs text-[#52606D]">No upcoming time off scheduled.</p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
