import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';

export function PrivacyPage() {
  const location = useLocation();
  const state = location.state as { from?: string; returnTo?: string } | null;
  const backPath = state?.returnTo || '/';
  const backLabel =
    backPath === '/login'
      ? 'Back to sign in'
      : backPath === '/register'
        ? 'Back to registration'
        : 'Back to doctor directory';

  return (
    <div className="max-w-2xl mx-auto mt-6 space-y-5">
      <Link
        to={backPath}
        state={location.state}
        className="inline-flex items-center gap-1.5 text-sm text-[#4F585E] hover:text-[#17212B]"
      >
        <ArrowLeft className="w-4 h-4" />
        <span>{backLabel}</span>
      </Link>

      <article className="surface-3d-elevated rounded-2xl p-6 space-y-5 text-sm text-[#30363C]">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#EEF9F8] text-[#10847E] border border-[#A4D8D6] flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-[#17212B]">MediBook Privacy Notice</h1>
            <p className="text-xs text-[#52606D] mt-0.5">
              How your personal and appointment details are handled during clinic booking.
            </p>
          </div>
        </div>

        <section className="space-y-2 border-t border-[#E2E8F0] pt-4">
          <h2 className="text-sm font-semibold text-[#17212B]">1. Information You Provide</h2>
          <ul className="list-disc pl-5 space-y-1.5 text-[#4F585E]">
            <li>
              <strong>Name &amp; Email:</strong> Used to identify your patient account, manage your
              bookings, and queue appointment confirmation and reschedule notices.
            </li>
            <li>
              <strong>Phone Number (Required):</strong> Used only by clinic staff for appointment
              coordination or rescheduling updates.
            </li>
            <li>
              <strong>Reason for Visit (Optional):</strong> Visible only to your consulting doctor
              and authorized clinic staff to prepare for your in-person consultation.
            </li>
          </ul>
        </section>

        <section className="space-y-2 border-t border-[#E2E8F0] pt-4">
          <h2 className="text-sm font-semibold text-[#17212B]">2. Checkout &amp; Security</h2>
          <ul className="list-disc pl-5 space-y-1.5 text-[#4F585E]">
            <li>
              Card numbers entered in the demo checkout form are validated in your browser only and
              are never transmitted to or stored by MediBook servers.
            </li>
            <li>
              Sessions use short-lived access tokens and HttpOnly, SameSite=Strict refresh cookies
              for CSRF and session protection.
            </li>
          </ul>
        </section>

        <section className="space-y-2 border-t border-[#E2E8F0] pt-4">
          <h2 className="text-sm font-semibold text-[#17212B]">3. Retention &amp; Access</h2>
          <p className="text-[#4F585E]">
            Your past bookings stay visible in your Patient Portal so you can track consultation
            rooms, reschedule upcoming visits, or cancel eligible appointments. To update or remove
            account records, contact your clinic administrator.
          </p>
        </section>
      </article>
    </div>
  );
}
