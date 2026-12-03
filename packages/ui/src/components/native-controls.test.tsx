import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithNacre } from '../test/render';
import { Checkbox } from './Checkbox';
import { ProgressBar } from './Metrics';
import { RadioCardGroup } from './RadioCard';
import { PillTabs, PillTabsPanel } from './Tabs';
import { Toggle } from './Toggle';

describe('Checkbox', () => {
  it('toggles with a click on its label and with Space, never with Enter', async () => {
    const onChange = vi.fn();
    renderWithNacre(<Checkbox label="Aceito" onCheckedChange={onChange} />);
    const box = screen.getByRole('checkbox', { name: 'Aceito' });
    expect(box).toHaveAttribute('aria-checked', 'false');
    await userEvent.click(screen.getByText('Aceito'));
    expect(box).toHaveAttribute('aria-checked', 'true');
    expect(box).toHaveAttribute('data-state', 'checked');
    expect(onChange).toHaveBeenLastCalledWith(true);
    box.focus();
    await userEvent.keyboard('{Enter}');
    expect(box).toHaveAttribute('aria-checked', 'true');
    await userEvent.keyboard(' ');
    expect(box).toHaveAttribute('aria-checked', 'false');
  });

  it('shows the mixed state and resolves it to checked', async () => {
    const onChange = vi.fn();
    renderWithNacre(<Checkbox aria-label="Todos" checked="indeterminate" onCheckedChange={onChange} />);
    const box = screen.getByRole('checkbox', { name: 'Todos' });
    expect(box).toHaveAttribute('aria-checked', 'mixed');
    await userEvent.click(box);
    expect(onChange).toHaveBeenCalledWith(true);
    // Controlled: the state stays until the parent changes it.
    expect(box).toHaveAttribute('aria-checked', 'mixed');
  });

  it('submits its value with a form and stays put when disabled', async () => {
    const { container } = renderWithNacre(
      <form>
        <Checkbox aria-label="LGPD" name="lgpd" value="sim" defaultChecked />
        <Checkbox aria-label="Off" name="off" disabled />
      </form>,
    );
    const form = container.querySelector('form') as HTMLFormElement;
    expect(new FormData(form).get('lgpd')).toBe('sim');
    expect(new FormData(form).get('off')).toBeNull();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Off' }));
    expect(screen.getByRole('checkbox', { name: 'Off' })).toHaveAttribute('aria-checked', 'false');
  });
});

describe('Toggle form value', () => {
  it('submits on/off through a hidden input', async () => {
    const { container } = renderWithNacre(
      <form>
        <Toggle aria-label="Push" name="push" />
      </form>,
    );
    const form = container.querySelector('form') as HTMLFormElement;
    expect(new FormData(form).get('push')).toBeNull();
    await userEvent.click(screen.getByRole('switch', { name: 'Push' }));
    expect(new FormData(form).get('push')).toBe('on');
  });
});

describe('RadioCardGroup', () => {
  const options = [
    { value: 'plataforma', title: 'Incluído pela plataforma' },
    { value: 'propria', title: 'Clínica conecta o próprio número', description: 'Embedded Signup' },
    { value: 'off', title: 'Desligado', disabled: true },
  ] as const;

  it('has one tab stop and selects with the arrows (skipping disabled options)', async () => {
    const onChange = vi.fn();
    const { container } = renderWithNacre(
      <form>
        <RadioCardGroup aria-label="WhatsApp" name="wa" options={options} onValueChange={onChange} />
      </form>,
    );
    expect(screen.getByRole('radiogroup', { name: 'WhatsApp' })).toBeInTheDocument();
    const first = screen.getByRole('radio', { name: 'Incluído pela plataforma' });
    const second = screen.getByRole('radio', { name: 'Clínica conecta o próprio número' });
    expect(first).toHaveAttribute('tabindex', '0');
    expect(second).toHaveAttribute('tabindex', '-1');
    expect(second).toHaveAccessibleDescription('Embedded Signup');
    first.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(second).toHaveFocus();
    expect(second).toHaveAttribute('aria-checked', 'true');
    expect(onChange).toHaveBeenLastCalledWith('propria');
    await userEvent.keyboard('{ArrowDown}');
    expect(first).toHaveFocus();
    await userEvent.keyboard('{End}');
    expect(second).toHaveFocus();
    const form = container.querySelector('form') as HTMLFormElement;
    expect(new FormData(form).get('wa')).toBe('propria');
    await userEvent.click(second);
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('is fully disabled with the group', () => {
    renderWithNacre(<RadioCardGroup aria-label="X" disabled options={options} defaultValue="plataforma" />);
    for (const radio of screen.getAllByRole('radio')) expect(radio).toBeDisabled();
  });
});

describe('PillTabs', () => {
  it('links tabs and panels, selects with arrows (automatic) and keeps hidden panels when asked', async () => {
    const onChange = vi.fn();
    renderWithNacre(
      <PillTabs
        aria-label="Paciente"
        onValueChange={onChange}
        items={[
          { value: 'resumo', label: 'Resumo' },
          { value: 'anamnese', label: 'Anamnese', count: 2 },
          { value: 'sessoes', label: 'Sessões', disabled: true },
        ]}
      >
        <PillTabsPanel value="resumo">Resumo do paciente</PillTabsPanel>
        <PillTabsPanel value="anamnese" forceMount>
          Ficha
        </PillTabsPanel>
      </PillTabs>,
    );
    const resumo = screen.getByRole('tab', { name: 'Resumo' });
    expect(resumo).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Resumo' })).toHaveTextContent('Resumo do paciente');
    expect(screen.getByText('Ficha')).not.toBeVisible();
    resumo.focus();
    await userEvent.keyboard('{ArrowRight}');
    const anamnese = screen.getByRole('tab', { name: /Anamnese/ });
    expect(anamnese).toHaveFocus();
    expect(anamnese).toHaveAttribute('aria-selected', 'true');
    expect(onChange).toHaveBeenLastCalledWith('anamnese');
    expect(screen.queryByText('Resumo do paciente')).toBeNull();
    expect(screen.getByText('Ficha')).toBeVisible();
    // Loops over the disabled tab.
    await userEvent.keyboard('{ArrowRight}');
    expect(resumo).toHaveFocus();
  });

  it('waits for Enter in manual mode', async () => {
    renderWithNacre(
      <PillTabs
        aria-label="Modo"
        activationMode="manual"
        items={[
          { value: 'a', label: 'A' },
          { value: 'b', label: 'B' },
        ]}
      />,
    );
    screen.getByRole('tab', { name: 'A' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'B' })).toHaveAttribute('aria-selected', 'false');
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('tab', { name: 'B' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('ProgressBar', () => {
  it('exposes its value and the spoken text', () => {
    renderWithNacre(<ProgressBar aria-label="Gasto" value={310} max={500} valueText="US$ 3,10 de US$ 5,00" />);
    const bar = screen.getByRole('progressbar', { name: 'Gasto' });
    expect(bar).toHaveAttribute('aria-valuenow', '310');
    expect(bar).toHaveAttribute('aria-valuetext', 'US$ 3,10 de US$ 5,00');
  });
});

describe('Field', () => {
  it('names optional and required controls with a readable suffix', async () => {
    const { Field, TextInput } = await import('./Field');
    renderWithNacre(
      <>
        <Field label="Descrição" optional>
          <TextInput />
        </Field>
        <Field label="Nome" required>
          <TextInput />
        </Field>
      </>,
    );
    expect(screen.getByRole('textbox', { name: /^Descrição ?\(opcional\)$/ })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /^Nome ?\(obrigatório\)$/ })).toBeInTheDocument();
  });
});
