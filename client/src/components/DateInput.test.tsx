import { render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { typeDate } from '../test-utils';
import { DateInput } from './DateInput';

function Harness({ onValue }: { onValue: (v: string) => void }) {
  const [v, setV] = useState('2026-12-07');
  return (
    <DateInput
      aria-label="Date"
      value={v}
      onChange={(n) => {
        setV(n);
        onValue(n);
      }}
    />
  );
}

describe('DateInput', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('fr');
  });

  it('shows the date day-first in French (7 December is 07/12/2026) and emits ISO values', async () => {
    const seen: string[] = [];
    render(<Harness onValue={(v) => seen.push(v)} />);
    expect(screen.getByLabelText('Date')).toHaveValue('07/12/2026');
    await typeDate(screen.getByLabelText('Date'), '2027-01-31');
    expect(seen.at(-1)).toBe('2027-01-31');
    expect(screen.getByLabelText('Date')).toHaveValue('31/01/2027');
  });

  it('shows month-first in English', async () => {
    await i18n.changeLanguage('en');
    render(<Harness onValue={() => undefined} />);
    expect(screen.getByLabelText('Date')).toHaveValue('12/07/2026');
  });
});
