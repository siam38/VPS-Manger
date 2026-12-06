import React, { useState, useEffect, useCallback, createContext, useContext, lazy, Suspense } from 'react';
import { createBrowserRouter, RouterProvider, Outlet, Navigate, useNavigate, useRouteError } from 'react-router-dom';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import Login from './pages/Login';
import Layout from './components/Layout';
import UpdateModal from './components/UpdateModal';
import { useUpdatePrompt } from './lib/useUpdatePrompt';
import { disconnectSocket } from './lib/socket';
import { ToastProvider } from './lib/toast';
import { bootstrap, logout as authLogout, onAuthChange, setToken } from './lib/auth';

// Route-level code splitting keeps editors, terminals and operations off the login bundle.
const Dashboard = lazy(() => import('./pages/Dashboard'));
const FileManager = lazy(() => import('./pages/FileManager'));
const Terminal = lazy(() => import('./pages/Terminal'));
const Processes = lazy(() => import('./pages/Processes'));
const PM2Manager = lazy(() => import('./pages/PM2Manager'));
const GitSync = lazy(() => import('./pages/GitSync'));
const Settings = lazy(() => import('./pages/Settings'));

function RouteFallback() {
  return (
    <div className="h-full min-h-[60vh] flex items-center justify-center gap-3 text-meta text-muted" role="status">
      <div className="w-5 h-5 border-2 border-muted border-t-transparent rounded-full animate-spin" aria-hidden="true" />
      Loading page…
    </div>
  );
}

// Error Boundary Component
class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('Error caught by boundary:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-screen flex items-center justify-center bg-canvas px-6">
          <div className="max-w-md w-full card p-6">
            <div className="flex flex-col items-start gap-5">
              <AlertTriangle className="w-6 h-6 text-danger" aria-hidden="true" />
              <div role="alert">
                <h1 className="text-page font-medium text-ink mb-3">The page could not load</h1>
                <p className="text-muted text-body break-words">
                  {this.state.error?.message || 'An unexpected error occurred'}
                </p>
              </div>
              <button
                onClick={() => window.location.reload()}
                className="btn btn-primary"
              >
                <RefreshCw className="w-4 h-4" aria-hidden="true" />
                Reload page
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const LogoutContext = createContext<() => void>(() => {});

function PanelRoot() {
  const onLogout = useContext(LogoutContext);
  return <>
    <Layout onLogout={onLogout}><Suspense fallback={<RouteFallback />}><Outlet /></Suspense></Layout>
    <UpdateGate />
  </>;
}
function RouteFailure() {
  const error = useRouteError();
  return <div className="page-shell"><div className="card p-6 max-w-lg" role="alert">
    <AlertTriangle size={24} className="text-danger mb-5" aria-hidden="true" />
    <h1 className="text-page font-medium mb-3">The page could not load</h1>
    <p className="text-body text-muted mb-6 break-words">{error instanceof Error ? error.message : 'An unexpected error occurred'}</p>
    <button className="btn btn-primary" onClick={() => window.location.reload()}><RefreshCw size={16} aria-hidden="true" />Reload page</button>
  </div></div>;
}
const panelRouter = createBrowserRouter([{
  path: '/', element: <PanelRoot />, errorElement: <RouteFailure />,
  children: [
    { index: true, element: <Dashboard /> },
    { path: 'files', element: <FileManager /> },
    { path: 'terminal', element: <Terminal /> },
    { path: 'processes', element: <Processes /> },
    { path: 'pm2', element: <PM2Manager /> },
    { path: 'git', element: <GitSync /> },
    { path: 'settings', element: <Settings /> },
    { path: '*', element: <Navigate to="/" replace /> },
  ],
}]);

function App() {
  const [authed, setAuthed] = useState(false);
  const [checking, setChecking] = useState(true);

  // One boot check: try the stored access token, then fall back to the
  // httpOnly refresh cookie. The second path is the one that matters after
  // the tab has been closed longer than the access token's lifetime.
  useEffect(() => {
    let alive = true;
    bootstrap()
      .then(ok => { if (alive) setAuthed(ok); })
      .finally(() => { if (alive) setChecking(false); });
    return () => { alive = false; };
  }, []);

  // The session can end from outside this component: a revoked refresh token,
  // or a sign-out in another tab. Both surface through this listener.
  useEffect(() => onAuthChange(token => {
    if (!token) { disconnectSocket(); setAuthed(false); }
  }), []);

  const handleLogin = (token: string, expiresIn?: number) => {
    setToken(token, expiresIn ?? 900);
    setAuthed(true);
  };

  const handleLogout = useCallback(async () => {
    // Tear down the authenticated socket before dropping credentials, otherwise
    // the previous session's connection stays open server-side.
    disconnectSocket();
    await authLogout(); // revokes the refresh token family on the server too
    setAuthed(false);
  }, []);

  if (checking) {
    return (
      <ErrorBoundary>
        <div className="h-screen flex items-center justify-center bg-canvas">
          <div className="flex flex-col items-center gap-3">
            <div className="w-10 h-10 border-2 border-accent border-t-transparent rounded-full animate-spin" />
            <span className="text-muted text-meta">Restoring session…</span>
          </div>
        </div>
      </ErrorBoundary>
    );
  }

  if (!authed) {
    return (
      <ErrorBoundary>
        <ToastProvider>
          <Login onLogin={handleLogin} />
        </ToastProvider>
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <ToastProvider>
        <LogoutContext.Provider value={handleLogout}>
          <RouterProvider router={panelRouter} />
        </LogoutContext.Provider>
      </ToastProvider>
    </ErrorBoundary>
  );
}

/** Kept separate so the update check mounts inside the router and can suppress
 *  itself on the full-viewport routes. */
function UpdateGate() {
  const { check, open, close, snooze, skip } = useUpdatePrompt();
  const navigate = useNavigate();
  if (!open || !check) return null;
  return (
    <UpdateModal
      check={check}
      onClose={close}
      onSnooze={snooze}
      onSkip={skip}
      onUpdate={() => {
        // Client-side navigation, not a page load: reloading would reset the
        // "already prompted for this version" state and immediately re-open
        // this very dialog. Settings owns the confirm + progress view.
        close();
        navigate('/settings?update=1');
      }}
    />
  );
}

export default App;
