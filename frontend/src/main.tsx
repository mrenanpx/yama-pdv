// @ts-ignore
import './index.css'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'

// Gatilho automático de atualização do PWA em segundo plano (sem atrasar a abertura nem afetar o offline)
if ('serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    window.location.reload();
  });

  let ultimaChecagem = 0;
  const checarAtualizacaoSW = () => {
    if (!navigator.onLine) return;
    const agora = Date.now();
    if (agora - ultimaChecagem < 30_000) return;
    ultimaChecagem = agora;

    navigator.serviceWorker
      .getRegistration()
      .then(reg => {
        if (reg) {
          void reg.update();
        }
      })
      .catch(() => {});
  };

  window.addEventListener('load', () => {
    checarAtualizacaoSW();
  });

  window.addEventListener('online', () => {
    ultimaChecagem = 0;
    checarAtualizacaoSW();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checarAtualizacaoSW();
    }
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)