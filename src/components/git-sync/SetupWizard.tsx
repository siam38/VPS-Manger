import { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, Copy, ExternalLink, Key, Loader2, RefreshCw, Save, Wifi } from 'lucide-react';
import { useToast } from '../../lib/toast';
import { copyPublicKey, errorMessage, gitPost, type GHStatus } from './model';

interface Props { status: GHStatus; onComplete: () => void }

const steps = ['Git identity', 'SSH key', 'Verify connection'];

export default function SetupWizard({ status, onComplete }: Props) {
  const toast = useToast();
  const [step, setStep] = useState(status.gitUser.name && status.gitUser.email ? status.sshKey.exists ? 3 : 2 : 1);
  const [name, setName] = useState(status.gitUser.name || '');
  const [email, setEmail] = useState(status.gitUser.email || '');
  const [publicKey, setPublicKey] = useState(status.sshKey.publicKey || '');
  const [accessMode, setAccessMode] = useState<'full' | 'deploy'>('full');
  const [deployRepo, setDeployRepo] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [verificationRequired, setVerificationRequired] = useState(!status.github.connected);
  const [connectionChecked, setConnectionChecked] = useState(status.github.disconnected ? false : status.github.checked ?? false);
  const [testResult, setTestResult] = useState<{ connected: boolean; username?: string; error?: string } | null>(null);
  const lock = useRef(false);

  const run = async (label: string, action: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(label);
    setError(null);
    try { await action(); }
    catch (e: unknown) { setError(errorMessage(e)); }
    finally { lock.current = false; setBusy(''); }
  };

  const generateKey = async (force = false) => {
    if (force && !await toast.confirm({ title: 'Replace the SSH key?', description: 'This replaces the server’s shared SSH key. Other services using this key may lose access. Add the new public key to GitHub and any other services that use it before syncing again.', confirmLabel: 'Replace key', danger: true })) return;
    await run('key', async () => {
      const data = await gitPost<{ publicKey: string }>('/github/generate-key', { email, force });
      setPublicKey(data.publicKey);
      setTestResult(null);
      setConnectionChecked(false);
      setVerificationRequired(true);
      toast.success({ title: 'SSH key generated' });
    });
  };

  const connected = testResult ? testResult.connected : !status.github.disconnected && !verificationRequired && status.github.connected;
  const disconnected = status.github.disconnected && !connectionChecked;
  const deployValid = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(deployRepo.trim());

  return (
    <div className="page-shell space-y-6">
      <header className="page-head">
        <div>
          <h1 className="page-title">Connect to GitHub</h1>
          <p className="page-sub">Set up Git identity and SSH access for this server</p>
        </div>
      </header>

      <div className="max-w-3xl space-y-6">
        <ol className="grid grid-cols-3 gap-4" aria-label="GitHub setup progress">
          {steps.map((title, index) => (
            <li key={title}>
              <button type="button" onClick={() => { setStep(index + 1); setError(null); }} disabled={!!busy || index + 1 > step}
                aria-current={step === index + 1 ? 'step' : undefined}
                className={`flex w-full items-center gap-2 border-b-2 pb-3 text-left text-label transition-colors ${step === index + 1 ? 'border-accent text-ink' : 'border-line text-subtle'}`}>
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-control bg-raised font-mono">
                  {step > index + 1 ? <Check size={16} strokeWidth={1.5} aria-hidden="true" /> : index + 1}
                </span>
                <span>{title}</span>
              </button>
            </li>
          ))}
        </ol>

        {error && <div role="alert" className="rounded-card border border-danger/25 bg-danger/5 p-4 text-body text-danger">{error}</div>}

        <section className="card p-6 space-y-6" aria-busy={!!busy}>
          <div>
            <h2 className="text-base font-medium text-ink">{steps[step - 1]}</h2>
            <p className="mt-2 text-body text-muted">{step === 1 ? 'This name and email will appear on commits made by the server.' : step === 2 ? 'Add this server’s public key to your GitHub account or a single repository.' : 'Test whether GitHub accepts this server’s SSH key.'}</p>
          </div>

          {step === 1 && (
            <form className="space-y-4" onSubmit={event => { event.preventDefault(); void run('identity', async () => { await gitPost('/github/setup', { name: name.trim(), email: email.trim() }); setStep(2); toast.success({ title: 'Git identity saved' }); }); }}>
              <div>
                <label htmlFor="git-setup-name" className="mb-2 block text-label text-muted">Full name</label>
                <input id="git-setup-name" value={name} onChange={e => setName(e.target.value)} autoComplete="name" required className="field" />
              </div>
              <div>
                <label htmlFor="git-setup-email" className="mb-2 block text-label text-muted">Email</label>
                <input id="git-setup-email" value={email} onChange={e => setEmail(e.target.value)} type="email" autoComplete="email" required className="field" />
              </div>
              <button type="submit" disabled={!!busy || !name.trim() || !email.trim()} className="btn btn-primary">
                {busy === 'identity' ? <Loader2 size={16} strokeWidth={1.5} className="animate-spin" aria-hidden="true" /> : <Save size={16} strokeWidth={1.5} aria-hidden="true" />}
                Save and continue
              </button>
            </form>
          )}

          {step === 2 && (
            <div className="space-y-6">
              <fieldset>
                <legend className="mb-2 text-label text-muted">Where to add the public key</legend>
                <div className="grid gap-3 sm:grid-cols-2">
                  {(['full', 'deploy'] as const).map(mode => (
                    <button key={mode} type="button" onClick={() => setAccessMode(mode)} aria-pressed={accessMode === mode}
                      className={`rounded-control border p-4 text-left transition-colors ${accessMode === mode ? 'border-accent/40 bg-accent/5' : 'border-line bg-canvas hover:bg-raised'}`}>
                      <span className="block text-body font-medium text-ink">{mode === 'full' ? 'GitHub account' : 'Single repository'}</span>
                      <span className="mt-1 block text-label text-muted">{mode === 'full' ? 'Uses the permissions of your GitHub account' : 'Use a deploy key scoped to one repository'}</span>
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-label text-subtle">GitHub controls access based on where you add this key</p>
              </fieldset>
              {accessMode === 'deploy' && <div><label htmlFor="git-deploy-repo" className="mb-2 block text-label text-muted">Repository (owner/repository)</label><input id="git-deploy-repo" value={deployRepo} onChange={e => setDeployRepo(e.target.value)} placeholder="owner/repository" className="field font-mono" /></div>}
              {publicKey ? (
                <>
                  <div>
                    <p className="mb-2 text-label text-muted">SSH public key</p>
                    <pre tabIndex={0} className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-control border border-line bg-canvas p-4 text-label font-mono text-ink select-all">{publicKey}</pre>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => void run('copy', async () => { await copyPublicKey(publicKey); toast.success({ title: 'Public key copied' }); })} disabled={!!busy} className="btn btn-quiet"><Copy size={16} strokeWidth={1.5} aria-hidden="true" />Copy key</button>
                    {(accessMode === 'full' || deployValid) && <a href={accessMode === 'deploy' ? `https://github.com/${deployRepo.trim()}/settings/keys/new` : 'https://github.com/settings/ssh/new'} target="_blank" rel="noopener noreferrer" className="btn btn-quiet"><ExternalLink size={16} strokeWidth={1.5} aria-hidden="true" />{accessMode === 'deploy' ? 'Add deploy key' : 'Add to GitHub'}</a>}
                    <button type="button" onClick={() => void generateKey(true)} disabled={!!busy} className="btn btn-quiet"><RefreshCw size={16} strokeWidth={1.5} aria-hidden="true" />Replace key</button>
                  </div>
                  <ol className="list-decimal space-y-2 pl-5 text-body text-muted">
                    <li>Copy the public key above</li>
                    <li>Open {accessMode === 'deploy' ? 'the repository’s deploy key settings' : 'your GitHub SSH key settings'}</li>
                    <li>Give the key a title, paste it, and save{accessMode === 'deploy' ? '. Enable write access if this server needs to push commits' : ''}</li>
                    <li>Return here to verify the connection</li>
                  </ol>
                  <button type="button" onClick={() => setStep(3)} disabled={!!busy} className="btn btn-primary">Continue to verification<ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" /></button>
                </>
              ) : (
                <button type="button" onClick={() => void generateKey()} disabled={!!busy || (accessMode === 'deploy' && !deployValid)} className="btn btn-primary">
                  {busy === 'key' ? <Loader2 size={16} strokeWidth={1.5} className="animate-spin" aria-hidden="true" /> : <Key size={16} strokeWidth={1.5} aria-hidden="true" />}Generate SSH key
                </button>
              )}
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              {connected ? (
                <div role="status" className="rounded-control border border-accent/25 bg-accent/5 p-4">
                  <p className="flex items-center gap-2 text-body font-medium text-ink"><CheckCircle2 size={16} strokeWidth={1.5} className="text-accent" aria-hidden="true" />Connected to GitHub</p>
                  <p className="mt-2 text-body text-muted">Authenticated as @{testResult?.username || status.github.username || 'the configured account'}</p>
                </div>
              ) : connectionChecked && !busy ? <div role="alert" className="rounded-control border border-danger/25 p-4 space-y-2"><p className="text-body text-danger">Connection failed</p><p className="text-body text-muted">Check that the public key has been added to GitHub</p>{testResult?.error && <pre className="whitespace-pre-wrap break-all font-mono text-label text-muted">{testResult.error}</pre>}</div> : !busy ? <div role="status" className="rounded-control border border-line bg-canvas p-4"><p className="text-body font-medium text-ink">{disconnected ? 'Disconnected from this panel' : 'Connection not checked'}</p><p className="mt-2 text-body text-muted">{disconnected ? 'Your shared SSH keys and Git identity are preserved. Run a connection test to reconnect this panel.' : 'Run a connection test to confirm that GitHub accepts this server’s SSH key'}</p></div> : null}
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void run('test', async () => { setTestResult(null); setConnectionChecked(true); setVerificationRequired(true); const result = await gitPost<{ connected: boolean; username?: string; error?: string }>('/github/test-connection'); setTestResult(result); })} disabled={!!busy} className={`btn ${connected ? 'btn-quiet' : 'btn-primary'}`}>
                  {busy === 'test' ? <Loader2 size={16} strokeWidth={1.5} className="animate-spin" aria-hidden="true" /> : <Wifi size={16} strokeWidth={1.5} aria-hidden="true" />}{connectionChecked && !connected ? 'Try again' : 'Test connection'}
                </button>
                {connected && <button type="button" onClick={onComplete} disabled={!!busy} className="btn btn-primary">Continue to Git sync<ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" /></button>}
                {!connected && <button type="button" onClick={() => setStep(2)} disabled={!!busy} className="btn btn-quiet"><ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" />Back to key</button>}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
