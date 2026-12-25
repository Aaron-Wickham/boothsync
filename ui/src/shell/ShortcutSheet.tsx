import { shortcutGroups, type ShortcutGroup } from "../lib/shortcuts";
import { Dialog } from "../ui/Dialog";
import { Disclosure } from "../ui/Panel";

function Group({ g }: { g: ShortcutGroup }) {
  return (
    <section className="shortcut-group">
      <h3>{g.title}</h3>
      <table className="shortcuts">
        <tbody>
          {g.items.map((s) => (
            <tr key={`${s.keys} ${s.action}`}>
              <td>
                <kbd>{s.keys}</kbd>
              </td>
              <td title={s.hint ?? s.action}>{s.action}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/**
 * The ? sheet: this screen's keys, then the ones that work everywhere, two to a row. On a Timeline step the
 * other steps' keys and Everywhere fold behind one row. The groups scroll in the dialog body; Close stays visible.
 */
export default function ShortcutSheet({ pathname, onClose }: { pathname: string; onClose: () => void }) {
  const groups = shortcutGroups(pathname);
  const main = groups.filter((g) => !g.more);
  const more = groups.filter((g) => g.more);
  return (
    <Dialog
      title="Keyboard shortcuts"
      onClose={onClose}
      // focus starts on Close: the first control in the body is the fold at its foot, and focusing that scrolled a
      // tall sheet past its first rows in a short window
      initialFocus=".dialog-actions button"
      actions={
        <button className="btn" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="shortcut-sheet">
        {main.map((g) => (
          <Group key={g.title} g={g} />
        ))}
        {more.length > 0 && (
          <Disclosure title={`Other steps · Everywhere`}>
            {more.map((g) => (
              <Group key={g.title} g={g} />
            ))}
          </Disclosure>
        )}
      </div>
    </Dialog>
  );
}
