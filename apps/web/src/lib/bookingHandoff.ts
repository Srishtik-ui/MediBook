export interface PendingBookingContext {
  doctorId: number;
  doctorName: string;
  specialtyName: string;
  consultationRoom: string;
  feeInr: number;
  selectedDate: string;
  slotId: number;
  slotLabel: string;
}

const STORAGE_KEY = 'medibook_pending_booking';

/**
 * Persists a guest's selected doctor, date, and slot across auth navigation.
 */
export function savePendingBooking(context: PendingBookingContext): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(context));
  } catch {
    // Ignore storage quota or restricted context errors cleanly.
  }
}

export function readPendingBooking(): PendingBookingContext | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingBookingContext>;
    if (
      typeof parsed.doctorId !== 'number' ||
      typeof parsed.doctorName !== 'string' ||
      typeof parsed.selectedDate !== 'string' ||
      typeof parsed.slotId !== 'number' ||
      typeof parsed.slotLabel !== 'string'
    ) {
      return null;
    }
    return {
      doctorId: parsed.doctorId,
      doctorName: parsed.doctorName,
      specialtyName: typeof parsed.specialtyName === 'string' ? parsed.specialtyName : '',
      consultationRoom: typeof parsed.consultationRoom === 'string' ? parsed.consultationRoom : '',
      feeInr: typeof parsed.feeInr === 'number' ? parsed.feeInr : 500,
      selectedDate: parsed.selectedDate,
      slotId: parsed.slotId,
      slotLabel: parsed.slotLabel,
    };
  } catch {
    return null;
  }
}

export function clearPendingBooking(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage errors cleanly.
  }
}

export function buildBookingReturnPath(context: PendingBookingContext): string {
  const params = new URLSearchParams({
    date: context.selectedDate,
    slot: String(context.slotId),
  });
  return `/doctors/${context.doctorId}/book?${params.toString()}`;
}
