import { useRef, useState, type ReactNode } from "react";
import tokensCss from "../styles/tokens.css?raw";
import {
  Badge, Button, ChoiceTiles, ContextMenu, Dialog, Disclosure, EmptyState, Field, Icon, IconButton, InfoTip, KeyHint, Ladder, Logo,
  MenuButton, NextStepStrip, Notice, Panel, Popover, Progress, Segmented, Skeleton, StepTrail, Switch, Tabs,
  Tour, useToast, type BadgeTone, type MenuItem,
} from "../ui";

/** name/value pairs read from tokens.css at build time, so the table cannot drift from the file. */
function readTokens(css: string): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    out.push({ name: m[1], value: m[2].replace(/\s+/g, " ").trim() });
  }
  return out;
}
const TOKENS = readTokens(tokensCss);
const COLOUR_NAMES = new Set(TOKENS.filter((t) => /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\(|color-mix\()/i.test(t.value)).map((t) => t.name));
/** A token value is a colour if it is a literal colour or a var() of a colour token. */
function isColour(value: string): boolean {
  if (/^(#[0-9a-f]{3,8}|rgba?\(|hsla?\(|color-mix\()/i.test(value)) return true;
  const m = value.match(/^var\((--[a-z0-9-]+)\)$/i);
  return !!m && COLOUR_NAMES.has(m[1]);
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="ds-section">
    <h2>{title}</h2>
    <div className="ds-row">{children}</div>
  </section>
);

const MENU: MenuItem[] = [
  { label: "Rename", onSelect: () => {}, hint: "R" },
  { label: "Checked option", checked: true, onSelect: () => {}, keep: true },
  { label: "Disabled item", disabled: true },
  { label: "More", submenu: [{ label: "Nested one", onSelect: () => {} }] },
  { label: "Delete", danger: true, onSelect: () => {} },
];
const TONES: BadgeTone[] = ["ok", "review", "manual", "offline", "running", "failed"];
const TOUR = [
  { target: "#tour-target", title: "Tour step one", body: "Sample copy for the first step." },
  { target: "#tour-target", title: "Tour step two", body: "Sample copy for the last step." },
];

export default function DesignShowcase() {
  const toast = useToast();
  const [seg, setSeg] = useState("b");
  const [on, setOn] = useState(true);
  const [tile, setTile] = useState<string | null>(null);
  const [tab, setTab] = useState("one");
  const [level, setLevel] = useState("two");
  const [dialog, setDialog] = useState(false);
  const [pop, setPop] = useState(false);
  const [ctx, setCtx] = useState<{ x: number; y: number } | null>(null);
  const [tour, setTour] = useState(false);
  const popAnchor = useRef<HTMLSpanElement>(null);

  return (
    <main className="screen design-showcase">
      <h1>Design system</h1>
      <p className="muted">Every primitive in every state. Dev only: this route is not in production builds.</p>

      <Section title="Logo">
        <Logo height={22} />
        <Logo height={64} />
        <Logo variant="mark" height={22} />
        <Logo variant="mark" height={64} />
      </Section>

      <Section title="Button">
        {(["primary", "secondary", "ghost", "danger"] as const).map((v) => (
          <Button key={v} variant={v}>{v}</Button>
        ))}
        <Button size="sm">Small</Button>
        <Button size="lg">Large</Button>
        <Button variant="primary" autoFocus>Focused (autoFocus)</Button>
        <Button disabled title="Disabled because there is nothing to do yet">Disabled</Button>
        <Button busy busyLabel="Working">Busy</Button>
      </Section>

      <Section title="IconButton">
        <IconButton label="Ghost icon">+</IconButton>
        <IconButton label="Secondary icon" variant="secondary">+</IconButton>
        <IconButton label="Disabled icon" disabled>+</IconButton>
      </Section>

      <Section title="Field">
        <Field label="Plain field" hint="A hint under the input.">
          {({ id, describedBy }) => <input className="input" id={id} aria-describedby={describedBy} defaultValue="Value" />}
        </Field>
        <Field label="Field with error" error="Something is wrong here.">
          {({ id, describedBy }) => <input className="input" id={id} aria-describedby={describedBy} aria-invalid defaultValue="Bad" />}
        </Field>
        <Field label="Disabled field">
          {({ id, describedBy }) => <input className="input" id={id} aria-describedby={describedBy} disabled defaultValue="Locked" />}
        </Field>
      </Section>

      <Section title="Segmented">
        <Segmented label="Choice" value={seg} onChange={setSeg} options={[{ value: "a", label: "A" }, { value: "b", label: "B" }, { value: "c", label: "C" }]} />
        <Segmented label="Small choice" size="sm" value={seg} onChange={setSeg} options={[{ value: "a", label: "A" }, { value: "b", label: "B" }]} />
        <Segmented label="Disabled choice" disabled value="a" onChange={() => {}} options={[{ value: "a", label: "A" }, { value: "b", label: "B" }]} />
      </Section>

      <Section title="Switch">
        <Switch label="Enabled switch" checked={on} onChange={() => setOn(!on)} />
        <Switch label="Off switch" checked={false} onChange={() => {}} />
        <Switch label="Disabled switch" checked disabled onChange={() => {}} />
      </Section>

      <Section title="ChoiceTiles">
        <div style={{ width: 320 }}>
          <ChoiceTiles
            label="Tile choice"
            columns={4}
            value={tile}
            onChange={setTile}
            options={[
              { value: "wide", label: "Wide", icon: <Icon name="roleWide" size={20} /> },
              { value: "decks", label: "Decks", icon: <Icon name="roleDecks" size={20} /> },
              { value: "behind", label: "Behind the DJ", icon: <Icon name="roleBehind" size={20} /> },
              { value: "off", label: "Disabled", icon: <Icon name="roleOther" size={20} />, disabled: true },
            ]}
          />
        </div>
      </Section>

      {/* labels fit: the longest button, segment and chip words in the app, in a 240 px column (the narrowest panel) */}
      <Section title="Labels fit">
        <div className="ds-fit" data-testid="fit-240" style={{ width: 240 }}>
          <div className="row wrap">
            <Button>Use these settings for new projects</Button>
            <Button variant="primary">Export to Premiere</Button>
            <Button size="sm">Earlier bar</Button>
            <Button size="sm">Later bar</Button>
          </div>
          <Segmented label="Zoom presets" size="sm" value="set" onChange={() => {}} options={[{ value: "set", label: "Set" }, { value: "song", label: "Song" }, { value: "30", label: "30 s" }, { value: "10", label: "10 s" }]} />
        </div>
      </Section>

      <Section title="MenuButton">
        <MenuButton label="Actions" items={MENU} />
        <MenuButton label="Disabled menu" items={MENU} disabled />
      </Section>

      <Section title="ContextMenu">
        <div
          tabIndex={0}
          className="panel"
          style={{ padding: "var(--sp-4)" }}
          onContextMenu={(e) => { e.preventDefault(); setCtx({ x: e.clientX, y: e.clientY }); }}
        >
          Right-click here
        </div>
        {ctx && <ContextMenu x={ctx.x} y={ctx.y} items={MENU} label="Sample context menu" onClose={() => setCtx(null)} />}
      </Section>

      <Section title="Popover">
        <span ref={popAnchor}><Button onClick={() => setPop((o) => !o)} aria-expanded={pop}>Toggle popover</Button></span>
        <Popover anchorRef={popAnchor} open={pop} onClose={() => setPop(false)} label="Sample popover">
          <p>Popover content.</p>
        </Popover>
      </Section>

      <Section title="Dialog">
        <Button onClick={() => setDialog(true)}>Open dialog</Button>
        {dialog && (
          <Dialog title="Sample dialog" onClose={() => setDialog(false)} actions={<Button variant="primary" onClick={() => setDialog(false)}>Done</Button>}>
            <p>Dialog body text.</p>
          </Dialog>
        )}
      </Section>

      <Section title="Toast">
        <Button onClick={() => toast("Plain toast")}>Show toast</Button>
        <Button onClick={() => toast("Toast with action", { action: { label: "Undo", onClick: () => {} } })}>Show toast with action</Button>
      </Section>

      <Section title="Notice">
        <Notice tone="info">Info notice.</Notice>
        <Notice tone="warning" action={{ label: "Fix it", onClick: () => {} }}>Warning notice with an action.</Notice>
        <Notice tone="error">Error notice.</Notice>
      </Section>

      <Section title="Badge">
        {TONES.map((t) => <Badge key={t} tone={t}>{t}</Badge>)}
      </Section>

      <Section title="Progress">
        <Progress label="Determinate progress" value={0.4} message="40% done" />
        <Progress label="Indeterminate progress" value={null} message="Starting" />
        <Progress label="Failed progress" value={0.7} failed message="Stopped" />
      </Section>

      <Section title="Skeleton">
        <Skeleton width={160} height={16} />
        <Skeleton width="12rem" height={48} />
      </Section>

      <Section title="EmptyState">
        <EmptyState title="Nothing here yet" action={<Button>Add something</Button>}>Sample empty-state copy.</EmptyState>
      </Section>

      <Section title="KeyHint">
        <KeyHint keys="Space" />
        <KeyHint keys="⌘Z" />
      </Section>

      <Section title="Panel">
        <Panel title="Sample panel" actions={<Button size="sm">Action</Button>}><p>Panel body.</p></Panel>
      </Section>

      <Section title="Disclosure">
        <Disclosure title="Closed disclosure" summary="a summary"><p>Hidden body.</p></Disclosure>
        <Disclosure title="Open disclosure" defaultOpen><p>Visible body.</p></Disclosure>
      </Section>

      <Section title="Tabs">
        <Tabs label="Sample tabs" idPrefix="ds" value={tab} onChange={setTab} tabs={[{ id: "one", label: "One" }, { id: "two", label: "Two", count: 3 }, { id: "three", label: "Three" }]} />
        <div role="tabpanel" aria-labelledby={`ds-tab-${tab}`} id={`ds-panel-${tab}`}>Panel for {tab}</div>
      </Section>

      <Section title="NextStepStrip">
        <NextStepStrip title="Next step" action={<Button variant="primary">Continue</Button>} secondary={<Button variant="ghost">Later</Button>}>
          Sample guidance for what to do next.
        </NextStepStrip>
      </Section>

      <Section title="Ladder">
        <Ladder levels={[{ id: "one", label: "Level one" }, { id: "two", label: "Level two" }, { id: "three", label: "Level three" }]} current={level} onSelect={setLevel} />
      </Section>

      <Section title="StepTrail">
        <StepTrail steps={[
          { id: "a", label: "Import", state: "done", href: "/_design" },
          { id: "b", label: "Sync", state: "current", href: "/_design" },
          { id: "c", label: "Timeline", state: "next", href: "/_design" },
        ]} />
      </Section>

      <Section title="InfoTip">
        <span>Hover or focus <InfoTip label="About this">Explanatory tip text.</InfoTip></span>
      </Section>

      <Section title="Tour">
        <Button id="tour-target" onClick={() => setTour(true)}>Replay tour</Button>
        <Tour id="design-showcase" steps={TOUR} open={tour} onClose={() => setTour(false)} focusOnOpen />
      </Section>

      <section className="ds-section">
        <h2>Tokens</h2>
        <table aria-label="Tokens" className="design-tokens">
          <thead><tr><th>Name</th><th>Value</th><th>Sample</th></tr></thead>
          <tbody>
            {TOKENS.map((t) => (
              <tr key={t.name}>
                <td>{t.name}</td>
                <td>{t.value}</td>
                <td>{isColour(t.value) ? <span aria-hidden className="ds-swatch" style={{ background: `var(${t.name})` }} /> : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}
