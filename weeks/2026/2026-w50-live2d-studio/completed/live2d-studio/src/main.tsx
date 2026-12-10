import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root element missing');

// No StrictMode: the studio owns webcam / mic / WebGL engines whose double-mount would
// briefly open devices twice.
createRoot(root).render(<App />);
