import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BRAND_NAME, brand } from '@af/config/brand';
import { describe, expect, it } from 'vitest';
import { renderWithNacre } from '../test/render';
import { Logo, Wordmark } from './Brand';
import { Button } from './Button';
import { ChatBubble } from './Chat';
import { EstimatedBadge, SimulationWatermark } from './Clinical';
import { ComingSoon, EmptyState } from './States';
import { useToast } from './Toast';

function SaveButton() {
  const toast = useToast();
  return <Button onClick={() => toast.success()}>Salvar</Button>;
}

function ErrorButton() {
  const toast = useToast();
  return <Button onClick={() => toast.error('Falhou')}>Erro</Button>;
}

describe('Toast', () => {
  it('shows the standard "Alterações salvas" confirmation', async () => {
    renderWithNacre(<SaveButton />);
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Alterações salvas')).toBeInTheDocument();
  });

  it('uses the catalog of the provider locale', async () => {
    renderWithNacre(<SaveButton />, { locale: 'en' });
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Changes saved')).toBeInTheDocument();
  });

  it('shows errors and can be dismissed', async () => {
    renderWithNacre(<ErrorButton />);
    await userEvent.click(screen.getByRole('button', { name: 'Erro' }));
    expect(await screen.findByText('Falhou')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Fechar notificação' }));
    expect(screen.queryByText('Falhou')).not.toBeInTheDocument();
  });

  it('throws a clear error outside the provider', () => {
    expect(() => render(<SaveButton />)).toThrow(/NacreProvider/);
  });
});

describe('Wordmark', () => {
  it('renders BRAND_NAME with the second word in italic', () => {
    const { container } = renderWithNacre(<Wordmark />);
    expect(container.querySelector('.af-wordmark__name')).toHaveTextContent(BRAND_NAME);
    expect(container.querySelector('.af-wordmark__upright')).toHaveTextContent(brand.wordmark.upright);
    expect(container.querySelector('.af-wordmark__italic')).toHaveTextContent(brand.wordmark.italic);
  });

  it('splits any name: first word upright, the rest italic', () => {
    const { container } = renderWithNacre(<Wordmark name="Nova Marca Bela" />);
    expect(container.querySelector('.af-wordmark__upright')).toHaveTextContent(/^Nova$/);
    expect(container.querySelector('.af-wordmark__italic')).toHaveTextContent(/^Marca Bela$/);
  });

  it('renders a single-word name without an italic part', () => {
    const { container } = renderWithNacre(<Wordmark name="Nacre" />);
    expect(container.querySelector('.af-wordmark__italic')).toBeNull();
  });
});

describe('Logo', () => {
  it('is decorative by default and labelled with the brand name otherwise', () => {
    const { container } = renderWithNacre(
      <>
        <Logo />
        <Logo decorative={false} />
      </>,
    );
    expect(container.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(screen.getByRole('img', { name: BRAND_NAME })).toBeInTheDocument();
  });
});

describe('ComingSoon', () => {
  it('renders "Em breve" in every variant', () => {
    renderWithNacre(
      <>
        <ComingSoon />
        <ComingSoon variant="inline" />
        <ComingSoon variant="card" description="Em construção." />
      </>,
    );
    expect(screen.getAllByText('Em breve')).toHaveLength(3);
  });

  it('follows the locale', () => {
    renderWithNacre(<ComingSoon />, { locale: 'es' });
    expect(screen.getByText('Próximamente')).toBeInTheDocument();
  });
});

describe('SimulationWatermark', () => {
  it('renders "simulação ilustrativa" over the simulated image', () => {
    renderWithNacre(
      <SimulationWatermark>
        <div role="img" aria-label="Proposta B" />
      </SimulationWatermark>,
    );
    expect(screen.getByText('simulação ilustrativa')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Proposta B' })).toBeInTheDocument();
  });

  it('keeps a readable text in the tiled placement', () => {
    renderWithNacre(<SimulationWatermark placement="tiled" />);
    expect(screen.getAllByText('simulação ilustrativa').length).toBeGreaterThan(1);
  });
});

describe('EstimatedBadge', () => {
  it('labels anatomy projections as estimated and educational', () => {
    renderWithNacre(<EstimatedBadge />);
    expect(screen.getByText('projeção estimada · educacional')).toBeInTheDocument();
  });
});

describe('ChatBubble', () => {
  it('labels automatic AI messages', () => {
    renderWithNacre(
      <ChatBubble direction="ai" agent="Care AI">
        Bom dia
      </ChatBubble>,
    );
    expect(screen.getByText('automática · Care AI')).toBeInTheDocument();
  });
});

describe('EmptyState', () => {
  it('defaults to "Nenhum resultado"', () => {
    renderWithNacre(<EmptyState />);
    expect(screen.getByText('Nenhum resultado')).toBeInTheDocument();
  });
});
