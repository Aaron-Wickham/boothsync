import { shortcutsFor } from "../lib/shortcuts";
import { Dialog } from "../ui/Dialog";

/** The ? sheet: the table scrolls in the dialog body, Close stays visible below it. */
export default function ShortcutSheet({ pathname, onClose }: { pathname: string; onClose: () => void }) {
  return (
    <Dialog
      title="Keyboard shortcuts"
      onClose={onClose}
      actions={
        <button className="btn" onClick={onClose}>
          Close
        </button>
      }
    >
      <table className="shortcuts">
        <tbody>
          {shortcutsFor(pathname).map((s) => (
            <tr key={s.keys}>
              <td>
                <kbd>{s.keys}</kbd>
              </td>
              <td>{s.action}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}
