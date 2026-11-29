'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import { SmartLink } from '../lib/SmartLink';
import { useUiText } from '../provider/context';
import { Button } from './Button';
import { EmptyState, Skeleton } from './States';

export interface DataTableColumn<Row> {
  /** Stable column key. */
  key: string;
  header: ReactNode;
  /** Cell content. Defaults to `String(row[key])` when the row has that field. */
  cell?: (row: Row) => ReactNode;
  align?: 'start' | 'end' | 'center';
  /** Tabular figures, aligned to the end. */
  numeric?: boolean;
  /** CSS width (e.g. "30%", "120px"). */
  width?: string;
  /** Hide on narrow screens (below 720 px). */
  hideOnMobile?: boolean;
}

export interface DataTableProps<Row> {
  columns: readonly DataTableColumn<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  /** Accessible caption (visually hidden unless `showCaption`). */
  caption: string;
  showCaption?: boolean;
  /** Keyset paging: the opaque cursor of the next page (null/undefined = no more). */
  nextCursor?: string | null;
  /** Alternative to `nextCursor` when the caller tracks it. */
  hasMore?: boolean;
  /** Called with `nextCursor` when "Carregar mais" is pressed. */
  onLoadMore?: (cursor: string | null) => void;
  /** First page loading: shows skeleton rows. */
  loading?: boolean;
  /** Next page loading: the "Carregar mais" button shows its spinner. */
  loadingMore?: boolean;
  /** Shown when there are no rows (defaults to a compact "Nenhum resultado"). */
  empty?: ReactNode;
  /** Makes every row open something: the primary cell becomes a button, the whole row is clickable. */
  onRowClick?: (row: Row) => void;
  /** Makes every row a link: the primary cell becomes a link, the whole row is clickable. */
  getRowHref?: (row: Row) => string;
  /** Column whose cell carries the row's button/link (defaults to the first column). */
  primaryColumn?: string;
  /** Highlights the row the user is viewing (e.g. the open sheet's record). */
  activeRowKey?: string;
  /** Overrides the catalog "Carregar mais". */
  loadMoreLabel?: string;
  density?: 'comfortable' | 'compact';
  skeletonRows?: number;
  className?: string;
}

function defaultCell<Row>(row: Row, key: string): ReactNode {
  if (row && typeof row === 'object' && key in row) {
    const value = (row as Record<string, unknown>)[key];
    if (value === null || value === undefined) return '';
    if (typeof value === 'string' || typeof value === 'number') return value;
    if (typeof value === 'boolean') return value ? '✓' : '';
  }
  return '';
}

/**
 * Table with keyset paging ("Carregar mais" appends the next page — never offset pages). Rows can open a
 * record (button) or navigate (link); the whole row is clickable with the mouse while keyboard users get a
 * real button/link in the primary cell.
 */
