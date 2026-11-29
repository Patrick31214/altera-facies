import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithNacre } from '../test/render';
import { Button, IconButton } from './Button';

describe('Button', () => {
  it.each(['primary', 'ghost', 'nacre', 'danger', 'quiet'] as const)('renders the %s variant', (variant) => {
    renderWithNacre(<Button variant={variant}>Salvar</Button>);
    const button = screen.getByRole('button', { name: 'Salvar' });
    expect(button).toHaveClass('af-btn', `af-btn--${variant}`, 'af-btn--md');
    expect(button).toHaveAttribute('type', 'button');
  });

  it('renders the small size', () => {
    renderWithNacre(<Button size="sm">Salvar</Button>);
    expect(screen.getByRole('button')).toHaveClass('af-btn--sm');
  });

  it('calls onClick', async () => {
    const onClick = vi.fn();
    renderWithNacre(<Button onClick={onClick}>Salvar</Button>);
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('is busy while loading: aria-busy, spinner status and clicks ignored', async () => {
    const onClick = vi.fn();
    renderWithNacre(
      <Button loading onClick={onClick}>
        Salvar
      </Button>,
    );
    const button = screen.getByRole('button', { name: /Salvar/ });
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Carregando');
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('uses a custom loading label', () => {
    renderWithNacre(
      <Button loading loadingLabel="Enviando">
        Enviar
      </Button>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Enviando');
  });

  it('renders as a link when given href', () => {
    renderWithNacre(<Button href="/pacientes/1">Abrir</Button>);
    const link = screen.getByRole('link', { name: 'Abrir' });
    expect(link).toHaveAttribute('href', '/pacientes/1');
    expect(link).toHaveClass('af-btn');
  });

  it('blocks navigation of a disabled link button', async () => {
    const onClick = vi.fn();
    renderWithNacre(
      <Button href="/x" disabled onClick={onClick}>
        Abrir
      </Button>,
    );
    const link = screen.getByRole('link', { name: 'Abrir' });
    expect(link).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(link);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('renders its child with asChild', () => {
    renderWithNacre(
      <Button asChild variant="ghost">
        <a href="/x">Child link</a>
      </Button>,
    );
    expect(screen.getByRole('link', { name: 'Child link' })).toHaveClass('af-btn', 'af-btn--ghost');
  });

  it('hides icon slots from assistive tech', () => {
    renderWithNacre(<Button leadingIcon={<svg data-testid="icon" />}>Nova sessão</Button>);
    expect(screen.getByTestId('icon').parentElement).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('button', { name: 'Nova sessão' })).toBeInTheDocument();
  });

  it('is disabled', () => {
    renderWithNacre(<Button disabled>Salvar</Button>);
    expect(screen.getByRole('button')).toBeDisabled();
  });
});

describe('IconButton', () => {
  it('exposes its aria-label as the accessible name', () => {
    renderWithNacre(<IconButton aria-label="Notificações" icon={<svg />} badge />);
    expect(screen.getByRole('button', { name: 'Notificações' })).toBeInTheDocument();
  });
});
