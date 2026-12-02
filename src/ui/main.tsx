import React from 'react';
import { createRoot } from 'react-dom/client';
import { DiagnosticReader } from './DiagnosticReader';
import './styles.css';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <DiagnosticReader diagnosticOnly={import.meta.env.MODE === 'diagnostic'} />
    </React.StrictMode>,
  );
}
