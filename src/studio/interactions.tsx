// Interactions: When–If–Do rules shown as sentences, variables, and a live event trace.

import { useState } from 'preact/hooks';
import type { Rule, Variable } from '../shared/model';
import { makeRule } from '../shared/defs';
import { doc, update, coreState, trying, setTrying, allVariables } from './state';
import { TriggerEditor, ConditionEditor, ActionList, describeTrigger, describeCondition, describeAction, parseValue, Suggest } from './actions';
import { Check, Empty, Section, Text, confirmBox } from '../ui/kit';
import { api } from '../shared/api';

export function sentence(r: Rule): string {
  const when = describeTrigger(r.when);
  const ifs = r.if.length ? ` and ${r.if.map(describeCondition).join(' and ')}` : '';
  const dos = r.do.length ? r.do.map(describeAction).join('; ') : 'do nothing yet';
  return `When ${when}${ifs} → ${dos}.`;
}

export function InteractionsWorkspace() {
  const d = doc.value!;
  const [sel, setSel] = useState<string>(d.rules[0]?.id ?? '');
  const [filter, setFilter] = useState('');
  const rule = d.rules.find((r) => r.id === sel);
  const setRule = (patch: Partial<Rule>) => update((x) => Object.assign(x.rules.find((r) => r.id === sel)!, patch), `rule-${sel}`);
  const list = d.rules.filter((r) => !filter || sentence(r).toLowerCase().includes(filter.toLowerCase()) || r.name.toLowerCase().includes(filter.toLowerCase()));
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 420px 320px', height: '100%' }}>
      <div class="scroll" style={{ padding: '12px', minHeight: 0 }}>
        <div class="row" style={{ marginBottom: '10px' }}>
          <h2 class="grow" style={{ margin: 0 }}>Interactions</h2>
          <input type="search" placeholder="Find…" style={{ width: '200px' }} value={filter} onInput={(e) => setFilter(e.currentTarget.value)} />
          <button class="primary" onClick={() => { const r = makeRule(); update((x) => void x.rules.push(r)); setSel(r.id); }}>＋ New interaction</button>
        </div>
        {!d.rules.length && <Empty>An interaction is a sentence: <i>When</i> something happens, <i>if</i> a condition holds, <i>do</i> these actions. Simple buttons need none — choose “When pressed” on the button itself.</Empty>}
        <div class="list">
          {list.map((r) => (
            <div key={r.id} class={`item${r.id === sel ? ' selected' : ''}`} style={{ alignItems: 'start', padding: '8px' }} onClick={() => setSel(r.id)}>
              <input type="checkbox" checked={r.enabled} title="On/off" onClick={(e) => e.stopPropagation()} onChange={(e) => update((x) => void (x.rules.find((y) => y.id === r.id)!.enabled = e.currentTarget.checked))} />
              <div class="grow" style={{ opacity: r.enabled ? 1 : 0.5 }}>
                {r.name && <div style={{ fontWeight: 600 }}>{r.name}</div>}
                <div style={{ fontFamily: 'var(--content)' }}>{sentence(r)}</div>
              </div>
              <span class="actions">
                <button class="icon ghost" title="Duplicate" onClick={(e) => { e.stopPropagation(); const c = { ...structuredClone(r), id: makeRule().id }; update((x) => void x.rules.splice(x.rules.findIndex((y) => y.id === r.id) + 1, 0, c)); }}>⧉</button>
                <button class="icon ghost danger" title="Delete" onClick={async (e) => { e.stopPropagation(); if (await confirmBox('Delete this interaction?', sentence(r), 'Delete', true)) update((x) => void (x.rules = x.rules.filter((y) => y.id !== r.id))); }}>✕</button>
              </span>
            </div>
          ))}
        </div>
      </div>
      <div class="scroll" style={{ borderLeft: '1px solid var(--border)', background: 'var(--bg2)', padding: '12px', minHeight: 0 }}>
        {rule ? (
          <>
            <Section title="Name (optional)"><Text value={rule.name} onChange={(name) => setRule({ name })} /></Section>
            <Section title="When"><TriggerEditor value={rule.when} onChange={(when) => setRule({ when })} /></Section>
            <Section title="If (optional)">
              <div class="col" style={{ gap: '6px' }}>
                {rule.if.map((c, i) => <ConditionEditor key={i} value={c} onChange={(nc) => setRule({ if: rule.if.map((x, k) => (k === i ? nc : x)) })} onRemove={() => setRule({ if: rule.if.filter((_, k) => k !== i) })} />)}
                <button onClick={() => setRule({ if: [...rule.if, { left: { event: true }, op: '==', right: { value: 1 } }] })}>＋ Add condition</button>
              </div>
            </Section>
            <Section title="Do"><ActionList actions={rule.do} onChange={(dd) => setRule({ do: dd })} /></Section>
            <div class="card" style={{ fontFamily: 'var(--content)' }}>{sentence(rule)}</div>
          </>
        ) : <Empty>Select an interaction to edit it.</Empty>}
      </div>
      <div class="scroll" style={{ borderLeft: '1px solid var(--border)', padding: '12px', minHeight: 0 }}>
        <Variables />
        <Trace />
      </div>
    </div>
  );
}

