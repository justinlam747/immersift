import { useEffect, useState } from 'react';
import Editor from './Editor';
import HomePage from './components/HomePage';
import { studio } from './core/store';

const currentPage = () => location.hash === '#output' ? 'output' : location.hash === '#editor' ? 'editor' : 'home';

export default function App() {
  const [page, setPage] = useState(currentPage);
  const [hasEditor, setHasEditor] = useState(() => currentPage() !== 'home');
  useEffect(() => {
    function navigate() {
      studio.patch({ playing: false, preview: null });
      studio.persistNow();
      const next = currentPage();
      if (next !== 'home') setHasEditor(true);
      setPage(next);
    }
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  const openEditor = () => { location.hash = 'editor'; };
  return <>
    {page === 'home' && <HomePage onOpen={openEditor} onOutput={() => { location.hash = 'output'; }} />}
    {hasEditor && <div hidden={page === 'home'} inert={page === 'home'} aria-hidden={page === 'home' || undefined}>
      <Editor active={page !== 'home'} outputOpen={page === 'output'} onOutputClose={openEditor} onHome={() => { location.hash = ''; }} onOutput={() => { location.hash = page === 'output' ? 'editor' : 'output'; }} />
    </div>}
  </>;
}
