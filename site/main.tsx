import React from 'react';
import ReactDOM from 'react-dom/client';
import { FlaskConical } from 'lucide-react';
import Sandbox from '../src/pages/Sandbox';
import type { SandboxReport } from '../shared/sandbox';
import sample from './recorded-run.json';
import '@fontsource-variable/manrope/wght.css';
import '@fontsource-variable/space-grotesk/wght.css';
import '../src/styles.css';

const api = import.meta.env.VITE_CORELAB_SANDBOX_API?.trim();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <header className="workspace-bar public-banner">
      <a className="brand" href="./"><span className="brand-mark" aria-hidden="true"><FlaskConical size={19} /></span>CoreLab</a>
      <a href="https://github.com/chandrumunisamy/corelab" className="sandbox-home">Source and local run instructions</a>
    </header>
    <Sandbox endpoint={api ? new URL('/api/sandbox/refund', api).href : null} recording={sample as SandboxReport} />
  </React.StrictMode>,
);
