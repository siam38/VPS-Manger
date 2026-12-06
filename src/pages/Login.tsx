import { useState } from 'react';
import type { FormEvent } from 'react';
import { Eye, EyeOff, AlertCircle, ArrowRight, Terminal, FolderOpen, Activity, GitBranch, LockKeyhole } from 'lucide-react';
import BrandMark from '../components/BrandMark';
import Footer from '../components/Footer';

interface Props { onLogin: (token: string, expiresIn?: number) => void; }

export default function Login({ onLogin }: Props) {
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const version = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '';
  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!password || loading) return;
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/login', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await response.json();
      if (response.ok && data.token) onLogin(data.token, data.expiresIn);
      else setError(data.error || 'Password not accepted. Try again.');
    } catch { setError('The panel could not be reached. Check your connection and try again.'); }
    finally { setLoading(false); }
  };
  return (
    <div className="min-h-[100dvh] flex flex-col bg-canvas">
      <header className="h-20 flex items-center justify-between px-6 md:px-10 shrink-0">
        <div className="flex items-center gap-3"><BrandMark className="w-8 h-8 text-accent" /><span className="text-title font-medium">VPS Manager</span></div>
        <span className="font-mono text-label text-subtle">v{version}</span>
      </header>
      <main className="flex-1 flex items-center justify-center px-6 py-12 lg:py-16">
        <div className="w-full max-w-[1040px] grid lg:grid-cols-[1.2fr_1fr] gap-16 lg:gap-24 items-center">
          <section className="hidden lg:block">
            <div className="flex items-center gap-2 text-label text-muted mb-6"><span className="status-mark text-accent" />Your Linux control panel</div>
            <h1 className="text-[48px] leading-[1.12] tracking-[-0.02em] font-normal text-ink max-w-[440px]">One server.<br />Everything in reach.</h1>
            <p className="text-base leading-7 text-muted max-w-[400px] mt-6">Inspect resources, edit files, open a shell, and keep your applications running.</p>
            <div className="mt-10 border-t border-line divide-y divide-line max-w-[400px]">
              {[
                { Icon: Activity, title: 'Monitor', text: 'Resources, processes, and PM2 apps' },
                { Icon: FolderOpen, title: 'Work', text: 'Files and a syntax-aware editor' },
                { Icon: Terminal, title: 'Connect', text: 'A real terminal in your browser' },
                { Icon: GitBranch, title: 'Deploy', text: 'Repositories and Git sync' },
              ].map(({ Icon, title, text }) => <div key={title} className="flex items-center gap-4 py-4">
                <Icon size={16} className="text-subtle shrink-0" aria-hidden="true" />
                <span className="text-body text-ink w-16">{title}</span><span className="text-meta text-muted">{text}</span>
              </div>)}
            </div>
          </section>
          <section className="w-full max-w-[400px] mx-auto lg:mx-0">
            <div className="mb-8"><div className="w-10 h-10 border border-line rounded-control flex items-center justify-center mb-6"><LockKeyhole size={18} className="text-muted" aria-hidden="true" /></div>
              <h2 className="text-page font-medium">Sign in to your server</h2>
              <p className="text-body text-muted mt-3">Enter your panel password to continue</p>
            </div>
            <form onSubmit={handleSubmit} className="space-y-5">
              <div><label htmlFor="password" className="block text-body text-ink mb-2">Password</label>
                <div className="relative"><input id="password" name="password" type={show ? 'text' : 'password'} value={password}
                  onChange={event => setPassword(event.target.value)} className="field !h-12 pr-12" placeholder="Your panel password"
                  autoFocus autoComplete="current-password" required disabled={loading}
                  aria-invalid={!!error} aria-describedby={error ? 'login-error' : 'login-session'} />
                  <button type="button" onClick={() => setShow(value => !value)} className="btn-icon absolute right-1 top-1/2 -translate-y-1/2"
                    aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show}>
                    {show ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>
              {error && <div id="login-error" role="alert" className="flex items-start gap-2 text-body text-danger"><AlertCircle size={16} className="shrink-0 mt-1" aria-hidden="true" /><span>{error}</span></div>}
              <button type="submit" disabled={loading || !password} className="btn btn-primary w-full !h-12" aria-busy={loading}>
                {loading ? <><span className="w-4 h-4 border-2 border-canvas/30 border-t-canvas rounded-full animate-spin" />Signing in…</> : <>Sign in<ArrowRight size={16} aria-hidden="true" /></>}
              </button>
            </form>
            <p id="login-session" className="text-meta text-subtle mt-6 leading-6">This browser stays signed in for up to 30 days. Sign out to end this session.</p>
            <div className="mt-8 pt-5 border-t border-line flex items-center justify-between gap-4 text-label text-subtle"><span>Single-user access</span><span className="font-mono truncate" title={window.location.hostname}>{window.location.hostname}</span></div>
          </section>
        </div>
      </main>
      <Footer />
    </div>
  );
}
