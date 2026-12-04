import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { centsFromDigits, formatMoney, parseMoneyToCents } from '../lib/format';
import { renderWithNacre } from '../test/render';
import { Field } from './Field';
import { MoneyInput } from './MoneyInput';
import { NumberInput } from './NumberInput';

const NBSP = '\u00a0';
const normalize = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');

describe('money formatting', () => {
  it('formats integer cents as BRL', () => {
    expect(normalize(formatMoney(123456))).toBe('R$ 1.234,56');
    expect(normalize(formatMoney(0))).toBe('R$ 0,00');
    expect(normalize(formatMoney(5))).toBe('R$ 0,05');
    expect(normalize(formatMoney(-9990))).toBe('-R$ 99,90');
  });

  it('rejects non-integer cents', () => {
    expect(() => formatMoney(12.5)).toThrow(RangeError);
  });

  it('parses money text into cents', () => {
    expect(parseMoneyToCents('R$ 1.234,56')).toBe(123456);
    expect(parseMoneyToCents(`R$${NBSP}1.234,56`)).toBe(123456);
    expect(parseMoneyToCents('1234')).toBe(123400);
    expect(parseMoneyToCents('12,5')).toBe(1250);
    expect(parseMoneyToCents('-R$ 3,10')).toBe(-310);
    expect(parseMoneyToCents('abc')).toBeNull();
  });

  it('round-trips "R$ 1.234,56" and 123456', () => {
    expect(parseMoneyToCents(formatMoney(123456))).toBe(123456);
    expect(normalize(formatMoney(parseMoneyToCents('R$ 1.234,56') ?? 0))).toBe('R$ 1.234,56');
  });

  it('builds cents from typed digits (cash register)', () => {
    expect(centsFromDigits('R$ 1.234,567')).toBe(1234567);
    expect(centsFromDigits('R$ 0,0')).toBe(0);
    expect(centsFromDigits('')).toBeNull();
  });
});

function MoneyHarness({ initial = null }: { initial?: number | null }) {
  const [cents, setCents] = useState<number | null>(initial);
  return (
    <>
      <Field label="Mensal">
        <MoneyInput value={cents} onValueChange={setCents} />
      </Field>
      <output data-testid="cents">{cents === null ? 'null' : String(cents)}</output>
    </>
  );
}

describe('MoneyInput', () => {
  it('displays cents formatted', () => {
    renderWithNacre(<MoneyHarness initial={123456} />);
    expect(normalize(screen.getByLabelText<HTMLInputElement>('Mensal').value)).toBe('R$ 1.234,56');
  });

  it('types digits from the right and keeps the value in integer cents', async () => {
    renderWithNacre(<MoneyHarness />);
    const input = screen.getByLabelText<HTMLInputElement>('Mensal');
    await userEvent.type(input, '123456');
    expect(screen.getByTestId('cents')).toHaveTextContent('123456');
    expect(normalize(input.value)).toBe('R$ 1.234,56');
  });

  it('backspace removes the last digit and clearing gives null', async () => {
    renderWithNacre(<MoneyHarness initial={123456} />);
    const input = screen.getByLabelText('Mensal');
    await userEvent.click(input);
    await userEvent.keyboard('{End}{Backspace}');
    expect(screen.getByTestId('cents')).toHaveTextContent('12345');
    await userEvent.clear(input);
    expect(screen.getByTestId('cents')).toHaveTextContent('null');
  });

  it('parses pasted text as written', async () => {
    renderWithNacre(<MoneyHarness />);
    const input = screen.getByLabelText('Mensal');
    await userEvent.click(input);
    await userEvent.paste('R$ 4.990,00');
    expect(screen.getByTestId('cents')).toHaveTextContent('499000');
  });
});

function NumberHarness() {
  const [value, setValue] = useState<number | null>(10);
  return (
    <>
      <Field label="Toxina">
        <NumberInput value={value} onValueChange={setValue} min={0} max={20} unit="U" />
      </Field>
      <output data-testid="n">{String(value)}</output>
    </>
  );
}

describe('NumberInput', () => {
  it('steps with the arrow keys and clamps to max', async () => {
    renderWithNacre(<NumberHarness />);
    const input = screen.getByRole('spinbutton', { name: 'Toxina' });
    await userEvent.click(input);
    await userEvent.keyboard('{ArrowUp}{ArrowUp}');
    expect(screen.getByTestId('n')).toHaveTextContent('12');
    await userEvent.keyboard('{Shift>}{ArrowUp}{/Shift}');
    expect(screen.getByTestId('n')).toHaveTextContent('20');
  });
});
