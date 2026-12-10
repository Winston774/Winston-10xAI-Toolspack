import { Suspense, lazy } from 'react';

// Split bundles: the OBS `/output` page never downloads the studio chrome (and vice versa).
const OutputStagePage = lazy(() => import('./output/OutputStagePage').then((m) => ({ default: m.OutputStagePage })));
const StudioApp = lazy(() => import('./studio/StudioApp').then((m) => ({ default: m.StudioApp })));

/** `/output` renders the chrome-free OBS / Google Meet stage; everything else is the studio. */
export function App() {
  const isOutput = window.location.pathname.startsWith('/output');
  return <Suspense fallback={null}>{isOutput ? <OutputStagePage /> : <StudioApp />}</Suspense>;
}

export default App;
