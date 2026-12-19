import React from 'react';

export interface TableColumn<T> {
  key: string;
  header: string;
  align?: 'left' | 'right';
  className?: string;
  render: (row: T) => React.ReactNode;
}

interface ResponsiveTableProps<T> {
  data: T[];
  keyExtractor: (row: T) => string;
  columns: TableColumn<T>[];
  renderMobileRow: (row: T) => React.ReactNode;
  emptyState?: React.ReactNode;
}

/**
 * Renders a crisp tabular-numeral table on md+ screens and a dedicated stacked
 * mobile layout below md, guaranteeing zero horizontal overflow.
 */
export function ResponsiveTable<T>({
  data,
  keyExtractor,
  columns,
  renderMobileRow,
  emptyState,
}: ResponsiveTableProps<T>) {
  if (data.length === 0 && emptyState) {
    return <>{emptyState}</>;
  }

  return (
    <div>
      {/* Desktop Table */}
      <div className="hidden lg:block overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-[#142238]/10">
              {columns.map((col) => (
                <th
                  key={col.key}
                  scope="col"
                  className={[
                    'py-3 px-4 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#5F6B78]',
                    col.align === 'right' ? 'text-right' : 'text-left',
                    col.className ?? '',
                  ].join(' ')}
                >
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#142238]/[0.07]">
            {data.map((row) => (
              <tr
                key={keyExtractor(row)}
                className="group transition-colors hover:bg-[#F7F7F3]/75"
              >
                {columns.map((col) => (
                  <td
                    key={col.key}
                    className={[
                      'py-3.5 px-4 text-sm text-[#202A36] align-middle',
                      col.align === 'right' ? 'text-right' : 'text-left',
                      col.className ?? '',
                    ].join(' ')}
                  >
                    {col.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Dedicated Tablet & Mobile List Layout */}
      <div className="lg:hidden divide-y divide-[#142238]/[0.08]">
        {data.map((row) => (
          <div key={keyExtractor(row)} className="py-4 px-4">
            {renderMobileRow(row)}
          </div>
        ))}
      </div>
    </div>
  );
}
