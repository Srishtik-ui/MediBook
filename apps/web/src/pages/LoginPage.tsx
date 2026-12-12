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

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const routeState = location.state as {
    from?: string;
    bookingContext?: PendingBookingContext;
  } | null;
  const from = routeState?.from;
  const bookingContext =
    from === '/admin' || from === '/doctor'
      ? null
      : (routeState?.bookingContext ?? readPendingBooking());

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const user = await login(email, password);
      if (user.role === 'ADMIN') {
        navigate('/admin', { replace: true });
        return;
      }
      if (user.role === 'DOCTOR') {
        navigate(from?.startsWith('/doctor') ? from : '/doctor', { replace: true });
        return;
      }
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
      setError(err instanceof ApiError ? err.message : 'Unable to sign in');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-md mx-auto mt-8 surface-3d-elevated rounded-xl p-6">
      <h1 className="text-xl font-semibold text-[#17212B]">
        {from === '/admin' ? 'Sign in to Admin Panel' : 'Sign in to MediBook'}
      </h1>
      <p className="mt-1 text-sm text-[#52606D]">
        {from === '/admin'
          ? 'Sign in with a Clinic Admin account to manage doctors and appointments.'
          : bookingContext
            ? 'Sign in to restore your selected appointment slot and complete checkout.'
            : 'Access your appointments, schedule, or clinic admin dashboard.'}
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
          <label htmlFor="login-email" className="block text-sm font-medium text-[#17212B]">
            Email
          </label>
          <input
            id="login-email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md"
            placeholder="you@example.com"
          />
        </div>

        <div>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="login-password" className="block text-sm font-medium text-[#17212B]">
              Password
            </label>
            <Link
              to="/forgot-password"
              state={{ from, bookingContext }}
              className="text-xs font-medium text-[#10847E] hover:underline"
            >
              Forgot password?
            </Link>
          </div>
          <PasswordInput
            id="login-password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="w-full py-2 px-4 text-sm font-medium btn-3d-primary disabled:opacity-60 rounded-md cursor-pointer"
        >
          {submitting ? 'Signing in...' : bookingContext ? 'Sign in & continue booking' : 'Sign in'}
        </button>
      </form>

      <p className="mt-5 text-sm text-[#52606D] text-center">
        New patient?{' '}
        <Link
          to="/register"
          state={{ from, bookingContext }}
          className="font-medium text-[#0F766E] hover:underline"
        >
          Create an account
        </Link>
      </p>
    </div>
  );
}
