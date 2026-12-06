export default function BrandMark({ className = '' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect x="4.75" y="5.75" width="22.5" height="8.5" rx="2.5" stroke="currentColor" strokeWidth="1.5" />
      <rect x="4.75" y="17.75" width="22.5" height="8.5" rx="2.5" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10 10h7M10 22h7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="23" cy="10" r="1.25" fill="currentColor" />
      <circle cx="23" cy="22" r="1.25" fill="currentColor" />
    </svg>
  );
}
