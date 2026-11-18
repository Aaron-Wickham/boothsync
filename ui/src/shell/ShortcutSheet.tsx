import { shortcutGroups } from "../lib/shortcuts";
import { Dialog } from "../ui/Dialog";

/** The ? sheet: this screen's keys, then the ones that work everywhere. The groups scroll in the dialog body, Close stays visible below them. */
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
      {shortcutGroups(pathname).map((g) => (
        <section key={g.title} className="shortcut-group">
          <h3>{g.title}</h3>
          <table className="shortcuts">
            <tbody>
              {g.items.map((s) => (
                <tr key={s.keys}>
                  <td>
                    <kbd>{s.keys}</kbd>
                  </td>
                  <td>{s.action}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </Dialog>
  );
}
