import { useQuery } from '@tanstack/react-query';
import { CalendarClock, Search } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiFetch } from '../lib/api';
import { formatClinicDateTime } from '../lib/time';

interface Specialty {
  id: number;
  name: string;
  slug: string;
}

interface DoctorItem {
  id: number;
  fullName: string;
  specialty: Specialty;
  qualification: string;
  consultationRoom: string;
  bio: string | null;
  nextAvailableUtc: string | null;
}

export function DoctorDirectoryPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const q = searchParams.get('q') ?? '';
  const specialty = searchParams.get('specialty') ?? '';

  const specialtiesQuery = useQuery({
    queryKey: ['specialties'],
    queryFn: () => apiFetch<{ specialties: Specialty[] }>('/doctors/specialties'),
  });

  const doctorsQuery = useQuery({
    queryKey: ['doctors', q, specialty],
    queryFn: () => {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (specialty) params.set('specialty', specialty);
      const qs = params.toString();
      return apiFetch<{ doctors: DoctorItem[] }>(`/doctors${qs ? `?${qs}` : ''}`);
    },
  });

  const updateFilter = (key: 'q' | 'specialty', value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value.trim()) {
      next.set(key, value);
    } else {
      next.delete(key);
    }
    setSearchParams(next, { replace: true });
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-[#17212B]">Find a Doctor</h1>
        <p className="mt-1 text-sm text-[#52606D]">
          In-person 30-minute clinic consultations (Asia/Kolkata).
        </p>
      </div>

      <div className="surface-3d rounded-xl p-3 flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-[#52606D] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <label htmlFor="doctor-search" className="sr-only">
            Search by doctor name or specialty
          </label>
          <input
            id="doctor-search"
            type="search"
            value={q}
            onChange={(e) => updateFilter('q', e.target.value)}
            placeholder="Search by doctor name or specialty..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md"
          />
        </div>

        <div className="sm:w-56">
          <label htmlFor="specialty-filter" className="sr-only">
            Filter by specialty
          </label>
          <select
            id="specialty-filter"
            value={specialty}
            onChange={(e) => updateFilter('specialty', e.target.value)}
            className="w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md"
          >
            <option value="">All specialties</option>
            {specialtiesQuery.data?.specialties.map((s) => (
              <option key={s.id} value={s.slug}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {doctorsQuery.isLoading ? (
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-8 text-center text-sm text-[#52606D]">
          Loading doctors...
        </div>
      ) : doctorsQuery.isError ? (
        <div
          role="alert"
          className="bg-white border border-[#FECACA] rounded-lg p-4 text-sm text-[#991B1B]"
        >
          {doctorsQuery.error instanceof Error && doctorsQuery.error.message
            ? doctorsQuery.error.message
            : 'Failed to load doctors. Please try again.'}
        </div>
      ) : doctorsQuery.data?.doctors.length === 0 ? (
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-8 text-center">
          <p className="text-sm font-medium text-[#17212B]">No doctors match your filters</p>
          <p className="mt-1 text-sm text-[#52606D]">
            Try clearing your search or choosing another specialty.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {doctorsQuery.data?.doctors.map((doc) => (
            <div
              key={doc.id}
              className="surface-3d-row rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold text-[#17212B]">{doc.fullName}</h2>
                  <span className="text-xs px-2 py-0.5 rounded bg-[#E6F4F2] text-[#0F766E] border border-[#0F766E]/20 font-medium badge-3d">
                    {doc.specialty.name}
                  </span>
                </div>
                <p className="text-xs text-[#52606D]">
                  {doc.qualification}
                  {doc.consultationRoom ? ` · ${doc.consultationRoom}` : ''}
                </p>
                <div className="flex items-center gap-1.5 text-xs text-[#52606D]">
                  <CalendarClock className="w-3.5 h-3.5 text-[#0F766E]" />
                  {doc.nextAvailableUtc ? (
                    <span>Next available: {formatClinicDateTime(doc.nextAvailableUtc)} IST</span>
                  ) : (
                    <span>No open slots in the next 30 days</span>
                  )}
                </div>
              </div>

              <div className="shrink-0">
                <Link
                  to={`/doctors/${doc.id}/book`}
                  className="inline-flex items-center justify-center px-3.5 py-2 text-sm font-medium rounded-md btn-3d-primary w-full sm:w-auto"
                >
                  View times
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
