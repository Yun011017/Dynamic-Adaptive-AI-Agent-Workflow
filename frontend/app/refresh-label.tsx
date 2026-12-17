export default function RefreshLabel({ refreshing = false, label = "重新整理" }: { refreshing?: boolean; label?: string }) {
  return (
    <>
      <svg aria-hidden="true" className={`h-5 w-5 sm:hidden ${refreshing ? "animate-spin" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M20 7v5h-5" />
        <path d="M4 17v-5h5" />
        <path d="M6.1 7a7 7 0 0 1 11.5-1L20 9M4 15l2.4 3A7 7 0 0 0 17.9 17" />
      </svg>
      <span className="hidden whitespace-nowrap sm:inline">{refreshing ? "更新中…" : label}</span>
    </>
  );
}
