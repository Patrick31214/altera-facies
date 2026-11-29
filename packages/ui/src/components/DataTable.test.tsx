import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithNacre } from '../test/render';
import { DataTable, type DataTableColumn } from './DataTable';

interface Row {
  id: string;
  name: string;
  total: number;
}

const columns: DataTableColumn<Row>[] = [
  { key: 'name', header: 'Paciente' },
  { key: 'total', header: 'Total', numeric: true },
];

const rows: Row[] = [
  { id: '1', name: 'Helena Duarte', total: 4850 },
  { id: '2', name: 'Camila Rocha', total: 1480 },
];

describe('DataTable', () => {
  it('renders headers, rows and a caption', () => {
    renderWithNacre(<DataTable caption="Pacientes" columns={columns} rows={rows} rowKey={(r) => r.id} />);
    const table = screen.getByRole('table', { name: 'Pacientes' });
    expect(within(table).getByRole('columnheader', { name: 'Paciente' })).toBeInTheDocument();
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(within(table).getByText('Helena Duarte')).toBeInTheDocument();
  });

  it('shows "Carregar mais" when there is a next cursor and passes it to onLoadMore', async () => {
    const onLoadMore = vi.fn();
    renderWithNacre(
      <DataTable
        caption="Pacientes"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        nextCursor="cursor-2"
        onLoadMore={onLoadMore}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Carregar mais' }));
    expect(onLoadMore).toHaveBeenCalledWith('cursor-2');
  });

  it('hides "Carregar mais" on the last page', () => {
    renderWithNacre(
      <DataTable
        caption="Pacientes"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        nextCursor={null}
        onLoadMore={() => undefined}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Carregar mais' })).not.toBeInTheDocument();
  });

  it('marks the load-more button busy while the next page loads', () => {
    renderWithNacre(
      <DataTable
        caption="Pacientes"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        hasMore
        loadingMore
        onLoadMore={() => undefined}
      />,
    );
    expect(screen.getByRole('button', { name: /Carregar mais/ })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true');
  });

  it('shows the compact empty state', () => {
    renderWithNacre(<DataTable caption="Pacientes" columns={columns} rows={[]} rowKey={(r) => r.id} />);
    expect(screen.getByText('Nenhum resultado')).toBeInTheDocument();
  });

  it('shows a custom empty state', () => {
    renderWithNacre(
      <DataTable
        caption="Pacientes"
        columns={columns}
        rows={[]}
        rowKey={(r) => r.id}
        empty={<p>Sem pacientes</p>}
      />,
    );
    expect(screen.getByText('Sem pacientes')).toBeInTheDocument();
  });

  it('shows skeleton rows while the first page loads', () => {
    renderWithNacre(
      <DataTable
        caption="Pacientes"
        columns={columns}
        rows={[]}
        rowKey={(r) => r.id}
        loading
        skeletonRows={4}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Carregando registros');
    expect(screen.queryByText('Nenhum resultado')).not.toBeInTheDocument();
  });

  it('opens a row with the keyboard through its primary button', async () => {
    const onRowClick = vi.fn();
    renderWithNacre(
      <DataTable
        caption="Pacientes"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        onRowClick={onRowClick}
      />,
    );
    const primary = screen.getByRole('button', { name: 'Helena Duarte' });
    primary.focus();
    await userEvent.keyboard('{Enter}');
    expect(onRowClick).toHaveBeenCalledWith(rows[0]);
  });

  it('opens a row when any cell is clicked', async () => {
    const onRowClick = vi.fn();
    renderWithNacre(
      <DataTable
        caption="Pacientes"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        onRowClick={onRowClick}
      />,
    );
    await userEvent.click(screen.getByText('1480'));
    expect(onRowClick).toHaveBeenCalledWith(rows[1]);
  });

  it('renders row links with getRowHref', () => {
    renderWithNacre(
      <DataTable
        caption="Pacientes"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        getRowHref={(r) => `/pacientes/${r.id}`}
      />,
    );
    expect(screen.getByRole('link', { name: 'Helena Duarte' })).toHaveAttribute('href', '/pacientes/1');
  });
});
