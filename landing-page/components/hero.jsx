import { Component } from 'react';
import { createRoot } from 'react-dom/client';
import DitherVeil from './DitherVeil';

class VeilFallback extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { document.dispatchEvent(new Event('immersive:visual-ready')); }
  render() { return this.state.failed ? null : this.props.children; }
}

const root = createRoot(document.querySelector('#dither-hero'));
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const render = () => {
  if (reducedMotion.matches) {
    const image = new Image();
    image.src = '/dither-veil.png';
    image.decode().catch(() => {}).finally(() => document.dispatchEvent(new Event('immersive:visual-ready')));
  }
  root.render(reducedMotion.matches ? null : (
  <VeilFallback>
    <DitherVeil src="/dither-veil.png" fit="contain" pattern="bayer" pixelSize={2}
      inkColor="#ffffff" paperColor="#d2d2d2" revealRadius={200}
      softness={0.6} linger={1} rimColor="#000000" interactionTarget={document.querySelector('#main')} />
  </VeilFallback>
));
};
reducedMotion.addEventListener('change', render);
render();
