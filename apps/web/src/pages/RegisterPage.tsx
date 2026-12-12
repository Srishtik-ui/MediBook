import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { BookingContextSummary } from '../components/BookingContextSummary';
import { PasswordInput } from '../components/PasswordInput';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../lib/api';
import {
  buildBookingReturnPath,
  readPendingBooking,
  type PendingBookingContext,
} from '../lib/bookingHandoff';

export function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const routeState = location.state as {
    from?: string;
    bookingContext?: PendingBookingContext;
  } | null;
  const from = routeState?.from;
  const bookingContext = routeState?.bookingContext ?? readPendingBooking();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await register({
        fullName,
        email,
        phone: phone.trim(),
        password,
      });
      if (from && from.startsWith('/') && !from.startsWith('//') && !from.startsWith('/admin') && !from.startsWith('/doctor')) {
        navigate(from, { replace: true });
        return;
      }
      if (bookingContext) {
        navigate(buildBookingReturnPath(bookingContext), { replace: true });
        return;
      }
      navigate('/patient', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to register');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-md mx-auto mt-8 surface-3d-elevated rounded-xl p-6">
      <h1 className="text-xl font-semibold text-[#17212B]">Patient Registration</h1>
      <p className="mt-1 text-sm text-[#52606D]">
        {bookingContext
          ? 'Create your patient account to restore your selected slot and complete checkout.'
          : 'Create a patient account to book in-person clinic visits.'}
      </p>

      {bookingContext && <BookingContextSummary booking={bookingContext} />}

      {error && (
        <div
          role="alert"
          className="mt-4 p-3 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-5 space-y-4">
        <div>
          <label htmlFor="reg-name" className="block text-sm font-medium text-[#17212B]">
            Full name
          </label>
          <input
            id="reg-name"
            type="text"
            required
            minLength={2}
            autoComplete="name"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="mt-1 w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md"
            placeholder="Aarav Sharma"
          />
        </div>

        <div>
          <label htmlFor="reg-email" className="block text-sm font-medium text-[#17212B]">
            Email
          </label>
          <input
            id="reg-email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md"
            placeholder="aarav@example.com"
          />
        </div>

        <div>
          <label htmlFor="reg-phone" className="block text-sm font-medium text-[#17212B]">
            Phone number <span className="text-[#DC2626]">*</span>
          </label>
          <input
            id="reg-phone"
            type="tel"
            required
            autoComplete="tel"
            aria-describedby="reg-phone-help"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className="mt-1 w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md"
            placeholder="+91 98200 12345"
          />
          <p id="reg-phone-help" className="mt-1 text-xs text-[#52606D]">
            Required. Enter a 10-digit mobile number or international format for clinic visit
            coordination.
          </p>
        </div>

        <div>
          <label htmlFor="reg-password" className="block text-sm font-medium text-[#17212B]">
            Password
          </label>
          <PasswordInput
            id="reg-password"
            required
            minLength={8}
            autoComplete="new-password"
            aria-describedby="reg-password-rules"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <p id="reg-password-rules" className="mt-1 text-xs text-[#52606D]">
            Must be at least 8 characters long and cannot be blank whitespace.
          </p>
        </div>

        <p className="text-xs text-[#52606D] leading-relaxed bg-[#F8FAFC] border border-[#DCE3EB] rounded-lg p-3">
          By creating an account, you acknowledge our{' '}
          <Link
            to="/privacy"
            state={{ returnTo: '/register', from, bookingContext }}
            className="font-medium text-[#10847E] underline"
          >
            Privacy Notice
          </Link>
          . Your email, phone number, and booking details are used only to manage clinic
          appointments and notifications.
        </p>

        <button
          type="submit"
          disabled={submitting}
          className="w-full py-2 px-4 text-sm font-medium btn-3d-primary disabled:opacity-60 rounded-md cursor-pointer"
        >
          {submitting
            ? 'Creating account...'
            : bookingContext
              ? 'Create account & continue booking'
              : 'Create account'}
        </button>
      </form>

      <p className="mt-5 text-sm text-[#52606D] text-center">
        Already registered?{' '}
        <Link
          to="/login"
          state={{ from, bookingContext }}
          className="font-medium text-[#0F766E] hover:underline"
        >
          Sign in
        </Link>
      </p>
    </div>
  );
}
