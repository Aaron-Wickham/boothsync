import { useRef, useState, type ReactNode } from "react";
import tokensCss from "../styles/tokens.css?raw";
import {
  Badge, Button, ChoiceTiles, ContextMenu, Dialog, Disclosure, EmptyState, Field, Icon, IconButton, InfoTip, KeyHint, Ladder, Logo,
  MenuButton, NextStepStrip, Notice, PageHeader, Panel, Popover, Progress, Row, Rows, Section, Segmented, Skeleton, Slider, StatusDot, StepTrail, Switch,
  Tile, TileGrid, Tour, useToast, type BadgeTone, type MenuItem,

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

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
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
  const [amount, setAmount] = useState(8);
  const [zoom, setZoom] = useState(0.4);
  const [seg, setSeg] = useState("b");
  const [on, setOn] = useState(true);
  const [tile, setTile] = useState<string | null>(null);
  const [look, setLook] = useState("one");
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

      <Part title="Logo">
        <Logo height={22} />
        <Logo height={64} />
        <Logo variant="mark" height={22} />
        <Logo variant="mark" height={64} />
      </Part>

      <Part title="Button">
        {(["primary", "secondary", "ghost", "danger"] as const).map((v) => (
          <Button key={v} variant={v}>{v}</Button>
        ))}
        <Button size="sm">Small</Button>
        <Button size="lg">Large</Button>
        <Button variant="primary" autoFocus>Focused (autoFocus)</Button>
        <Button><Icon name="reroll" />With an icon</Button>
        <Button disabled title="Disabled because there is nothing to do yet">Disabled</Button>
        <Button busy busyLabel="Working">Busy</Button>
      </Part>

      <Part title="IconButton">
        <IconButton label="Ghost icon"><Icon name="add" /></IconButton>
        <IconButton label="Secondary icon" variant="secondary"><Icon name="add" /></IconButton>
        <IconButton label="Disabled icon" disabled><Icon name="add" /></IconButton>
      </Part>

      <Part title="Field">
        <Field label="Plain field" hint="A hint under the input.">
          {({ id, describedBy }) => <input className="input" id={id} aria-describedby={describedBy} defaultValue="Value" />}
        </Field>
        <Field label="Field with error" error="Something is wrong here.">
          {({ id, describedBy }) => <input className="input" id={id} aria-describedby={describedBy} aria-invalid defaultValue="Bad" />}
        </Field>
        <Field label="Disabled field">
          {({ id, describedBy }) => <input className="input" id={id} aria-describedby={describedBy} disabled defaultValue="Locked" />}
        </Field>
      </Part>

      <Part title="Segmented">
        <Segmented label="Choice" value={seg} onChange={setSeg} options={[{ value: "a", label: "A" }, { value: "b", label: "B" }, { value: "c", label: "C" }]} />
        <Segmented label="Small choice" size="sm" value={seg} onChange={setSeg} options={[{ value: "a", label: "A" }, { value: "b", label: "B" }]} />
        <Segmented label="Disabled choice" disabled value="a" onChange={() => {}} options={[{ value: "a", label: "A" }, { value: "b", label: "B" }]} />
      </Part>

      <Part title="Slider">
        <div className="ds-row" style={{ width: 320 }}>
          <Slider label="Amount" fill max={30} step={0.5} value={amount} text={`${amount}%`} onCommit={setAmount} />
          <span className="t-data">{`${amount}%`}</span>
        </div>
        <div className="ds-row" style={{ width: 320 }}>
          <Slider label="Zoom in time" max={1} value={zoom} onChange={setZoom} />
        </div>
        <div className="ds-row" style={{ width: 320 }}>
          <Slider label="Disabled amount" fill max={30} value={10} disabled />
        </div>
      </Part>

      <Part title="Switch">
        <Switch label="Enabled switch" checked={on} onChange={() => setOn(!on)} />
        <Switch label="Off switch" checked={false} onChange={() => {}} />
        <Switch label="Disabled switch" checked disabled onChange={() => {}} />
      </Part>

      <Part title="ChoiceTiles">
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
      </Part>

      {/* labels fit: the longest button, segment and chip words in the app, in a 240 px column (the narrowest panel) */}
      <Part title="Labels fit">
        <div className="ds-fit" data-testid="fit-240" style={{ width: 240 }}>
          <div className="row wrap">
            <Button>Use these settings for new projects</Button>
            <Button variant="primary">Save as MP4</Button>
            <Button size="sm">Earlier bar</Button>
            <Button size="sm">Later bar</Button>
          </div>
          <Segmented label="Zoom presets" size="sm" value="set" onChange={() => {}} options={[{ value: "set", label: "Set" }, { value: "song", label: "Song" }, { value: "30", label: "30 s" }, { value: "10", label: "10 s" }]} />
        </div>
      </Part>

      <Part title="MenuButton">
        <MenuButton label="Actions" items={MENU} />
        <MenuButton label="Disabled menu" items={MENU} disabled />
      </Part>

      <Part title="ContextMenu">
        <div
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a place to try a menu: this screen is for whoever builds the app
          tabIndex={0}
          className="panel"
          style={{ padding: "var(--sp-4)" }}
          onContextMenu={(e) => { e.preventDefault(); setCtx({ x: e.clientX, y: e.clientY }); }}
        >
          Right-click here
        </div>
        {ctx && <ContextMenu x={ctx.x} y={ctx.y} items={MENU} label="Sample context menu" onClose={() => setCtx(null)} />}
      </Part>

      <Part title="Popover">
        <span ref={popAnchor}><Button onClick={() => setPop((o) => !o)} aria-expanded={pop}>Toggle popover</Button></span>
        <Popover anchorRef={popAnchor} open={pop} onClose={() => setPop(false)} label="Sample popover">
          <p>Popover content.</p>
        </Popover>
      </Part>

      <Part title="Dialog">
        <Button onClick={() => setDialog(true)}>Open dialog</Button>
        {dialog && (
          <Dialog title="Sample dialog" onClose={() => setDialog(false)} actions={<Button variant="primary" onClick={() => setDialog(false)}>Done</Button>}>
            <p>Dialog body text.</p>
          </Dialog>
        )}
      </Part>

      <Part title="Toast">
        <Button onClick={() => toast("Plain toast")}>Show toast</Button>
        <Button onClick={() => toast("Toast with action", { action: { label: "Undo", onClick: () => {} } })}>Show toast with action</Button>
      </Part>

      <Part title="Notice">
        <Notice tone="info">Info notice.</Notice>
        <Notice tone="warning" action={{ label: "Fix it", onClick: () => {} }}>Warning notice with an action.</Notice>
        <Notice tone="error">Error notice.</Notice>
      </Part>

      <Part title="Type">
        <p className="t-display">Display</p><p className="t-title">Title</p><p className="t-heading">Heading</p><p>Body</p>
        <p className="t-label">Label</p><p className="t-caption">Caption</p><p className="t-data">0:32 128 BPM</p>
      </Part>

      <Part title="Badge">
        {TONES.map((t) => <Badge key={t} tone={t}>{t}</Badge>)}
      </Part>

      <Part title="Progress">
        <Progress label="Determinate progress" value={0.4} message="40% done" />
        <Progress label="Indeterminate progress" value={null} message="Starting" />
        <Progress label="Failed progress" value={0.7} failed message="Stopped" />
      </Part>

      <Part title="Skeleton">
        <Skeleton width={160} height={16} />
        <Skeleton width="12rem" height={48} />
      </Part>

      <Part title="EmptyState">
        <EmptyState title="Nothing here yet" action={<Button>Add something</Button>}>Sample empty-state copy.</EmptyState>
      </Part>

      <Part title="KeyHint">
        <KeyHint keys="Space" />
        <KeyHint keys="⌘Z" />
      </Part>

      <Part title="Panel">
        <div style={{ width: 320 }}>
          <Panel
            title="Sample panel"
            icon="drops"
            count={12}
            actions={<MenuButton label="Panel actions" trigger="more" items={MENU} />}
            foot={<><Button variant="primary" size="lg">The one primary</Button><Button>Undo</Button><Button>Reset</Button></>}
          >
            <Section title="Aligned rows">
              <Row label="Pace" aligned><Segmented label="Pace" size="sm" value={seg} onChange={setSeg} options={[{ value: "a", label: "Slow" }, { value: "b", label: "Medium" }]} /></Row>
              <Row label="Length" aligned><span className="t-data">4 bars</span></Row>
            </Section>
            <Section title="Rows that open" action={<Button variant="ghost" size="sm">Reset all</Button>}>
              <Row label="Zoom" dot onClick={() => {}} action={<IconButton label="Reset zoom"><Icon name="reset" /></IconButton>}>Gentle</Row>
              <Row label="Flash on the drop" onClick={() => {}}>Off</Row>
              <Row label="Not available" disabled onClick={() => {}}>Off</Row>
            </Section>
            <Section title="Folded section" collapsible defaultOpen={false}><p>Folded content.</p></Section>
          </Panel>
        </div>
      </Part>

      <Part title="Rows">
        <div style={{ width: 320 }}>
          <Rows first="Shape">
            <Section title="Shape" value="Wide"><Segmented label="Shape" value={seg} onChange={setSeg} options={[{ value: "a", label: "Wide" }, { value: "b", label: "Tall" }]} /></Section>
            <Section title="Light" value="Brighter" reset={<IconButton label="Reset light"><Icon name="reset" /></IconButton>}><p>Its controls.</p></Section>
            <Section title="A setting with a long value" value="GOPRO HERO 13 BLACK on the left side of the booth"><p>Its controls.</p></Section>
          </Rows>
        </div>
      </Part>

      <Part title="Tile">
        <div style={{ width: 480 }}>
          <TileGrid
            label="Picture choice"
            value={look}
            onChange={setLook}
            options={[
              { value: "one", name: "Balanced", caption: "Cuts on the phrase", picture: <span /> },
              { value: "two", name: "Fast", caption: "Cuts every bar", picture: <span />, badge: <Badge tone="ok">Best</Badge> },
              { value: "three", name: "Off", picture: <span />, disabled: true },
            ]}
          />
        </div>
        <div style={{ width: 280 }}>
          <TileGrid label="Sample clips" min={120}>
            <Tile shape="tall" name="First clip" caption="0:32" picture={<span />} selected onClick={() => {}} tools={<IconButton label="Rename First clip"><Icon name="rename" /></IconButton>} />
            <Tile shape="tall" name="Second clip" caption="0:28" picture={<span />} selected={false} onClick={() => {}} />
          </TileGrid>
        </div>
      </Part>

      <Part title="StatusDot">
        {(["ok", "review", "failed", "offline", "running", "rec"] as const).map((k) => <span key={k} className="row"><StatusDot kind={k} />{k}</span>)}
      </Part>

      <Part title="Disclosure">
        <Disclosure title="Closed disclosure" summary="a summary"><p>Hidden body.</p></Disclosure>
        <Disclosure title="Open disclosure" defaultOpen><p>Visible body.</p></Disclosure>
      </Part>

      <Part title="PageHeader">
        <div className="grow">
          <PageHeader
            status="60 cuts across 9 songs"
            links={<a href="#tour-target">Quiet link</a>}
            secondary={<Button>Second way</Button>}
            action={<Button variant="primary">The way forward</Button>}
          />
        </div>
      </Part>

      <Part title="NextStepStrip">
        <NextStepStrip title="Next step" action={<Button variant="primary">Continue</Button>} secondary={<Button variant="ghost">Later</Button>}>
          Sample guidance for what to do next.
        </NextStepStrip>
      </Part>

      <Part title="Ladder">
        <Ladder levels={[{ id: "one", label: "Level one" }, { id: "two", label: "Level two" }, { id: "three", label: "Level three" }]} current={level} onSelect={setLevel} />
      </Part>

      <Part title="StepTrail">
        <StepTrail steps={[
          { id: "a", label: "Import", state: "done", href: "/_design" },
          { id: "b", label: "Sync", state: "current", href: "/_design" },
          { id: "c", label: "Timeline", state: "next", href: "/_design" },
        ]} />
      </Part>

      <Part title="InfoTip">
        <span>Hover or focus <InfoTip label="About this">Explanatory tip text.</InfoTip></span>
      </Part>

      <Part title="Tour">
        <Button id="tour-target" onClick={() => setTour(true)}>Replay tour</Button>
        <Tour id="design-showcase" steps={TOUR} open={tour} onClose={() => setTour(false)} focusOnOpen />
      </Part>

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
