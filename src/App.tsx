import { lazy, Suspense, useEffect, useState } from 'react';
import HomePage from './components/HomePage';
import { studio } from './core/store';

const Editor = lazy(() => import('./Editor'));
const SceneKnowledgePage = lazy(() => import('./components/SceneKnowledgePage'));
const currentPage = () => location.hash === '#knowledge' ? 'knowledge' : location.hash === '#output' ? 'output' : location.hash === '#editor' ? 'editor' : 'home';

export default function App() {
  const [page, setPage] = useState(currentPage);
  const [hasEditor, setHasEditor] = useState(() => ['editor', 'output'].includes(currentPage()));
  useEffect(() => {
    function navigate() {
      studio.patch({ playing: false, preview: null });
      studio.persistNow();
      const next = currentPage();
      if (next === 'editor' || next === 'output') setHasEditor(true);
      setPage(next);
    }
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  const openEditor = () => { location.hash = 'editor'; };
  return <>
    {page === 'home' && <HomePage onOpen={openEditor} onOutput={() => { location.hash = 'output'; }} />}
    {hasEditor && <div hidden={page === 'home' || page === 'knowledge'} inert={page === 'home' || page === 'knowledge'} aria-hidden={page === 'home' || page === 'knowledge' || undefined}>
      <Suspense fallback={<p role="status">Loading editor…</p>}>
        <Editor active={page === 'editor' || page === 'output'} outputOpen={page === 'output'} onOutputClose={openEditor} onHome={() => { location.hash = ''; }} onKnowledge={() => { location.hash = 'knowledge'; }} onOutput={() => { location.hash = page === 'output' ? 'editor' : 'output'; }} />
      </Suspense>
    </div>}
    {page === 'knowledge' && <Suspense fallback={<p role="status">Loading scene knowledge…</p>}><SceneKnowledgePage onEditor={openEditor} onHome={() => { location.hash = ''; }} /></Suspense>}
  </>;
}
