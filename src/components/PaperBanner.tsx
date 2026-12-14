export function PaperBanner({ testData }: { testData: boolean }) {
  return (
    <div className="sticky top-0 z-40">
      <div className="bg-[var(--info-bg)] px-3 py-0.5 text-center text-xs sm:py-1 sm:text-sm text-[var(--info-fg)]">
        Paper trading: simulated money. Not investment advice.
      </div>
      {testData && (
        <div role="note" className="bg-[var(--warn-bg)] px-3 py-0.5 text-center text-xs font-medium sm:py-1 sm:text-sm text-[var(--warn-fg)]">
          Test data: this is a development copy with demo numbers, not the real pilot.
        </div>
      )}
    </div>
  );
}
