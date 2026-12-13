import React, { useEffect, useState } from 'react';
import { createSelection } from './task-context.js';
import { downloadBlob } from './features/download.js';
import Icon from './icons.jsx';

export function AddToTask({ task: [draft, setDraft], seed, disabled, t }) {
  const { seeds } = draft;
  const present = seeds.some(s => s.viewId === seed.viewId && s.kind === seed.kind && s.id === seed.id);
  return <button id="task-add" disabled={disabled || present || seeds.length >= 8}
    onClick={() => setDraft({ ...draft, seeds: [...seeds, seed] })}>
    {present ? t('In task') : seeds.length >= 8 ? t('Task full') : t('Add to task')}
  </button>;
}

function ContextRow({ item }) {
  return <li>
    <code>{item.viewId} · {item.kind} · {item.id}</code>
    {item.label && <div>{item.label}</div>}
    {item.scopes?.map(scope => <div key={scope.id}>{scope.kind} · {scope.guard ?? scope.operandId}</div>)}
    {item.anchors.map((a, i) => <code className="source-path" key={i}>{a.file}#{a.lineStart}{a.lineEnd !== a.lineStart && '–' + a.lineEnd}</code>)}
  </li>;
}

export default function TaskDraft({ task: [draft, setDraft], graph, graphForSave, disabled, t }) {
  const { seeds, intent } = draft;
  const [preview, setPreview] = useState(null);
  // Bind the preview to the accepted graph and draft. A pending digest from an older render
  // cannot enable a download after editing, changing the task, or switching views.
  useEffect(() => {
    if (disabled) return;
    let active = true;
    const data = graphForSave(graph);
    const show = result => { if (active) setPreview({ draft, graph, ...result }); };
    createSelection(data, { seeds, intent: intent.trim() || '…' }).then(selection => show({ selection }), error => show({ error }));
    return () => { active = false; };
  }, [graph, graphForSave, draft, disabled]);
  const current = !disabled && preview?.graph === graph && preview?.draft === draft ? preview : null;
  const selection = current?.selection, context = selection?.context;
  const moveUp = index => {
    const next = seeds.slice();
    next.splice(index - 1, 0, ...next.splice(index, 1));
    setDraft({ ...draft, seeds: next });
  };
  const download = () => {
    if (!selection || !intent.trim()) return;
    downloadBlob(new Blob([JSON.stringify(selection)], { type: 'application/json' }), 'selection.json');
  };

  return <section className="inspector-card task-draft" aria-label={t('Task draft')}>
    <div className="task-heading"><strong>{t('Task draft')}</strong><span>{seeds.length} / 8</span></div>
    <ol>{seeds.map((seed, i) => <li key={JSON.stringify(seed)}>
      <span>{seed.viewId} · {seed.kind} · {seed.id}</span>
      {i > 0 && <button aria-label={t('Move up')} title={t('Move up')} onClick={() => moveUp(i)}><Icon name="chevron" /></button>}
      <button aria-label={t('Remove from task')} title={t('Remove from task')}
        onClick={() => setDraft({ ...draft, seeds: seeds.filter((_, j) => i !== j) })}><Icon name="close" /></button>
    </li>)}</ol>
    <label>{t('Task objective')}
      <textarea value={intent} maxLength={1000} rows={2} required onChange={event => setDraft({ ...draft, intent: event.target.value })} />
    </label>
    {context && <details className="task-preview">
      <summary>{t('Read-only context')} · {context.elements.length}
        {context.related.length > 0 && <span>{t('Same source range')} · {context.related.length}</span>}
      </summary>
      <ul>{context.elements.map((item, i) => <ContextRow item={item} key={i} />)}</ul>
      {context.related.length > 0 && <>
        <h3>{t('Same source range')}</h3>
        <ul>{context.related.map((item, i) => <ContextRow item={item} key={i} />)}</ul>
      </>}
    </details>}
    {context?.omitted.map(item => <p key={item.reason}>{t('Omitted due to size · {count}', { count: item.omittedCount })}</p>)}
    {current?.error && <p role="alert">{t(current.error.code === 'REQUIRED_CONTEXT_TOO_LARGE'
      ? 'Reduce the selection or shorten the objective.' : 'Could not prepare the selection. Check the graph and browser security settings.')}</p>}
    <p>{t('No source excerpts or write access.')}</p>
    <div className="card-actions"><button id="task-export" disabled={!selection || !intent.trim()} onClick={download}>
      <Icon name="download" />{t('Download selection.json')}
    </button></div>
  </section>;
}
