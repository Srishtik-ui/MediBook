import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, CalendarClock, MapPin, Search, Stethoscope } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiFetch } from '../lib/api';
import { formatClinicDateTime, getClinicDateFromUtc } from '../lib/time';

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
  consultationFeeInr?: number;
  bio: string | null;
  nextAvailableUtc: string | null;
}

function getInitials(name: string): string {
  const cleaned = name.replace(/^Dr\.?\s+/i, '').trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'MD';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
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
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#EEF9F8] text-[#10847E] border border-[#A4D8D6] text-xs font-medium mb-2">
            <Stethoscope className="w-3.5 h-3.5" />
            <span>MediBook Clinic Specialists</span>
          </div>
          <h1 className="text-2xl font-semibold text-[#30363C] tracking-tight">Find a Doctor</h1>
          <p className="mt-1 text-sm text-[#4F585E]">
            In-person 30-minute clinic consultations (Asia/Kolkata).
          </p>
        </div>
      </div>

      <div className="surface-3d rounded-2xl p-3 flex flex-col sm:flex-row gap-3">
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
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-xl"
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
            className="w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-xl"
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
        <div className="surface-3d rounded-2xl p-8 text-center text-sm text-[#52606D]">
          Loading doctors...
        </div>
      ) : doctorsQuery.isError ? (
        <div
          role="alert"
          className="bg-white border border-[#FECACA] rounded-2xl p-4 text-sm text-[#991B1B]"
        >
          {doctorsQuery.error instanceof Error && doctorsQuery.error.message
            ? doctorsQuery.error.message
            : 'Failed to load doctors. Please try again.'}
        </div>
      ) : doctorsQuery.data?.doctors.length === 0 ? (
        <div className="surface-3d rounded-2xl p-8 text-center">
          <p className="text-sm font-medium text-[#30363C]">No doctors match your filters</p>
          <p className="mt-1 text-sm text-[#4F585E]">
            Try clearing your search or choosing another specialty.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {doctorsQuery.data?.doctors.map((doc) => {
            const hasSlots = Boolean(doc.nextAvailableUtc);
            const bookPath = doc.nextAvailableUtc
              ? `/doctors/${doc.id}/book?date=${getClinicDateFromUtc(doc.nextAvailableUtc)}`
              : `/doctors/${doc.id}/book`;
            return (
              <article
                key={doc.id}
                className="surface-3d-row rounded-2xl p-5 flex flex-col justify-between gap-4"
              >
                {/* Asklepios v3 Card Top Header */}
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3.5 min-w-0">
                      <div className="relative shrink-0">
                        <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#EEF9F8] to-[#D6F1EE] text-[#10847E] border border-[#A4D8D6] flex items-center justify-center font-semibold text-sm">
                          {getInitials(doc.fullName)}
                        </div>
                        <span
                          title={hasSlots ? 'Accepting appointments' : 'No slots available'}
                          className={`absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full ring-2 ring-white ${
                            hasSlots ? 'bg-[#10B981]' : 'bg-[#CBD5E1]'
                          }`}
                        />
                      </div>

                      <div className="min-w-0">
                        <span className="inline-block text-[11px] px-2 py-0.5 rounded-full bg-[#EEF9F8] text-[#10847E] border border-[#A4D8D6] font-medium">
                          {doc.specialty.name}
                        </span>
                        <h2 className="mt-1 text-base font-semibold text-[#30363C] truncate">
                          {doc.fullName}
                        </h2>
                        <p className="text-xs text-[#4F585E] truncate">{doc.qualification}</p>
                      </div>
                    </div>
                  </div>

                  {doc.bio && (
                    <p className="text-xs text-[#4F585E] leading-relaxed line-clamp-2">{doc.bio}</p>
                  )}

                  {/* Asklepios Contextual Slot & Location Chips */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="flex items-center gap-2 rounded-xl bg-[#F4F7FB] border border-[#DCE3EB] px-3 py-2 text-[#30363C]">
                      <MapPin className="w-3.5 h-3.5 text-[#10847E] shrink-0" />
                      <span className="truncate font-medium">
                        {doc.consultationRoom ? `In-person · ${doc.consultationRoom}` : 'Clinic Visit'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 rounded-xl bg-[#F4F7FB] border border-[#DCE3EB] px-3 py-2 text-[#30363C]">
                      <CalendarClock className="w-3.5 h-3.5 text-[#10847E] shrink-0" />
                      <span className="truncate font-medium">
                        {doc.nextAvailableUtc
                          ? `${formatClinicDateTime(doc.nextAvailableUtc)} IST`
                          : 'No slots in 30 days'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Bottom Action Strip */}
                <div className="pt-3 border-t border-[#E2E8F0] flex items-center justify-between gap-3">
                  <span className="text-xs text-[#4F585E]">30 min consultation</span>
                  <Link
                    to={bookPath}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-semibold rounded-xl btn-3d-primary"
                  >
                    <span>Book Appointment</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
