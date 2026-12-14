import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './styles.css';
import ViewerShell from './ViewerShell.jsx';
import { viewIdOf, compareViews } from './view-identity.js';
import { diagramTypeOf } from './diagrams/registry.js';
import { moduleColorMap, PALETTES, themeVariables, withoutWash } from './visual-style.js';
import { usePanels } from './features/usePanels.js';
import { graphInputWithEdits } from './session-graph.js';
import { DEFAULT_LOCALE } from './i18n.js';
import { setComparison } from './graph-diff.js';

const input = JSON.parse(document.querySelector('#graph-data').textContent);
setComparison(JSON.parse(document.querySelector('#graph-compare')?.textContent ?? 'null'));
const diagrams = [...(Array.isArray(input.diagrams) ? input.diagrams : [input])]
  .sort(compareViews);

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

// Appearance follows the system by default; a manual choice wins in both directions and survives switching diagrams.
function useAppearance() {
  const [preference, setPreference] = useState('system');
  const [systemDark, setSystemDark] = useState(darkQuery.matches);
  useEffect(() => {
    const sync = event => setSystemDark(event.matches);
    darkQuery.addEventListener('change', sync);
    return () => darkQuery.removeEventListener('change', sync);
  }, []);
  return { preference, setPreference, theme: preference === 'system' ? (systemDark ? 'dark' : 'light') : preference };
}

function Viewer() {
  const [activeType, setActiveType] = useState(viewIdOf(diagrams[0]));
  const drafts = useRef(new Map());
  const task = useState({ seeds: [], intent: '' });
  // Edge motion is opt-in: a running dash reads as the dashed (inferred) notation.
  const flowControl = useState(true);
  const { preference, setPreference, theme } = useAppearance();
  const panels = usePanels();
  const originalGraph = diagrams.find(item => viewIdOf(item) === activeType) ?? diagrams[0];
  const graph = drafts.current.get(activeType) ?? originalGraph;
  const switchDiagram = (type, currentGraph) => {
    drafts.current.set(activeType, currentGraph);
    setActiveType(type);
  };
  const graphForSave = useCallback(currentGraph => graphInputWithEdits(input, drafts.current, currentGraph), []);
  // Card wash is on by default and for every page: the module chip and frame stay, the faint surface tint (and the fill
  // of a state's lifecycle tone) can be switched off for the current session only.
  const [wash, setWash] = useState(true);
  const moduleColors = useMemo(() => {
    const colors = moduleColorMap(diagrams, PALETTES[theme]);
    return wash ? colors : withoutWash(colors, PALETTES[theme]);
  }, [theme, wash]);
  useEffect(() => { document.documentElement.lang = graph.meta.locale ?? DEFAULT_LOCALE; }, [graph.meta.locale]);
  useEffect(() => { document.title = `${graph.meta.title} · QGraphFlow`; }, [graph.meta.title]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.appearance = preference;
    for (const [name, value] of Object.entries(themeVariables(PALETTES[theme]))) document.documentElement.style.setProperty(name, value);
  }, [theme, preference]);
  return <ReactFlowProvider><ViewerShell task={task} flowControl={flowControl} key={activeType} graph={graph} originalGraph={originalGraph} graphForSave={graphForSave} allDiagrams={diagrams} moduleColors={moduleColors} wash={wash} setWash={setWash} onDiagramChange={switchDiagram} theme={theme} appearance={preference} setAppearance={setPreference} panels={panels} /></ReactFlowProvider>;
}

createRoot(document.getElementById('root')).render(<Viewer />);
