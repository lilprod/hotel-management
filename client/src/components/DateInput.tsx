import { DatePicker } from 'antd';
import dayjs from 'dayjs';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

const ISO = 'YYYY-MM-DD';

export interface DateInputProps {
  /** `YYYY-MM-DD` (or empty). */
  value?: string | null | undefined;
  /** Called with `YYYY-MM-DD`, or `''` when cleared (same contract as a native date input). */
  onChange?: (value: string) => void;
  id?: string;
  'aria-label'?: string;
  style?: CSSProperties;
  disabled?: boolean;
  allowClear?: boolean;
  /** `YYYY-MM-DD` bounds. */
  min?: string;
  max?: string;
  placeholder?: string;
  status?: 'error' | 'warning';
}

/**
 * Date field that follows the app language (DD/MM/YYYY in French) instead of the browser's
 * native `<input type="date">`, whose display depends on the OS/browser locale.
 */
export function DateInput({
  value,
  onChange,
  min,
  max,
  allowClear = true,
  style,
  ...rest
}: DateInputProps) {
  const { i18n } = useTranslation();
  const display = i18n.language?.startsWith('en') ? 'MM/DD/YYYY' : 'DD/MM/YYYY';
  const parsed = value ? dayjs(value, ISO) : null;
  return (
    <DatePicker
      {...rest}
      value={parsed && parsed.isValid() ? parsed : null}
      format={display}
      allowClear={allowClear}
      style={{ minWidth: 140, ...style }}
      disabledDate={(d) =>
        (min ? d.isBefore(dayjs(min, ISO), 'day') : false) ||
        (max ? d.isAfter(dayjs(max, ISO), 'day') : false)
      }
      onChange={(d) => onChange?.(d ? d.format(ISO) : '')}
    />
  );
}
