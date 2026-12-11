import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserPlus, X } from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { ApiError, apiFetch } from '../lib/api';
import { formatClinicDate, formatInr } from '../lib/time';

interface Specialty {
  id: number;
  name: string;
  slug: string;
}

interface AdminDoctor {
  id: number;
  fullName: string;
  specialty: Specialty;
  qualification: string;
  consultationRoom: string;
  consultationFeeInr?: number;
  bio: string | null;
  isBookable: boolean;
}

interface AdminInvitation {
  id: number;
  email: string;
  fullName: string;
  specialtyName: string;
  expiresAtUtc: string;
  acceptedAtUtc: string | null;
  revokedAtUtc: string | null;
}

interface AdminAppointment {
  id: number;
  patientId: number;
  patientName: string;
  patientPhone: string | null;
  doctorId: number;
  doctorName: string;
  specialtyName: string;
  consultationFeeInr?: number;
  localDate: string;
  localStartTime: string;
  localEndTime: string;
  status: string;
  reason: string;
  cancellationReason: string | null;
}

export function AdminDashboardPage() {
  const queryClient = useQueryClient();

  const [filterDate, setFilterDate] = useState('');
  const [filterDoctorId, setFilterDoctorId] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterPatientQuery, setFilterPatientQuery] = useState('');

  const [showInviteModal, setShowInviteModal] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteSpecialtyId, setInviteSpecialtyId] = useState<number | null>(null);
  const [inviteQualification, setInviteQualification] = useState('');
  const [inviteRoom, setInviteRoom] = useState('');

  const [editingDoctor, setEditingDoctor] = useState<AdminDoctor | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const specialtiesQuery = useQuery({
    queryKey: ['specialties'],
    queryFn: () => apiFetch<{ specialties: Specialty[] }>('/doctors/specialties'),
  });

  const adminDoctorsQuery = useQuery({
    queryKey: ['admin-doctors'],
    queryFn: () =>
      apiFetch<{ doctors: AdminDoctor[]; invitations: AdminInvitation[] }>('/admin/doctors'),
  });

  const apptsQuery = useQuery({
    queryKey: ['admin-appointments', filterDate, filterDoctorId, filterStatus],
    queryFn: () => {
      const params = new URLSearchParams();
      if (filterDate) params.set('date', filterDate);
      if (filterDoctorId) params.set('doctorId', filterDoctorId);
      if (filterStatus) params.set('status', filterStatus);
      const qs = params.toString();
      return apiFetch<{ appointments: AdminAppointment[] }>(
        `/admin/appointments${qs ? `?${qs}` : ''}`,
      );
    },
  });

  const cancelApptMutation = useMutation({
    mutationFn: (id: number) =>
      apiFetch(`/admin/appointments/${id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Cancelled by clinic administration' }),
      }),
    onSuccess: async () => {
      setError(null);
      setBanner('Appointment cancelled and notification queued.');
      await queryClient.invalidateQueries({ queryKey: ['admin-appointments'] });
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : 'Unable to cancel appointment');
    },
  });

  const toggleBookableMutation = useMutation({
    mutationFn: ({ doctorId, isBookable }: { doctorId: number; isBookable: boolean }) =>
      apiFetch(`/admin/doctors/${doctorId}`, {
        method: 'PATCH',
        body: JSON.stringify({ isBookable }),
      }),
    onSuccess: async () => {
      setError(null);
      await queryClient.invalidateQueries({ queryKey: ['admin-doctors'] });
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : 'Failed to update doctor status');
    },
  });

  const updateDoctorMutation = useMutation({
    mutationFn: (doc: AdminDoctor) =>
      apiFetch(`/admin/doctors/${doc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          specialtyId: doc.specialty.id,
          qualification: doc.qualification,
          consultationRoom: doc.consultationRoom,
          isBookable: doc.isBookable,
        }),
      }),
    onSuccess: async () => {
      setEditingDoctor(null);
      setBanner('Doctor profile updated.');
      await queryClient.invalidateQueries({ queryKey: ['admin-doctors'] });
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : 'Failed to update doctor profile');
    },
  });

  const effectiveInviteSpecialtyId =
    inviteSpecialtyId ?? specialtiesQuery.data?.specialties[0]?.id ?? 1;

  const inviteMutation = useMutation({
    mutationFn: (e: React.FormEvent) => {
      e.preventDefault();
      return apiFetch('/admin/doctors/invite', {
        method: 'POST',
        body: JSON.stringify({
          email: inviteEmail,
          fullName: inviteName,
          specialtyId: effectiveInviteSpecialtyId,
          qualification: inviteQualification,
          consultationRoom: inviteRoom,
        }),
      });
    },
    onSuccess: async () => {
      setShowInviteModal(false);
      setInviteEmail('');
      setInviteName('');
      setInviteQualification('');
      setInviteRoom('');
      setError(null);
      setBanner('Doctor invitation saved and queued for email delivery.');
      await queryClient.invalidateQueries({ queryKey: ['admin-doctors'] });
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : 'Failed to invite doctor');
    },
  });

  const doctors = adminDoctorsQuery.data?.doctors ?? [];
  const invitations = adminDoctorsQuery.data?.invitations ?? [];
  const appointments = apptsQuery.data?.appointments ?? [];
  const normalizedPatientQuery = filterPatientQuery.trim().toLowerCase().replace(/^#/, '');
  const filteredAppointments = normalizedPatientQuery
    ? appointments.filter(
        (a) =>
          String(a.id).includes(normalizedPatientQuery) ||
          String(a.patientId).includes(normalizedPatientQuery) ||
          a.patientName.toLowerCase().includes(normalizedPatientQuery) ||
          (a.patientPhone ?? '').toLowerCase().includes(normalizedPatientQuery) ||
          a.doctorName.toLowerCase().includes(normalizedPatientQuery),
      )
    : appointments;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[#17212B]">Clinic Administration</h1>
          <p className="mt-0.5 text-sm text-[#52606D]">
            Manage clinic appointments, doctor profiles, and onboarding invitations.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowInviteModal(true)}
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-sm font-medium rounded-md btn-3d-primary cursor-pointer"
        >
          <UserPlus className="w-4 h-4" />
          <span>Invite doctor</span>
        </button>
      </div>

      {banner && (
        <div className="p-3 rounded-md bg-[#ECFDF5] border border-[#A7F3D0] text-sm text-[#065F46] flex items-center justify-between">
          <span>{banner}</span>
          <button type="button" onClick={() => setBanner(null)} className="text-xs underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div role="alert" className="p-3 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]">
          {error}
        </div>
      )}

      {/* Clinic Appointments Table */}
      <section aria-labelledby="admin-appts-heading" className="space-y-3">
        <h2 id="admin-appts-heading" className="text-base font-semibold text-[#17212B]">
          Clinic Appointments
        </h2>

        <div className="surface-3d rounded-xl p-3 flex flex-wrap gap-3">
          <div>
            <label htmlFor="admin-filter-date" className="block text-[11px] font-medium text-[#52606D]">
              Date
            </label>
            <input
              id="admin-filter-date"
              type="date"
              value={filterDate}
              onChange={(e) => setFilterDate(e.target.value)}
              className="mt-0.5 px-2.5 py-1.5 text-sm border border-[#CBD5E1] rounded bg-white"
            />
          </div>

          <div>
            <label htmlFor="admin-filter-doctor" className="block text-[11px] font-medium text-[#52606D]">
              Doctor
            </label>
            <select
              id="admin-filter-doctor"
              value={filterDoctorId}
              onChange={(e) => setFilterDoctorId(e.target.value)}
              className="mt-0.5 px-2.5 py-1.5 text-sm border border-[#CBD5E1] rounded bg-white"
            >
              <option value="">All doctors</option>
              {doctors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.fullName}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="admin-filter-status" className="block text-[11px] font-medium text-[#52606D]">
              Status
            </label>
            <select
              id="admin-filter-status"
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="mt-0.5 px-2.5 py-1.5 text-sm border border-[#CBD5E1] rounded bg-white"
            >
              <option value="">All statuses</option>
              <option value="CONFIRMED">Confirmed</option>
              <option value="COMPLETED">Completed</option>
              <option value="CANCELLED">Cancelled</option>
              <option value="RESCHEDULED">Rescheduled</option>
              <option value="NO_SHOW">No-show</option>
            </select>
          </div>

          <div>
            <label htmlFor="admin-filter-patient" className="block text-[11px] font-medium text-[#52606D]">
              Patient / Phone / #ID
            </label>
            <input
              id="admin-filter-patient"
              type="search"
              placeholder="Name, phone, or #ID..."
              value={filterPatientQuery}
              onChange={(e) => setFilterPatientQuery(e.target.value)}
              className="mt-0.5 px-2.5 py-1.5 text-sm border border-[#CBD5E1] rounded bg-white w-48"
            />
          </div>

          {(filterDate || filterDoctorId || filterStatus || filterPatientQuery) && (
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => {
                  setFilterDate('');
                  setFilterDoctorId('');
                  setFilterStatus('');
                  setFilterPatientQuery('');
                }}
                className="px-2.5 py-1.5 text-xs text-[#52606D] hover:text-[#17212B] underline cursor-pointer"
              >
                Clear filters
              </button>
            </div>
          )}
        </div>

        {/* Mobile stacked appointment cards */}
        <div className="md:hidden space-y-2.5">
          {filteredAppointments.map((a) => (
            <div key={a.id} className="surface-3d-row rounded-xl p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-sm font-semibold text-[#17212B]">
                  {formatClinicDate(a.localDate)} · {a.localStartTime} – {a.localEndTime}
                </div>
                <StatusBadge status={a.status} />
              </div>
              <div className="text-xs text-[#52606D] space-y-0.5">
                <div className="text-sm font-medium text-[#17212B]">
                  {a.patientName}{' '}
                  <span className="text-xs font-normal text-[#52606D]">
                    (Patient #{a.patientId} · Booking #{a.id})
                  </span>
                </div>
                {a.patientPhone && <div>Phone: {a.patientPhone}</div>}
                <div>
                  {a.doctorName} · {a.specialtyName}
                </div>
                {a.reason && <div>Reason: {a.reason}</div>}
              </div>
              {a.status === 'CONFIRMED' && (
                <div className="pt-1 flex justify-end">
                  <button
                    type="button"
                    disabled={cancelApptMutation.isPending}
                    onClick={() => cancelApptMutation.mutate(a.id)}
                    className="px-2.5 py-1 text-xs font-medium border border-[#FECACA] text-[#991B1B] rounded bg-white hover:bg-[#FEF2F2] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          ))}
          {filteredAppointments.length === 0 && (
            <div className="surface-3d rounded-xl p-6 text-center text-sm text-[#52606D]">
              {apptsQuery.isLoading ? 'Loading appointments...' : 'No appointments match the current filters.'}
            </div>
          )}
        </div>

        {/* Desktop appointments table */}
        <div className="hidden md:block surface-3d-elevated rounded-xl overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F7F8FA] text-xs text-[#52606D]">
                <th className="py-2.5 px-4 font-medium">When (IST)</th>
                <th className="py-2.5 px-4 font-medium">Patient</th>
                <th className="py-2.5 px-4 font-medium">Doctor</th>
                <th className="py-2.5 px-4 font-medium">Status</th>
                <th className="py-2.5 px-4 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {filteredAppointments.map((a) => (
                <tr key={a.id} className="hover:bg-[#F7F8FA]">
                  <td className="py-2.5 px-4 whitespace-nowrap">
                    <div className="font-medium text-[#17212B]">{formatClinicDate(a.localDate)}</div>
                    <div className="text-xs text-[#52606D]">
                      {a.localStartTime} – {a.localEndTime} · #{a.id}
                    </div>
                  </td>
                  <td className="py-2.5 px-4">
                    <div className="text-[#17212B]">
                      {a.patientName}{' '}
                      <span className="text-xs text-[#52606D]">(ID #{a.patientId})</span>
                    </div>
                    {a.patientPhone && <div className="text-xs text-[#52606D]">{a.patientPhone}</div>}
                    {a.reason && <div className="text-xs text-[#52606D] truncate max-w-[200px]">{a.reason}</div>}
                  </td>
                  <td className="py-2.5 px-4">
                    <div className="text-[#17212B]">{a.doctorName}</div>
                    <div className="text-xs text-[#52606D]">
                      {a.specialtyName} · {formatInr(a.consultationFeeInr ?? 500)}
                    </div>
                  </td>
                  <td className="py-2.5 px-4">
                    <StatusBadge status={a.status} />
                  </td>
                  <td className="py-2.5 px-4 text-right">
                    {a.status === 'CONFIRMED' ? (
                      <button
                        type="button"
                        disabled={cancelApptMutation.isPending}
                        onClick={() => cancelApptMutation.mutate(a.id)}
                        className="px-2.5 py-1 text-xs font-medium border border-[#FECACA] text-[#991B1B] rounded bg-white hover:bg-[#FEF2F2] cursor-pointer"
                      >
                        Cancel
                      </button>
                    ) : (
                      <span className="text-xs text-[#52606D]">#{a.id}</span>
                    )}
                  </td>
                </tr>
              ))}
              {filteredAppointments.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-sm text-[#52606D]">
                    {apptsQuery.isLoading ? 'Loading appointments...' : 'No appointments match the current filters.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Doctor Management */}
      <section aria-labelledby="admin-doctors-heading" className="space-y-3">
        <h2 id="admin-doctors-heading" className="text-base font-semibold text-[#17212B]">
          Doctors
        </h2>
        <div className="space-y-2.5">
          {doctors.map((d) => (
            <div
              key={d.id}
              className="surface-3d-row rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-[#17212B]">{d.fullName}</span>
                  <span className="text-xs px-2 py-0.5 rounded bg-[#E6F4F2] text-[#0F766E] border border-[#0F766E]/20 whitespace-nowrap badge-3d">
                    {d.specialty.name}
                  </span>
                  <span
                    className={`text-xs px-2 py-0.5 rounded border whitespace-nowrap badge-3d ${
                      d.isBookable
                        ? 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0]'
                        : 'bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]'
                    }`}
                  >
                    {d.isBookable ? 'Bookable' : 'Paused'}
                  </span>
                </div>
                <p className="text-xs text-[#52606D] mt-0.5">
                  {d.qualification}
                  {d.consultationRoom ? ` · ${d.consultationRoom}` : ''} · Fee:{' '}
                  <span className="font-semibold text-[#10847E]">
                    {formatInr(d.consultationFeeInr ?? 500)}
                  </span>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditingDoctor(d)}
                  className="px-2.5 py-1 text-xs font-medium rounded btn-3d-secondary cursor-pointer"
                >
                  Edit profile
                </button>
                <button
                  type="button"
                  disabled={toggleBookableMutation.isPending}
                  onClick={() =>
                    toggleBookableMutation.mutate({ doctorId: d.id, isBookable: !d.isBookable })
                  }
                  className="px-2.5 py-1 text-xs font-medium rounded btn-3d-secondary cursor-pointer"
                >
                  {d.isBookable ? 'Pause bookings' : 'Enable bookings'}
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Pending Invitations */}
      {invitations.length > 0 && (
        <section aria-labelledby="admin-invites-heading" className="space-y-3">
          <h2 id="admin-invites-heading" className="text-base font-semibold text-[#17212B]">
            Recent Doctor Invitations
          </h2>
          <div className="surface-3d rounded-xl divide-y divide-[#E2E8F0]">
            {invitations.map((inv) => {
              const status = inv.acceptedAtUtc
                ? 'Accepted'
                : inv.revokedAtUtc
                  ? 'Revoked'
                  : 'Pending';
              return (
                <div key={inv.id} className="p-3.5 flex items-center justify-between text-sm">
                  <div>
                    <span className="font-medium text-[#17212B]">{inv.fullName}</span>{' '}
                    <span className="text-xs text-[#52606D]">({inv.email}) · {inv.specialtyName}</span>
                  </div>
                  <span className="text-xs px-2 py-0.5 rounded bg-[#F1F5F9] text-[#52606D] border border-[#E2E8F0]">
                    {status}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Invite Doctor Modal */}
      {showInviteModal && (
        <div className="fixed inset-0 bg-black/30 backdrop-blur-[1px] z-40 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="surface-3d-elevated rounded-xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#17212B]">Invite Doctor</h3>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setShowInviteModal(false)}
                className="p-1 text-[#52606D] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => inviteMutation.mutate(e)} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#17212B]">Full Name</label>
                <input
                  type="text"
                  required
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  placeholder="Dr. Arjun Rao"
                  className="mt-1 w-full px-3 py-1.5 text-sm border border-[#CBD5E1] rounded"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#17212B]">Email</label>
                <input
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="dr.rao@medibook.local"
                  className="mt-1 w-full px-3 py-1.5 text-sm border border-[#CBD5E1] rounded"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#17212B]">Specialty</label>
                <select
                  value={effectiveInviteSpecialtyId}
                  onChange={(e) => setInviteSpecialtyId(Number(e.target.value))}
                  className="mt-1 w-full px-3 py-1.5 text-sm border border-[#CBD5E1] rounded bg-white"
                >
                  {specialtiesQuery.data?.specialties.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium text-[#17212B]">Qualification</label>
                  <input
                    type="text"
                    value={inviteQualification}
                    onChange={(e) => setInviteQualification(e.target.value)}
                    placeholder="MBBS, MD"
                    className="mt-1 w-full px-3 py-1.5 text-sm border border-[#CBD5E1] rounded"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#17212B]">Room</label>
                  <input
                    type="text"
                    value={inviteRoom}
                    onChange={(e) => setInviteRoom(e.target.value)}
                    placeholder="Room 201"
                    className="mt-1 w-full px-3 py-1.5 text-sm border border-[#CBD5E1] rounded"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowInviteModal(false)}
                  className="px-3 py-1.5 text-sm border border-[#CBD5E1] rounded bg-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={inviteMutation.isPending}
                  className="px-4 py-1.5 text-sm font-medium bg-[#0F766E] text-white hover:bg-[#0D645D] rounded cursor-pointer"
                >
                  {inviteMutation.isPending ? 'Sending...' : 'Send Invitation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Doctor Modal */}
      {editingDoctor && (
        <div className="fixed inset-0 bg-black/30 backdrop-blur-[1px] z-40 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="surface-3d-elevated rounded-xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#17212B]">
                Edit {editingDoctor.fullName}
              </h3>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setEditingDoctor(null)}
                className="p-1 text-[#52606D] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#17212B]">Qualification</label>
                <input
                  type="text"
                  value={editingDoctor.qualification}
                  onChange={(e) =>
                    setEditingDoctor({ ...editingDoctor, qualification: e.target.value })
                  }
                  className="mt-1 w-full px-3 py-1.5 text-sm border border-[#CBD5E1] rounded"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#17212B]">Consultation Room</label>
                <input
                  type="text"
                  value={editingDoctor.consultationRoom}
                  onChange={(e) =>
                    setEditingDoctor({ ...editingDoctor, consultationRoom: e.target.value })
                  }
                  className="mt-1 w-full px-3 py-1.5 text-sm border border-[#CBD5E1] rounded"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingDoctor(null)}
                  className="px-3 py-1.5 text-sm border border-[#CBD5E1] rounded bg-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={updateDoctorMutation.isPending}
                  onClick={() => updateDoctorMutation.mutate(editingDoctor)}
                  className="px-4 py-1.5 text-sm font-medium bg-[#0F766E] text-white hover:bg-[#0D645D] rounded cursor-pointer"
                >
                  Save changes
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
