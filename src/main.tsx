import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { RegistryProvider } from './lib/registry';
import App from './App';
import '@fontsource-variable/manrope/wght.css';
import '@fontsource-variable/space-grotesk/wght.css';
import './styles.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RegistryProvider>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </RegistryProvider>
  </React.StrictMode>
);
