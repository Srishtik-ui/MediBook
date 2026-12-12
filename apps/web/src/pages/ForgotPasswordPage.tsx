import React, { useState } from 'react';
import { ArrowLeft, KeyRound, MailCheck } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { BookingContextSummary } from '../components/BookingContextSummary';
import { readPendingBooking, type PendingBookingContext } from '../lib/bookingHandoff';

export function ForgotPasswordPage() {
  const location = useLocation();
  const routeState = location.state as {
    from?: string;
    bookingContext?: PendingBookingContext;
  } | null;
  const bookingContext = routeState?.bookingContext ?? readPendingBooking();

  const [email, setEmail] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    setSubmitted(true);
  };

  return (
    <div className="max-w-md mx-auto mt-8 surface-3d-elevated rounded-xl p-6">
      <Link
        to="/login"
        state={{ from: routeState?.from, bookingContext }}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#4F585E] hover:text-[#17212B]"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        <span>Back to sign in</span>
      </Link>

      <div className="mt-3 flex items-center gap-2.5">
        <div className="w-9 h-9 rounded-lg bg-[#EEF9F8] text-[#10847E] border border-[#A4D8D6] flex items-center justify-center shrink-0">
          <KeyRound className="w-4 h-4" />
        </div>
        <div>
          <h1 className="text-xl font-semibold text-[#17212B]">Account Recovery</h1>
          <p className="text-xs text-[#52606D]">
            Recover access to your MediBook patient or staff account.
          </p>
        </div>
      </div>

      {bookingContext && <BookingContextSummary booking={bookingContext} />}

      {submitted ? (
        <div
          role="status"
          className="mt-5 rounded-xl bg-[#EEF9F8] border border-[#A4D8D6] p-4 space-y-2.5 text-sm text-[#17212B]"
        >
          <div className="flex items-start gap-2">
            <MailCheck className="w-5 h-5 text-[#10847E] shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Clinic Desk Verification Required</p>
              <p className="mt-1 text-xs text-[#4F585E] leading-relaxed">
                Automated self-service email reset links are disabled for patient safety on this
                clinic portal. Please share your registered email (<strong>{email}</strong>) with
                the MediBook Clinic Admin desk so they can verify your identity and issue a new
                password.
              </p>
            </div>
          </div>

          <div className="pt-2 flex flex-wrap gap-3 text-xs">
            <Link
              to="/login"
              state={{ from: routeState?.from, bookingContext }}
              className="font-semibold text-[#10847E] hover:underline"
            >
              Return to sign in
            </Link>
            <Link
              to="/register"
              state={{ from: routeState?.from, bookingContext }}
              className="font-medium text-[#4F585E] hover:underline"
            >
              Create a new patient account
            </Link>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="recovery-email" className="block text-sm font-medium text-[#17212B]">
              Registered email
            </label>
            <input
              id="recovery-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="mt-1 w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md"
            />
            <p className="mt-1.5 text-xs text-[#52606D]">
              Enter the email linked to your MediBook account to view recovery steps.
            </p>
          </div>

          <button
            type="submit"
            className="w-full py-2 px-4 text-sm font-medium btn-3d-primary rounded-md cursor-pointer"
          >
            Check recovery options
          </button>
        </form>
      )}
    </div>
  );
}
