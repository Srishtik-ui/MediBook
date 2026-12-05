import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../lib/api';

export function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();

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
      await register({ fullName, email, phone: phone || undefined, password });
      navigate('/', { replace: true });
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
        Create a patient account to book in-person clinic visits.
      </p>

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
            Phone (optional)
          </label>
          <input
            id="reg-phone"
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className="mt-1 w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md"
            placeholder="+91 98200 00000"
          />
        </div>

        <div>
          <label htmlFor="reg-password" className="block text-sm font-medium text-[#17212B]">
            Password
          </label>
          <input
            id="reg-password"
            type="password"
            required
            minLength={8}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md"
            placeholder="At least 8 characters"
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="w-full py-2 px-4 text-sm font-medium btn-3d-primary disabled:opacity-60 rounded-md cursor-pointer"
        >
          {submitting ? 'Creating account...' : 'Create account'}
        </button>
      </form>

      <p className="mt-5 text-sm text-[#52606D] text-center">
        Already registered?{' '}
        <Link to="/login" className="font-medium text-[#0F766E] hover:underline">
          Sign in
        </Link>
      </p>
    </div>
  );
}
