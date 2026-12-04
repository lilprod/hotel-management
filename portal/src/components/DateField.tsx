import { useEffect, useRef, useState } from 'react';
import type { AriaAttributes } from 'react';
import { useTranslation } from 'react-i18next';

import { inputToIso, isoToInput } from '../lib/dates';
import { Icon } from './Icon';

interface DateFieldProps extends Pick<AriaAttributes, 'aria-invalid' | 'aria-describedby'> {
  id: string;
  /** ISO day (`YYYY-MM-DD`) or ''. */
  value: string;
  /** Called with an ISO day, or '' while the text is not a complete real date. */
  onChange: (iso: string) => void;
  /** ISO day: earliest day offered by the calendar. */
  min?: string;
  name?: string;
  onBlur?: () => void;
  required?: boolean;
}

/** `10012027` or `10/01/2027` typed so far, slashes inserted as the guest types. */
function mask(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  const parts = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean);
  return parts.join('/');
}

/**
 * Localized day field: typed as DD/MM/YYYY (FR and EN alike, no month/day ambiguity), with the
 * native calendar one tap away. The native `<input type="date">` alone follows the browser's
 * regional format, which showed US dates on French pages. Light: no date library.
 */
export function DateField({
  id,
  value,
  onChange,
  min,
  name,
  onBlur,
  required,
  ...aria
}: DateFieldProps) {
  const { t, i18n } = useTranslation();
  const [text, setText] = useState(() => isoToInput(value));
  const picker = useRef<HTMLInputElement>(null);

  // Follows the value when it changes from outside (calendar, search bar moving the departure).
  useEffect(() => {
    setText((current) => (inputToIso(current) === value ? current : isoToInput(value)));
  }, [value]);

  return (
    <span className="date-field">
      <input
        id={id}
        {...(name ? { name } : {})}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        lang={i18n.language}
        placeholder={t('common:dateFormat')}
        maxLength={10}
        value={text}
        required={required}
        {...aria}
        onChange={(e) => {
          const next = mask(e.target.value);
          setText(next);
          onChange(inputToIso(next));
        }}
        onBlur={onBlur}
      />
      <button
        type="button"
        className="date-field-button"
        aria-label={t('common:openCalendar')}
        onClick={() => {
          const el = picker.current;
          if (!el) return;
          if (typeof el.showPicker === 'function') el.showPicker();
          else el.focus();
        }}
      >
        <Icon name="calendar" size={18} />
      </button>
      <input
        ref={picker}
        type="date"
        className="date-field-native"
        tabIndex={-1}
        aria-hidden="true"
        lang={i18n.language}
        value={value}
        {...(min ? { min } : {})}
        onChange={(e) => {
          setText(isoToInput(e.target.value));
          onChange(e.target.value);
        }}
      />
    </span>
  );
}
