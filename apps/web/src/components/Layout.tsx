import React from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { Calendar, LogOut, Stethoscope, User as UserIcon } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { HelpAssistantWidget } from './HelpAssistantWidget';

export function Layout({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    `px-3 py-1.5 rounded-md text-sm font-medium ${
      isActive
        ? 'bg-[#EEF9F8] text-[#10847E] border border-[#A4D8D6] badge-3d'
        : 'text-[#4F585E] hover:text-[#30363C] hover:bg-[#F4F7FB]'
    }`;

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F7FB] text-[#30363C]">
      <header className="bg-white/95 backdrop-blur-sm border-b border-[#DCE3EB] shadow-[0_2px_10px_-4px_rgba(23,33,43,0.08)] sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-6">
            <Link
              to="/"
              className="flex items-center gap-2.5 font-semibold text-[#30363C] tracking-tight group"
            >
              <span
                className="w-8 h-8 rounded-lg bg-[#10847E] text-white flex items-center justify-center transition-transform group-hover:-translate-y-0.5"
                style={{
                  boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.28), 0 3px 0 #095551, 0 6px 12px -4px rgba(16,132,126,0.4)',
                }}
              >
                <Stethoscope className="w-4 h-4" />
              </span>
              <span>MediBook</span>
            </Link>

            <nav aria-label="Main navigation" className="hidden sm:flex items-center gap-1">
              <NavLink to="/" end className={navLinkClass}>
                Find a Doctor
              </NavLink>
              {!user && (
                <NavLink to="/admin" className={navLinkClass}>
                  Admin Panel
                </NavLink>
              )}
              {user?.role === 'PATIENT' && (
                <NavLink to="/patient" className={navLinkClass}>
                  My Appointments
                </NavLink>
              )}
              {user?.role === 'DOCTOR' && (
                <>
                  <NavLink to="/doctor" end className={navLinkClass}>
                    Today&apos;s Agenda
                  </NavLink>
                  <NavLink to="/doctor/schedule" className={navLinkClass}>
                    Hours &amp; Time Off
                  </NavLink>
                </>
              )}
              {user?.role === 'ADMIN' && (
                <NavLink to="/admin" className={navLinkClass}>
                  Clinic Admin
                </NavLink>
              )}
            </nav>
          </div>

          <div className="flex items-center gap-3">
            {user ? (
              <>
                <div className="hidden md:flex items-center gap-2 text-sm text-[#52606D]">
                  <UserIcon className="w-4 h-4" />
                  <span className="font-medium text-[#17212B]">{user.fullName}</span>
                  <span className="text-xs px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#52606D] border border-[#E2E8F0]">
                    {user.role}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-md btn-3d-secondary cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign out</span>
                </button>
              </>
            ) : (
              <div className="flex items-center gap-2">
                <Link
                  to="/login"
                  className="px-3 py-1.5 text-sm font-medium text-[#17212B] hover:bg-[#F1F5F9] rounded-md"
                >
                  Sign in
                </Link>
                <Link
                  to="/register"
                  className="px-3 py-1.5 text-sm font-medium rounded-md btn-3d-primary"
                >
                  Register
                </Link>
              </div>
            )}
          </div>
        </div>

        {/* Mobile navigation */}
        <nav
          aria-label="Mobile navigation"
          className="sm:hidden border-t border-[#E2E8F0] px-4 py-2 flex items-center gap-2 overflow-x-auto"
        >
          <NavLink to="/" end className={navLinkClass}>
            Doctors
          </NavLink>
          {!user && (
            <NavLink to="/admin" className={navLinkClass}>
              Admin Panel
            </NavLink>
          )}
          {user?.role === 'PATIENT' && (
            <NavLink to="/patient" className={navLinkClass}>
              <span className="inline-flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5" />
                Appointments
              </span>
            </NavLink>
          )}
          {user?.role === 'DOCTOR' && (
            <>
              <NavLink to="/doctor" end className={navLinkClass}>
                Agenda
              </NavLink>
              <NavLink to="/doctor/schedule" className={navLinkClass}>
                Hours &amp; Leave
              </NavLink>
            </>
          )}
          {user?.role === 'ADMIN' && (
            <NavLink to="/admin" className={navLinkClass}>
              Admin
            </NavLink>
          )}
        </nav>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6">{children}</main>

      <footer className="border-t border-[#DCE3EB] bg-white/80 py-3">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-wrap items-center justify-between gap-2 text-xs text-[#52606D]">
          <span>MediBook — Clinic Appointment System</span>
          <div className="flex items-center gap-4">
            <Link to="/" className="hover:text-[#17212B]">
              Find a Doctor
            </Link>
            <Link to="/privacy" className="hover:text-[#17212B]">
              Privacy Notice
            </Link>
            <Link to="/doctor" className="hover:text-[#17212B]">
              Doctor Portal
            </Link>
            <Link to="/admin" className="hover:text-[#30363C] font-medium text-[#10847E]">
              Admin Panel
            </Link>
          </div>
        </div>
      </footer>

      <HelpAssistantWidget />
    </div>
  );
}
