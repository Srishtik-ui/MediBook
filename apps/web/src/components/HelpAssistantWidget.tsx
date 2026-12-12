import React, { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Bot, MessageCircleQuestion, Send, Sparkles, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { apiFetch } from '../lib/api';
import { formatClinicDateTime, getClinicDateFromUtc } from '../lib/time';

interface AssistantDoctor {
  id: number;
  fullName: string;
  specialty: { id: number; name: string; slug: string };
  qualification: string;
  consultationRoom: string;
  consultationFeeInr?: number;
  nextAvailableUtc: string | null;
}

interface ChatAction {
  label: string;
  to: string;
}

interface ChatMessage {
  id: string;
  sender: 'assistant' | 'user';
  text: string;
  actions?: ChatAction[];
}

const QUICK_PROMPTS = [
  'Fee & payment options?',
  'Doctor for chest pain or BP?',
  'Doctor for skin or child fever?',
  'How to reschedule or cancel?',
  'Registration & sign-in help',
];

interface SpecialtyRule {
  slug: string;
  label: string;
  keywords: string[];
}

const SPECIALTY_RULES: SpecialtyRule[] = [
  {
    slug: 'cardiology',
    label: 'Cardiology',
    keywords: ['heart', 'chest', 'cardio', 'bp', 'blood pressure', 'ecg', 'palpitation', 'dil'],
  },
  {
    slug: 'orthopedics',
    label: 'Orthopedics',
    keywords: ['bone', 'joint', 'knee', 'back', 'spine', 'fracture', 'ortho', 'shoulder', 'haddi', 'dard'],
  },
  {
    slug: 'pediatrics',
    label: 'Pediatrics',
    keywords: ['child', 'kid', 'baby', 'infant', 'pediatric', 'vaccination', 'bacha', 'bachche'],
  },
  {
    slug: 'dermatology',
    label: 'Dermatology',
    keywords: ['skin', 'rash', 'acne', 'allergy', 'hair', 'itch', 'derma', 'pimple', 'khujli'],
  },
  {
    slug: 'general-medicine',
    label: 'General Medicine',
    keywords: ['fever', 'cold', 'cough', 'flu', 'bukhar', 'diabetes', 'checkup', 'weakness', 'headache', 'general'],
  },
];

function buildDoctorLink(doc: AssistantDoctor): string {
  if (!doc.nextAvailableUtc) return `/doctors/${doc.id}/book`;
  return `/doctors/${doc.id}/book?date=${getClinicDateFromUtc(doc.nextAvailableUtc)}`;
}

function getFeeSummary(doctors: AssistantDoctor[]): string {
  const fees = Array.from(
    new Set(
      doctors
        .map((d) => d.consultationFeeInr)
        .filter((f): f is number => typeof f === 'number' && Number.isFinite(f)),
    ),
  );
  if (fees.length === 0) return '₹500';
  if (fees.length === 1) return `₹${fees[0]}`;
  return `₹${Math.min(...fees)}–₹${Math.max(...fees)}`;
}

function generateAssistantReply(
  query: string,
  doctors: AssistantDoctor[],
): Omit<ChatMessage, 'id' | 'sender'> {
  const q = query.trim().toLowerCase();
  const feeSummary = getFeeSummary(doctors);

  // 1. Direct doctor name match
  const matchedByName = doctors.filter((d) => {
    const clean = d.fullName.toLowerCase().replace(/^dr\.?\s*/, '');
    return clean.split(/\s+/).some((part) => part.length > 2 && q.includes(part));
  });
  if (matchedByName.length > 0) {
    const lines = matchedByName.map((d) => {
      const nextSlot = d.nextAvailableUtc
        ? `next slot ${formatClinicDateTime(d.nextAvailableUtc)} IST`
        : 'check calendar for upcoming dates';
      return `• ${d.fullName} (${d.specialty.name}) — ${d.consultationRoom || 'Clinic Room'}, ₹${d.consultationFeeInr ?? 500} fee, ${nextSlot}.`;
    });
    return {
      text: `Here are the details for your requested doctor:\n${lines.join('\n')}`,
      actions: matchedByName.slice(0, 2).map((d) => ({
        label: `Book ${d.fullName}`,
        to: buildDoctorLink(d),
      })),
    };
  }

  // 2. Symptom / specialty recommendation
  const matchedRules = SPECIALTY_RULES.filter((r) => r.keywords.some((kw) => q.includes(kw)));
  if (matchedRules.length > 0) {
    const slugs = new Set(matchedRules.map((r) => r.slug));
    const recommended = doctors.filter((d) => slugs.has(d.specialty.slug));
    const specialtyLabel = matchedRules.map((r) => r.label).join(' / ');
    if (recommended.length > 0) {
      const lines = recommended.map((d) => {
        const nextSlot = d.nextAvailableUtc
          ? `Next slot: ${formatClinicDateTime(d.nextAvailableUtc)} IST`
          : 'Check availability';
        return `• ${d.fullName} (${d.specialty.name}, ${d.consultationRoom}) — ${nextSlot}`;
      });
      return {
        text: `For ${specialtyLabel} concerns, I suggest consulting:\n${lines.join('\n')}\n\nEach 30-minute in-person visit has a ${feeSummary} consultation fee.`,
        actions: recommended.slice(0, 2).map((d) => ({
          label: `Book ${d.fullName}`,
          to: buildDoctorLink(d),
        })),
      };
    }
  }

  // 3. Fee / payment queries
  if (/(fee|price|cost|500|rupee|inr|pay|payment|upi|card|netbanking|kitna|paisa|charge)/.test(q)) {
    return {
      text: `In-person 30-minute clinic consultations at MediBook have a ${feeSummary} consultation fee with ₹0 convenience charges. Inside the Book Appointment checkout page, you can pay using UPI, Card, NetBanking, or choose Pay at Clinic reception.`,
      actions: [{ label: 'Browse Doctors', to: '/' }],
    };
  }

  // 4. Reschedule / Cancel / Refund queries
  if (/(reschedule|cancel|refund|change slot|shift|previous|history)/.test(q)) {
    return {
      text: 'Open My Appointments from the top navigation bar to view upcoming visits and booking history:\n• Reschedule: Pick a new slot without paying again (your original consultation fee carries forward).\n• Cancel: Online paid bookings automatically transition to Refunded.',
      actions: [{ label: 'Open My Appointments', to: '/patient' }],
    };
  }

  // 5. Registration / Login / Forgot password queries
  if (/(otp|phone|mobile|register|signup|sign in|login|password|forgot|privacy)/.test(q)) {
    return {
      text: 'During Patient Registration, enter your full name, email, mandatory mobile number, and password (at least 8 characters). Your details follow our Privacy Notice. If you forget your password, use "Forgot password?" on the Sign in page.',
      actions: [
        { label: 'Register', to: '/register' },
        { label: 'Sign in', to: '/login' },
        { label: 'Privacy Notice', to: '/privacy' },
      ],
    };
  }

  // 6. Clinic room / timing / how to book
  if (/(room|time|timing|hours|ist|how|book|kaise|doctor|specialist)/.test(q)) {
    const availableCount = doctors.filter((d) => Boolean(d.nextAvailableUtc)).length;
    return {
      text: `MediBook offers 30-minute in-person clinic consultations in Asia/Kolkata (IST). Currently ${availableCount} doctors have upcoming slots listed on the directory. Select a doctor, choose a date and time slot, and sign in to confirm your visit.`,
      actions: [{ label: 'Find a Doctor', to: '/' }],
    };
  }

  return {
    text: `I can help you find the right specialist by symptoms (Cardiology, Orthopedics, Pediatrics, Dermatology, General Medicine), check consultation fees (${feeSummary}), guide you through registration, or help with rescheduling and cancellations. Ask me anything!`,
    actions: [
      { label: 'Find a Doctor', to: '/' },
      { label: 'My Appointments', to: '/patient' },
    ],
  };
}

export function HelpAssistantWidget() {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      sender: 'assistant',
      text: 'Hi! I am the MediBook Help Assistant. Ask me about symptoms & doctor suggestions, consultation fees & payment options, registration, or rescheduling.',
    },
  ]);

  const scrollRef = useRef<HTMLDivElement | null>(null);

  const doctorsQuery = useQuery({
    queryKey: ['assistant-doctors'],
    queryFn: () => apiFetch<{ doctors: AssistantDoctor[] }>('/doctors'),
    staleTime: 60_000,
    enabled: open,
  });

  useEffect(() => {
    if (open && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const submitQuery = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      sender: 'user',
      text: trimmed,
    };
    const reply = generateAssistantReply(trimmed, doctorsQuery.data?.doctors ?? []);
    const botMsg: ChatMessage = {
      id: `a-${Date.now() + 1}`,
      sender: 'assistant',
      text: reply.text,
      actions: reply.actions,
    };
    setMessages((prev) => [...prev, userMsg, botMsg]);
    setDraft('');
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitQuery(draft);
  };

  return (
    <div className="fixed bottom-20 sm:bottom-5 right-4 sm:right-5 z-40">
      {open ? (
        <section
          role="dialog"
          aria-label="MediBook Help Assistant"
          className="w-[calc(100vw-2rem)] sm:w-96 max-h-[520px] flex flex-col rounded-2xl bg-white border border-[#A4D8D6] shadow-[0_16px_40px_rgba(16,132,126,0.2)] overflow-hidden"
        >
          {/* Header */}
          <div className="shrink-0 bg-gradient-to-r from-[#0C6E69] via-[#10847E] to-[#0D9488] text-white px-4 py-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-white/15 border border-white/25 flex items-center justify-center">
                <Bot className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold leading-tight">MediBook Assistant</h2>
                <p className="text-[11px] text-white/85 flex items-center gap-1">
                  <Sparkles className="w-3 h-3" />
                  <span>Instant clinic &amp; booking help</span>
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close help assistant"
              className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Quick Suggestion Chips */}
          <div className="shrink-0 px-3 py-2.5 bg-[#F8FAFC] border-b border-[#E2E8F0] flex gap-1.5 overflow-x-auto overflow-y-hidden">
            {QUICK_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                onClick={() => submitQuery(prompt)}
                className="shrink-0 px-2.5 py-1 text-[11px] font-medium rounded-full bg-[#EEF9F8] text-[#10847E] border border-[#A4D8D6] hover:bg-[#D6F1EE] cursor-pointer"
              >
                {prompt}
              </button>
            ))}
          </div>

          {/* Messages */}
          <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3 bg-[#F4F7FB]">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${
                  msg.sender === 'user' ? 'items-end' : 'items-start'
                }`}
              >
                <div
                  className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-line ${
                    msg.sender === 'user'
                      ? 'bg-[#10847E] text-white rounded-br-sm'
                      : 'bg-white text-[#1E293B] border border-[#DCE3EB] rounded-bl-sm shadow-xs'
                  }`}
                >
                  {msg.text}
                </div>
                {msg.actions && msg.actions.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {msg.actions.map((action) => (
                      <Link
                        key={`${msg.id}-${action.to}-${action.label}`}
                        to={action.to}
                        onClick={() => setOpen(false)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#EEF9F8] text-[#10847E] border border-[#A4D8D6] text-[11px] font-semibold hover:bg-[#D6F1EE]"
                      >
                        <span>{action.label}</span>
                        <ArrowUpRight className="w-3 h-3" />
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Input */}
          <form
            onSubmit={handleFormSubmit}
            className="shrink-0 p-2.5 bg-white border-t border-[#E2E8F0] flex items-center gap-2"
          >
            <label htmlFor="assistant-input" className="sr-only">
              Ask MediBook Help Assistant
            </label>
            <input
              id="assistant-input"
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Ask about doctors, fee, login, booking..."
              className="flex-1 min-w-0 px-3 py-2 text-xs bg-[#F8FAFC] border border-[#CBD5E1] rounded-xl focus:outline-none focus:border-[#10847E]"
            />
            <button
              type="submit"
              disabled={!draft.trim()}
              aria-label="Send message"
              className="p-2 rounded-xl btn-3d-primary disabled:opacity-50 cursor-pointer shrink-0"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </section>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open MediBook Help Assistant"
          className="inline-flex items-center gap-2 px-4 py-3 rounded-full bg-gradient-to-r from-[#0C6E69] to-[#10847E] text-white text-xs sm:text-sm font-semibold shadow-[0_8px_24px_rgba(16,132,126,0.32)] hover:brightness-105 cursor-pointer"
        >
          <MessageCircleQuestion className="w-4 h-4" />
          <span>Need Help?</span>
        </button>
      )}
    </div>
  );
}
