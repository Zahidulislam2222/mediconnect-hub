import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import { endIdleSession, restoreSignedInClient } from './lib/restore-signed-in-client';

// Configures the app client the session was signed in with, so a reload keeps it (T8-90).
restoreSignedInClient();
void endIdleSession().catch(() => undefined).then(() => {
  createRoot(document.getElementById('root')!).render(<App />);
});
