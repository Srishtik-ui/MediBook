import { useState, type InputHTMLAttributes } from 'react';
import { Eye, EyeOff } from 'lucide-react';

interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  id: string;
}

/**
 * Accessible password input with a keyboard-focusable show/hide visibility toggle.
 */
export function PasswordInput({ id, className = '', ...rest }: PasswordInputProps) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative mt-1">
      <input
        id={id}
        type={visible ? 'text' : 'password'}
        className={`w-full px-3 py-2 pr-10 text-sm bg-white border border-[#CBD5E1] rounded-md ${className}`}
        {...rest}
      />
      <button
        type="button"
        onClick={() => setVisible((prev) => !prev)}
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        aria-controls={id}
        className="absolute inset-y-0 right-0 px-2.5 flex items-center text-[#52606D] hover:text-[#17212B] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#10847E] rounded-r-md cursor-pointer"
      >
        {visible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
      </button>
    </div>
  );
}
