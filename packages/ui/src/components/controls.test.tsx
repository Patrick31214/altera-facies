import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithNacre } from '../test/render';
import { Calendar } from './DatePicker';
import { SegmentedControl } from './SegmentedControl';
import { Toggle, ToggleRow } from './Toggle';

describe('Toggle', () => {
  it('is a switch toggled by Space and Enter', async () => {
    const onChange = vi.fn();
    renderWithNacre(<Toggle aria-label="Face AI" onCheckedChange={onChange} />);
    const toggle = screen.getByRole('switch', { name: 'Face AI' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    toggle.focus();
    await userEvent.keyboard(' ');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(onChange).toHaveBeenLastCalledWith(true);
    await userEvent.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });

  it('toggles from its row label', async () => {
    renderWithNacre(<ToggleRow label="Anatomia 3D" defaultChecked={false} />);
    const toggle = screen.getByRole('switch', { name: 'Anatomia 3D' });
    await userEvent.click(screen.getByText('Anatomia 3D'));
    expect(toggle).toHaveAttribute('aria-checked', 'true');
  });

  it('does not toggle when disabled', async () => {
    renderWithNacre(<Toggle aria-label="API" disabled />);
    const toggle = screen.getByRole('switch', { name: 'API' });
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });
});

function Segmented() {
  const [value, setValue] = useState('mensal');
  return (
    <>
      <SegmentedControl
        aria-label="Cobrança"
        value={value}
        onValueChange={setValue}
        options={[
          { value: 'mensal', label: 'Mensal' },
          { value: 'anual', label: 'Anual' },
          { value: 'datas', label: 'Por datas' },
        ]}
      />
      <output data-testid="v">{value}</output>
    </>
  );
}

describe('SegmentedControl', () => {
  it('moves with the arrow keys and selects with Enter/Space', async () => {
    renderWithNacre(<Segmented />);
    expect(screen.getByRole('radiogroup', { name: 'Cobrança' })).toBeInTheDocument();
    const mensal = screen.getByRole('radio', { name: 'Mensal' });
    expect(mensal).toHaveAttribute('aria-checked', 'true');
    mensal.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'Anual' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByTestId('v')).toHaveTextContent('anual');
    await userEvent.keyboard('{ArrowRight} ');
    expect(screen.getByTestId('v')).toHaveTextContent('datas');
    // Loops back to the first option.
    await userEvent.keyboard('{ArrowRight}');
    expect(mensal).toHaveFocus();
  });

  it('never ends with nothing selected', async () => {
    renderWithNacre(<Segmented />);
    await userEvent.click(screen.getByRole('radio', { name: 'Mensal' }));
    expect(screen.getByTestId('v')).toHaveTextContent('mensal');
    expect(screen.getByRole('radio', { name: 'Mensal' })).toHaveAttribute('aria-checked', 'true');
  });
});

describe('Calendar', () => {
  it('navigates days with the keyboard and selects with Enter', async () => {
    const onSelect = vi.fn();
    renderWithNacre(<Calendar value="2026-11-29" onSelect={onSelect} initialFocus />);
    expect(screen.getByRole('grid', { name: 'Novembro de 2026' })).toBeInTheDocument();
    const selected = screen.getByRole('button', { name: /29 de novembro de 2026/ });
    expect(selected).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('button', { name: /30 de novembro de 2026/ })).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('grid', { name: 'Dezembro de 2026' })).toBeInTheDocument();
    await userEvent.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledWith('2026-12-01');
  });

  it('does not select days outside min/max', async () => {
    const onSelect = vi.fn();
    renderWithNacre(<Calendar value="2026-11-10" min="2026-11-10" onSelect={onSelect} />);
    await userEvent.click(screen.getByRole('button', { name: /, 9 de novembro de 2026$/ }));
    expect(onSelect).not.toHaveBeenCalled();
  });
});
