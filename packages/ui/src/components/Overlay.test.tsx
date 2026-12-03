import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { renderWithNacre } from '../test/render';
import { Button } from './Button';
import { Modal, Sheet } from './Overlay';

function SheetHarness({ dismissible = true }: { dismissible?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Abrir paciente</Button>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title="Helena Duarte"
        description="34 anos"
        dismissible={dismissible}
        footer={<Button onClick={() => setOpen(false)}>Salvar</Button>}
      >
        <input aria-label="Nome" />
      </Sheet>
    </>
  );
}

describe('Sheet', () => {
  it('opens with its title, traps focus and closes back to the trigger', async () => {
    renderWithNacre(<SheetHarness />);
    const trigger = screen.getByRole('button', { name: 'Abrir paciente' });
    await userEvent.click(trigger);

    // The dialog code loads after the first load (first-load budget): the first opening waits for it.
    const dialog = await screen.findByRole('dialog', { name: 'Helena Duarte' });
    expect(dialog).toHaveAccessibleDescription('34 anos');
    expect(dialog).toContainElement(document.activeElement as HTMLElement);

    // Focus stays inside while tabbing around.
    for (let i = 0; i < 6; i += 1) {
      await userEvent.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    await userEvent.tab({ shift: true });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('closes with the "Fechar" button', async () => {
    renderWithNacre(<SheetHarness />);
    await userEvent.click(screen.getByRole('button', { name: 'Abrir paciente' }));
    await userEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('ignores Escape when not dismissible', async () => {
    renderWithNacre(<SheetHarness dismissible={false} />);
    await userEvent.click(screen.getByRole('button', { name: 'Abrir paciente' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'Helena Duarte' })).toBeInTheDocument();
  });
});

function ModalHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Excluir plano</Button>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title="Excluir plano?"
        role="alertdialog"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button variant="danger" onClick={() => setOpen(false)}>
              Excluir
            </Button>
          </>
        }
      />
    </>
  );
}

describe('Modal', () => {
  it('opens as an alert dialog with its title and closes from the footer', async () => {
    renderWithNacre(<ModalHarness />);
    const trigger = screen.getByRole('button', { name: 'Excluir plano' });
    await userEvent.click(trigger);
    const dialog = await screen.findByRole('alertdialog', { name: 'Excluir plano?' });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    for (let i = 0; i < 4; i += 1) {
      await userEvent.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});
