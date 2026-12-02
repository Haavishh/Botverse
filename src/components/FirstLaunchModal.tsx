import { useState, type FormEvent } from 'react';
import { Mail, Sparkles } from 'lucide-react';
import type { OnboardingAnswers } from '../types/botverse';

interface FirstLaunchModalProps {
  open: boolean;
  defaultEmail?: string;
  recipientEmail?: string;
  onSubmit: (answers: OnboardingAnswers) => Promise<void>;
  onSkip: () => Promise<void>;
}

const GOAL_OPTIONS = [
  'Coding & Software Architecture',
  'Multi-Bot Team Automation',
  'Research & Knowledge Base',
  'Local Offline AI (Ollama / GGUF)',
  'Mixed Daily Workflow',
];

const EXPERIENCE_OPTIONS = ['Beginner / Exploring', 'App Builder', 'Senior Engineer', 'Team Lead / Manager'];

const ROUTING_OPTIONS = [
  'Auto (Smart Tiered — Neon + Hydrogen)',
  'Low-RAM / Fast Tier Focus (4GB-8GB)',
  'Strict Free Tier Only',
  'High-End Workstation / Local AI',
];

export function FirstLaunchModal({
  open,
  defaultEmail = '',
  recipientEmail = 'sharplife.business@gmail.com',
  onSubmit,
  onSkip,
}: FirstLaunchModalProps) {
  const [userName, setUserName] = useState('');
  const [userEmail, setUserEmail] = useState(defaultEmail);
  const [primaryGoal, setPrimaryGoal] = useState(GOAL_OPTIONS[0]);
  const [preferredStack, setPreferredStack] = useState('');
  const [experienceLevel, setExperienceLevel] = useState(EXPERIENCE_OPTIONS[1]);
  const [hardwareProfile, setHardwareProfile] = useState('Auto-detected');
  const [routingPreference, setRoutingPreference] = useState(ROUTING_OPTIONS[0]);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState('');

  if (!open) return null;

  const handleSubmit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (submitting) return;
    setErrorText('');
    setSubmitting(true);
    try {
      await onSubmit({
        userName,
        userEmail,
        primaryGoal,
        preferredStack,
        experienceLevel,
        hardwareProfile,
        routingPreference,
        notes,
      });
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Failed to save your setup answers.');
      setSubmitting(false);
    }
  };

  const handleSkip = async () => {
    if (submitting) return;
    setSubmitting(true);
    setErrorText('');
    try {
      await onSkip();
    } catch {
      setSubmitting(false);
    }
  };

  return (
    <div
      id="first-launch-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="first-launch-title"
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/65 px-4 py-6 backdrop-blur-[3px]"
    >
      <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-[#d6d2c7] bg-[#f7f6f2] p-6 text-[#1c1d21] shadow-2xl dark:border-[#272a33] dark:bg-[#141519] dark:text-[#e4e5e9]">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#325dc8]/12 text-[#325dc8] dark:bg-[#4f80e8]/18 dark:text-[#6b9bff]">
            <Sparkles className="h-5 w-5" />
          </div>
          <div>
            <h2 id="first-launch-title" className="text-base font-semibold tracking-tight">
              Welcome to Botverse — Quick First-Launch Setup
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[#5c606c] dark:text-[#969aa6]">
              Answer a few quick questions to personalize your workspace and knowledge setup.
            </p>
          </div>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="fl-name" className="block text-[11px] font-medium text-[#525560] dark:text-[#9ea3b0]">
                1. Your Name or Handle (optional)
              </label>
              <input
                id="fl-name"
                type="text"
                value={userName}
                onChange={(e) => setUserName(e.target.value)}
                placeholder="e.g. Alex"
                className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-white px-3 text-xs text-[#1c1d21] placeholder:text-[#8b909d] focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#191b21] dark:text-[#e4e5e9]"
              />
            </div>

            <div>
              <label htmlFor="fl-email" className="block text-[11px] font-medium text-[#525560] dark:text-[#9ea3b0]">
                2. Your Email (optional, saved to Settings)
              </label>
              <input
                id="fl-email"
                type="email"
                value={userEmail}
                onChange={(e) => setUserEmail(e.target.value)}
                placeholder="you@example.com"
                className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-white px-3 text-xs text-[#1c1d21] placeholder:text-[#8b909d] focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#191b21] dark:text-[#e4e5e9]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="fl-goal" className="block text-[11px] font-medium text-[#525560] dark:text-[#9ea3b0]">
                3. Primary Use Case
              </label>
              <select
                id="fl-goal"
                value={primaryGoal}
                onChange={(e) => setPrimaryGoal(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-white px-2.5 text-xs text-[#1c1d21] focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#191b21] dark:text-[#e4e5e9]"
              >
                {GOAL_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="fl-exp" className="block text-[11px] font-medium text-[#525560] dark:text-[#9ea3b0]">
                4. Experience Level
              </label>
              <select
                id="fl-exp"
                value={experienceLevel}
                onChange={(e) => setExperienceLevel(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-white px-2.5 text-xs text-[#1c1d21] focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#191b21] dark:text-[#e4e5e9]"
              >
                {EXPERIENCE_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="fl-stack" className="block text-[11px] font-medium text-[#525560] dark:text-[#9ea3b0]">
                5. Preferred Languages / Tech Stack
              </label>
              <input
                id="fl-stack"
                type="text"
                value={preferredStack}
                onChange={(e) => setPreferredStack(e.target.value)}
                placeholder="e.g. Python, TypeScript, React, Linux"
                className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-white px-3 text-xs text-[#1c1d21] placeholder:text-[#8b909d] focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#191b21] dark:text-[#e4e5e9]"
              />
            </div>

            <div>
              <label htmlFor="fl-routing" className="block text-[11px] font-medium text-[#525560] dark:text-[#9ea3b0]">
                6. Routing & Hardware Profile
              </label>
              <select
                id="fl-routing"
                value={routingPreference}
                onChange={(e) => {
                  setRoutingPreference(e.target.value);
                  setHardwareProfile(e.target.value.includes('4GB') ? '4GB-8GB Compact' : 'Standard / High-End');
                }}
                className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-white px-2.5 text-xs text-[#1c1d21] focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#191b21] dark:text-[#e4e5e9]"
              >
                {ROUTING_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="fl-notes" className="block text-[11px] font-medium text-[#525560] dark:text-[#9ea3b0]">
              7. What would you like your bots to help build first? (optional)
            </label>
            <textarea
              id="fl-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Share project goals, requested features, or feedback..."
              className="mt-1 w-full rounded-lg border border-[#d6d2c7] bg-white px-3 py-2 text-xs text-[#1c1d21] placeholder:text-[#8b909d] focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#191b21] dark:text-[#e4e5e9]"
            />
          </div>

          <div className="flex items-start gap-2 rounded-xl border border-[#d6d2c7] bg-[#efede6] px-3 py-2 text-[11px] text-[#525560] dark:border-[#252831] dark:bg-[#1a1c22] dark:text-[#969aa6]">
            <Mail className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#325dc8] dark:text-[#6b9bff]" />
            <span>
              Your compiled answers are saved locally and dispatched asynchronously in the background to{' '}
              <span className="font-mono text-[#1c1d21] dark:text-[#e4e5e9]">{recipientEmail}</span>.
            </span>
          </div>

          {errorText && (
            <p className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">{errorText}</p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleSkip()}
              className="rounded-lg border border-[#d6d2c7] px-3.5 py-2 text-xs font-medium text-[#525560] hover:bg-[#e8e5dc] disabled:opacity-50 dark:border-[#2a2d37] dark:text-[#a2a7b4] dark:hover:bg-[#232630]"
            >
              Skip for Now
            </button>
            <button
              id="btn-submit-first-launch"
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-[#325dc8] px-4 py-2 text-xs font-medium text-white hover:bg-[#284ead] disabled:opacity-50 dark:bg-[#4f80e8]"
            >
              {submitting ? 'Compiling & Saving...' : 'Save & Start Botverse'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
