export default function Footer({ compact = false }: { compact?: boolean }) {
  const version = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '';
  return (
    <footer className={`shrink-0 flex flex-wrap items-center justify-center gap-2 text-label text-subtle ${compact ? 'pt-3 pb-1' : 'py-5 px-6'}`}>
      <span>Made by <span className="text-muted">SiAM</span></span>
      {!compact && <><span aria-hidden="true">/</span><span className="font-mono">VPS Manager v{version}</span></>}
    </footer>
  );
}
