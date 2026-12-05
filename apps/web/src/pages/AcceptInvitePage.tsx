import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiFetch } from '../lib/api';

interface InviteDetails {
  email: string;
  fullName: string;
  specialtyName: string;
  qualification: string;
  consultationRoom: string;
  expiresAt: string;
}

export function AcceptInvitePage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';
  const { acceptInvite } = useAuth();
  const navigate = useNavigate();

  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [bio, setBio] = useState('');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: ['invitation', token],
    queryFn: () =>
      apiFetch<{ invitation: InviteDetails }>(
        `/auth/invitations/validate?token=${encodeURIComponent(token)}`,
        { skipAuthRefresh: true },
      ),
    enabled: token.length >= 10,
    retry: false,
  });

  if (!token || token.length < 10) {
    return (
      <div className="max-w-md mx-auto mt-8 bg-white border border-[#E2E8F0] rounded-lg p-6">
        <h1 className="text-lg font-semibold text-[#17212B]">Invalid Invitation</h1>
        <p className="mt-2 text-sm text-[#52606D]">
          The invitation link is missing or incomplete. Please check the link in your email.
        </p>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="max-w-md mx-auto mt-8 bg-white border border-[#E2E8F0] rounded-lg p-6 text-sm text-[#52606D]">
        Verifying invitation...
      </div>
    );
  }

  if (error || !data) {
    const msg = error instanceof ApiError ? error.message : 'Invitation is invalid or expired';
    return (
      <div className="max-w-md mx-auto mt-8 bg-white border border-[#E2E8F0] rounded-lg p-6">
        <h1 className="text-lg font-semibold text-[#17212B]">Invitation Unavailable</h1>
        <p className="mt-2 text-sm text-[#991B1B]">{msg}</p>
      </div>
    );
  }

  const inv = data.invitation;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setSubmitting(true);
    try {
      await acceptInvite({ token, password, phone: phone || undefined, bio: bio || undefined });
      navigate('/doctor/schedule', { replace: true });
    } catch (err) {
      setSubmitError(err instanceof ApiError ? err.message : 'Failed to accept invitation');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-md mx-auto mt-8 surface-3d-elevated rounded-xl p-6">
      <h1 className="text-xl font-semibold text-[#17212B]">Accept Doctor Invitation</h1>
      <p className="mt-1 text-sm text-[#52606D]">
        Complete your account setup for <span className="font-medium text-[#17212B]">{inv.fullName}</span>.
      </p>

      <div className="mt-4 p-3 rounded-md bg-[#F7F8FA] border border-[#E2E8F0] text-sm space-y-1">
        <div>
          <span className="text-[#52606D]">Email:</span>{' '}
          <span className="font-medium text-[#17212B]">{inv.email}</span>
        </div>
        <div>
          <span className="text-[#52606D]">Specialty:</span>{' '}
          <span className="font-medium text-[#17212B]">{inv.specialtyName}</span>
        </div>
        {inv.consultationRoom && (
          <div>
            <span className="text-[#52606D]">Room:</span>{' '}
            <span className="font-medium text-[#17212B]">{inv.consultationRoom}</span>
          </div>
        )}
      </div>

      {submitError && (
        <div
          role="alert"
          className="mt-4 p-3 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]"
        >
          {submitError}
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-5 space-y-4">
        <div>
          <label htmlFor="inv-password" className="block text-sm font-medium text-[#17212B]">
            Choose Password
          </label>
          <input
            id="inv-password"
            type="password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md"
            placeholder="At least 8 characters"
          />
        </div>

        <div>
          <label htmlFor="inv-phone" className="block text-sm font-medium text-[#17212B]">
            Phone (optional)
          </label>
          <input
            id="inv-phone"
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className="mt-1 w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md"
          />
        </div>

        <div>
          <label htmlFor="inv-bio" className="block text-sm font-medium text-[#17212B]">
            Short Bio (optional)
          </label>
          <textarea
            id="inv-bio"
            rows={3}
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            className="mt-1 w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-md"
            placeholder="Brief clinical background for patients"
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="w-full py-2 px-4 text-sm font-medium btn-3d-primary disabled:opacity-60 rounded-md cursor-pointer"
        >
          {submitting ? 'Activating account...' : 'Activate Doctor Account'}
        </button>
      </form>
    </div>
  );
}
