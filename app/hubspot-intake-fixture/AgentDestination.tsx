export type AgentDisplay = Readonly<{ agent: string; destination: string }>;

/** Public, verified prefill text only. Service coverage is separate from the customer destination. */
export function AgentDestination({ display }: { display: AgentDisplay }) {
  return (
    <dl aria-label="Selected introduction" className="mt-3 rounded-xl bg-indigo-50 p-4 text-sm text-primary">
      <div className="flex flex-wrap justify-between gap-2">
        <dt>Selected agent</dt><dd className="font-semibold">{display.agent}</dd>
      </div>
      <div className="mt-2 flex flex-wrap justify-between gap-2">
        <dt>Destination</dt><dd className="font-semibold">{display.destination}</dd>
      </div>
    </dl>
  );
}