function Variables() {
  const d = doc.value!;
  const used = allVariables().filter((n) => !d.variables.some((v) => v.name === n));
  const live = coreState.value.state?.vars ?? {};
  const set = (i: number, patch: Partial<Variable>) => update((x) => Object.assign(x.variables[i], patch), `var-${i}`);
  return (
    <Section title="Variables">
      <p class="hint">Starting values for each visit. Text can show them: “Score: {'{score}'}”.</p>
      {d.variables.map((v, i) => (
        <div key={i} class="row" style={{ marginBottom: '4px' }}>
          <input type="text" value={v.name} style={{ width: '42%' }} onChange={(e) => set(i, { name: e.currentTarget.value.trim() })} />
          <input type="text" value={JSON.stringify(v.value)} style={{ width: '34%' }} onChange={(e) => { let val: any; try { val = JSON.parse(e.currentTarget.value); } catch { val = parseValue(e.currentTarget.value); } set(i, { value: val }); }} />
          <label class="small" title="Keep the value across visits (totals, counters)"><input type="checkbox" checked={!!v.keep} onChange={(e) => set(i, { keep: e.currentTarget.checked })} />keep</label>
          <button class="icon ghost danger" onClick={() => update((x) => void x.variables.splice(i, 1))}>✕</button>
        </div>
      ))}
      <button onClick={() => update((x) => void x.variables.push({ name: `var${x.variables.length + 1}`, value: 0 }))}>＋ Variable</button>
      {used.length > 0 && <p class="hint">Used but not declared (start empty): {used.join(', ')} <button class="small" onClick={() => update((x) => void x.variables.push(...used.map((name) => ({ name, value: 0 }))))}>declare</button></p>}
      {trying.value && Object.keys(live).length > 0 && (
        <div class="card" style={{ marginTop: '8px' }}>
          <h3>Now</h3>
          {Object.entries(live).map(([k, v]) => <div key={k} class="row small"><span class="grow">{k}</span><code>{JSON.stringify(v).slice(0, 40)}</code></div>)}
        </div>
      )}
    </Section>
  );
}

function Trace() {
  const [name, setName] = useState('');
  const [value, setValue] = useState('1');
  const trace = coreState.value.trace;
  return (
    <Section title="Try events">
      {!trying.value ? (
        <div><p class="hint">Start Try it to run the exhibit and watch what happens.</p><button class="primary" onClick={() => setTrying(true)}>▶ Try it</button></div>
      ) : (
        <>
          <div class="row" style={{ marginBottom: '6px' }}>
            <Suggest value={name} onChange={setName} options={(doc.value?.rules ?? []).filter((r) => r.when.type === 'event').map((r) => (r.when as any).name)} placeholder="event name" />
            <input type="text" value={value} style={{ width: '70px' }} onInput={(e) => setValue(e.currentTarget.value)} />
            <button onClick={() => api('/api/session/event', { kind: 'event', source: name, value: parseValue(value) })}>Send</button>
          </div>
          <div class="row" style={{ marginBottom: '6px' }}>
            <button class="small" onClick={() => api('/api/session/reset', {})}>New visit</button>
            <Check value={false} onChange={() => (coreState.value = { ...coreState.value, trace: [] })} label="clear" />
          </div>
          <div style={{ fontSize: '11px', maxHeight: '320px', overflow: 'auto' }}>
            {trace.slice().reverse().slice(0, 120).map((t, i) => (
              <div key={i} class="row" style={{ gap: '6px', borderBottom: '1px solid var(--bg3)' }}>
                <span class="pill">{t.kind}</span><span class="grow">{t.source}</span><code class="muted">{t.value === null ? '' : JSON.stringify(t.value).slice(0, 24)}</code>
              </div>
            ))}
          </div>
        </>
      )}
    </Section>
  );
}
