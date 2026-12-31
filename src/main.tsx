import '@chrislincp/air-ui/styles.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { diagnostic } from './api';
import './styles.css';

function reportError(category: string) {
  let last = 0;
  return () => {
    const now = Date.now();
    if (now - last < 5000) return;
    last = now;
    diagnostic(category);
  };
}

window.addEventListener('error', reportError('前端异常'));
window.addEventListener('unhandledrejection', reportError('未处理的异步异常'));

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