export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  caption,
  showCaption,
  nextCursor,
  hasMore,
  onLoadMore,
  loading = false,
  loadingMore = false,
  empty,
  onRowClick,
  getRowHref,
  primaryColumn,
  activeRowKey,
  loadMoreLabel,
  density = 'comfortable',
  skeletonRows = 5,
  className,
}: DataTableProps<Row>) {
  const { t, format } = useUiText();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLTableSectionElement | null>(null);
  const [scrollable, setScrollable] = useState(false);
  const more = hasMore ?? (nextCursor !== undefined && nextCursor !== null);
  const primaryKey = primaryColumn ?? columns[0]?.key;
  const interactive = Boolean(onRowClick || getRowHref);

  // Scroll container is focusable only when it actually scrolls (keyboard users can then scroll it).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => setScrollable(el.scrollWidth > el.clientWidth + 1));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Mouse convenience: a click anywhere in an interactive row activates its primary button/link.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !interactive) return undefined;
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (
        target.closest(
          'a, button, input, select, textarea, label, [role="button"], [role="checkbox"], [role="switch"]',
        )
      )
        return;
      if (window.getSelection()?.toString()) return;
      const row = target.closest('tr');
      const primary = row?.querySelector<HTMLElement>('[data-row-primary]');
      if (!primary) return;
      if (primary instanceof HTMLAnchorElement && (event.metaKey || event.ctrlKey)) {
        window.open(primary.href, '_blank', 'noopener');
        return;
      }
      primary.click();
    };
    body.addEventListener('click', onClick);
    return () => body.removeEventListener('click', onClick);
  }, [interactive]);

  const scrollTabIndex = scrollable ? 0 : undefined;
  const isEmpty = !loading && rows.length === 0;

  const renderPrimary = (row: Row, content: ReactNode) => {
    if (getRowHref) {
      return (
        <SmartLink href={getRowHref(row)} className="af-table__primary" data-row-primary="">
          {content}
        </SmartLink>
      );
    }
    if (onRowClick) {
      return (
        <button
          type="button"
          className="af-table__primary"
          data-row-primary=""
          onClick={() => onRowClick(row)}
        >
          {content}
        </button>
      );
    }
    return content;
  };

  return (
    <div className={cx('af-table', `af-table--${density}`, className)}>
      <div
        className="af-table__scroll"
        ref={scrollRef}
        tabIndex={scrollTabIndex}
        role={scrollable ? 'region' : undefined}
        aria-label={scrollable ? caption : undefined}
      >
        <table aria-busy={loading || loadingMore || undefined}>
          <caption className={showCaption ? 'af-table__caption' : 'af-visually-hidden'}>{caption}</caption>
          <thead>
            <tr>
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  style={column.width ? { width: column.width } : undefined}
                  className={cx(
                    (column.numeric || column.align === 'end') && 'af-table__cell--end',
                    column.align === 'center' && 'af-table__cell--center',
                    column.hideOnMobile && 'af-table__cell--hide-mobile',
                  )}
                >
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody ref={bodyRef}>
            {loading
              ? Array.from({ length: skeletonRows }, (_, i) => (
                  <tr key={`sk-${i}`} className="af-table__row--skeleton">
                    {columns.map((column) => (
                      <td
                        key={column.key}
                        className={cx(column.hideOnMobile && 'af-table__cell--hide-mobile')}
                      >
                        <Skeleton height={12} width={column.numeric ? '48%' : '72%'} />
                      </td>
                    ))}
                  </tr>
                ))
              : rows.map((row) => {
                  const key = rowKey(row);
                  return (
                    <tr
                      key={key}
                      className={cx(
                        interactive && 'af-table__row--interactive',
                        key === activeRowKey && 'af-table__row--active',
                      )}
                      aria-current={key === activeRowKey ? 'true' : undefined}
                    >
                      {columns.map((column) => {
                        const content = column.cell ? column.cell(row) : defaultCell(row, column.key);
                        return (
                          <td
                            key={column.key}
                            className={cx(
                              (column.numeric || column.align === 'end') && 'af-table__cell--end',
                              column.numeric && 'af-num',
                              column.align === 'center' && 'af-table__cell--center',
                              column.hideOnMobile && 'af-table__cell--hide-mobile',
                            )}
                          >
                            {column.key === primaryKey ? renderPrimary(row, content) : content}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
          </tbody>
        </table>
        {loading && (
          <span className="af-visually-hidden" role="status">
            {t.table.loadingRows}
          </span>
        )}
      </div>
      {isEmpty && <div className="af-table__empty">{empty ?? <EmptyState />}</div>}
      {!loading && rows.length > 0 && (
        <span className="af-visually-hidden" role="status">
          {format(t.table.rowsLoaded, { count: rows.length })}
        </span>
      )}
      {more && !loading && onLoadMore && (
        <div className="af-table__more">
          <Button
            variant="ghost"
            size="sm"
            loading={loadingMore}
            loadingLabel={t.table.loadingMore}
            onClick={() => onLoadMore(nextCursor ?? null)}
          >
            {loadMoreLabel ?? t.table.loadMore}
          </Button>
        </div>
      )}
    </div>
  );
}
