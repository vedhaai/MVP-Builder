import type { ReactNode } from "react";

export interface Column<T> {
  key: string;
  header: string;
  /** What to show in the cell. Defaults to the row's value for this key. */
  render?: (row: T) => ReactNode;
}

interface Props<T> {
  /** Names the table for assistive tech, for example "Records". */
  label: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** Search box and filter chips, shown above the table. */
  toolbar?: ReactNode;
  /** Buttons for one row (view, edit, delete). Shown in the last column. */
  actions?: (row: T) => ReactNode;
  /** Shown instead of the rows when there are none: say what the table is for and offer the next step. */
  empty: ReactNode;
}

/** A card with a toolbar and a table: the standard list page. Use Badge for status, Avatar and a subtitle for people. */
export function DataTable<T>({ label, columns, rows, rowKey, toolbar, actions, empty }: Props<T>) {
  return (
    <div className="card data-card">
      {toolbar && <div className="data-toolbar">{toolbar}</div>}
      {rows.length === 0 ? (
        empty
      ) : (
        <div className="table-wrap">
          <table className="table">
            <caption className="visually-hidden">{label}</caption>
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c.key} scope="col">
                    {c.header}
                  </th>
                ))}
                {actions && (
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={rowKey(row)}>
                  {columns.map((c) => (
                    <td key={c.key}>{c.render ? c.render(row) : String((row as Record<string, unknown>)[c.key] ?? "")}</td>
                  ))}
                  {actions && <td className="data-actions">{actions(row)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
