import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles.css';
import './design-system.css';

// Remove the retired library cache without touching saved scenes or pending jobs.
try { localStorage.removeItem('composition-animation-library-v1'); localStorage.removeItem('immersift-animation-library-v1'); } catch { /* Storage may be disabled. */ }

ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
